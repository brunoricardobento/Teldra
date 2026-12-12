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

function Api([string]$caminho, [string]$metodo = 'POST') {
  try {
    if ($metodo -eq 'GET') { return Invoke-RestMethod -Uri ($base + $caminho) -Headers $cab -Method Get -TimeoutSec 5 }
    return Invoke-RestMethod -Uri ($base + $caminho) -Headers $cab -Method Post -Body '{"origem":"menu da bandeja"}' -ContentType 'application/json' -TimeoutSec 10
  } catch { return $null }
}

# Icone desenhado aqui: quadrado azul arredondado com um T branco, como o da lateral.
function Novo-Icone {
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
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$icone = New-Object System.Windows.Forms.NotifyIcon
$ic = $null
try { $ic = Novo-Icone } catch { [Console]::Error.WriteLine('Icone desenhado falhou: ' + $_.Exception.Message) }
if (-not $ic) { $ic = [System.Drawing.SystemIcons]::Application }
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
  $e = Api '/_api/janela/estado' 'GET'
  if ($e -and $e.abertas -gt 0) {
    try { (New-Object -ComObject WScript.Shell).AppActivate('Teldra') | Out-Null } catch {}
  }
  Api '/_api/janela/abrir' | Out-Null
  $script:UltimoAbrir = [DateTime]::UtcNow
}

# Idioma: o servidor passa TELDRA_IDIOMA (pt, en ou zh); sem ele segue o idioma do Windows.
# O chines vai em \uXXXX (este ficheiro fica em ASCII, sem BOM) e e descodificado aqui.
$idi = $env:TELDRA_IDIOMA
if (-not $idi) { try { $c = (Get-UICulture).Name; $idi = if ($c -like 'pt*') { 'pt' } elseif ($c -like 'zh*') { 'zh' } else { 'en' } } catch { $idi = 'pt' } }
function Txt([string]$pt, [string]$en, [string]$zh) { if ($idi -eq 'zh' -and $zh) { [regex]::Unescape($zh) } elseif ($idi -eq 'en' -or $idi -eq 'zh') { $en } else { $pt } }

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itAbrir = $menu.Items.Add((Txt 'Abrir painel' 'Open panel' '\u6253\u5f00\u9762\u677f'))
$itAbrir.Font = New-Object System.Drawing.Font $itAbrir.Font, ([System.Drawing.FontStyle]::Bold)
$itFechar = $menu.Items.Add((Txt 'Fechar painel' 'Close panel' '\u5173\u95ed\u9762\u677f'))
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$itReiniciar = $menu.Items.Add((Txt 'Reiniciar o Teldra' 'Restart Teldra' '\u91cd\u542f Teldra'))
$itSair = $menu.Items.Add((Txt 'Sair do Teldra' 'Quit Teldra' '\u9000\u51fa Teldra'))
$itSair.ToolTipText = (Txt 'Desmonta os discos virtuais, fecha o painel e desliga o servidor' 'Unmounts the virtual disks, closes the panel and shuts down the server' '\u5378\u8f7d\u865a\u62df\u78c1\u76d8\u3001\u5173\u95ed\u9762\u677f\u5e76\u5173\u95ed\u670d\u52a1\u5668')

$itAbrir.add_Click({ Abrir-Painel })
$itFechar.add_Click({ Api '/_api/janela/fechar' | Out-Null })
$itReiniciar.add_Click({ $icone.Text = (Txt 'Teldra (a reiniciar...)' 'Teldra (restarting...)' 'Teldra\uff08\u6b63\u5728\u91cd\u542f...\uff09'); Api '/_api/servidor/reiniciar' | Out-Null })
$itSair.add_Click({ $icone.Text = (Txt 'Teldra (a sair...)' 'Teldra (quitting...)' 'Teldra\uff08\u6b63\u5728\u9000\u51fa...\uff09'); Api '/_api/servidor/sair' | Out-Null })
$menu.add_Opening({
  $e = Api '/_api/janela/estado' 'GET'
  $itFechar.Enabled = [bool]($e -and $e.abertas -gt 0)
})
$icone.ContextMenuStrip = $menu
$icone.add_MouseClick({ param($s, $ev) if ($ev.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Abrir-Painel } })

# Vigia: sai quando o servidor termina; avisa uma vez quando a janela fecha e o Teldra fica aqui.
$script:tinhaJanela = $false
$script:avisado = $false
$vigia = New-Object System.Windows.Forms.Timer
$vigia.Interval = 2000
$vigia.add_Tick({
  if (-not (Get-Process -Id $PidServidor -ErrorAction SilentlyContinue)) {
    $vigia.Stop(); $icone.Visible = $false; $icone.Dispose()
    [System.Windows.Forms.Application]::Exit()
    return
  }
  $e = Api '/_api/janela/estado' 'GET'
  if ($e) {
    $aberta = $e.abertas -gt 0
    # Nao avisa quando o Teldra esta a sair ou a reiniciar, nem quando fechar o painel faz sair (so ao fechar o painel e ficar aqui)
    $ficaAqui = (-not $e.aSair) -and ($e.ficaNaBandeja -ne $false)
    if ($script:tinhaJanela -and -not $aberta -and -not $script:avisado -and $ficaAqui) {
      $script:avisado = $true
      $icone.ShowBalloonTip(4000, 'Teldra', (Txt ('O Teldra continua a funcionar aqui. Clique com o bot' + $a + 'o direito para sair ou voltar a abrir o painel.') 'Teldra keeps running here. Right-click to quit or to open the panel again.' 'Teldra \u4ecd\u5728\u8fd9\u91cc\u8fd0\u884c\u3002\u53f3\u952e\u5355\u51fb\u53ef\u9000\u51fa\u6216\u91cd\u65b0\u6253\u5f00\u9762\u677f\u3002'), [System.Windows.Forms.ToolTipIcon]::Info)
    }
    $script:tinhaJanela = $aberta
  }
})
$vigia.Start()
Write-Output 'Icone visivel na bandeja.'

[System.Windows.Forms.Application]::Run()
$icone.Visible = $false
$icone.Dispose()
