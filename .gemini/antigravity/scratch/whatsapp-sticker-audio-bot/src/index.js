import '../scripts/patch-baileys.js';
import fs from 'fs';
import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage,
  DisconnectReason,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  Browsers
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import {
  procesarMultimedia,
  convertirAudioParaSticker,
  extraerSoloAudio,
  guardarAudioPredeterminado,
  cargarAudioPredeterminado
} from './converter.js';
import {
  instalarParcheAudioSticker,
  enviarStickerConAudioNativo
} from './audioSticker.js';
import {
  extraerUrlTikTok,
  descargarTikTokSinMarca
} from './tiktok.js';

// Instalar el parche Protobuf al arrancar
instalarParcheAudioSticker();

const logger = pino({ level: 'silent' });
const mensajesProcesados = new Set();

// Cambia a `true` si quieres que los comandos !ga SOLO funcionen cuando TÚ los escribes
const SOLO_USO_PERSONAL = false;

// Tiempos de autoeliminación para enlaces y videos de TikTok
const TIEMPO_BORRAR_LINK_MS = 10 * 1000;       // 10 segundos después de enviar el video
const TIEMPO_BORRAR_VIDEO_MS = 2 * 60 * 1000;  // 2 minutos después de enviar el video

// Configuración persistente por chat para activar/desactivar TikTok y creación de Stickers
const ARCHIVO_CONFIG_TT = './config_tiktok.json';
const ARCHIVO_CONFIG_ST = './config_stickers.json';

function cargarConfigModulo(archivo) {
  try {
    if (fs.existsSync(archivo)) {
      return JSON.parse(fs.readFileSync(archivo, 'utf8'));
    }
  } catch {
    // Ignorar y usar valores por defecto
  }
  return { modoSoloPermitidos: false, permitidos: [], silenciados: [] };
}

function guardarConfigModulo(archivo, cfg) {
  fs.writeFileSync(archivo, JSON.stringify(cfg, null, 2), 'utf8');
}

function moduloActivoEnChat(archivo, jid) {
  const cfg = cargarConfigModulo(archivo);
  if (cfg.silenciados.includes(jid)) return false;
  if (cfg.modoSoloPermitidos) return cfg.permitidos.includes(jid);
  return true;
}

const tiktokActivoEnChat = (jid) => moduloActivoEnChat(ARCHIVO_CONFIG_TT, jid);
const stickersActivoEnChat = (jid) => moduloActivoEnChat(ARCHIVO_CONFIG_ST, jid);

const TEXTO_MENU = [
  '🔊🎬 *ImaBot - Stickers con Audio & TikTok*',
  '',
  '*Stickers con Audio:*',
  '• *!ga* — Envía o responde a un *video* (o pega `!ga <link de TikTok>`) para crear un *Sticker con audio integrado* 🔊.',
  '• *!gaf* — Igual que *!ga*, pero recortado a cuadrado completo 512×512.',
  '• *!ga* _(foto/video + audio)_ — Envía una foto o video respondiendo a un audio para usar ese audio seleccionado en el sticker.',
  '• *!gp* / *!gpf* — Convierte cualquier *foto o video* en sticker con el *audio predeterminado*.',
  '• *!gset* — _(Solo tú)_ Responde a un audio, nota de voz o video para guardarlo como el *audio predeterminado*.',
  '• *!gs* — Crea un *Sticker normal sin sonido* (desde video o imagen).',
  '• *!gaudio* — Extrae solo la nota de voz aparte de un video.',
  '• *!gst off* / *!gst on* / *!gst soloaqui* / *!gst todos* — Desactiva o activa la creación de stickers por chat.',
  '',
  '*Descarga automática de TikTok (sin marca de agua):*',
  '• Solo envía cualquier *link de TikTok* al chat: *ImaBot* enviará el video limpio, borrará el link a los *10 s* y eliminará el video a los *2 min*.',
  '• *!gtt off* / *!gtt on* / *!gtt soloaqui* / *!gtt todos* — Desactiva o activa el detector de TikTok por chat.'
].join('\n');

