param(
  [int]$Porta = 8388,
  [string]$Montar = 'auto',
  [switch]$Consola
)

$ErrorActionPreference = 'Stop'
# Primeira linha logo no inicio: a consola nunca fica preta sem dizer nada
Write-Host 'A abrir o Teldra...' -ForegroundColor Cyan
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
# Pasta dos dados (igual ao server.js): TELDRA_DIR, pasta do utilizador se instalado, ou dados\
if ($env:TELDRA_DIR) { $dadosDir = $env:TELDRA_DIR }
elseif (Test-Path (Join-Path $root 'instalado.txt')) { $dadosDir = Join-Path $env:LOCALAPPDATA 'Teldra' }
else { $dadosDir = Join-Path $root 'dados' }
# Node embutido pelo instalador, se existir; senao o do sistema
$nodeExe = Join-Path $root 'node\node.exe'
if (-not (Test-Path $nodeExe)) { $c = Get-Command node -ErrorAction SilentlyContinue; $nodeExe = if ($c) { $c.Source } else { $null } }

# 1. Verifica Node.js
try {
  if (-not $nodeExe) { throw 'sem node' }
  # Versao lida do ficheiro, sem o executar (a 1.a execucao do node.exe pode ficar presa na verificacao do antivirus)
  $nv = (Get-Item $nodeExe).VersionInfo.ProductVersion
  if ($nv) { $nv = 'v' + $nv.Trim() } else { $nv = (& $nodeExe -v).Trim() }
} catch {
  Write-Host '[ERRO] Node.js nao encontrado. Instale a versao LTS (20.19, 22.12 ou mais recente) em https://nodejs.org' -ForegroundColor Red
  exit 1
}
# As bibliotecas atuais sao modulos ES: o Node anterior ao 20.19 / 22.12 nao as consegue abrir
$np = $nv.TrimStart('v').Split('.')
$na = [int]$np[0]; $nb = [int]$np[1]
if (-not (($na -gt 22) -or ($na -eq 22 -and $nb -ge 12) -or ($na -eq 20 -and $nb -ge 19))) {
  Write-Host ('[ERRO] O Node.js instalado e o ' + $nv + '. Instale a versao LTS (20.19, 22.12 ou mais recente) em https://nodejs.org') -ForegroundColor Red
  exit 1
}
Write-Host ("Teldra - Windows (Node " + $nv + ")") -ForegroundColor Cyan

# 2. Instala dependencias na primeira execucao
if (-not (Test-Path (Join-Path $root 'node_modules'))) {
  Write-Host 'A instalar dependencias npm...' -ForegroundColor Yellow
  npm install
}

# 2b. Sem WinFsp nao ha disco: oferece instalar o winfsp.msi que vem em vendor\
$winfspDll = @(
  (Join-Path ${env:ProgramFiles(x86)} 'WinFsp\bin\winfsp-x64.dll'),
  (Join-Path $env:ProgramFiles 'WinFsp\bin\winfsp-x64.dll')
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $winfspDll) {
  $msi = Join-Path $root 'vendor\winfsp.msi'
  Write-Host '[AVISO] O WinFsp nao esta instalado. Sem ele o Teldra nao consegue criar o disco (a janela web funciona na mesma).' -ForegroundColor Yellow
  if (Test-Path $msi) {
    $resp = Read-Host 'Instalar agora o WinFsp que vem com o Teldra? O Windows vai pedir permissao. (S/N)'
    if ($resp -match '^[sS]') {
      $p = Start-Process msiexec.exe -ArgumentList '/i', ('"' + $msi + '"'), '/passive', '/norestart' -Verb RunAs -Wait -PassThru
      if ($p.ExitCode -eq 0) { Write-Host 'WinFsp instalado.' -ForegroundColor Green }
      else { Write-Host ('[AVISO] A instalacao do WinFsp terminou com o codigo ' + $p.ExitCode + '.') -ForegroundColor Yellow }
    }
  } else {
    Write-Host 'Descarregue o WinFsp de https://winfsp.dev/rel/ e volte a abrir o Teldra.' -ForegroundColor Yellow
  }
}

# 3. Se o servidor ja estiver a correr, apenas abre a janela Web App e fecha o CMD
$srvFile = Join-Path $dadosDir 'servidor.json'
if (Test-Path $srvFile) {
  try {
    $srv = Get-Content $srvFile -Raw | ConvertFrom-Json
    $proc = Get-Process -Id $srv.pid -ErrorAction SilentlyContinue
    if ($proc) {
      Write-Host ("Servidor ja ativo na porta " + $srv.port + ". A abrir janela...") -ForegroundColor Green
      # O servidor abre (ou traz para a frente) a janela com o perfil proprio do Teldra
      try {
        Invoke-RestMethod -Uri ("http://127.0.0.1:" + $srv.port + "/_api/janela/abrir") -Method Post -Body '{}' -ContentType 'application/json' -Headers @{ Authorization = ('Bearer ' + $srv.token) } -TimeoutSec 10 | Out-Null
      } catch {
        Start-Process ("http://127.0.0.1:" + $srv.port + "/?token=" + $srv.token)
      }
      exit 0
    }
  } catch {}
}

