# Modo só Teldra: a Firewall do Windows corta a internet a tudo (Windows Update incluído),
# menos aos programas do Teldra desta instalação (node, rclone e ffmpeg).
#   modo-so-teldra.ps1 -Ligar | -Desligar | -Estado     (sem nada: alterna)
#   -Silencioso: sem pausas (usado pelo desinstalador)
# O estado anterior (política de saída de cada perfil e regras de saída que estavam ligadas) fica em
# %ProgramData%\Teldra\modo-so-teldra.json e é reposto ao desligar.
param([switch]$Ligar, [switch]$Desligar, [switch]$Estado, [switch]$Silencioso)

$ErrorActionPreference = 'Stop'
$Grupo = 'Teldra - modo so Teldra'
$PastaEstado = Join-Path $env:ProgramData 'Teldra'
$FichEstado = Join-Path $PastaEstado 'modo-so-teldra.json'

function Fim([int]$codigo, [string]$texto) {
  if ($texto) { Write-Host '' ; Write-Host $texto -ForegroundColor $(if ($codigo -eq 0) { 'Green' } else { 'Red' }) }
  if (-not $Silencioso) {
    if ($codigo -eq 0) { Start-Sleep -Seconds 5 }   # fecha sozinho quando corre bem
    else { Write-Host ''; Read-Host 'Prima Enter para fechar' | Out-Null }
  }
  exit $codigo
}

# Precisa de administrador: pede elevação e volta a correr com os mesmos parâmetros
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  $args2 = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'))
  if ($Ligar) { $args2 += '-Ligar' }
  if ($Desligar) { $args2 += '-Desligar' }
  if ($Estado) { $args2 += '-Estado' }
  if ($Silencioso) { $args2 += '-Silencioso' }
  try { Start-Process -FilePath 'powershell.exe' -ArgumentList $args2 -Verb RunAs | Out-Null; exit 0 }
  catch { Write-Host 'Sem permissão de administrador, a Firewall não pode ser mudada.' -ForegroundColor Red; if (-not $Silencioso) { Read-Host 'Prima Enter para fechar' | Out-Null }; exit 1 }
}