function obtenerTextoMensaje(message) {
  if (!message) return '';
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.videoMessage?.caption ||
    message.imageMessage?.caption ||
    message.ephemeralMessage?.message?.extendedTextMessage?.text ||
    message.ephemeralMessage?.message?.videoMessage?.caption ||
    message.ephemeralMessage?.message?.imageMessage?.caption ||
    message.ephemeralMessage?.message?.conversation ||
    ''
  );
}

function desempaquetarMensaje(message) {
  if (!message) return null;
  if (message.ephemeralMessage?.message) return desempaquetarMensaje(message.ephemeralMessage.message);
  if (message.viewOnceMessage?.message) return desempaquetarMensaje(message.viewOnceMessage.message);
  if (message.viewOnceMessageV2?.message) return desempaquetarMensaje(message.viewOnceMessageV2.message);
  if (message.audioStickerMessage?.message) return desempaquetarMensaje(message.audioStickerMessage.message);
  if (message.lottieStickerMessage?.message) return desempaquetarMensaje(message.lottieStickerMessage.message);
  return message;
}

function parsearMetadatos(argumentos) {
  if (!argumentos || argumentos.toLowerCase() === 'full' || extraerUrlTikTok(argumentos)) {
    return { packName: 'ImaBot', author: '' };
  }
  const partes = argumentos.split('|').map((s) => s.trim());
  return {
    packName: partes[0] || 'ImaBot',
    author: partes[1] ?? ''
  };
}

function construirClaveBorrado(jid, key) {
  return {
    remoteJid: jid,
    fromMe: Boolean(key.fromMe),
    id: key.id,
    ...(key.participant ? { participant: key.participant } : {})
  };
}

function programarEliminacionMensaje(sock, jid, key, demoraMs, etiqueta = 'mensaje') {
  const timer = setTimeout(async () => {
    try {
      await sock.sendMessage(jid, { delete: construirClaveBorrado(jid, key) });
    } catch (err) {
      console.warn(`⚠️ No se pudo eliminar ${etiqueta} en ${jid}:`, err?.message || err);
    }
  }, demoraMs);
  if (typeof timer.unref === 'function') timer.unref();
}

async function manejarEnlaceTikTokAutomatico(sock, jid, msg, tiktokUrl) {
  try {
    await sock.sendMessage(jid, { react: { text: '📥', key: msg.key } });

    const resultado = await descargarTikTokSinMarca(tiktokUrl);
    const mensajesEnviados = [];

    if (resultado.tipo === 'video') {
      const tamMB = resultado.videoBuffer.length / (1024 * 1024);
      const payloadVideo = tamMB <= 60
        ? {
            video: resultado.videoBuffer,
            mimetype: 'video/mp4'
          }
        : {
            document: resultado.videoBuffer,
            mimetype: 'video/mp4',
            fileName: `TikTok_${resultado.autor}_ImaBot.mp4`
          };

      const enviado = await sock.sendMessage(jid, payloadVideo);
      if (enviado?.key) mensajesEnviados.push(enviado);
    } else if (resultado.tipo === 'imagenes') {
      for (let i = 0; i < resultado.imagenesBuffers.length; i++) {
        const enviado = await sock.sendMessage(jid, {
          image: resultado.imagenesBuffers[i]
        });
        if (enviado?.key) mensajesEnviados.push(enviado);
      }
    }

    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });

    // 1. Eliminar el mensaje con el link del usuario 10 segundos DESPUÉS de haber enviado el video
    // (En grupos requiere que la cuenta de ImaBot sea Administradora del grupo)
    programarEliminacionMensaje(sock, jid, msg.key, TIEMPO_BORRAR_LINK_MS, 'link de TikTok');

    // 2. Eliminar el video (o fotos) enviado por el bot a los 2 minutos para cuidar el almacenamiento
    for (const mEnv of mensajesEnviados) {
      programarEliminacionMensaje(sock, jid, mEnv.key, TIEMPO_BORRAR_VIDEO_MS, 'video de TikTok');
    }
  } catch (err) {
    console.error('Error descargando TikTok:', err?.message || err);
    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
  }
}

async function obtenerVersionActiva() {
  try {
    const waWeb = await fetchLatestWaWebVersion();
    if (waWeb?.version) return waWeb.version;
  } catch {
    // Fallback
  }
  try {
    const baileysVer = await fetchLatestBaileysVersion();
    if (baileysVer?.version) return baileysVer.version;
  } catch {
    // Default
  }
  return undefined;
}

