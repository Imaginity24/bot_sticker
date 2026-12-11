import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import ffmpegPath from 'ffmpeg-static';
import webp from 'node-webpmux';

const execFileAsync = promisify(execFile);
const BIN_FFMPEG = ffmpegPath || 'ffmpeg';

// WhatsApp admite hasta 10 segundos en los Sound Stickers nativos
const MAX_AUDIO_STICKER_SEGUNDOS = 10;

/**
 * Inyecta metadatos EXIF de WhatsApp (nombre del paquete y autor) en un WebP.
 * Dejando `author = ''`, WhatsApp muestra únicamente "ImaBot" sin el punto "•".
 */
export async function agregarExifSticker(webpBuffer, packName = 'ImaBot', author = '') {
  const img = new webp.Image();
  await img.load(webpBuffer);

  const json = {
    'sticker-pack-id': 'com.imabot.stickers',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': author,
    emojis: ['🔊', '🎬']
  };

  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf-8');
  const exif = Buffer.concat([exifAttr, jsonBuffer]);
  exif.writeUIntLE(jsonBuffer.length, 14, 4);

  img.exif = exif;
  return await img.save(null);
}

/**
 * Construye el filtro de video/imagen de FFmpeg para 512x512 limpio (sin texto encima).
 */
function obtenerFiltroImagen(fullCrop) {
  if (fullCrop) {
    return 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512,setsar=1';
  }
  return 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1';
}

function obtenerFiltroVideo(fps, fullCrop) {
  return `fps=${fps},${obtenerFiltroImagen(fullCrop)}`;
}

/**
 * Genera una forma de onda (waveform) de 64 muestras (0..100) a partir de un archivo de audio.
 */
async function generarWaveformDesdeArchivo(audioPath) {
  const id = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const pcmPath = path.join(os.tmpdir(), `wa_pcm_${id}.raw`);
  try {
    await execFileAsync(BIN_FFMPEG, [
      '-y',
      '-i', audioPath,
      '-f', 's16le',
      '-ac', '1',
      '-ar', '8000',
      pcmPath
    ]);
    const raw = await fs.readFile(pcmPath);
    const totalSamples = Math.floor(raw.length / 2);
    if (totalSamples < 64) return undefined;

    const muestras = 64;
    const bloque = Math.floor(totalSamples / muestras);
    const valores = new Float64Array(muestras);
    let maxVal = 0;

    for (let i = 0; i < muestras; i++) {
      let suma = 0;
      const inicio = i * bloque;
      for (let j = 0; j < bloque; j++) {
        suma += Math.abs(raw.readInt16LE((inicio + j) * 2));
      }
      const promedio = suma / bloque;
      valores[i] = promedio;
      if (promedio > maxVal) maxVal = promedio;
    }

    const waveform = new Uint8Array(muestras);
    const divisor = maxVal > 0 ? maxVal : 1;
    for (let i = 0; i < muestras; i++) {
      waveform[i] = Math.min(100, Math.round((valores[i] / divisor) * 100));
    }
    return waveform;
  } catch {
    return undefined;
  } finally {
    await fs.unlink(pcmPath).catch(() => {});
  }
}

/**
 * Convierte un buffer de video (o imagen) en Sticker WebP y extrae el audio Ogg Opus
 * listo para incrustarse en un `audioStickerMessage` nativo.
 */
