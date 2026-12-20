'use strict';
/**
 * Gestor multiplataforma de montagem rclone (Windows WinFsp + Linux fuse3)
 * e abertura da interface Web em modo janela dedicada (--app).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const envios = require('./envios');

/** Porta TCP livre em 127.0.0.1 (para o rc do rclone, que o painel usa para ler a fila de envios). */
function portaLivre() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
const { obterLetrasEmUsoWindowsAsync } = require('./system-settings');

function encontrarRclone() {
  if (process.platform === 'win32') {
    const candidatos = [
      path.join(__dirname, '..', 'vendor', 'rclone.exe'),
      'C:\\Program Files\\Xerife TeleDisco\\resources\\vendor\\rclone.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Xerife TeleDisco', 'resources', 'vendor', 'rclone.exe'),
      'rclone.exe',
      'rclone',
    ];
    for (const c of candidatos) {
      if (c.includes('\\') && fs.existsSync(c)) return c;
      if (!c.includes('\\')) {
        const r = spawnSync(c, ['version'], { encoding: 'utf8', windowsHide: true });
        if (r.status === 0) return c;
      }
    }
    return null;
  }
  const embutido = path.join(__dirname, '..', 'vendor', 'rclone');
  if (fs.existsSync(embutido)) return embutido;
  const r = spawnSync('rclone', ['version'], { encoding: 'utf8' });
  return r.status === 0 ? 'rclone' : null;
}

async function escolherLetraLivreWindows(preferida = 'M:', excluir = []) {
  const emUso = await obterLetrasEmUsoWindowsAsync();
  for (const ex of excluir || []) {
    const normEx = String(ex || '').toUpperCase().replace(/\\+$/, '');
    if (normEx) emUso.add(normEx.endsWith(':') ? normEx : normEx + ':');
  }
  const letras = [preferida.replace(/\\+$/, ''), 'M:', 'G:', 'N:', 'O:', 'P:', 'Q:', 'R:', 'S:', 'T:', 'U:', 'V:', 'W:', 'X:', 'H:', 'I:', 'J:', 'K:', 'L:'];
  const vistas = new Set();
  for (const raw of letras) {
    if (!raw) continue;
    const l = raw.toUpperCase().endsWith(':') ? raw.toUpperCase() : raw.toUpperCase() + ':';
    if (vistas.has(l)) continue;
    vistas.add(l);
    if (!emUso.has(l)) return l;
  }
  return null;
}

async function resolverPontoMontagem(ponto, { preferLetter = 'M:', defaultLinuxDir = path.join(os.homedir(), 'Teldra'), excludeLetters = [] } = {}) {
  if (process.platform === 'win32') {
    if (!ponto || ponto === 'auto') {
      const livre = await escolherLetraLivreWindows(preferLetter, excludeLetters);
      if (!livre) throw new Error('Nenhuma letra de unidade livre encontrada.');
      return livre;
    }
    const clean = String(ponto).trim().replace(/\\+$/, '');
    if (/^[A-Za-z]:?$/.test(clean)) {
      const l = clean.toUpperCase().endsWith(':') ? clean.toUpperCase() : clean.toUpperCase() + ':';
      const emUso = await obterLetrasEmUsoWindowsAsync();
      if (emUso.has(l)) throw new Error(`A unidade ${l} já está em uso.`);
      return l;
    }
    return path.resolve(clean);
  }
  // Linux / Unix
  const raw = (!ponto || ponto === 'auto') ? defaultLinuxDir : ponto;
  return raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : path.resolve(raw);
}

/**
 * Rótulo do volume no Windows (o nome que o Explorador mostra ao lado da letra, «Nome (T:)»).
 * O Windows não aceita \\ / : * ? " < > | nos rótulos e o WinFsp corta-os a 32 caracteres.
 */
function rotuloVolume(nome, reserva = 'Teldra') {
  const r = String(nome || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 32).trim();
  return r || reserva;
}