async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  const version = await obtenerVersionActiva();

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    browser: Browsers.ubuntu('Chrome'),
    logger,
    syncFullHistory: false
  });

  const argTel = process.argv.find((a) => a.startsWith('--telefono='));
  if (argTel && !sock.authState.creds.registered) {
    const numero = argTel.split('=')[1].replace(/\D/g, '');
    setTimeout(async () => {
      try {
        const codigo = await sock.requestPairingCode(numero);
        console.log(`\n🔑 Código de vinculación para +${numero}: ${codigo}\n`);
      } catch (err) {
        console.error('No se pudo solicitar el código de vinculación:', err.message);
      }
    }, 3000);
  }

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr && !argTel) {
      console.log('\n📱 Escanea este código QR desde WhatsApp > Dispositivos vinculados > Vincular un dispositivo:\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const debeReconectar = statusCode !== DisconnectReason.loggedOut;
      console.log(`⚠️ Conexión cerrada (código: ${statusCode}). Reconectando: ${debeReconectar}`);
      if (debeReconectar) {
        setTimeout(iniciarBot, 2500);
      } else {
        console.log('❌ Sesión cerrada desde el teléfono. Borra la carpeta "auth_info" y vuelve a iniciar.');
      }
    } else if (connection === 'open') {
      console.log('\n✅ ¡ImaBot conectado y listo!');
      console.log('👉 Comandos: "!ga" para Stickers con Audio | Enlaces de TikTok automáticos (borrado link 10s / video 2m).\n');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg?.message || !msg.key?.id) continue;
      if (msg.key.remoteJid === 'status@broadcast') continue;

      if (mensajesProcesados.has(msg.key.id)) continue;
      mensajesProcesados.add(msg.key.id);
      if (mensajesProcesados.size > 500) {
        mensajesProcesados.delete(mensajesProcesados.values().next().value);
      }

      const contenido = desempaquetarMensaje(msg.message);
      const textoCrudo = obtenerTextoMensaje(msg.message).trim();
      const jid = msg.key.remoteJid;

      const esComando = textoCrudo.startsWith('!') || textoCrudo.startsWith('/');

      // --- A) DETECCIÓN AUTOMÁTICA DE LINKS DE TIKTOK (sin comando) ---
      if (!esComando) {
        const tiktokUrl = extraerUrlTikTok(textoCrudo);
        if (tiktokUrl && tiktokActivoEnChat(jid)) {
          // Ignorar mensajes enviados por el propio bot para evitar bucles
          if (textoCrudo.includes('*ImaBot*')) continue;
          manejarEnlaceTikTokAutomatico(sock, jid, msg, tiktokUrl);
        }
        continue;
      }

      if (SOLO_USO_PERSONAL && !msg.key.fromMe) continue;

      const espacioIdx = textoCrudo.indexOf(' ');
      const comando = (espacioIdx === -1 ? textoCrudo : textoCrudo.slice(0, espacioIdx)).toLowerCase().slice(1);
      const argumentos = espacioIdx === -1 ? '' : textoCrudo.slice(espacioIdx + 1).trim();

      // Configuración por chat (!gtt para TikTok | !gst para Stickers: on | off | soloaqui | todos)
      if (comando === 'gtt' || comando === 'gst') {
        if (!msg.key.fromMe) continue; // Solo el dueño del bot puede cambiar ajustes
        const esTikTok = comando === 'gtt';
        const archivoCfg = esTikTok ? ARCHIVO_CONFIG_TT : ARCHIVO_CONFIG_ST;
        const nombreFuncion = esTikTok ? 'Auto-descarga de TikTok' : 'Creación de Stickers';
        const sub = argumentos.toLowerCase();
        const cfg = cargarConfigModulo(archivoCfg);

        if (sub === 'off') {
          if (!cfg.silenciados.includes(jid)) cfg.silenciados.push(jid);
          cfg.permitidos = cfg.permitidos.filter((x) => x !== jid);
          guardarConfigModulo(archivoCfg, cfg);
          await sock.sendMessage(jid, { text: `🔕 ${nombreFuncion} *desactivada* en este chat.` }, { quoted: msg });
        } else if (sub === 'on') {
          cfg.silenciados = cfg.silenciados.filter((x) => x !== jid);
          if (!cfg.permitidos.includes(jid)) cfg.permitidos.push(jid);
          guardarConfigModulo(archivoCfg, cfg);
          await sock.sendMessage(jid, { text: `🔔 ${nombreFuncion} *activada* en este chat.` }, { quoted: msg });
        } else if (sub === 'soloaqui') {
          cfg.modoSoloPermitidos = true;
          cfg.silenciados = cfg.silenciados.filter((x) => x !== jid);
          if (!cfg.permitidos.includes(jid)) cfg.permitidos.push(jid);
          guardarConfigModulo(archivoCfg, cfg);
          await sock.sendMessage(jid, { text: `🎯 ${nombreFuncion} configurada *únicamente* para este chat (y los que habilites con \`!${comando} on\`).` }, { quoted: msg });
        } else if (sub === 'todos') {
          cfg.modoSoloPermitidos = false;
          cfg.silenciados = [];
          guardarConfigModulo(archivoCfg, cfg);
          await sock.sendMessage(jid, { text: `🌐 ${nombreFuncion} habilitada en todos los chats.` }, { quoted: msg });
        } else {
          await sock.sendMessage(jid, { text: `⚙️ Usa: \`!${comando} off\`, \`!${comando} on\`, \`!${comando} soloaqui\` o \`!${comando} todos\`.` }, { quoted: msg });
        }
        continue;
      }

      if (comando === 'gayuda' || comando === 'gmenu') {
        if (!stickersActivoEnChat(jid) && !msg.key.fromMe) continue;
        await sock.sendMessage(jid, { text: TEXTO_MENU }, { quoted: msg });
        continue;
      }

      const contextInfo = contenido?.extendedTextMessage?.contextInfo ||
        contenido?.imageMessage?.contextInfo ||
        contenido?.videoMessage?.contextInfo;
      const citado = desempaquetarMensaje(contextInfo?.quotedMessage);

      // Comando explícito !tt <link>
      if (comando === 'tt' || comando === 'tiktok') {
        if (!tiktokActivoEnChat(jid) && !msg.key.fromMe) continue;
        const urlManual = extraerUrlTikTok(argumentos) || extraerUrlTikTok(obtenerTextoMensaje(citado));
        if (urlManual) {
          manejarEnlaceTikTokAutomatico(sock, jid, msg, urlManual);
        }
        continue;
      }

      const construirRefCitado = () => ({
        key: {
          remoteJid: jid,
          id: contextInfo.stanzaId,
          participant: contextInfo.participant
        },
        message: citado
      });

      const dlOpts = { logger, reuploadRequest: sock.updateMediaMessage };

      // Comando !gset (solo el dueño del bot): guarda el audio predeterminado respondiendo a un audio/video o link TikTok
      if (comando === 'gset') {
        if (!msg.key.fromMe) continue;
        try {
          const urlTT = extraerUrlTikTok(argumentos) || extraerUrlTikTok(obtenerTextoMensaje(citado));
          const tieneAudioDirecto = Boolean(
            contenido?.videoMessage ||
            contenido?.audioMessage ||
            contenido?.documentMessage?.mimetype?.startsWith('audio/')
          );
          const tieneAudioCitado = Boolean(
            citado?.audioMessage ||
            citado?.videoMessage ||
            citado?.documentMessage?.mimetype?.startsWith('audio/')
          );

          if (!urlTT && !tieneAudioDirecto && !tieneAudioCitado) {
            await sock.sendMessage(
              jid,
              { text: '⚠️ Responde con `!gset` a una *nota de voz*, *audio MP3* o *video* (o usa `!gset <link de TikTok>`) para fijarlo como audio predeterminado.' },
              { quoted: msg }
            );
            continue;
          }

          await sock.sendMessage(jid, { react: { text: '💾', key: msg.key } });
          let rawBuf;
          if (urlTT && !tieneAudioDirecto && !tieneAudioCitado) {
            const tt = await descargarTikTokSinMarca(urlTT);
            if (tt.tipo !== 'video') {
              await sock.sendMessage(jid, { text: '⚠️ Ese enlace de TikTok no contiene video con sonido.' }, { quoted: msg });
              continue;
            }
            rawBuf = tt.videoBuffer;
          } else {
            const target = tieneAudioDirecto ? { key: msg.key, message: contenido } : construirRefCitado();
            rawBuf = await downloadMediaMessage(target, 'buffer', {}, dlOpts);
          }

          await guardarAudioPredeterminado(rawBuf);
          await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
          await sock.sendMessage(
            jid,
            { text: '🔊 *Audio predeterminado guardado.* Ahora usa `!gp` o `!gpf` en cualquier foto o video.' },
            { quoted: msg }
          );
        } catch (err) {
          console.error('Error en !gset:', err);
          await sock.sendMessage(jid, { text: '❌ No se pudo guardar ese audio como predeterminado.' }, { quoted: msg });
        }
        continue;
      }

      if (!['ga', 'gaf', 'gp', 'gpf', 'gs', 'gaudio'].includes(comando)) continue;

      // Verificar si la creación de stickers está activa en este chat
      if (!stickersActivoEnChat(jid)) continue;

      // 1. Comando !gaudio (extraer nota de voz suelta)
      if (comando === 'gaudio') {
        const refVideo = contenido?.videoMessage
          ? { key: msg.key, message: contenido }
          : citado?.videoMessage
            ? construirRefCitado()
            : null;

        if (!refVideo) {
          await sock.sendMessage(jid, { text: '⚠️ Envía o responde a un *video* con `!gaudio`.' }, { quoted: msg });
          continue;
        }
        try {
          await sock.sendMessage(jid, { react: { text: '🎵', key: msg.key } });
          const buffer = await downloadMediaMessage(refVideo, 'buffer', {}, dlOpts);
          const audioBuffer = await extraerSoloAudio(buffer);
          await sock.sendMessage(
            jid,
            { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: true },
            { quoted: msg }
          );
          await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
        } catch (err) {
          console.error('Error en !gaudio:', err);
          await sock.sendMessage(jid, { text: '❌ No se pudo extraer el audio del video.' }, { quoted: msg });
        }
        continue;
      }

      const { packName, author } = parsearMetadatos(argumentos);
      const fullCrop = ['gaf', 'gpf'].includes(comando) || argumentos.toLowerCase() === 'full';

      // Comando !gp / !gpf -> Convierte cualquier FOTO o VIDEO en Sticker con el AUDIO PREDETERMINADO
      if (comando === 'gp' || comando === 'gpf') {
        const preset = await cargarAudioPredeterminado();
        if (!preset) {
          await sock.sendMessage(
            jid,
            { text: '⚠️ Aún no hay un audio predeterminado configurado.\nResponde primero a cualquier audio o video con **`!gset`** (o copia un MP3 en la carpeta `audios/`).' },
            { quoted: msg }
          );
          continue;
        }

        const esImgDirecta = Boolean(contenido?.imageMessage);
        const esVidDirecto = Boolean(contenido?.videoMessage);
        const esImgCitada = Boolean(!esImgDirecta && !esVidDirecto && citado?.imageMessage);
        const esVidCitado = Boolean(!esImgDirecta && !esVidDirecto && citado?.videoMessage);
        const urlTT = extraerUrlTikTok(argumentos) || extraerUrlTikTok(obtenerTextoMensaje(citado));

        if (!esImgDirecta && !esVidDirecto && !esImgCitada && !esVidCitado && !urlTT) {
          await sock.sendMessage(
            jid,
            { text: '⚠️ Envía o responde a una *foto* o *video* con `!gp` (o `!gpf` para cuadrado completo).' },
            { quoted: msg }
          );
          continue;
        }

        try {
          await sock.sendMessage(jid, { react: { text: '🔊', key: msg.key } });
          let visualBuf;
          let esImagen = esImgDirecta || esImgCitada;
          let desdeLinkTT = false;

          if (!esImgDirecta && !esVidDirecto && !esImgCitada && !esVidCitado && urlTT) {
            const tt = await descargarTikTokSinMarca(urlTT);
            if (tt.tipo === 'video') {
              visualBuf = tt.videoBuffer;
              esImagen = false;
            } else {
              visualBuf = tt.imagenesBuffers[0];
              esImagen = true;
            }
            desdeLinkTT = true;
          } else {
            const target = (esImgDirecta || esVidDirecto) ? { key: msg.key, message: contenido } : construirRefCitado();
            visualBuf = await downloadMediaMessage(target, 'buffer', {}, dlOpts);
          }

          const { stickerBuffer } = await procesarMultimedia(visualBuf, {
            esImagen,
            forzarAnimadoParaAudio: esImagen,
            extraerAudio: false,
            fullCrop,
            packName,
            author
          });

          await enviarStickerConAudioNativo(sock, jid, stickerBuffer, preset.audioBuffer, {
            ...(desdeLinkTT ? {} : { quoted: msg }),
            waveform: preset.waveform
          });
          await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });

          if (desdeLinkTT) {
            programarEliminacionMensaje(sock, jid, msg.key, 20 * 1000, 'comando !gp con link de TikTok');
          }
        } catch (err) {
          console.error('Error en !gp:', err);
          await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } });
          await sock.sendMessage(jid, { text: '❌ Error al generar el sticker con el audio predeterminado.' }, { quoted: msg });
        }
        continue;
      }

      // 2. Comando !gs (Sticker tradicional SIN audio)
      if (comando === 'gs') {
        const esImgDirecta = Boolean(contenido?.imageMessage);
        const esVidDirecto = Boolean(contenido?.videoMessage);
        const esImgCitada = Boolean(!esImgDirecta && !esVidDirecto && citado?.imageMessage);
        const esVidCitado = Boolean(!esImgDirecta && !esVidDirecto && citado?.videoMessage);

        if (!esImgDirecta && !esVidDirecto && !esImgCitada && !esVidCitado) {
          await sock.sendMessage(jid, { text: '⚠️ Envía o responde a un *video* o *imagen* con `!gs`.' }, { quoted: msg });
          continue;
        }

        try {
          await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } });
          const target = (esImgDirecta || esVidDirecto) ? { key: msg.key, message: contenido } : construirRefCitado();
          const buffer = await downloadMediaMessage(target, 'buffer', {}, dlOpts);
          const { stickerBuffer } = await procesarMultimedia(buffer, {
            esImagen: esImgDirecta || esImgCitada,
            extraerAudio: false,
            fullCrop,
            packName,
            author
          });
          await sock.sendMessage(jid, { sticker: stickerBuffer }, { quoted: msg });
          await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
        } catch (err) {
          console.error('Error en !gs:', err);
          await sock.sendMessage(jid, { text: '❌ Error al crear el sticker.' }, { quoted: msg });
        }
        continue;
      }

      // 3. Comandos !ga / !gaf -> STICKER CON AUDIO INCLUIDO NATIVO (una sola burbuja)
      try {
        // Caso A: Foto o Video adjunto respondiendo a un Audio/Nota de voz (o Foto respondiendo a un Video para robarle el audio)
        const esAudioCitado = Boolean(
          citado?.audioMessage ||
          citado?.documentMessage?.mimetype?.startsWith('audio/')
        );
        const esVisualAdjuntoConAudioCitado = Boolean(
          (contenido?.imageMessage || contenido?.videoMessage) && esAudioCitado
        );
        const esImagenAdjuntaConVideoCitado = Boolean(
          contenido?.imageMessage && citado?.videoMessage
        );

        if (esVisualAdjuntoConAudioCitado || esImagenAdjuntaConVideoCitado) {
          await sock.sendMessage(jid, { react: { text: '🔊', key: msg.key } });
          const esImagen = Boolean(contenido?.imageMessage);

          const [visualBuf, audRawBuf] = await Promise.all([
            downloadMediaMessage({ key: msg.key, message: contenido }, 'buffer', {}, dlOpts),
            downloadMediaMessage(construirRefCitado(), 'buffer', {}, dlOpts)
          ]);

          const [{ stickerBuffer }, { audioBuffer, waveform }] = await Promise.all([
            procesarMultimedia(visualBuf, {
              esImagen,
              forzarAnimadoParaAudio: esImagen,
              extraerAudio: false, // Ignorar el audio original del video adjunto y usar el audio seleccionado
              fullCrop,
              packName,
              author
            }),
            convertirAudioParaSticker(audRawBuf)
          ]);

          await enviarStickerConAudioNativo(sock, jid, stickerBuffer, audioBuffer, { quoted: msg, waveform });
          await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
          continue;
        }

        // Caso B: `!ga <link de TikTok>` o `!gaf <link de TikTok>` -> Descarga el TikTok y lo convierte directo en Sticker con Audio
        const urlTikTokEnGa = extraerUrlTikTok(argumentos) || extraerUrlTikTok(obtenerTextoMensaje(citado));
        if (urlTikTokEnGa && !contenido?.videoMessage && !citado?.videoMessage) {
          await sock.sendMessage(jid, { react: { text: '🔊', key: msg.key } });
          const tt = await descargarTikTokSinMarca(urlTikTokEnGa);
          if (tt.tipo !== 'video') {
            await sock.sendMessage(jid, { text: '⚠️ Ese enlace de TikTok es de fotos, no un video.' }, { quoted: msg });
            continue;
          }
          const { stickerBuffer, audioBuffer, waveform, tieneAudio } = await procesarMultimedia(tt.videoBuffer, {
            esImagen: false,
            extraerAudio: true,
            fullCrop,
            packName,
            author
          });
          if (tieneAudio && audioBuffer) {
            await enviarStickerConAudioNativo(sock, jid, stickerBuffer, audioBuffer, { waveform });
          } else {
            await sock.sendMessage(jid, { sticker: stickerBuffer });
          }
          await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });

          // Autoeliminar el mensaje del comando + link 20 segundos después de enviar el sticker con audio
          programarEliminacionMensaje(sock, jid, msg.key, 20 * 1000, 'comando con link de TikTok');
          continue;
        }

        // Caso C: Video directo con !ga o respondiendo !ga a un video
        const refVideo = contenido?.videoMessage
          ? { key: msg.key, message: contenido }
          : citado?.videoMessage
            ? construirRefCitado()
            : null;

        if (!refVideo) {
          await sock.sendMessage(
            jid,
            {
              text: [
                '⚠️ Para crear un *Sticker con Audio incluido*:',
                '1️⃣ Envía un *video con sonido* con `!ga` (o responde `!ga` a un video).',
                '2️⃣ Envía `!ga <link de TikTok>` para convertir el TikTok directo en sticker con audio.',
                '3️⃣ O envía una *imagen* con `!ga` respondiendo a una nota de voz / audio.'
              ].join('\n')
            },
            { quoted: msg }
          );
          continue;
        }

        await sock.sendMessage(jid, { react: { text: '🔊', key: msg.key } });
        const videoBuf = await downloadMediaMessage(refVideo, 'buffer', {}, dlOpts);

        const { stickerBuffer, audioBuffer, waveform, tieneAudio } = await procesarMultimedia(videoBuf, {
          esImagen: false,
          extraerAudio: true,
          fullCrop,
          packName,
          author
        });

        if (!tieneAudio || !audioBuffer) {
          await sock.sendMessage(jid, { sticker: stickerBuffer }, { quoted: msg });
          await sock.sendMessage(
            jid,
            { text: '🔇 _Ese video es un GIF o no tiene pista de sonido; envié el sticker normal. Prueba con un video que tenga audio._' },
            { quoted: msg }
          );
          await sock.sendMessage(jid, { react: { text: '⚠️', key: msg.key } });
          continue;
        }

        // Enviar como UN SOLO Sticker con Audio nativo (audioStickerMessage)
        await enviarStickerConAudioNativo(sock, jid, stickerBuffer, audioBuffer, {
          quoted: msg,
          waveform
        });

        await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
      } catch (err) {
        console.error('Error creando Sound Sticker nativo:', err);
        await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } });
        await sock.sendMessage(
          jid,
          { text: '❌ Ocurrió un error al empaquetar el sticker con audio. Prueba con un video más corto.' },
          { quoted: msg }
        );
      }
    }
  });
}

iniciarBot();
