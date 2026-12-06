$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'migrar-nome-antigo.ps1')
$bat = Join-Path $root 'Iniciar-Teldra-Windows.bat'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'Teldra.lnk'

$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnkPath)
$sc.TargetPath = $bat
$sc.WorkingDirectory = $root
$sc.Description = 'Teldra - Windows e Linux (compatível com o formato TeleDrive)'
$sc.Save()

Write-Host ('Atalho criado em: ' + $lnkPath) -ForegroundColor Green
Start-Sleep -Seconds 2
