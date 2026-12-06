@echo off
title Teldra
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\iniciar-windows.ps1"
if errorlevel 1 pause
