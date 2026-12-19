'use strict';
/**
 * Janela do painel e ícone na bandeja de notificações.
 *
 * A janela é o Edge/Chrome/Chromium do sistema em modo --app, com um perfil próprio
 * (dados/janela). Assim o processo do navegador é só do Teldra: pode ser
 * fechado sem tocar nas outras janelas do utilizador, e o Parar-Teldra
 * encontra-o pela linha de comandos.
 *
 * A bandeja é um pequeno programa à parte (PowerShell no Windows, Python+GTK
 * no Linux) que lê dados/servidor.json, fala com o servidor pela API local e
 * termina sozinho quando o servidor termina.
 */
const fs = require('fs');
const { IDIOMAS, linguaDe } = require('./idiomas');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const NAVEGADORES_WIN = () => [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
];
const NAVEGADORES_LINUX = ['chromium', 'chromium-browser', 'google-chrome', 'brave-browser', 'microsoft-edge'];


function encontrarNavegador() {
  if (process.platform === 'win32') return NAVEGADORES_WIN().find((b) => b && fs.existsSync(b)) || '';
  for (const b of NAVEGADORES_LINUX) {
    const r = spawnSync('which', [b], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return '';
}

/** Argumentos de uma janela --app com o perfil próprio do Teldra. */
function argumentosJanela(url, perfil, plataforma = process.platform) {
  const args = [
    `--app=${url}`,
    `--user-data-dir=${perfil}`,
    '--window-size=1240,800',
    '--no-first-run',
    '--no-default-browser-check',
    // An upload dragged onto the panel is sent by this window. Covered, minimised or in the background, the
    // browser must not slow it down, freeze it or put it to sleep (that cut a 20 GB upload, 17/12).
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
  ];
  // Linux: o Chromium não usa a placa gráfica para descodificar vídeo sem pedir (VA-API). Sem isto um 1080p
  // é todo descodificado no processador e, num PC fraco, a imagem atrasa-se em relação ao som.
  // Os nomes mudaram entre versões do Chromium; os que a versão não conhece são ignorados. Não se força a
  // placa (sem --ignore-gpu-blocklist): se o Chromium a tiver na lista negra, fica como estava.
  if (plataforma === 'linux') {
    args.push('--enable-features=AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,VaapiVideoDecodeLinuxGL,VaapiVideoDecoder');
  }
  return args;
}

/** Abre o painel numa janela própria (Edge/Chrome em modo --app). Sem eles, abre no navegador padrão. */
function abrirJanelaPainel(url, dadosDir) {
  const perfil = path.join(dadosDir, 'janela');
  try { fs.mkdirSync(perfil, { recursive: true }); } catch {}
  return abrirNoNavegadorDoSistema(url, perfil);
}

/** Edge/Chrome em modo --app com o perfil próprio; sem eles, o navegador padrão. */
function abrirNoNavegadorDoSistema(url, perfil) {
  const exe = encontrarNavegador();
  try {
    if (exe) {
      spawn(exe, argumentosJanela(url, perfil), { detached: true, stdio: 'ignore', windowsHide: false }).unref();
      return { ok: true, dedicada: true };
    }
    if (process.platform === 'win32') {
      spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process '${url.replace(/'/g, "''")}'`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    return { ok: true, dedicada: false };
  } catch (e) {
    return { ok: false, erro: e.message };
  }
}

/**
 * Traz para a frente a janela do painel que já está aberta. No Linux o window.focus() da página não
 * chega (o gestor de janelas ignora-o), por isso usa o wmctrl ou, sem ele, o xdotool, se houver.
 * No Windows a bandeja já o faz (AppActivate). Sem nenhum, fica o pedido de foco à página.
 */
async function focarJanelaPainel(titulo = 'Teldra', plataforma = process.platform) {
  if (plataforma !== 'linux') return false;
  if (await correr('wmctrl', ['-a', titulo], 3000, true)) return true;
  return correr('xdotool', ['search', '--onlyvisible', '--name', titulo, 'windowactivate'], 3000, true);
}

/**
 * Fecha a janela do painel: só os processos do navegador com o perfil
 * dados/janela. Primeiro pede para fechar (como o X); com `forcar`, mata.
 */
function correr(cmd, args, limiteMs, exigirSucesso = false) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(cmd, args, { stdio: 'ignore', windowsHide: true }); } catch { return resolve(false); }
    const t = setTimeout(() => { try { p.kill(); } catch {} resolve(false); }, limiteMs);
    p.on('error', () => { clearTimeout(t); resolve(false); });
    p.on('exit', (c) => { clearTimeout(t); resolve(exigirSucesso ? c === 0 : true); });
  });
}