export async function procesarMultimedia(inputBuffer, opciones = {}) {
  const {
    esImagen = false,
    forzarAnimadoParaAudio = false,
    extraerAudio = true,
    fullCrop = false,
    packName = 'ImaBot',
    author = ''
  } = opciones;

  const id = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const tmpDir = os.tmpdir();
  const extEntrada = esImagen ? 'jpg' : 'mp4';
  const inputPath = path.join(tmpDir, `wa_in_${id}.${extEntrada}`);
  const webpPath = path.join(tmpDir, `wa_out_${id}.webp`);
  const audioPath = path.join(tmpDir, `wa_out_${id}.ogg`);

  await fs.writeFile(inputPath, inputBuffer);

  let stickerBuffer = null;
  let audioBuffer = null;
  let waveform = undefined;
  let tieneAudio = false;

  try {
    if (esImagen && !forzarAnimadoParaAudio) {
      await execFileAsync(BIN_FFMPEG, [
        '-y',
        '-i', inputPath,
        '-vf', obtenerFiltroImagen(fullCrop),
        '-vcodec', 'libwebp',
        '-lossless', '0',
        '-q:v', '75',
        webpPath
      ]);
    } else if (esImagen && forzarAnimadoParaAudio) {
      // Algunos clientes de WhatsApp requieren que el WebP tenga chunks ANIM para activar el botón de sonido
      await execFileAsync(BIN_FFMPEG, [
        '-y',
        '-loop', '1',
        '-t', '0.4',
        '-i', inputPath,
        '-vf', obtenerFiltroVideo(10, fullCrop),
        '-vcodec', 'libwebp',
        '-lossless', '0',
        '-q:v', '70',
        '-loop', '0',
        '-an',
        webpPath
      ]);
    } else {
      // Límite real de WhatsApp: máximo 10 segundos y peso menor a ~1 MB (usamos 950 KB de tope seguro).
      // En lugar de recortar segundos cuando el video pesa mucho, bajamos FPS/calidad manteniendo los 10s completos.
      const MAX_WEBP_BYTES = 950 * 1024;
      const perfiles = [
        { fps: 12, q: '40', comp: '4' },
        { fps: 10, q: '24', comp: '6' },
        { fps: 8,  q: '14', comp: '6' },
        { fps: 6,  q: '8',  comp: '6' }
      ];

      for (let i = 0; i < perfiles.length; i++) {
        const p = perfiles[i];
        await execFileAsync(BIN_FFMPEG, [
          '-y',
          '-i', inputPath,
          '-t', String(MAX_AUDIO_STICKER_SEGUNDOS),
          '-vf', obtenerFiltroVideo(p.fps, fullCrop),
          '-vcodec', 'libwebp',
          '-lossless', '0',
          '-compression_level', p.comp,
          '-q:v', p.q,
          '-loop', '0',
          '-preset', 'default',
          '-an',
          webpPath
        ]);

        const stat = await fs.stat(webpPath);
        if (stat.size <= MAX_WEBP_BYTES || i === perfiles.length - 1) {
          break;
        }
      }
    }

    const rawWebp = await fs.readFile(webpPath);
    stickerBuffer = await agregarExifSticker(rawWebp, packName, author);

    // Extraer pista de audio en OGG Opus (48 kHz mono) lista para incrustar en el sticker
    if (extraerAudio && !esImagen) {
      try {
        await execFileAsync(BIN_FFMPEG, [
          '-y',
          '-i', inputPath,
          '-vn',
          '-map', '0:a:0',
          '-t', String(MAX_AUDIO_STICKER_SEGUNDOS),
          '-c:a', 'libopus',
          '-b:a', '64k',
          '-ac', '1',
          '-ar', '48000',
          '-f', 'ogg',
          audioPath
        ]);
        const audioStat = await fs.stat(audioPath);
        if (audioStat.size > 200) {
          audioBuffer = await fs.readFile(audioPath);
          waveform = await generarWaveformDesdeArchivo(audioPath);
          tieneAudio = true;
        }
      } catch {
        tieneAudio = false;
      }
    }

    return { stickerBuffer, audioBuffer, waveform, tieneAudio };
  } finally {
    await Promise.allSettled([
      fs.unlink(inputPath),
      fs.unlink(webpPath),
      fs.unlink(audioPath)
    ]);
  }
}

/**
 * Convierte cualquier archivo de audio externo (nota de voz, MP3, M4A) a Ogg Opus de máx 10s
 * para combinarlo con una imagen o sticker existente.
 */
