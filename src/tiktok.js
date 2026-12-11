import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import ffmpegPath from 'ffmpeg-static';

const execFileAsync = promisify(execFile);
const BIN_FFMPEG = ffmpegPath || 'ffmpeg';

// Expresión regular para detectar enlaces de TikTok (www, vm, vt, m, /t/, /video/, /photo/)
const REGEX_TIKTOK = /https?:\/\/(?:(?:www|vm|vt|m|t)\.)?tiktok\.com\/[^\s]+/i;

// Cola simple para respetar el límite de velocidad (~1 petición cada 1.2s en TikWM)
let colaPromesa = Promise.resolve();
let ultimaPeticionTs = 0;

function encolarPeticion(fn) {
  const tarea = colaPromesa.then(async () => {
    const ahora = Date.now();
    const espera = Math.max(0, 1250 - (ahora - ultimaPeticionTs));
    if (espera > 0) {
      await new Promise((r) => setTimeout(r, espera));
    }
    ultimaPeticionTs = Date.now();
    return fn();
  });
  colaPromesa = tarea.catch(() => {});
  return tarea;
}

/**
 * Extrae el primer enlace válido de TikTok presente en un texto, o null si no hay.
 */
export function extraerUrlTikTok(texto) {
  if (!texto) return null;
  const match = texto.match(REGEX_TIKTOK);
  if (!match) return null;
  // Limpiar signos de puntuación finales pegados al link
  return match[0].replace(/[),.!?]+$/, '');
}

function normalizarUrlTikwm(url) {
  if (!url) return null;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  return `https://www.tikwm.com${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * Inspecciona el buffer MP4; si viene en HEVC (H.265 / ByteVC1), lo convierte a H.264
 * para evitar pantalla negra al reproducirlo o descargarlo en WhatsApp.
 */
async function asegurarMp4H264(mp4Buffer) {
  const id = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const tmpDir = os.tmpdir();
  const inPath = path.join(tmpDir, `tt_in_${id}.mp4`);
  const outPath = path.join(tmpDir, `tt_out_${id}.mp4`);

  await fs.writeFile(inPath, mp4Buffer);

  try {
    let infoStderr = '';
    try {
      await execFileAsync(BIN_FFMPEG, ['-hide_banner', '-i', inPath]);
    } catch (err) {
      // ffmpeg -i sin salida devuelve código 1 pero imprime los streams en stderr
      infoStderr = String(err?.stderr || '');
    }

    const esH264 = /Video:\s*h264\b/i.test(infoStderr);
    if (esH264) {
      return mp4Buffer;
    }

    // Re-codificar rápidamente a H.264 compatible con todos los dispositivos
    await execFileAsync(BIN_FFMPEG, [
      '-y',
      '-i', inPath,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outPath
    ]);

    return await fs.readFile(outPath);
  } finally {
    await Promise.allSettled([
      fs.unlink(inPath),
      fs.unlink(outPath)
    ]);
  }
}

async function descargarBuffer(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: 'https://www.tikwm.com/'
    }
  });
  if (!res.ok) {
    throw new Error(`Error HTTP ${res.status} al descargar multimedia de TikTok.`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

/**
 * Descarga un TikTok sin marca de agua.
 * Retorna:
 * - { tipo: 'video', videoBuffer, titulo, autor }
 * - o { tipo: 'imagenes', imagenesBuffers, audioUrl, titulo, autor } si es carrusel de fotos
 */
export async function descargarTikTokSinMarca(tiktokUrl) {
  const meta = await encolarPeticion(async () => {
    const res = await fetch('https://www.tikwm.com/api/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
        Accept: 'application/json'
      },
      body: new URLSearchParams({ url: tiktokUrl, hd: '1' })
    });

    if (!res.ok) {
      throw new Error(`TikWM respondió HTTP ${res.status}`);
    }

    const json = await res.json();
    if (json.code !== 0 || !json.data) {
      throw new Error(json.msg || 'No se pudo obtener el video de ese enlace de TikTok.');
    }
    return json.data;
  });

  const titulo = (meta.title || '').trim();
  const autor = meta.author?.nickname || meta.author?.unique_id || 'TikTok';

  // Caso carrusel de imágenes (Photo Mode)
  if (Array.isArray(meta.images) && meta.images.length > 0) {
    const urls = meta.images.slice(0, 10).map(normalizarUrlTikwm);
    const imagenesBuffers = await Promise.all(urls.map(descargarBuffer));
    return {
      tipo: 'imagenes',
      imagenesBuffers,
      titulo,
      autor
    };
  }

  // Preferir `play` (H.264 limpio sin marca de agua) o `hdplay` si pesa menos de 45 MB
  const MAX_HD_BYTES = 45 * 1024 * 1024;
  const usarHd = meta.hdplay && (!meta.hd_size || meta.hd_size <= MAX_HD_BYTES);
  const urlPrimaria = normalizarUrlTikwm(usarHd ? meta.hdplay : meta.play);
  const urlRespaldo = normalizarUrlTikwm(meta.play);

  let rawVideo;
  try {
    rawVideo = await descargarBuffer(urlPrimaria);
  } catch {
    if (!urlRespaldo || urlRespaldo === urlPrimaria) throw new Error('Falló la descarga del video limpio.');
    rawVideo = await descargarBuffer(urlRespaldo);
  }

  const videoBuffer = await asegurarMp4H264(rawVideo);

  return {
    tipo: 'video',
    videoBuffer,
    titulo,
    autor
  };
}
