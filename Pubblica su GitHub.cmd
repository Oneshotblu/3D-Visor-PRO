@echo off
rem Pubblica su GitHub la versione presente nella cartella "release" (installer + portatile).
rem Chiede il token GitHub, che non viene salvato.
cd /d "%~dp0"
node scripts\publish-github.mjs
echo.
pause
