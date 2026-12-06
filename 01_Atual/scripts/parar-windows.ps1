$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
if ($env:TELDRA_DIR) { $dadosDir = $env:TELDRA_DIR }
elseif (Test-Path (Join-Path $root 'instalado.txt')) { $dadosDir = Join-Path $env:LOCALAPPDATA 'Teldra' }
else { $dadosDir = Join-Path $root 'dados' }
$srvFile = Join-Path $dadosDir 'servidor.json'
$killedPids = New-Object 'System.Collections.Generic.HashSet[int]'

if (Test-Path $srvFile) {
  try {
    $srv = Get-Content $srvFile -Raw | ConvertFrom-Json
    if ($srv.pid) {
      Stop-Process -Id $srv.pid -Force -ErrorAction SilentlyContinue
      [void]$killedPids.Add([int]$srv.pid)
      Write-Host ('Servidor parado (PID ' + $srv.pid + ').') -ForegroundColor Yellow
    }
  } catch {}
  Remove-Item $srvFile -Force -ErrorAction SilentlyContinue
}

# Se existir alguma instancia orfa do servidor desta pasta (ou na porta 8388), encerra também
Get-NetTCPConnection -LocalPort 8388 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $_.OwningProcess) -ErrorAction SilentlyContinue
  if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -like '*server.js*' -and -not $killedPids.Contains([int]$p.ProcessId)) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    [void]$killedPids.Add([int]$p.ProcessId)
    Write-Host ('Servidor orfao parado na porta 8388 (PID ' + $p.ProcessId + ').') -ForegroundColor Yellow
  }
}

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -like ('*' + $root + '*server.js*') -and -not $killedPids.Contains([int]$_.ProcessId)
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host ('Servidor Teldra parado (PID ' + $_.ProcessId + ').') -ForegroundColor Yellow
}

# Para apenas o rclone pertencente a esta pasta/app (nunca mexe no T: externo se existir)
Get-CimInstance Win32_Process -Filter "Name='rclone.exe'" | Where-Object {
  $_.CommandLine -like ('*' + $root + '*')
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host ('Unidade virtual desmontada (rclone PID ' + $_.ProcessId + ').') -ForegroundColor Green
}

# Fecha a janela do painel (navegador com o perfil proprio dados\janela) e o icone da bandeja
$perfil = Join-Path $dadosDir 'janela'
Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -like ('*--user-data-dir=' + $perfil + '*')
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {
  $_.CommandLine -like '*bandeja-windows.ps1*' -and $_.CommandLine -like ('*' + $root + '*')
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Host 'Janela do painel fechada.' -ForegroundColor Green

Write-Host 'Teldra encerrado.' -ForegroundColor Cyan
Start-Sleep -Seconds 1