# 3b. Ja ha um servidor a arrancar (ainda sem servidor.json): nao se lanca outro. O painel abre sozinho
#     quando esse ficar pronto.
$lockFile = Join-Path $dadosDir 'servidor.lock'
if (Test-Path $lockFile) {
  try {
    $pl = [int]((Get-Content $lockFile -Raw).Trim())
    $pp = Get-Process -Id $pl -ErrorAction SilentlyContinue
    if ($pp -and $pp.ProcessName -eq 'node') {
      Write-Host ('O Teldra ja esta a arrancar (processo ' + $pl + '). O painel abre sozinho quando estiver pronto.') -ForegroundColor Green
      exit 0
    }
  } catch {}
}

# 4. Se a porta ainda estiver presa por uma instancia orfa do servidor sem servidor.json valido, liberta-a
$conn = Get-NetTCPConnection -LocalPort $Porta -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) {
  $holder = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $conn.OwningProcess) -ErrorAction SilentlyContinue
  if ($holder -and $holder.Name -eq 'node.exe' -and $holder.CommandLine -like '*server.js*') {
    Write-Host ('A limpar instancia anterior orfa na porta ' + $Porta + ' (PID ' + $holder.ProcessId + ')...') -ForegroundColor Yellow
    Stop-Process -Id $holder.ProcessId -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 600
  }
}

# 5. Modo consola explicito (debug)
if ($Consola) {
  Write-Host ("A arrancar Teldra em modo consola (porta " + $Porta + ")...") -ForegroundColor Green
  & $nodeExe (Join-Path $root 'server.js') serve --porta $Porta --montar $Montar --abrir-ui
  exit $LASTEXITCODE
}

# 6. Arranca servidor em segundo plano (oculto) para o CMD fechar automaticamente;
#    as unidades virtuais e a sincronizacao em tempo real continuam ativas mesmo ao fechar a janela Web.
if (-not (Test-Path $dadosDir)) { New-Item -ItemType Directory -Path $dadosDir -Force | Out-Null }
$logOut = Join-Path $dadosDir 'servidor.log'
$logErr = Join-Path $dadosDir 'servidor-err.log'
# Guarda os registos da sessao anterior (se o Teldra caiu, o erro fica em servidor-err-anterior.log).
foreach ($par in @(@($logOut, 'servidor-anterior.log'), @($logErr, 'servidor-err-anterior.log'))) {
  if (Test-Path $par[0]) { try { Copy-Item -LiteralPath $par[0] -Destination (Join-Path $dadosDir $par[1]) -Force } catch {} }
}
$prevAt = 0
if (Test-Path $srvFile) {
  try { $prevAt = (Get-Content $srvFile -Raw | ConvertFrom-Json).at } catch {}
}

Write-Host ("A arrancar Teldra em segundo plano (porta " + $Porta + ")...") -ForegroundColor Green
$serverJs = Join-Path $root 'server.js'
$p = Start-Process -FilePath $nodeExe `
  -ArgumentList "`"$serverJs`"", 'serve', '--porta', "$Porta", '--montar', "$Montar", '--abrir-ui' `
  -WorkingDirectory $root `
  -WindowStyle Hidden `
  -RedirectStandardOutput $logOut `
  -RedirectStandardError $logErr `
  -PassThru

# Espera ate o servidor escrever servidor.json (ate 90 s). O painel abre-se sozinho quando ficar pronto.
$ok = $false
$limite = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $limite) {
  Start-Sleep -Milliseconds 500
  if ($p.HasExited) { break }
  if (Test-Path $srvFile) {
    try {
      $cur = Get-Content $srvFile -Raw | ConvertFrom-Json
      if ($cur.pid -eq $p.Id -and $cur.at -ne $prevAt) { $ok = $true; break }
    } catch {}
  }
}

if ($ok) {
  Write-Host 'Teldra pronto! A consola vai fechar (unidades virtuais ativas em segundo plano).' -ForegroundColor Green
  Start-Sleep -Milliseconds 700
  exit 0
}

if (-not $p.HasExited) {
  # Continua vivo: so esta lento (rede, Telegram). Nao prende a consola; o painel abre quando estiver pronto.
  Write-Host 'O Teldra ainda esta a arrancar em segundo plano. O painel abre sozinho quando estiver pronto.' -ForegroundColor Yellow
  Start-Sleep -Seconds 3
  exit 0
}

Write-Host ('[ERRO] O servidor do Teldra parou ao arrancar. Verifique servidor.log e servidor-err.log em ' + $dadosDir + '.') -ForegroundColor Red
if (Test-Path $logErr) { Get-Content $logErr -Tail 15 }
exit 1