# Pasta da instalação: este script está em <pasta>\scripts
$App = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $App 'server.js'))) {
  foreach ($chave in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{6E0B6C1E-3D2F-4C49-9B0A-7E1D5A8C2F41}_is1',
                       'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\{6E0B6C1E-3D2F-4C49-9B0A-7E1D5A8C2F41}_is1')) {
    $p = (Get-ItemProperty -Path $chave -ErrorAction SilentlyContinue).InstallLocation
    if ($p -and (Test-Path (Join-Path $p 'server.js'))) { $App = $p.TrimEnd('\'); break }
  }
}

$ligado = Test-Path $FichEstado
if (-not $Ligar -and -not $Desligar -and -not $Estado) { if ($ligado) { $Desligar = $true } else { $Ligar = $true } }

Write-Host 'Teldra - modo só Teldra' -ForegroundColor Cyan
Write-Host ('Instalação: ' + $App)

if ($Estado) {
  if ($ligado) { $e = Get-Content $FichEstado -Raw | ConvertFrom-Json; Fim 0 ('LIGADO desde ' + $e.ligadoEm + ': só o Teldra tem internet.') }
  else { Fim 0 'DESLIGADO: a internet está normal para todos os programas.' }
}

try {
  if ($Ligar) {
    if ($ligado) { Fim 0 'O modo só Teldra já estava LIGADO. Nada mudou.' }
    $programas = @(
      (Join-Path $App 'node\node.exe'),
      (Join-Path $App 'vendor\rclone.exe'),
      (Join-Path $App 'vendor\ffmpeg\bin\ffmpeg.exe'),
      (Join-Path $App 'vendor\ffmpeg\bin\ffprobe.exe')
    ) | Where-Object { Test-Path $_ }
    if (-not ($programas | Where-Object { $_ -like '*node.exe' })) { Fim 1 ('Não encontrei o Teldra instalado (falta ' + (Join-Path $App 'node\node.exe') + '). Nada mudou.') }

    # 1) Guarda o estado anterior
    $perfis = @(Get-NetFirewallProfile | ForEach-Object { [pscustomobject]@{ Nome = $_.Name; Saida = [string]$_.DefaultOutboundAction; Ativo = [string]$_.Enabled } })
    $outras = @(Get-NetFirewallRule -Direction Outbound -Action Allow -Enabled True -ErrorAction SilentlyContinue | Where-Object { $_.Group -ne $Grupo } | ForEach-Object { $_.Name })
    New-Item -ItemType Directory -Path $PastaEstado -Force | Out-Null
    [pscustomobject]@{ ligadoEm = (Get-Date).ToString('dd/MM/yyyy HH:mm'); app = $App; perfis = $perfis; regrasDesligadas = $outras } |
      ConvertTo-Json -Depth 4 | Set-Content -Path $FichEstado -Encoding UTF8

    # 2) Regras que deixam passar só o Teldra (e o DNS/DHCP, sem os quais nem o Teldra chega à internet)
    Get-NetFirewallRule -Group $Grupo -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    foreach ($p in $programas) {
      New-NetFirewallRule -DisplayName ('Teldra: ' + (Split-Path -Leaf $p)) -Group $Grupo -Direction Outbound -Action Allow -Program $p -Profile Any | Out-Null
      Write-Host ('  permitido: ' + $p)
    }
    New-NetFirewallRule -DisplayName 'Teldra: DNS (UDP)' -Group $Grupo -Direction Outbound -Action Allow -Protocol UDP -RemotePort 53 -Profile Any | Out-Null
    New-NetFirewallRule -DisplayName 'Teldra: DNS (TCP)' -Group $Grupo -Direction Outbound -Action Allow -Protocol TCP -RemotePort 53 -Profile Any | Out-Null
    New-NetFirewallRule -DisplayName 'Teldra: DHCP' -Group $Grupo -Direction Outbound -Action Allow -Protocol UDP -LocalPort 68 -RemotePort 67 -Profile Any | Out-Null
    New-NetFirewallRule -DisplayName 'Teldra: ICMPv6 (rede IPv6)' -Group $Grupo -Direction Outbound -Action Allow -Protocol ICMPv6 -Profile Any | Out-Null

    # 3) Desliga as outras regras de saída que deixavam passar (Edge, Loja, etc.) e bloqueia por omissão
    if ($outras.Count) { Disable-NetFirewallRule -Name $outras -ErrorAction SilentlyContinue }
    Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Block

    # 4) Verificação: o PowerShell (um programa qualquer) já não chega à internet e o node do Teldra chega
    Write-Host ''
    Write-Host 'A verificar...'
    Start-Sleep -Seconds 2
    $psChega = $false
    try {
      $c = New-Object System.Net.Sockets.TcpClient
      $r = $c.BeginConnect('1.1.1.1', 443, $null, $null)
      $psChega = $r.AsyncWaitHandle.WaitOne(5000) -and $c.Connected
      $c.Close()
    } catch { $psChega = $false }
    $node = Join-Path $App 'node\node.exe'
    $js = "require('net').connect(443,'1.1.1.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1));setTimeout(()=>process.exit(2),5000)"
    try { & $node -e $js | Out-Null } catch {}
    $teldraChega = ($LASTEXITCODE -eq 0)
    if ($psChega) {
      Write-Host '  [AVISO] O PowerShell ainda chega à internet: há alguma regra que deixa passar. Desliga o modo e avisa.' -ForegroundColor Yellow
    } else {
      Write-Host '  OK: o PowerShell (como qualquer outro programa) já não chega à internet.' -ForegroundColor Green
    }
    if ($teldraChega) {
      Write-Host '  OK: o Teldra (node) chega à internet.' -ForegroundColor Green
    } elseif (-not $psChega) {
      Write-Host '  [AVISO] O Teldra também não chegou à internet. Se o PC está sem rede, liga-a e volta a verificar; senão, desliga o modo.' -ForegroundColor Yellow
    }
    if ($psChega) { Fim 1 'O modo ficou LIGADO mas a verificação falhou (ver aviso acima).' }
    Fim 0 ('APLICADO: modo só Teldra LIGADO. Só o Teldra tem internet (' + $outras.Count + ' outras regras de saída ficaram suspensas). O Windows Update fica parado até desligares.')
  }

  if ($Desligar) {
    if (-not $ligado) {
      # Sem estado guardado: limpa só as nossas regras, se houver, e não mexe na política
      Get-NetFirewallRule -Group $Grupo -ErrorAction SilentlyContinue | Remove-NetFirewallRule
      Fim 0 'O modo só Teldra já estava DESLIGADO. Nada mudou.'
    }
    $e = Get-Content $FichEstado -Raw | ConvertFrom-Json
    foreach ($p in @($e.perfis)) {
      $ativo = if ($p.Ativo -eq 'False') { 'False' } else { 'True' }
      Set-NetFirewallProfile -Name $p.Nome -DefaultOutboundAction $p.Saida -Enabled $ativo
    }
    $nomes = @($e.regrasDesligadas) | Where-Object { $_ }
    if ($nomes.Count) { Enable-NetFirewallRule -Name $nomes -ErrorAction SilentlyContinue }
    Get-NetFirewallRule -Group $Grupo -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Remove-Item $FichEstado -Force
    Fim 0 'APLICADO: modo só Teldra DESLIGADO. A Firewall voltou ao que estava e a internet está normal para todos.'
  }
} catch {
  Fim 1 ('[ERRO] ' + $_.Exception.Message + '  (se o modo ficou a meio, corre "Desligar modo só Teldra" para repor)')
}
