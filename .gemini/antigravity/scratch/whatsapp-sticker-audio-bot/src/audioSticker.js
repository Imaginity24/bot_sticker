import crypto from 'crypto';
import {
  prepareWAMessageMedia,
  generateMessageIDV2,
  proto
} from '@whiskeysockets/baileys';

// En WAWebProtobufsE2E.proto oficial de WhatsApp:
// - Message.audioStickerMessage = campo 134 (FutureProofMessage) -> wire tag (134 << 3) | 2 = 1074
// - StickerMessage.audioMessage = campo 26 (AudioMessage)        -> wire tag (26 << 3)  | 2 = 210
const TAG_STICKER_AUDIO = (26 << 3) | 2;   // 210
const TAG_AUDIO_STICKER = (134 << 3) | 2;  // 1074
const AUDIO_MIME = 'audio/ogg; codecs=opus';

const SYM_STICKER_PATCH = Symbol.for('stickerbot.proto.sticker.patched');
const SYM_MESSAGE_PATCH = Symbol.for('stickerbot.proto.message.patched');

/**
 * Parchea en memoria proto.Message y proto.Message.StickerMessage de Baileys
 * para codificar y decodificar stickers con audio nativos (audioStickerMessage).
 */
export function instalarParcheAudioSticker() {
  const Message = proto?.Message;
  const StickerMessage = Message?.StickerMessage;
  const AudioMessage = Message?.AudioMessage;
  const FutureProofMessage = Message?.FutureProofMessage;

  if (!Message || !StickerMessage || !AudioMessage || !FutureProofMessage) {
    throw new Error('La versión instalada de Baileys no expone proto.Message completo.');
  }

  if (!StickerMessage.encode[SYM_STICKER_PATCH]) {
    const origEncode = StickerMessage.encode;
    const patchedEncode = function (message, writer) {
      const w = origEncode.call(this, message, writer);
      if (message?.audioMessage != null) {
        AudioMessage.encode(message.audioMessage, w.uint32(TAG_STICKER_AUDIO).fork()).ldelim();
      }
      return w;
    };
    patchedEncode[SYM_STICKER_PATCH] = true;
    StickerMessage.encode = patchedEncode;
  }

  if (!Message.encode[SYM_MESSAGE_PATCH]) {
    const origMsgEncode = Message.encode;
    const patchedMsgEncode = function (message, writer) {
      const w = origMsgEncode.call(this, message, writer);
      if (message?.audioStickerMessage != null) {
        FutureProofMessage.encode(message.audioStickerMessage, w.uint32(TAG_AUDIO_STICKER).fork()).ldelim();
      }
      return w;
    };
    patchedMsgEncode[SYM_MESSAGE_PATCH] = true;
    Message.encode = patchedMsgEncode;
  }
}

/**
 * Calcula la duración real (en segundos) de un buffer Ogg Opus leyendo la posición
 * del último gránulo válido a 48 kHz. Evita enviar seconds=0 (que rompe el audio en algunos móviles).
 */
export function calcularDuracionOggOpus(oggBuffer) {
  if (!Buffer.isBuffer(oggBuffer) || oggBuffer.length < 27) return 1;

  let ultimoGranulo = 0n;
  let encontrado = false;
  let i = 0;

  while (i + 27 <= oggBuffer.length) {
    if (
      oggBuffer[i] !== 0x4f ||     // 'O'
      oggBuffer[i + 1] !== 0x67 || // 'g'
      oggBuffer[i + 2] !== 0x67 || // 'g'
      oggBuffer[i + 3] !== 0x53    // 'S'
    ) {
      i++;
      continue;
    }

    const granulo = oggBuffer.readBigUInt64LE(i + 6);
    const numSegmentos = oggBuffer[i + 26];
    if (i + 27 + numSegmentos > oggBuffer.length) break;

    let tamPayload = 0;
    for (let s = 0; s < numSegmentos; s++) {
      tamPayload += oggBuffer[i + 27 + s];
    }

    const finPagina = i + 27 + numSegmentos + tamPayload;
    if (finPagina > oggBuffer.length) break;

    if (granulo > 0n && granulo !== 0xffffffffffffffffn) {
      ultimoGranulo = granulo;
      encontrado = true;
    }
    i = finPagina;
  }

  if (!encontrado) return 1;
  const segundos = Number(ultimoGranulo) / 48000;
  return Math.max(1, Math.min(15, Math.round(segundos)));
}

/**
 * Verifica a nivel binario que el payload Protobuf codificado contenga:
 * Message.audioStickerMessage (134) -> FutureProofMessage.message (1) -> StickerMessage (26) -> AudioMessage (26).
 */
