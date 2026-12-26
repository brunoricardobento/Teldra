# Icone do Teldra na bandeja de notificacoes (ao pe do relogio).
# Arrancado pelo servidor (src/janela.js); termina sozinho quando o servidor termina.
# So ASCII e sem BOM (PowerShell 5.1). Acentos via [char].
param(
  [Parameter(Mandatory = $true)][string]$Raiz,
  [Parameter(Mandatory = $true)][int]$PidServidor,
  [string]$Dados = ''
)
# Erros e passos vao para o stdout/stderr, que o servidor copia para dados\servidor.log com o prefixo [Bandeja].
$ErrorActionPreference = 'Continue'
trap { [Console]::Error.WriteLine('Erro: ' + $_.Exception.Message + ' (linha ' + $_.InvocationInfo.ScriptLineNumber + ')'); continue }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http
[System.Windows.Forms.Application]::EnableVisualStyles()

if (-not $Dados) { $Dados = Join-Path $Raiz 'dados' }
$srvFile = Join-Path $Dados 'servidor.json'
$a = [char]0x00E3   # a com til

function Ler-Servidor {
  for ($i = 0; $i -lt 60; $i++) {
    if (-not (Get-Process -Id $PidServidor -ErrorAction SilentlyContinue)) { return $null }
    if (Test-Path $srvFile) {
      try {
        $s = Get-Content $srvFile -Raw | ConvertFrom-Json
        if ($s.pid -eq $PidServidor -and $s.port -and $s.token) { return $s }
      } catch {}
    }
    Start-Sleep -Milliseconds 500
  }
  return $null
}

$srv = Ler-Servidor
if (-not $srv) { Write-Output 'Servidor nao encontrado em dados\servidor.json; o icone nao arranca.'; exit 0 }
$base = 'http://127.0.0.1:' + $srv.port
$cab = @{ Authorization = ('Bearer ' + $srv.token) }

# Os pedidos nunca esperam aqui: este programa tem um so fio, e com o servidor preso o menu ficava preso tambem.
$http = New-Object System.Net.Http.HttpClient
$http.Timeout = [TimeSpan]::FromSeconds(30)
$http.DefaultRequestHeaders.Add('Authorization', $cab.Authorization)
function Pedir([string]$caminho) {
  $corpo = New-Object System.Net.Http.StringContent('{"origem":"menu da bandeja"}', [Text.Encoding]::UTF8, 'application/json')
  return $http.PostAsync($base + $caminho, $corpo)
}
$script:Estado = $null          # ultima resposta de /_api/janela/estado
$script:PedidoEstado = $null    # o pedido a espera de resposta
$script:UltimaResposta = [DateTime]::UtcNow
$script:Acao = $null            # Sair ou Reiniciar a espera de resposta

# O servidor nao responde ao Sair/Reiniciar: termina-o pelo Parar-Teldra (servidor, discos, painel e este icone).
function Forcar([string]$tipo) {
  Write-Output ('O servidor nao respondeu ao pedido de ' + $tipo + '; a terminar os processos do Teldra.')
  $env:TELDRA_DIR = $Dados
  $s = $PSScriptRoot -replace "'", "''"
  $cmd = "& '$s\parar-windows.ps1'"
  if ($tipo -eq 'reiniciar') { $cmd += "; & '$s\iniciar-windows.ps1'" }
  Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ('"' + $cmd + '"')
}
function Pedir-Acao([string]$tipo) {
  if ($script:Acao) { return }
  $script:Acao = @{ tipo = $tipo; tarefa = (Pedir ('/_api/servidor/' + $tipo)); desde = [DateTime]::UtcNow }
}

