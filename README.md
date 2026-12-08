[README.md](https://github.com/user-attachments/files/36039731/README.md)
# ImaBot: Stickers con Audio Incluido & Descargador de TikTok

Bot de WhatsApp construido con **Baileys** + **FFmpeg** que:
1. Empaqueta cualquier video (o imagen + audio) en **un solo Sticker con Audio nativo de WhatsApp (`audioStickerMessage`)** con marca **`ImaBot`**.
2. Detecta automáticamente cualquier **link de TikTok** enviado al chat, envía el **video limpio sin marca de agua**, **elimina el mensaje del link a los 10 segundos** y **autoelimina el video enviado a los 2 minutos** para no llenar el almacenamiento del grupo.

> **Importante para grupos:** Para que WhatsApp permita a `ImaBot` borrar los mensajes con enlaces de **otros usuarios** a los 10 segundos, la cuenta donde vinculaste `ImaBot` debe ser **Administradora del grupo**. (Sus propios videos sí puede borrarlos siempre a los 2 minutos aunque no sea admin).

## Cómo iniciarlo

1. Cierra cualquier ventana anterior del bot y abre **`iniciar_bot.bat`**.
2. Si es la primera vez, escanea el código QR desde **WhatsApp → Dispositivos vinculados**.

## Comandos y Funciones

| Acción / Comando | Uso | Resultado |
| :--- | :--- | :--- |
| **Pegar link de TikTok** | Enviar cualquier enlace de TikTok al chat | Envía el video **sin marca de agua**, borra el link en **10 s** y borra el video en **2 min** |
| `!ga` | En un **video**, respondiendo a un video, o `!ga <link de TikTok>` | Envía **un único Sticker con Audio incluido** (hasta 10 s completos) |
| `!gaf` | Igual que `!ga` | Sticker con Audio recortado a cuadrado completo (512×512) |
| `!ga` *(foto/video + audio)* | Enviar una **foto o video** respondiendo a un **audio/nota de voz** | Usa tu foto o video con el **audio seleccionado** |
| `!gp` / `!gpf` | En cualquier **foto o video** (o `!gp <link de TikTok>`) | Convierte la foto o video en Sticker con tu **audio predeterminado** |
| `!gset` | *(Solo tú)* Respondiendo a un **audio, nota de voz o video** | Guarda ese sonido como el nuevo **audio predeterminado** |
| `!gs` | En un video o imagen | Genera un Sticker tradicional sin sonido |
| `!gaudio` | Respondiendo a un video | Extrae solo la nota de voz aparte |
| `!gst soloaqui` | Escribirlo tú en tu grupo | Hace que la creación de stickers (`!ga`, `!gaf`, `!gs`, `!gaudio`) funcione **solo en ese grupo** |
| `!gst off` / `!gst on` | Escribirlo tú en un chat | Desactiva o activa la creación de stickers en ese chat específico |
| `!gst todos` | Escribirlo tú | Vuelve a permitir la creación de stickers en todos los chats |
| `!gtt soloaqui` | Escribirlo tú en tu grupo | Hace que la auto-descarga de TikTok funcione **solo en ese grupo** (ignora tus demás chats/grupos) |
| `!gtt off` / `!gtt on` | Escribirlo tú en un chat | Desactiva o activa el detector de TikTok en ese chat específico |
| `!gtt todos` | Escribirlo tú | Vuelve a permitir el detector de TikTok en todos los chats |
| `!gayuda` | En cualquier chat | Muestra el menú de ayuda |