/** Argumentos do pkill para os processos com o perfil da janela (o caminho entra como texto, não como regex). */
function argumentosPkill(perfil) {
  const padrao = `--user-data-dir=${perfil}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return ['-f', '--', `${padrao}( |$)`];
}

async function fecharJanelaPainel(dadosDir, { forcar = false } = {}) {
  const perfil = path.join(dadosDir, 'janela');
  try {
    if (process.platform === 'win32') {
      const filtro = perfil.replace(/'/g, "''");
      const ps = `$ErrorActionPreference='SilentlyContinue'; `
        + `$p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*--user-data-dir=' + '${filtro}' + '*') }; `
        + `$p | Where-Object { $_.CommandLine -notlike '*--type=*' } | ForEach-Object { taskkill /PID $_.ProcessId ${forcar ? '/T /F' : ''} | Out-Null }; `
        + (forcar ? '' : `Start-Sleep -Milliseconds 2500; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*--user-data-dir=' + '${filtro}' + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; `)
        + `exit 0`;
      await correr('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 15000);
    } else {
      // O padrão começa por «--»: sem o «--» antes, o pkill toma-o por uma opção e não fecha nada.
      // Como no Windows: primeiro pede para fechar (TERM) e, se ao fim de 2,5 s ainda houver, mata.
      const args = argumentosPkill(perfil);
      if (forcar) await correr('pkill', ['-KILL', ...args], 5000);
      else {
        await correr('pkill', ['-TERM', ...args], 5000);
        await new Promise((r) => setTimeout(r, 2500));
        await correr('pkill', ['-KILL', ...args], 5000);
      }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, erro: e.message };
  }
}

/** Arranca o ícone da bandeja. Devolve o processo, ou null se o sistema não o suportar. */
/** Idioma da bandeja: uma das 8 línguas (src/idiomas.js). Com «auto» segue o idioma do sistema (Intl ou LANG). */
function idiomaBandeja(pref) {
  if (IDIOMAS.includes(pref)) return pref;
  let l = '';
  try { l = Intl.DateTimeFormat().resolvedOptions().locale || ''; } catch {}
  if (!l || l === 'en-US-u-va-posix') l = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || l;
  return linguaDe(l);
}

function iniciarBandeja(raizApp, log, dadosDir = path.join(raizApp, 'dados'), idioma = 'auto') {
  const env = Object.assign({}, process.env, { TELDRA_IDIOMA: idiomaBandeja(idioma) });
  const registar = (p) => {
    const linhas = (b) => String(b).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((l) => { if (log) log('[Bandeja] ' + l); });
    if (p.stdout) p.stdout.on('data', linhas);
    if (p.stderr) p.stderr.on('data', linhas);
    p.on('error', (e) => { if (log) log('[Bandeja] Não arrancou: ' + e.message); });
    p.on('exit', (c) => { if (log) log('[Bandeja] Terminou (código ' + c + ').'); });
    return p;
  };
  try {
    if (process.platform === 'win32') {
      const script = path.join(raizApp, 'scripts', 'bandeja-windows.ps1');
      if (!fs.existsSync(script)) return null;
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script, '-Raiz', raizApp, '-PidServidor', String(process.pid), '-Dados', dadosDir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
      return registar(p);
    }
    if (process.platform === 'linux' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
      const script = path.join(raizApp, 'scripts', 'bandeja-linux.py');
      if (!fs.existsSync(script)) return null;
      const p = spawn('python3', [script, raizApp, String(process.pid), dadosDir], { stdio: ['ignore', 'pipe', 'pipe'], env });
      return registar(p);
    }
  } catch {}
  return null;
}

module.exports = { abrirJanelaPainel, fecharJanelaPainel, focarJanelaPainel, iniciarBandeja, idiomaBandeja, argumentosJanela, argumentosPkill, encontrarNavegador };
