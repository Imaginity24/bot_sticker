import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parchearArchivo(relPath, buscar, reemplazo) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) return false;
  const actual = fs.readFileSync(fullPath, 'utf8');
  if (actual.includes('audioStickerMessage')) return true;
  if (!actual.includes(buscar)) return false;
  fs.writeFileSync(fullPath, actual.replace(buscar, reemplazo), 'utf8');
  return true;
}

// 1. Asegurar que relayMessage etiquete audioStickerMessage con mediatype="sticker" y type="media"
parchearArchivo(
  'node_modules/@whiskeysockets/baileys/lib/Socket/messages-send.js',
  `        else if (message.stickerMessage) {\n            return 'sticker';\n        }`,
  `        else if (message.stickerMessage || message.audioStickerMessage?.message?.stickerMessage) {\n            return 'sticker';\n        }`
);

// 2. Asegurar que normalizeMessageContent desenvuelva audioStickerMessage entrantes o salientes
parchearArchivo(
  'node_modules/@whiskeysockets/baileys/lib/Utils/messages.js',
  `            message?.groupStatusMessage ||\n            message?.groupStatusMessageV2);`,
  `            message?.groupStatusMessage ||\n            message?.groupStatusMessageV2 ||\n            message?.audioStickerMessage ||\n            message?.lottieStickerMessage);`
);
