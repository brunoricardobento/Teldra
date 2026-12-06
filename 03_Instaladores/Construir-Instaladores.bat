@echo off
title Construir instaladores do Teldra
where node >nul 2>nul || (echo [ERRO] Falta o Node.js para construir. Instale-o de https://nodejs.org & pause & exit /b 1)
node "%~dp0construir.js" %*
if errorlevel 1 pause