# Icone desenhado aqui: quadrado azul arredondado com um T branco, como o da lateral.
# $Modo: '' normal; 'up' a enviar; 'down' a receber; 'both' as duas coisas. Com transferencias, um selo
# escuro no canto de baixo com setas (ambar = envio, verde = rececao), como nos programas de torrent.
function Novo-Icone([string]$Modo = '') {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $r = New-Object System.Drawing.Rectangle 1, 1, 30, 30
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList $r, ([System.Drawing.Color]::FromArgb(59, 158, 255)), ([System.Drawing.Color]::FromArgb(37, 99, 235)), ([single]45)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 10
  $path.AddArc(1, 1, $d, $d, 180, 90); $path.AddArc(31 - $d, 1, $d, $d, 270, 90)
  $path.AddArc(31 - $d, 31 - $d, $d, $d, 0, 90); $path.AddArc(1, 31 - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $g.FillPath($grad, $path)
  $fonte = New-Object System.Drawing.Font 'Segoe UI', 17, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = [System.Drawing.StringAlignment]::Center
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
  $g.DrawString('T', $fonte, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, 1, 32, 32), $fmt)
  if ($Modo) {
    $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(17, 24, 39))), 10, 10, 21, 21)
    $g.DrawEllipse((New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 1.5), 10, 10, 21, 21)
    $ambar = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(251, 191, 36))
    $verde = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(74, 222, 128))
    function P([int]$x, [int]$y) { New-Object System.Drawing.Point $x, $y }
    if ($Modo -eq 'up') { $g.FillPolygon($ambar, [System.Drawing.Point[]]@((P 21 13), (P 29 25), (P 13 25))) }
    elseif ($Modo -eq 'down') { $g.FillPolygon($verde, [System.Drawing.Point[]]@((P 13 17), (P 29 17), (P 21 29))) }
    else {
      $g.FillPolygon($ambar, [System.Drawing.Point[]]@((P 21 12), (P 27 20), (P 15 20)))
      $g.FillPolygon($verde, [System.Drawing.Point[]]@((P 15 22), (P 27 22), (P 21 30)))
    }
  }
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$icone = New-Object System.Windows.Forms.NotifyIcon
$ic = $null
try { $ic = Novo-Icone } catch { [Console]::Error.WriteLine('Icone desenhado falhou: ' + $_.Exception.Message) }
if (-not $ic) { $ic = [System.Drawing.SystemIcons]::Application }
# Icones com o selo de transferencias, feitos uma so vez (trocar o icone nao cria handles novos).
$script:Icones = @{ '' = $ic }
foreach ($m in 'up', 'down', 'both') {
  try { $script:Icones[$m] = Novo-Icone $m } catch { $script:Icones[$m] = $ic }
}
$script:ModoIcone = ''
$icone.Icon = $ic
$icone.Text = 'Teldra'
$icone.Visible = $true

# Um duplo clique chega como mais de um clique: so o primeiro abre o painel, os outros (dentro de 2 s,
# contados desde que o anterior acabou) sao ignorados. O servidor tambem recusa uma segunda janela
# enquanto a primeira ainda esta a arrancar.
$script:UltimoAbrir = [DateTime]::MinValue
function Abrir-Painel {
  if (([DateTime]::UtcNow - $script:UltimoAbrir).TotalSeconds -lt 2) { return }
  $script:UltimoAbrir = [DateTime]::UtcNow
  if ($script:Estado -and $script:Estado.abertas -gt 0) {
    try { (New-Object -ComObject WScript.Shell).AppActivate('Teldra') | Out-Null } catch {}
  }
  Pedir '/_api/janela/abrir' | Out-Null
}

