@echo off
title Criar atalho Teldra
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\criar-atalho-windows.ps1"
if errorlevel 1 pause
