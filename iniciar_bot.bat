@echo off
chcp 65001 >nul
title WhatsApp Bot - Stickers con Audio Nativo
cd /d "%~dp0"

if exist "%~dp0.runtime\node\node.exe" (
    set "PATH=%~dp0.runtime\node;%PATH%"
)

echo ==================================================
echo   Iniciando Bot de Stickers con Audio Incluido
echo ==================================================
echo.

node scripts/patch-baileys.js
node src/index.js
pause