# Idioma: o servidor passa TELDRA_IDIOMA (pt, pt-BR, en, zh, es, it, id ou ru); sem ele segue o idioma do Windows.
# O chines vai em \uXXXX (este ficheiro fica em ASCII, sem BOM) e e descodificado aqui.
$idi = $env:TELDRA_IDIOMA
if (-not $idi) { try { $c = (Get-UICulture).Name; $idi = if ($c -like 'pt-BR') { 'pt-BR' } elseif ($c -like 'pt*') { 'pt' } elseif ($c.Length -ge 2 -and @('zh','es','it','id','ru') -contains $c.Substring(0,2).ToLower()) { $c.Substring(0,2).ToLower() } else { 'en' } } catch { $idi = 'pt' } }
# Outras linguas (es, it, id, ru e pt-BR), pela frase inglesa; em \uXXXX, como o chines.
$TX = @{
  'Paused by Telegram' = @{ 'es' = 'Pausa pedida por Telegram'; 'it' = 'Pausa richiesta da Telegram'; 'id' = 'Dijeda atas permintaan Telegram'; 'ru' = '\u041f\u0430\u0443\u0437\u0430 \u043f\u043e \u0437\u0430\u043f\u0440\u043e\u0441\u0443 Telegram' }
  'Open panel' = @{ 'es' = 'Abrir panel'; 'it' = 'Apri pannello'; 'id' = 'Buka panel'; 'ru' = '\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u043f\u0430\u043d\u0435\u043b\u044c' }
  'Close panel' = @{ 'es' = 'Cerrar panel'; 'it' = 'Chiudi pannello'; 'id' = 'Tutup panel'; 'ru' = '\u0417\u0430\u043a\u0440\u044b\u0442\u044c \u043f\u0430\u043d\u0435\u043b\u044c' }
  'Restart Teldra' = @{ 'es' = 'Reiniciar Teldra'; 'it' = 'Riavvia Teldra'; 'id' = 'Mulai ulang Teldra'; 'ru' = '\u041f\u0435\u0440\u0435\u0437\u0430\u043f\u0443\u0441\u0442\u0438\u0442\u044c Teldra' }
  'Quit Teldra' = @{ 'es' = 'Salir de Teldra'; 'it' = 'Esci da Teldra'; 'id' = 'Keluar dari Teldra'; 'ru' = '\u0412\u044b\u0439\u0442\u0438 \u0438\u0437 Teldra' }
  'Unmounts the virtual disks, closes the panel and shuts down the server' = @{ 'es' = 'Desmonta los discos virtuales, cierra el panel y apaga el servidor'; 'it' = 'Smonta i dischi virtuali, chiude il pannello e spegne il server'; 'id' = 'Melepas disk virtual, menutup panel, dan mematikan server'; 'ru' = '\u041e\u0442\u043a\u043b\u044e\u0447\u0430\u0435\u0442 \u0432\u0438\u0440\u0442\u0443\u0430\u043b\u044c\u043d\u044b\u0435 \u0434\u0438\u0441\u043a\u0438, \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0435\u0442 \u043f\u0430\u043d\u0435\u043b\u044c \u0438 \u043e\u0441\u0442\u0430\u043d\u0430\u0432\u043b\u0438\u0432\u0430\u0435\u0442 \u0441\u0435\u0440\u0432\u0435\u0440' }
  'Teldra (restarting...)' = @{ 'es' = 'Teldra (reiniciando...)'; 'it' = 'Teldra (riavvio...)'; 'id' = 'Teldra (memulai ulang...)'; 'ru' = 'Teldra (\u043f\u0435\u0440\u0435\u0437\u0430\u043f\u0443\u0441\u043a...)'; 'pt-BR' = 'Teldra (reiniciando...)' }
  'Teldra (quitting...)' = @{ 'es' = 'Teldra (saliendo...)'; 'it' = 'Teldra (uscita...)'; 'id' = 'Teldra (keluar...)'; 'ru' = 'Teldra (\u0432\u044b\u0445\u043e\u0434...)'; 'pt-BR' = 'Teldra (saindo...)' }
  'Teldra (not responding...)' = @{ 'es' = 'Teldra (no responde...)'; 'it' = 'Teldra (non risponde...)'; 'id' = 'Teldra (tidak merespons...)'; 'ru' = 'Teldra (\u043d\u0435 \u043e\u0442\u0432\u0435\u0447\u0430\u0435\u0442...)'; 'pt-BR' = 'Teldra (n\u00e3o est\u00e1 respondendo...)' }
  'Teldra keeps running here. Right-click to quit or to open the panel again.' = @{ 'es' = 'Teldra sigue funcionando aqu\u00ed. Haz clic derecho para salir o volver a abrir el panel.'; 'it' = 'Teldra continua a funzionare qui. Fai clic destro per uscire o riaprire il pannello.'; 'id' = 'Teldra tetap berjalan di sini. Klik kanan untuk keluar atau membuka panel lagi.'; 'ru' = 'Teldra \u043f\u0440\u043e\u0434\u043e\u043b\u0436\u0430\u0435\u0442 \u0440\u0430\u0431\u043e\u0442\u0430\u0442\u044c \u0437\u0434\u0435\u0441\u044c. \u0429\u0451\u043b\u043a\u043d\u0438\u0442\u0435 \u043f\u0440\u0430\u0432\u043e\u0439 \u043a\u043d\u043e\u043f\u043a\u043e\u0439, \u0447\u0442\u043e\u0431\u044b \u0432\u044b\u0439\u0442\u0438 \u0438\u043b\u0438 \u0441\u043d\u043e\u0432\u0430 \u043e\u0442\u043a\u0440\u044b\u0442\u044c \u043f\u0430\u043d\u0435\u043b\u044c.'; 'pt-BR' = 'O Teldra continua funcionando aqui. Clique com o bot\u00e3o direito para sair ou abrir o painel de novo.' }
}
function Txt([string]$pt, [string]$en, [string]$zh) {
  if ($idi -eq 'zh' -and $zh) { return [regex]::Unescape($zh) }
  if ($TX.ContainsKey($en) -and $TX[$en].ContainsKey($idi)) { return [regex]::Unescape($TX[$en][$idi]) }
  if ($idi -eq 'pt' -or $idi -eq 'pt-BR') { return $pt }
  return $en
}

