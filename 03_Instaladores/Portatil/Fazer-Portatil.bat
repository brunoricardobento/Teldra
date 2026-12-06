@echo off
title Fazer o Teldra portatil
where node >nul 2>nul || (echo [ERRO] Falta o Node.js. Instale-o de https://nodejs.org & pause & exit /b 1)
node "%~dp0fazer-portatil.js" %*
if errorlevel 1 pause
