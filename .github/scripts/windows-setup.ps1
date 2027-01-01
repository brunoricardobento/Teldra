# Installs, opens and removes Teldra on a GitHub machine, without questions.
$ErrorActionPreference = 'Stop'
$app = 'C:\Program Files\Teldra'

function Install-Teldra([string]$exe) {
  $p = Start-Process (Resolve-Path $exe) -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "$exe ended with code $($p.ExitCode)" }
  "Installed $(Split-Path $exe -Leaf)"
}

function Test-Panel {
  node .github/scripts/check-panel.js "$app\node\node.exe" $app $env:NAME
  if ($LASTEXITCODE -ne 0) { throw 'The panel did not open' }
}

function Uninstall-Teldra {
  # With data present the uninstaller asks whether to erase it, even when silent, and nobody is here to answer
  Start-Sleep 2
  Remove-Item "$env:LOCALAPPDATA\Teldra" -Recurse -Force
  Start-Process "$app\unins000.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait
  # The uninstaller goes on in a copy of itself
  for ($i = 0; $i -lt 60 -and (Test-Path "$app\unins000.exe"); $i++) { Start-Sleep 1 }
  if (Test-Path "$app\server.js") { throw 'Teldra was not removed' }
  'Removed'
}