# Velocidade no icone (como num programa de torrent): o servidor manda-a em /_api/janela/estado.
$setaCima = [string][char]0x2191; $setaBaixo = [string][char]0x2193; $ponto = [string][char]0x00B7
function Fmt-Vel([double]$bps) {
  if ($bps -lt 1024) { return ([string][int]$bps) + ' B/s' }
  if ($bps -lt 1048576) { return ([string][int][Math]::Round($bps / 1024)) + ' KB/s' }
  $v = ([Math]::Round($bps / 1048576, 1)).ToString('0.0', [System.Globalization.CultureInfo]::InvariantCulture)
  if (@('pt','pt-BR','es','it','id','ru') -contains $idi) { $v = $v.Replace('.', ',') }
  return $v + ' MB/s'
}
# Nome comprido: fica o inicio e o fim (com a extensao), com reticencias no meio.
$reticencias = [string][char]0x2026
function Encurtar-Nome([string]$n, [int]$max) {
  if ($n.Length -le $max) { return $n }
  $fim = [Math]::Min(10, [int]($max / 3))
  return $n.Substring(0, $max - $fim - 1) + $reticencias + $n.Substring($n.Length - $fim)
}
function Linha-Ficheiro($f, [int]$max) {
  if (-not $f -or -not $f.nome) { return '' }
  $extra = ''
  if ($null -ne $f.pct) { $extra += ' (' + $f.pct + '%)' }
  if ($f.mais -gt 0) { $extra += ' +' + $f.mais }
  return '  ' + $ponto + '  ' + (Encurtar-Nome ([string]$f.nome) ($max - $extra.Length)) + $extra
}
# A dica do NotifyIcon do .NET 4 recusa mais de 63 caracteres, mas o Windows aceita 127: escreve-se direto
# no campo interno (como fazem outros programas). Se falhar, corta nos 63.
$script:DicaLonga = $true
function Por-Dica([string]$texto) {
  if ($script:DicaLonga) {
    if ($texto.Length -gt 127) { $texto = $texto.Substring(0, 127) }
    try {
      $tipo = [System.Windows.Forms.NotifyIcon]
      $tipo.GetField('text', [System.Reflection.BindingFlags]'NonPublic,Instance').SetValue($icone, $texto)
      if ($icone.Visible) { $tipo.GetMethod('UpdateIcon', [System.Reflection.BindingFlags]'NonPublic,Instance').Invoke($icone, @($true)) | Out-Null }
      return
    } catch { $script:DicaLonga = $false; [Console]::Error.WriteLine('Dica longa indisponivel: ' + $_.Exception.Message) }
  }
  if ($texto.Length -gt 63) { $texto = $texto.Substring(0, 63) }
  $icone.Text = $texto
}
$script:DicaAtual = 'Teldra'
function Atualizar-Velocidade($v) {
  $modo = ''
  $texto = 'Teldra'
  if ($v) {
    $up = [bool]$v.ativoEnvio; $down = [bool]$v.ativoRececao
    if ($up -and $down) { $modo = 'both' } elseif ($up) { $modo = 'up' } elseif ($down) { $modo = 'down' }
    $fs = $v.ficheiros
    # Com as duas linhas, cada nome tem menos espaco (a dica do Windows vai ate 127 caracteres).
    $maxNome = if ($up -and $down) { 34 } else { 48 }
    if ($v.pausaTelegram) { $maxNome -= 5 }
    $linhas = @()
    if ($up -or ($v.pausaTelegram -and -not $down)) { $linhas += ($setaCima + ' ' + (Fmt-Vel $v.envio) + (Linha-Ficheiro $fs.envio $maxNome)) }
    if ($down) { $linhas += ($setaBaixo + ' ' + (Fmt-Vel $v.rececao) + (Linha-Ficheiro $fs.rececao $maxNome)) }
    if ($linhas.Count) { $texto = 'Teldra' + [Environment]::NewLine + ($linhas -join [Environment]::NewLine) }
    if ($v.pausaTelegram) {
      if (-not $modo) { $modo = 'up' }
      $texto += [Environment]::NewLine + (Txt 'Pausa pedida pelo Telegram' 'Paused by Telegram' '\u6309 Telegram \u8981\u6c42\u6682\u505c')
    }
  }
  if ($script:DicaAtual -ne $texto) { $script:DicaAtual = $texto; Por-Dica $texto }
  if ($modo -ne $script:ModoIcone) { $script:ModoIcone = $modo; $icone.Icon = $script:Icones[$modo] }
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itAbrir = $menu.Items.Add((Txt 'Abrir painel' 'Open panel' '\u6253\u5f00\u9762\u677f'))
$itAbrir.Font = New-Object System.Drawing.Font $itAbrir.Font, ([System.Drawing.FontStyle]::Bold)
$itFechar = $menu.Items.Add((Txt 'Fechar painel' 'Close panel' '\u5173\u95ed\u9762\u677f'))
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$itReiniciar = $menu.Items.Add((Txt 'Reiniciar o Teldra' 'Restart Teldra' '\u91cd\u542f Teldra'))
$itSair = $menu.Items.Add((Txt 'Sair do Teldra' 'Quit Teldra' '\u9000\u51fa Teldra'))
$itSair.ToolTipText = (Txt 'Desmonta os discos virtuais, fecha o painel e desliga o servidor' 'Unmounts the virtual disks, closes the panel and shuts down the server' '\u5378\u8f7d\u865a\u62df\u78c1\u76d8\u3001\u5173\u95ed\u9762\u677f\u5e76\u5173\u95ed\u670d\u52a1\u5668')

$itAbrir.add_Click({ Abrir-Painel })
$itFechar.add_Click({ Pedir '/_api/janela/fechar' | Out-Null })
$itReiniciar.add_Click({ $icone.Text = (Txt 'Teldra (a reiniciar...)' 'Teldra (restarting...)' 'Teldra\uff08\u6b63\u5728\u91cd\u542f...\uff09'); Pedir-Acao 'reiniciar' })
$itSair.add_Click({ $icone.Text = (Txt 'Teldra (a sair...)' 'Teldra (quitting...)' 'Teldra\uff08\u6b63\u5728\u9000\u51fa...\uff09'); Pedir-Acao 'sair' })
$menu.add_Opening({
  $itFechar.Enabled = [bool]($script:Estado -and $script:Estado.abertas -gt 0)
})
$icone.ContextMenuStrip = $menu
$icone.add_MouseClick({ param($s, $ev) if ($ev.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Abrir-Painel } })

# Vigia (cada segundo): sai quando o servidor termina; avisa uma vez quando a janela fecha e o Teldra fica
# aqui; mostra a velocidade de envio e rececao na dica e o selo de transferencias no icone.
$script:tinhaJanela = $false
$script:avisado = $false
$vigia = New-Object System.Windows.Forms.Timer
$vigia.Interval = 1000
$vigia.add_Tick({
  if (-not (Get-Process -Id $PidServidor -ErrorAction SilentlyContinue)) {
    $vigia.Stop(); $icone.Visible = $false; $icone.Dispose()
    [System.Windows.Forms.Application]::Exit()
    return
  }
  $ac = $script:Acao
  if ($ac) {
    if ($ac.tarefa.Status -eq 'RanToCompletion') { $script:Acao = $null }
    elseif (([DateTime]::UtcNow - $ac.desde).TotalSeconds -gt 10) { $script:Acao = $null; $vigia.Stop(); Forcar $ac.tipo; return }
  }
  $e = $null
  $pe = $script:PedidoEstado
  if ($pe -and $pe.IsCompleted) {
    $script:PedidoEstado = $null
    if ($pe.Status -eq 'RanToCompletion') { try { $e = $pe.Result | ConvertFrom-Json } catch {} }
    if ($e) { $script:Estado = $e; $script:UltimaResposta = [DateTime]::UtcNow }
  }
  if (-not $script:PedidoEstado) { $script:PedidoEstado = $http.GetStringAsync($base + '/_api/janela/estado') }
  if (-not $script:Acao -and -not ($script:Estado -and $script:Estado.aSair) -and ([DateTime]::UtcNow - $script:UltimaResposta).TotalSeconds -gt 10) {
    $t = (Txt ('Teldra (n' + $a + 'o responde...)') 'Teldra (not responding...)' 'Teldra\uff08\u6ca1\u6709\u54cd\u5e94...\uff09')
    if ($script:DicaAtual -ne $t) { $script:DicaAtual = $t; Por-Dica $t }
  }
  if ($e) {
    $aberta = $e.abertas -gt 0
    # Nao avisa quando o Teldra esta a sair ou a reiniciar, nem quando fechar o painel faz sair (so ao fechar o painel e ficar aqui)
    $ficaAqui = (-not $e.aSair) -and ($e.ficaNaBandeja -ne $false)
    if ($script:tinhaJanela -and -not $aberta -and -not $script:avisado -and $ficaAqui) {
      $script:avisado = $true
      $icone.ShowBalloonTip(4000, 'Teldra', (Txt ('O Teldra continua a funcionar aqui. Clique com o bot' + $a + 'o direito para sair ou voltar a abrir o painel.') 'Teldra keeps running here. Right-click to quit or to open the panel again.' 'Teldra \u4ecd\u5728\u8fd9\u91cc\u8fd0\u884c\u3002\u53f3\u952e\u5355\u51fb\u53ef\u9000\u51fa\u6216\u91cd\u65b0\u6253\u5f00\u9762\u677f\u3002'), [System.Windows.Forms.ToolTipIcon]::Info)
    }
    $script:tinhaJanela = $aberta
    # A sair ou a reiniciar, a dica fica com esse aviso.
    if (-not $e.aSair) { Atualizar-Velocidade $e.velocidade }
  }
})
$vigia.Start()
Write-Output 'Icone visivel na bandeja.'

[System.Windows.Forms.Application]::Run()
$icone.Visible = $false
$icone.Dispose()