export async function convertirAudioParaSticker(inputAudioBuffer) {
  const id = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const tmpDir = os.tmpdir();
  const inputPath = path.join(tmpDir, `wa_ext_aud_${id}.bin`);
  const audioPath = path.join(tmpDir, `wa_ext_out_${id}.ogg`);

  await fs.writeFile(inputPath, inputAudioBuffer);

  try {
    await execFileAsync(BIN_FFMPEG, [
      '-y',
      '-i', inputPath,
      '-vn',
      '-t', String(MAX_AUDIO_STICKER_SEGUNDOS),
      '-c:a', 'libopus',
      '-b:a', '64k',
      '-ac', '1',
      '-ar', '48000',
      '-f', 'ogg',
      audioPath
    ]);
    const audioBuffer = await fs.readFile(audioPath);
    const waveform = await generarWaveformDesdeArchivo(audioPath);
    return { audioBuffer, waveform };
  } finally {
    await Promise.allSettled([
      fs.unlink(inputPath),
      fs.unlink(audioPath)
    ]);
  }
}

/**
 * Extrae únicamente la nota de voz OGG/Opus de un video (comando !audio).
 */
export async function extraerSoloAudio(inputBuffer) {
  const id = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const tmpDir = os.tmpdir();
  const inputPath = path.join(tmpDir, `wa_aud_in_${id}.mp4`);
  const audioPath = path.join(tmpDir, `wa_aud_out_${id}.ogg`);

  await fs.writeFile(inputPath, inputBuffer);

  try {
    await execFileAsync(BIN_FFMPEG, [
      '-y',
      '-i', inputPath,
      '-t', '60',
      '-vn',
      '-c:a', 'libopus',
      '-b:a', '64k',
      '-vbr', 'on',
      '-application', 'voip',
      audioPath
    ]);
    return await fs.readFile(audioPath);
  } finally {
    await Promise.allSettled([
      fs.unlink(inputPath),
      fs.unlink(audioPath)
    ]);
  }
}

const DIR_AUDIOS = path.resolve('./audios');
const RUTA_PREDETERMINADO_OGG = path.join(DIR_AUDIOS, 'predeterminado.ogg');
const RUTA_PREDETERMINADO_META = path.join(DIR_AUDIOS, 'predeterminado.json');

/**
 * Convierte y guarda un audio/video como el audio predeterminado del bot.
 */
export async function guardarAudioPredeterminado(rawBuffer) {
  await fs.mkdir(DIR_AUDIOS, { recursive: true });
  const { audioBuffer, waveform } = await convertirAudioParaSticker(rawBuffer);
  await fs.writeFile(RUTA_PREDETERMINADO_OGG, audioBuffer);
  await fs.writeFile(
    RUTA_PREDETERMINADO_META,
    JSON.stringify({ waveform: waveform ? Array.from(waveform) : null }),
    'utf8'
  );
  return { audioBuffer, waveform };
}

/**
 * Carga el audio predeterminado desde `./audios/predeterminado.ogg`
 * (o convierte automáticamente el primer archivo .mp3/.wav/.m4a/.ogg que coloques en `./audios/`).
 */
export async function cargarAudioPredeterminado() {
  await fs.mkdir(DIR_AUDIOS, { recursive: true });

  try {
    const stat = await fs.stat(RUTA_PREDETERMINADO_OGG);
    if (stat.size > 200) {
      const audioBuffer = await fs.readFile(RUTA_PREDETERMINADO_OGG);
      let waveform;
      try {
        const meta = JSON.parse(await fs.readFile(RUTA_PREDETERMINADO_META, 'utf8'));
        if (Array.isArray(meta?.waveform)) {
          waveform = new Uint8Array(meta.waveform);
        }
      } catch {
        // Waveform opcional
      }
      return { audioBuffer, waveform };
    }
  } catch {
    // Si no existe predeterminado.ogg, buscar si el usuario copió algún archivo manual en ./audios
  }

  const archivos = await fs.readdir(DIR_AUDIOS);
  const candidato = archivos.find((f) => /\.(mp3|wav|m4a|aac|opus|ogg|mp4)$/i.test(f) && f !== 'predeterminado.ogg');
  if (!candidato) return null;

  const rawBuf = await fs.readFile(path.join(DIR_AUDIOS, candidato));
  return await guardarAudioPredeterminado(rawBuf);
}
