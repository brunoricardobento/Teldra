@echo off
title Parar Teldra
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\parar-windows.ps1"
if errorlevel 1 pause