/** Nome de pasta seguro no Linux para um disco (o Nemo mostra o nome da pasta onde o disco está montado). */
function nomePastaLinux(nome, reserva = 'Teldra') {
  const r = String(nome || '').replace(/[\/\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim();
  return r || reserva;
}

/**
 * Pasta onde montar um disco no Linux: ~/<nome>. Se já existir uma pasta com esse nome que não está
 * vazia e não é um disco montado (uma pasta do utilizador), usa «~/<nome> (Teldra)», para nunca a tapar.
 */
function pastaLivreLinux(nome, { casa = os.homedir(), reserva = 'Teldra' } = {}) {
  const base = nomePastaLinux(nome, reserva);
  const candidatos = [base, `${base} (Teldra)`, `${base} (Teldra 2)`, `${base} (Teldra 3)`];
  for (const n of candidatos) {
    const p = path.join(casa, n);
    if (!fs.existsSync(p) || linuxJaMontado(p)) return p;
    try { if (fs.statSync(p).isDirectory() && fs.readdirSync(p).length === 0) return p; } catch {}
  }
  return path.join(casa, `${base} (Teldra ${Date.now()})`);
}

function linuxJaMontado(caminho) {
  try {
    const alvo = path.resolve(caminho);
    const mounts = fs.readFileSync('/proc/mounts', 'utf8');
    return mounts.split('\n').some((line) => {
      const mp = (line.split(' ')[1] || '').replace(/\\040/g, ' ');
      return mp && path.resolve(mp) === alvo;
    });
  } catch {
    return false;
  }
}

/** Erros que o Linux dá ao tocar num ponto de montagem FUSE cujo processo (rclone) já morreu. */
const ERROS_PONTO_MORTO = new Set(['ENOTCONN', 'EIO', 'ESTALE', 'ECONNABORTED']);

/** true se `caminho` é uma montagem FUSE morta (ficou de uma sessão anterior do rclone que acabou mal). */
function linuxPontoMorto(caminho, { stat = fs.statSync } = {}) {
  try { stat(caminho); return false; } catch (e) { return ERROS_PONTO_MORTO.has(e && e.code); }
}

/** Desmonta à força (lazy) um ponto de montagem no Linux: fusermount3 -uz, fusermount -uz, umount -l. */
function desmontarForcadoLinux(caminho, { executar = spawnSync, montado = linuxJaMontado } = {}) {
  const tentativas = [['fusermount3', ['-uz', caminho]], ['fusermount', ['-uz', caminho]], ['umount', ['-l', caminho]]];
  for (const [cmd, args] of tentativas) {
    try { executar(cmd, args, { stdio: 'ignore' }); } catch {}
    if (!montado(caminho)) return true;
  }
  return !montado(caminho);
}

/**
 * Antes de montar no Linux: se a pasta é um ponto de montagem morto (stat/mkdir dão ENOTCONN),
 * desmonta-o para a pasta voltar a ser utilizável. Devolve true se limpou alguma coisa.
 */
function limparPontoMortoLinux(caminho, { log, stat, executar, montado } = {}) {
  if (!linuxPontoMorto(caminho, { stat })) return false;
  if (log) log(`${caminho} ficou montado de uma sessão anterior que terminou mal; a desmontar…`);
  const ok = desmontarForcadoLinux(caminho, { executar, montado });
  if (!ok || linuxPontoMorto(caminho, { stat })) {
    throw new Error(`${caminho} ficou preso de uma sessão anterior e não foi possível desmontá-lo. Corra no terminal: fusermount -uz "${caminho}"`);
  }
  return true;
}

/** Caminhos onde o instalador oficial do WinFsp deixa a DLL (64 e 32 bits). */
function caminhosWinFsp(env = process.env) {
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = env.ProgramFiles || 'C:\\Program Files';
  return [path.join(pf86, 'WinFsp', 'bin', 'winfsp-x64.dll'), path.join(pf, 'WinFsp', 'bin', 'winfsp-x64.dll')];
}

/**
 * Sem WinFsp o rclone não consegue criar o disco no Windows (auditoria M5).
 * Devolve null se está tudo bem (ou se não é Windows), senão a mensagem a mostrar.
 */
function faltaWinFsp({ platform = process.platform, existe = fs.existsSync, env = process.env, appDir = path.join(__dirname, '..') } = {}) {
  if (platform !== 'win32') return null;
  if (caminhosWinFsp(env).some((p) => existe(p))) return null;
  const msi = path.join(appDir, 'vendor', 'winfsp.msi');
  return existe(msi)
    ? `O WinFsp não está instalado e sem ele não há disco no Windows. Instale-o com ${msi} (ou feche o Teldra e abra Iniciar-Teldra-Windows.bat, que se oferece para o instalar). A janela web continua a funcionar.`
    : 'O WinFsp não está instalado e sem ele não há disco no Windows. Instale-o de https://winfsp.dev/rel/ e volte a abrir o Teldra. A janela web continua a funcionar.';
}

async function montarComRclone({
  porta,
  token,
  ponto,
  dadosDir,
  log,
  cacheOpts,
  remoteName = 'teldra',
  davSubPath = '',
  volname = 'Teldra',
  cacheSubDir = '',
  perfil = '',
  preferLetter = 'M:',
  defaultLinuxDir = path.join(os.homedir(), 'Teldra'),
  excludeLetters = [],
}) {
  const rclone = encontrarRclone();
  if (rclone && /Xerife TeleDisco/i.test(rclone) && typeof log === 'function') {
    // Funciona, mas depende de outro programa: se for desinstalado, deixa de haver disco (auditoria B7).
    log(`Aviso: a usar o rclone do Xerife TeleDisco (${rclone}). Ponha um rclone.exe em vendor\\ para não depender dele.`);
  }
  if (!rclone) {
    throw new Error(process.platform === 'win32'
      ? 'rclone.exe não encontrado (verifique 01_Atual\\vendor\\rclone.exe ou adicione rclone ao PATH).'
      : 'rclone não encontrado. Instale com: sudo apt install rclone fuse3');
  }
  const semWinFsp = faltaWinFsp();
  if (semWinFsp) throw new Error(semWinFsp);
  const alvo = await resolverPontoMontagem(ponto, { preferLetter, defaultLinuxDir, excludeLetters });
  const confName = remoteName === 'teldra' ? 'rclone.conf' : `rclone-${remoteName}.conf`;
  const arqConf = path.join(dadosDir, confName);
  const cacheDir = cacheSubDir ? path.join(dadosDir, 'cache', cacheSubDir) : path.join(dadosDir, 'cache');
  const vfsMaxSize = (cacheOpts && cacheOpts.vfsMaxSize) || '1G';
  const vfsMaxAge = (cacheOpts && cacheOpts.vfsMaxAge) || '5m';
  fs.mkdirSync(dadosDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  // Uploads left over from a previous session wait for the user's choice instead of going up by themselves.
  try { require('./cache-manager').reterPendentes(cacheDir, log); } catch {}

  let criouPasta = false;
  if (process.platform !== 'win32') {
    limparPontoMortoLinux(alvo, { log });
    criouPasta = !fs.existsSync(alvo);
    try {
      fs.mkdirSync(alvo, { recursive: true });
    } catch (e) {
      if (!ERROS_PONTO_MORTO.has(e && e.code)) throw e;
      // Ponto morto que o stat não apanhou: desmontar à força e tentar outra vez.
      desmontarForcadoLinux(alvo);
      fs.mkdirSync(alvo, { recursive: true });
    }
    if (linuxJaMontado(alvo)) throw new Error(`${alvo} já está montado.`);
  }

  const subClean = davSubPath ? ('/' + String(davSubPath).replace(/^\/+|\/+$/g, '')) : '';
  const davUrl = `http://127.0.0.1:${porta}${subClean}`;

  // Gera config via `config create` (connection-strings inline falham no rclone >= 1.7x)
  const cp = spawnSync(rclone, [
    '--config', arqConf, 'config', 'create', '--non-interactive', '--no-obscure',
    remoteName, 'webdav',
    `url=${davUrl}`,
    'vendor=other',
    `bearer_token=${token}`,
  ], { encoding: 'utf8', windowsHide: true });
  if (cp.status !== 0) {
    throw new Error(`rclone config create falhou: ${(cp.stderr || cp.stdout || '').trim()}`);
  }

  const args = [
    '--config', arqConf,
    'mount', `${remoteName}:`, alvo,
    '--vfs-cache-mode', 'writes',
    '--vfs-cache-max-size', vfsMaxSize,
    '--vfs-cache-max-age', vfsMaxAge,
    '--vfs-cache-poll-interval', '1m',
    '--vfs-write-back', '2s',
    // Google Drive: cada leitura vai à Internet. O Nemo (Linux) e o Explorador abrem muitos ficheiros só para
    // ler o início (tipo do ficheiro, miniaturas). Com blocos pequenos e sem leitura antecipada, cada uma
    // custa uns KB em vez de 16 MB + 16 MB de buffer, que antes entupiam a ligação e prendiam o explorador.
    // O bloco duplica a cada leitura seguida, por isso um vídeo continua a correr bem.
    '--vfs-read-chunk-size', perfil === 'gdrive' ? '1M' : '16M',
    '--vfs-read-chunk-size-limit', '128M',
    ...(perfil === 'gdrive' ? ['--buffer-size', '0'] : []),
    '--dir-cache-time', perfil === 'gdrive' ? '1m' : '15s',
    '--poll-interval', '0',
    '--no-checksum',
    '--cache-dir', cacheDir,
    '--volname', volname,
    '--log-level', 'NOTICE',
    // The Teldra only answers a PUT once the file is in Telegram/Drive, which can take hours for a big file.
    // With rclone's default 5 min response timeout, rclone gave up, sent a DELETE (the copy went to the
    // Recycle Bin) and uploaded the same file again, in a loop (Tech2AI report, 17/12: an 8.44 GB .iso).
    '--timeout', '24h',
  ];
  // rc só em 127.0.0.1 e com palavra-passe: o servidor lê daqui a fila de envios (vfs/queue).
  let rc = null;
  try {
    rc = { porta: await portaLivre(), user: 'teldra', pass: crypto.randomBytes(12).toString('hex') };
    args.push('--rc', '--rc-addr', `127.0.0.1:${rc.porta}`, '--rc-user', rc.user, '--rc-pass', rc.pass);
  } catch { rc = null; }
  if (process.platform === 'win32') {
    args.push('-o', 'FileSystemName=Teldra');
  }

  const proc = spawn(rclone, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let err = '';
  proc.stderr.on('data', (d) => {
    const s = d.toString();
    err += s;
    if (err.length > 4000) err = err.slice(-4000);
  });

  const falhou = new Promise((_, rej) => {
    proc.once('exit', (code) => {
      rej(new Error(`rclone saiu (${code}): ${err.trim().split('\n').slice(-2).join(' | ')}`));
    });
  });

  const pronto = (async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      let ok = false;
      if (process.platform === 'win32') {
        if (/^[A-Za-z]:$/.test(alvo)) {
          const emUso = await obterLetrasEmUsoWindowsAsync();
          ok = emUso.has(alvo.toUpperCase());
        } else {
          ok = fs.existsSync(alvo);
        }
      } else {
        ok = linuxJaMontado(alvo);
      }
      if (ok) {
        const m = { proc, ponto: alvo, rclone, remoteName, volname, rc, desmontar: () => { envios.retirarMontagem(m); desmontarRclone(proc, alvo, { apagarPasta: criouPasta }); } };
        envios.registarMontagem(m);
        registarPid(dadosDir, proc.pid, alvo);
        proc.once('exit', () => { envios.retirarMontagem(m); retirarPid(dadosDir, proc.pid); });
        return m;
      }
    }
    throw new Error(`Timeout à espera da montagem do disco virtual. ${err.trim()}`);
  })();

  const res = await Promise.race([pronto, falhou]);
  if (log) log(`Unidade virtual "${volname}" montada em ${res.ponto}.`);
  return res;
}

// ---------- Montagens órfãs ----------
// Cada rclone lançado fica em dados/montagens-rclone.json. Se o Teldra fechar sem desmontar (falha, fim do
// processo à força), o próximo arranque encontra-os aí e desmonta-os, para não ficar uma letra pendurada.
const ARQ_PIDS = 'montagens-rclone.json';
function lerPids(dadosDir) {
  try { const v = JSON.parse(fs.readFileSync(path.join(dadosDir, ARQ_PIDS), 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}
function gravarPids(dadosDir, lista) {
  try {
    if (lista.length) fs.writeFileSync(path.join(dadosDir, ARQ_PIDS), JSON.stringify(lista));
    else fs.rmSync(path.join(dadosDir, ARQ_PIDS), { force: true });
  } catch {}
}
function registarPid(dadosDir, pid, ponto) {
  if (!dadosDir || !pid) return;
  gravarPids(dadosDir, lerPids(dadosDir).filter((x) => x.pid !== pid).concat([{ pid, ponto }]));
}
function retirarPid(dadosDir, pid) {
  if (!dadosDir || !pid) return;
  gravarPids(dadosDir, lerPids(dadosDir).filter((x) => x.pid !== pid));
}
/** O processo pid ainda é um rclone? (o número pode ter sido reaproveitado por outro programa) */
function ehRcloneVivo(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform === 'win32') {
    const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true });
    return /rclone/i.test(String(r.stdout || ''));
  }
  try { return /rclone/i.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return false; }
}
/** No arranque: desmonta os rclone que uma sessão anterior do Teldra deixou montados. Devolve os pontos limpos. */
function limparMontagensOrfas(dadosDir, log) {
  const lista = lerPids(dadosDir);
  const limpos = [];
  for (const x of lista) {
    if (!x || !x.pid || !ehRcloneVivo(x.pid)) continue;
    try {
      desmontarRclone({ pid: x.pid, killed: false, kill: (sig) => process.kill(x.pid, sig) }, x.ponto);
      limpos.push(x.ponto || String(x.pid));
    } catch {}
  }
  gravarPids(dadosDir, []);
  if (limpos.length && log) log(`Montagem(ns) órfã(s) de uma sessão anterior desmontada(s): ${limpos.join(', ')}.`);
  return limpos;
}

function desmontarRclone(proc, alvo, { apagarPasta = false } = {}) {
  if (process.platform !== 'win32' && alvo) {
    try { spawnSync('fusermount3', ['-u', alvo], { stdio: 'ignore' }); } catch {}
    try { spawnSync('fusermount', ['-u', alvo], { stdio: 'ignore' }); } catch {}
    // Ocupado (um programa tem lá ficheiros abertos)? Desmontagem lazy, para não ficar um ponto morto.
    if (linuxJaMontado(alvo)) desmontarForcadoLinux(alvo);
  }
  if (proc && !proc.killed) {
    try { proc.kill('SIGTERM'); } catch {}
    if (process.platform === 'win32' && proc.pid) {
      try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
    }
  }
  // Linux: a pasta que o Teldra criou para o disco sai da pasta pessoal (só se estiver vazia e já desmontada).
  // Feito logo a seguir ao fusermount (síncrono), antes de uma eventual remontagem voltar a criar a pasta.
  if (apagarPasta && process.platform !== 'win32' && alvo) {
    try { if (!linuxJaMontado(alvo) && fs.readdirSync(alvo).length === 0) fs.rmdirSync(alvo); } catch {}
  }
}

/** Abre a interface Web como janela dedicada (--app) no Edge/Chrome/Chromium, ou navegador padrão. */
function abrirJanelaApp(url) {
  try {
    if (process.platform === 'win32') {
      const browsers = [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ];
      const exe = browsers.find((b) => b && fs.existsSync(b));
      if (exe) {
        const child = spawn(exe, [`--app=${url}`, '--window-size=1220,780'], { detached: true, stdio: 'ignore', windowsHide: false });
        child.unref();
        return true;
      }
      const fb = spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process '${url.replace(/'/g, "''")}'`], { detached: true, stdio: 'ignore', windowsHide: true });
      fb.unref();
      return true;
    }
    // Linux (Ubuntu, Debian e derivados)
    const linuxBrowsers = ['chromium', 'chromium-browser', 'google-chrome', 'brave-browser', 'microsoft-edge'];
    for (const b of linuxBrowsers) {
      const chk = spawnSync('which', [b], { encoding: 'utf8' });
      if (chk.status === 0 && chk.stdout.trim()) {
        const child = spawn(chk.stdout.trim(), [`--app=${url}`, '--window-size=1220,780'], { detached: true, stdio: 'ignore' });
        child.unref();
        return true;
      }
    }
    const fb = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    fb.unref();
    return true;
  } catch {
    return false;
  }
}

module.exports = { limparMontagensOrfas, lerPids, linuxPontoMorto, limparPontoMortoLinux, desmontarForcadoLinux, rotuloVolume, nomePastaLinux, pastaLivreLinux, faltaWinFsp, encontrarRclone, resolverPontoMontagem, montarComRclone, desmontarRclone, abrirJanelaApp };
