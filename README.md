# ImaBot: Stickers con Audio Incluido & Descargador de TikTok

Bot de WhatsApp construido con **Baileys** + **FFmpeg** que:
1. Empaqueta cualquier video (o foto/video + audio) en **un solo Sticker con Audio nativo de WhatsApp (`audioStickerMessage`)** con créditos **`ImaBot`**.
2. Detecta automáticamente cualquier **link de TikTok** enviado al chat, envía el **video limpio sin marca de agua**, **elimina el mensaje del link a los 10 segundos** y **autoelimina el video enviado a los 2 minutos** para no llenar el almacenamiento del grupo.

---

## Requisitos

### 1. Requisitos de Software y Sistema
- **Sistema Operativo:** Windows 10/11 (x64), Linux o macOS.
- **Node.js:** Versión **20.x LTS** o **22.x LTS+** (incluye `npm`).
  - *Nota:* En tu instalación actual ya viene incluido un entorno portable en `.runtime/node`, pero si clonas o copias el proyecto a otra PC o VPS necesitarás instalar [Node.js LTS](https://nodejs.org/).
- **FFmpeg (con `libwebp`, `libopus` y `libx264`):**
  - Se instala automáticamente dentro de `node_modules` mediante el paquete `ffmpeg-static`.
  - *(Solo en servidores Linux ARM o entornos donde `ffmpeg-static` no tenga binario precompilado, instala FFmpeg en el sistema con `sudo apt install ffmpeg`).*
- **Recursos mínimos:** ~512 MB de RAM libres, ~300 MB de espacio libre en disco para archivos temporales y conexión estable a Internet (acceso a `web.whatsapp.com` y `tikwm.com`).

### 2. Requisitos en WhatsApp
- **Cuenta de WhatsApp activa** para vincular desde **WhatsApp → Dispositivos vinculados** (se recomienda un número secundario si tendrá uso intensivo en muchos grupos).
- **App de WhatsApp actualizada** en Android o iOS para visualizar y tocar el ícono de sonido integrado en los *Sound Stickers*.
- **Permiso de Administrador en grupos:** Para que WhatsApp permita a `ImaBot` borrar los enlaces de TikTok enviados por **otros usuarios** (a los 10 s o 20 s), la cuenta vinculada debe ser **Administradora del grupo**. *(Sus propios videos enviados sí se autoeliminan a los 2 minutos aunque no sea admin).*

---

## Instalación y Ejecución

### En esta PC (ya configurado)
1. Haz doble clic en **`iniciar_bot.bat`**.
2. Si es la primera vez, escanea el código QR desde **WhatsApp → Dispositivos vinculados → Vincular un dispositivo**.

### En otra PC o Servidor (instalación desde cero)
```bash
# 1. Instalar dependencias (aplica automáticamente el parche de audioStickerMessage)
npm install

# 2. Iniciar el bot
npm start
```

*Alternativa para vincular con código numérico de 8 dígitos en vez de cámara QR:*
```bash
node src/index.js --telefono=521XXXXXXXXXX
```
*(Reemplaza con tu código de país + número sin el signo `+`).*

---

## Comandos y Funciones

| Acción / Comando | Uso | Resultado |
| :--- | :--- | :--- |
| **Pegar link de TikTok** | Enviar cualquier enlace de TikTok al chat | Envía el video **sin marca de agua**, borra el link en **10 s** y borra el video en **2 min** |
| `!ga` | En un **video**, respondiendo a un video, o `!ga <link de TikTok>` | Envía **un único Sticker con Audio incluido** (hasta 10 s completos; borra el comando con link en 20 s) |
| `!gaf` | Igual que `!ga` | Sticker con Audio recortado a cuadrado completo (512×512) |
| `!ga` *(foto/video + audio)* | Enviar una **foto o video** respondiendo a un **audio/nota de voz** | Usa tu foto o video con el **audio seleccionado** |
| `!gp` / `!gpf` | En cualquier **foto o video** (o `!gp <link de TikTok>`) | Convierte la foto o video en Sticker con tu **audio predeterminado** |
| `!gset` | *(Solo tú)* Respondiendo a un **audio, nota de voz o video** | Guarda ese sonido como el nuevo **audio predeterminado** (también puedes copiar un MP3 en `audios/`) |
| `!gs` | En un video o imagen | Genera un Sticker tradicional sin sonido |
| `!gaudio` | Respondiendo a un video | Extrae solo la nota de voz aparte |
| `!gst soloaqui` | *(Solo tú)* Escribirlo en tu grupo | Hace que la creación de stickers (`!ga`, `!gaf`, `!gp`, `!gs`, `!gaudio`) funcione **solo en ese grupo** |
| `!gst off` / `!gst on` | *(Solo tú)* Escribirlo en un chat | Desactiva o activa la creación de stickers en ese chat específico |
| `!gst todos` | *(Solo tú)* | Vuelve a permitir la creación de stickers en todos los chats |
| `!gtt soloaqui` | *(Solo tú)* Escribirlo en tu grupo | Hace que la auto-descarga de TikTok funcione **solo en ese grupo** |
| `!gtt off` / `!gtt on` | *(Solo tú)* Escribirlo en un chat | Desactiva o activa el detector de TikTok en ese chat específico |
| `!gtt todos` | *(Solo tú)* | Vuelve a permitir el detector de TikTok en todos los chats |
| `!gayuda` | En cualquier chat | Muestra el menú de ayuda |
