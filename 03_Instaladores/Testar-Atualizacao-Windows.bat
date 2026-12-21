@echo off
title Testar a atualizacao do Teldra
setlocal
rem Teste de ponta a ponta das atualizacoes: abre o Teldra INSTALADO (pelo Teldra-Setup) a fingir
rem que e a versao 3.0.0 (TELDRA_VERSAO_TESTE). Ao fim de ~8 s o painel oferece a ultima release do
rem GitHub; "Atualizar agora" descarrega o -light.exe, confere-o e instala-o. No fim o Teldra volta a
rem abrir sozinho, ja sem a variavel, e o Sobre deve mostrar a versao da release.
rem Na pasta do projeto (sem instalado.txt) nao instala: so abre a pagina da release.

set "INST="
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "$id='{6E0B6C1E-3D2F-4C49-9B0A-7E1D5A8C2F41}_is1'; foreach ($r in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall') { $p = Get-ItemProperty -LiteralPath (Join-Path $r $id) -ErrorAction SilentlyContinue; if ($p.InstallLocation) { $p.InstallLocation.TrimEnd('\'); break } }"`) do set "INST=%%I"
if not defined INST set "INST=%ProgramFiles%\Teldra"

if not exist "%INST%\instalado.txt" (
  echo.
  echo [ERRO] Nao encontrei o Teldra instalado ^(procurei em "%INST%"^).
  echo Instale primeiro o Teldra-Setup da release do GitHub e volte a correr este ficheiro.
  echo.
  pause
  exit /b 1
)

echo Teldra instalado em: %INST%
echo.
echo 1/3 A parar o Teldra da pasta do projeto (se estiver aberto)...
if exist "%~dp0..\01_Atual\scripts\parar-windows.ps1" powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\01_Atual\scripts\parar-windows.ps1"
echo 2/3 A parar o Teldra instalado (se estiver aberto)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%INST%\scripts\parar-windows.ps1"
timeout /t 2 /nobreak >nul

echo 3/3 A abrir o Teldra instalado como se fosse a versao 3.0.0...
set "TELDRA_VERSAO_TESTE=3.0.0"
call "%INST%\Iniciar-Teldra-Windows.bat"

echo.
echo Pronto. Daqui a uns segundos o painel pergunta se quer atualizar: escolha "Atualizar agora".
echo O Windows pede autorizacao, o instalador corre sozinho e o Teldra volta a abrir no fim.
echo Confirme a versao em Definicoes ^> Sobre.
echo.
pause