export function verificarPayloadAudioSticker(payload) {
  instalarParcheAudioSticker();
  const encoded = Buffer.from(proto.Message.encode(payload).finish());

  const leerVarint = (buf, st) => {
    let val = 0n;
    let shift = 0n;
    while (st.offset < buf.length) {
      const b = buf[st.offset++];
      val |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return Number(val);
      shift += 7n;
    }
    throw new Error('Varint incompleto en validación Protobuf.');
  };

  const buscarCampoBytes = (buf, campoBuscado) => {
    const st = { offset: 0 };
    while (st.offset < buf.length) {
      const tag = leerVarint(buf, st);
      const field = tag >>> 3;
      const wire = tag & 7;
      if (wire === 2) {
        const len = leerVarint(buf, st);
        const end = st.offset + len;
        const slice = buf.subarray(st.offset, end);
        if (field === campoBuscado) return slice;
        st.offset = end;
      } else if (wire === 0) {
        leerVarint(buf, st);
      } else if (wire === 1) {
        st.offset += 8;
      } else if (wire === 5) {
        st.offset += 4;
      } else {
        break;
      }
    }
    return null;
  };

  const f134 = buscarCampoBytes(encoded, 134);
  const f1 = f134 && buscarCampoBytes(f134, 1);
  const f26Sticker = f1 && buscarCampoBytes(f1, 26);
  const f26Audio = f26Sticker && buscarCampoBytes(f26Sticker, 26);

  if (!f26Audio) {
    throw new Error('El sobre audioStickerMessage no conservó el AudioMessage incrustado.');
  }

  const audioDecodificado = proto.Message.AudioMessage.decode(f26Audio);
  return {
    ok: true,
    totalBytes: encoded.length,
    seconds: audioDecodificado.seconds,
    mimetype: audioDecodificado.mimetype
  };
}

/**
 * Sube el WebP y el Ogg Opus a los servidores multimedia de WhatsApp y los envía
 * juntos en UN SOLO mensaje nativo `audioStickerMessage`.
 */
export async function enviarStickerConAudioNativo(sock, jid, stickerBuffer, audioBuffer, opciones = {}) {
  instalarParcheAudioSticker();

  const { quoted, waveform } = opciones;
  const uploadOpts = { upload: sock.waUploadToServer };

  // Subir sticker y audio en paralelo al CDN cifrado de WhatsApp
  const [stSubido, auSubido] = await Promise.all([
    prepareWAMessageMedia({ sticker: stickerBuffer }, uploadOpts),
    prepareWAMessageMedia({ audio: audioBuffer, mimetype: AUDIO_MIME, ptt: false }, uploadOpts)
  ]);

  const seconds = calcularDuracionOggOpus(audioBuffer);
  const rawAudio = auSubido.audioMessage;

  const audioMessage = proto.Message.AudioMessage.create({
    url: rawAudio.url,
    directPath: rawAudio.directPath,
    mediaKey: rawAudio.mediaKey,
    fileEncSha256: rawAudio.fileEncSha256,
    fileSha256: rawAudio.fileSha256,
    fileLength: rawAudio.fileLength,
    mediaKeyTimestamp: rawAudio.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
    mimetype: AUDIO_MIME,
    ptt: false,
    seconds,
    ...(waveform ? { waveform } : {})
  });

  // Construir contextInfo si estamos respondiendo a un mensaje del usuario
  let contextInfo;
  if (quoted?.key) {
    contextInfo = {
      stanzaId: quoted.key.id,
      participant: quoted.key.participant || (quoted.key.fromMe ? sock.user?.id : quoted.key.remoteJid),
      quotedMessage: quoted.message
    };
  }

  const esAnimado =
    stickerBuffer.includes(Buffer.from('ANIM')) ||
    stickerBuffer.includes(Buffer.from('ANMF'));

  const stickerMessage = {
    ...stSubido.stickerMessage,
    mimetype: 'image/webp',
    width: 512,
    height: 512,
    isAnimated: esAnimado,
    audioMessage,
    ...(contextInfo ? { contextInfo } : {})
  };

  const payload = {
    audioStickerMessage: {
      message: {
        stickerMessage
      }
    },
    messageContextInfo: {
      messageSecret: crypto.randomBytes(32)
    }
  };

  // Validar estructura binaria antes de enviar
  verificarPayloadAudioSticker(payload);

  const messageId = generateMessageIDV2(sock.user?.id);
  await sock.relayMessage(jid, payload, { messageId });
  return messageId;
}
