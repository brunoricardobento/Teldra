#!/usr/bin/env node
'use strict';
/**
 * Constrói os instaladores do Teldra, a partir do Windows ou do Linux. Sem argumentos, pergunta o que construir
 * (tecla da opção; Enter = resposta por omissão; Esc = pergunta anterior, ou sair na primeira).
 * Para correr sem perguntas:
 *   --windows | --linux | --os-dois     sistema (por omissão, o sistema onde corre)
 *   --com-deps | --sem-deps             com ou sem o ffmpeg (por omissão, com)
 *   --total                             com o ffmpeg e, no Windows, também o instalador leve (os 4 da release)
 *   --forcar                            refaz os .deb de dependências mesmo que já existam em dist/
 *   --sim                               aceita as respostas por omissão sem perguntar
 * Linux: dist/teldra_<versão>_amd64.deb (+ teldra-ffmpeg com dependências; sem dpkg, escritos aqui).
 * Windows: dist/Teldra-Setup-<versão>.exe com dependências, ou Teldra-Setup-<versão>-light.exe sem elas
 *   (Inno Setup; no Linux pelo Wine). O leve atualiza o Teldra e mantém o ffmpeg já instalado.
 * Também aceita linux|windows|todos como primeiro argumento (forma antiga).
 * Opção: --node=v26.14.0 para fixar a versão do Node (por omissão, a última LTS).
 * O painel abre no Edge/Chrome do sistema: a janela própria (Electron) saiu a 05/12 por falhar em Windows reduzidos.
 * Precisa de internet na 1.ª vez (o que se descarrega fica em 03_Instaladores/dist/_cache, com o hash conferido).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

// Esta pasta (03_Instaladores) só tem o que é dos instaladores; o Teldra que vai nos pacotes está em 01_Atual
const APP = path.resolve(__dirname, '..', '01_Atual');
const DIST = path.join(__dirname, 'dist');
const CACHE = path.join(DIST, '_cache');
const VER = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
// Debian sorts 3.18.0-beta1 after 3.18.0; with ~ the final version installs over the test one
const DEB_VER = VER.replace(/-beta/, '~beta');
const RCLONE_VER = 'v1.76.0';
const RCLONE_BASE = `https://github.com/rclone/rclone/releases/download/${RCLONE_VER}`;
// ffmpeg/ffprobe (GPL, versão partilhada: executáveis pequenos + bibliotecas), dos builds do BtbN
const FFMPEG_VER = '8.1';
// O teldra-ffmpeg só precisa de /opt/teldra (existe desde a 3.7.0). Dependência mínima, nunca exata:
// assim os dois pacotes instalam-se um a um, por qualquer ordem, mesmo com versões diferentes.
const TELDRA_MIN_FFMPEG = '3.7.0';
const FFMPEG_BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
const NO_WINDOWS = process.platform === 'win32';

let JSZip;
try { JSZip = require(path.join(APP, 'node_modules', 'jszip')); } catch { JSZip = null; }

const log = (...a) => console.log(...a);
function falha(msg) { const e = new Error(msg); e.teldra = true; throw e; }

// ---------------------------------------------------------------- downloads
async function obterTexto(url) {
  const r = await fetch(url);
  if (!r.ok) falha(`Falhou o download de ${url} (HTTP ${r.status}).`);
  return r.text();
}
async function descarregar(url, destino, somasUrl) {
  if (fs.existsSync(destino)) return destino;
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  log('A descarregar ' + path.basename(destino) + '...');
  const r = await fetch(url);
  if (!r.ok) falha(`Falhou o download de ${url} (HTTP ${r.status}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (somasUrl) {
    const somas = await obterTexto(somasUrl);
    const nome = path.basename(destino);
    const linha = somas.split(/\r?\n/).find((l) => (l.trim().split(/\s+/)[1] || '').replace(/^\*/, '') === nome);
    const esperado = linha ? linha.trim().split(/\s+/)[0].toLowerCase() : '';
    const real = crypto.createHash('sha256').update(buf).digest('hex');
    if (!esperado || esperado !== real) falha(`Hash de ${nome} não confere.`);
  }
  fs.writeFileSync(destino, buf);
  return destino;
}
async function versaoNode() {
  const arg = process.argv.find((a) => a.startsWith('--node='));
  if (arg) { const v = arg.slice(7); return v.startsWith('v') ? v : 'v' + v; }
  const idx = JSON.parse(await obterTexto('https://nodejs.org/dist/index.json'));
  return idx.find((x) => x.lts).version;
}
async function lerZip(ficheiro) {
  if (!JSZip) falha('Falta o node_modules (corre npm install na pasta 01_Atual).');
  return JSZip.loadAsync(fs.readFileSync(ficheiro));
}

// ---------------------------------------------------------------- ffmpeg
/** Descarrega e extrai o ffmpeg para dist/_cache. Devolve { bin, lib, licenca } com caminhos de ficheiros. */
async function obterFfmpeg(sistema) {
  const nome = `ffmpeg-n${FFMPEG_VER}-latest-${sistema === 'windows' ? 'win64' : 'linux64'}-gpl-shared-${FFMPEG_VER}`;
  const ext = sistema === 'windows' ? '.zip' : '.tar.xz';
  const arq = await descarregar(`${FFMPEG_BASE}/${nome}${ext}`, path.join(CACHE, nome + ext), `${FFMPEG_BASE}/checksums.sha256`);
  const dir = path.join(CACHE, nome);
  const exe = sistema === 'windows' ? '.exe' : '';
  if (!fs.existsSync(path.join(dir, 'bin', 'ffprobe' + exe))) {
    log('A extrair o ffmpeg...');
    if (ext === '.zip') {
      const z = await lerZip(arq);
      for (const [n, f] of Object.entries(z.files)) {
        if (f.dir || !/\/(bin\/[^/]+|LICENSE\.txt)$/.test(n)) continue;
        const dest = path.join(CACHE, n);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, await f.async('nodebuffer'));
      }
    } else {
      // O tar do sistema lê .xz (Linux e Windows 10+). As ligações simbólicas não interessam: usam-se os ficheiros reais.
      spawnSync('tar', ['-xJf', arq, '-C', CACHE], { stdio: 'ignore' });
    }
  }
  const binDir = path.join(dir, 'bin');
  const bin = ['ffmpeg', 'ffprobe'].map((n) => path.join(binDir, n + exe));
  if (!bin.every((f) => fs.existsSync(f))) falha('Não consegui extrair o ffmpeg (' + nome + ').');
  if (sistema === 'windows') for (const f of fs.readdirSync(binDir)) if (/\.dll$/i.test(f)) bin.push(path.join(binDir, f));
  const lib = [];
  const libDir = path.join(dir, 'lib');
  if (sistema !== 'windows' && fs.existsSync(libDir)) {
    for (const f of fs.readdirSync(libDir)) {
      const m = /^(.+\.so\.\d+)\.\d+\.\d+$/.exec(f); // ficheiro real: libX.so.MAIOR.m.p -> fica com o nome libX.so.MAIOR
      if (m && fs.lstatSync(path.join(libDir, f)).isFile()) lib.push([path.join(libDir, f), m[1]]);
    }
  }
  return { bin, lib, licenca: path.join(dir, 'LICENSE.txt') };
}

// ---------------------------------------------------------------- tar (ler e escrever)
function lerTarGz(ficheiro, quero) {
  const buf = zlib.gunzipSync(fs.readFileSync(ficheiro));
  const out = {};
  let off = 0, nomeLongo = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const campo = (a, b) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    let nome = campo(0, 100);
    const prefixo = campo(345, 500);
    if (prefixo && campo(257, 263).startsWith('ustar')) nome = prefixo + '/' + nome;
    const tam = parseInt(campo(124, 136).trim() || '0', 8);
    const tipo = String.fromCharCode(h[156] || 48);
    const dados = buf.subarray(off + 512, off + 512 + tam);
    off += 512 + Math.ceil(tam / 512) * 512;
    if (tipo === 'L') { nomeLongo = dados.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (tipo === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(dados.toString('utf8')); if (m) nomeLongo = m[1]; continue; }
    if (nomeLongo) { nome = nomeLongo; nomeLongo = null; }
    if (quero.includes(nome)) out[nome] = Buffer.from(dados);
  }
  return out;
}

class Tar {
  constructor() { this.partes = []; }
  _cabecalho(nome, tam, modo, tipo) {
    const h = Buffer.alloc(512);
    const escrever = (s, a, len) => h.write(s, a, Math.min(len, Buffer.byteLength(s)), 'utf8');
    const octal = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
    escrever(nome.slice(0, 100), 0, 100);
    escrever(octal(modo, 8), 100, 8);
    escrever(octal(0, 8), 108, 8);
    escrever(octal(0, 8), 116, 8);
    escrever(octal(tam, 12), 124, 12);
    escrever(octal(Math.floor(Date.now() / 1000), 12), 136, 12);
    h.fill(32, 148, 156);
    h[156] = tipo.charCodeAt(0);
    escrever('ustar  \0', 257, 8);
    escrever('root', 265, 32);
    escrever('root', 297, 32);
    let soma = 0; for (const b of h) soma += b;
    escrever(soma.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    return h;
  }
  _juntar(nome, dados, modo, tipo) {
    if (Buffer.byteLength(nome) > 100) {
      const n = Buffer.from(nome + '\0');
      this.partes.push(this._cabecalho('././@LongLink', n.length, 0o644, 'L'), n, Buffer.alloc((512 - (n.length % 512)) % 512));
    }
    this.partes.push(this._cabecalho(nome, dados.length, modo, tipo), dados, Buffer.alloc((512 - (dados.length % 512)) % 512));
  }
  pasta(nome) { this._juntar(nome.endsWith('/') ? nome : nome + '/', Buffer.alloc(0), 0o755, '5'); }
  ficheiro(nome, dados, modo = 0o644) { this._juntar(nome, Buffer.isBuffer(dados) ? dados : Buffer.from(dados), modo, '0'); }
  gz() { return zlib.gzipSync(Buffer.concat([...this.partes, Buffer.alloc(1024)]), { level: 9 }); }
}

function ar(membros) {
  const partes = [Buffer.from('!<arch>\n')];
  const t = String(Math.floor(Date.now() / 1000));
  for (const [nome, dados] of membros) {
    const h = nome.padEnd(16) + t.padEnd(12) + '0'.padEnd(6) + '0'.padEnd(6) + '100644'.padEnd(8) + String(dados.length).padEnd(10) + '`\n';
    partes.push(Buffer.from(h, 'ascii'), dados);
    if (dados.length % 2) partes.push(Buffer.from('\n'));
  }
  return Buffer.concat(partes);
}

// ---------------------------------------------------------------- árvore da app
const COMUNS = ['server.js', 'package.json', 'package-lock.json', 'README.md', 'GUIA-DE-USO.md', 'src', 'scripts', 'node_modules'];
function listar(base, rel = '') {
  const abs = path.join(base, rel);
  if (fs.statSync(abs).isFile()) return [rel];
  const out = [];
  for (const n of fs.readdirSync(abs).sort()) out.push(...listar(base, rel ? path.join(rel, n) : n));
  return out;
}
function verificarBase() {
  if (!fs.existsSync(path.join(APP, 'node_modules'))) falha('Falta o node_modules (corre npm install na pasta 01_Atual).');
}
// Os instaladores não levam a chave da API do Telegram: cada utilizador mete a sua no primeiro arranque
const CHAVE = /(^|[\\/])chave-api\.dat$/;
// O es5-ext (telegram → websocket → es5-ext) traz um _postinstall.js com uma mensagem política para fusos russos.
// O Teldra não o usa, e o Dr.Web marca-o (JS.Siggen5.44590), por isso não entra nos pacotes.
const POSTINSTALL_ES5EXT = /(^|[\\/])node_modules[\\/]es5-ext[\\/]_postinstall\.js$/;
// Files inside node_modules that Teldra never loads: source maps, type declarations, browser builds and test data of
// the dependencies, and native modules for other systems. Leaving them out also keeps the light .exe under the
// 50 MB that Microsoft accepts for reviewing a false antivirus alarm. Licences and READMEs stay.
const UNUSED = [
  /[\\/]node_modules[\\/].*\.(map|d\.ts|d\.mts|d\.cts)$/,
  /[\\/]node_modules[\\/]xlsx[\\/](xlsx\.mjs|dist[\\/](?!cpexcel\.js$|LICENSE$).*)$/,
  /[\\/]node_modules[\\/]mammoth[\\/](mammoth\.browser(\.min)?\.js|test[\\/].*)$/,
  /[\\/]node_modules[\\/]pngjs[\\/](browser\.js|coverage[\\/].*)$/,
  /[\\/]node_modules[\\/](jszip|pako)[\\/]dist[\\/]/,
];
const PREBUILDS = { linux: 'linux-x64', windows: 'win32-x64' };
/** True when a dependency file (path relative to 01_Atual) is not needed on that system. */
function unusedFile(rel, sistema) {
  const r = path.sep + rel;
  const nativo = /[\\/]node_modules[\\/].*[\\/]prebuilds[\\/]([^\\/]+)[\\/]/.exec(r);
  return (!!nativo && nativo[1] !== PREBUILDS[sistema]) || UNUSED.some((x) => x.test(r));
}
const FORA = {
  linux: /^scripts[\\/](.*\.ps1|.*\.vbs|instalar-mint\.sh|empacotar-linux\.sh|teldra\.service)$/,
  windows: /^scripts[\\/](bandeja-linux\.py|.*\.sh|teldra\.service|empacotar-windows\.ps1)$/,
};
const LANCADORES = {
  linux: ['Iniciar-Teldra-Linux.sh', 'Parar-Teldra-Linux.sh', 'Criar-Atalho-Linux.sh'],
  windows: ['Iniciar-Teldra-Windows.bat', 'Parar-Teldra-Windows.bat'],
};
/** Ficheiros de `app` (01_Atual) que entram no pacote de cada sistema, em caminhos relativos. */
function ficheirosDaApp(sistema, app = APP) {
  return [...COMUNS, ...LANCADORES[sistema]]
    .filter((it) => fs.existsSync(path.join(app, it)))
    .flatMap((it) => listar(app, it))
    .filter((rel) => !FORA[sistema].test(rel) && !CHAVE.test(rel) && !POSTINSTALL_ES5EXT.test(rel) && !unusedFile(rel, sistema));
}

// ---------------------------------------------------------------- .deb
/** Escreve um .deb a partir de [[destino, dados, modo]] e dos campos do control. */
function escreverDeb(ficheiro, entradas, control, scripts = {}) {
  const tar = new Tar();
  const pastas = new Set();
  tar.pasta('.');
  for (const [destino, dados, modo] of entradas) {
    const partes = destino.split('/'); partes.pop();
    for (let i = 1; i <= partes.length; i++) {
      const d = partes.slice(0, i).join('/');
      if (d && d !== '.' && !pastas.has(d)) { pastas.add(d); tar.pasta(d); }
    }
    tar.ficheiro(destino, dados, modo || 0o644);
  }
  const dataGz = tar.gz();
  const tamKb = Math.ceil(entradas.reduce((t, e) => t + (Buffer.isBuffer(e[1]) ? e[1].length : Buffer.byteLength(e[1])), 0) / 1024);
  const ctl = new Tar();
  ctl.pasta('.');
  ctl.ficheiro('./control', [...control.slice(0, 1), `Version: ${DEB_VER}`, 'Architecture: amd64', 'Maintainer: Bruno Bento <teldra@localhost>', `Installed-Size: ${tamKb}`, ...control.slice(1), ''].join('\n'));
  for (const [nome, corpo] of Object.entries(scripts)) ctl.ficheiro('./' + nome, corpo, 0o755);
  fs.writeFileSync(ficheiro, ar([['debian-binary', Buffer.from('2.0\n')], ['control.tar.gz', ctl.gz()], ['data.tar.gz', dataGz]]));
  log('Pronto: ' + ficheiro);
  return ficheiro;
}

/** Dois pacotes: teldra (obrigatório) e teldra-ffmpeg (opcional). */
/** Os .deb de dependências desta versão que já estão em dist/ (para reutilizar). */
function debsDependencias() {
  return [`teldra-ffmpeg_${VER}_amd64.deb`].map((n) => path.join(DIST, n));
}

async function construirDeb({ deps = true, reutilizar = false } = {}) {
  verificarBase();
  log(`\n== Teldra ${VER}: pacotes Linux (.deb) ==`);
  const nodeV = await versaoNode();
  const nodeNome = `node-${nodeV}-linux-x64`;
  const nodeTgz = await descarregar(`https://nodejs.org/dist/${nodeV}/${nodeNome}.tar.gz`, path.join(CACHE, nodeNome + '.tar.gz'), `https://nodejs.org/dist/${nodeV}/SHASUMS256.txt`);
  const rcNome = `rclone-${RCLONE_VER}-linux-amd64`;
  const rcZip = await descarregar(`${RCLONE_BASE}/${rcNome}.zip`, path.join(CACHE, rcNome + '.zip'), `${RCLONE_BASE}/SHA256SUMS`);
  const nodeFich = lerTarGz(nodeTgz, [`${nodeNome}/bin/node`, `${nodeNome}/LICENSE`]);
  if (!nodeFich[`${nodeNome}/bin/node`]) falha('Não encontrei o node dentro do arquivo do Node.');
  const rclone = await (await lerZip(rcZip)).file(`${rcNome}/rclone`).async('nodebuffer');
  const fazerDeps = deps && !reutilizar;
  const ff = fazerDeps ? await obterFfmpeg('linux') : null;
  const textoLinux = (b) => Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n'));
  const O = './opt/teldra/';

  // 1) teldra
  const base = [];
  for (const rel of ficheirosDaApp('linux')) {
    const relU = rel.split(path.sep).join('/');
    let dados = fs.readFileSync(path.join(APP, rel));
    const exec = /\.(sh|py)$/.test(relU);
    if (exec) dados = textoLinux(dados);
    base.push([O + relU, dados, exec ? 0o755 : 0o644]);
  }
  base.push([O + 'node/bin/node', nodeFich[`${nodeNome}/bin/node`], 0o755]);
  base.push([O + 'vendor/rclone', rclone, 0o755]);
  if (nodeFich[`${nodeNome}/LICENSE`]) base.push([O + 'licencas/LICENSE-node.txt', nodeFich[`${nodeNome}/LICENSE`]]);
  for (const f of fs.readdirSync(path.join(__dirname, 'licencas'))) base.push([O + 'licencas/' + f, fs.readFileSync(path.join(__dirname, 'licencas', f))]);
  base.push([O + 'instalado.txt', `Teldra ${VER} instalado pelo pacote .deb. Dados em ~/.local/share/teldra.\n`]);
  base.push(['./usr/bin/teldra', '#!/bin/sh\nexec /opt/teldra/Iniciar-Teldra-Linux.sh "$@"\n', 0o755]);
  base.push(['./usr/share/applications/teldra.desktop', [
    '[Desktop Entry]', 'Type=Application', 'Name=Teldra', 'Comment=Telegram and Google Drive as a disk', 'Comment[pt]=Telegram e Google Drive como disco',
    'Exec=/opt/teldra/Iniciar-Teldra-Linux.sh', 'Path=/opt/teldra', 'Icon=folder-remote', 'Terminal=false',
    'Categories=Utility;Network;FileTools;', ''].join('\n')]);
  const feitos = [];
  feitos.push(['Linux (.deb)', escreverDeb(path.join(DIST, `teldra_${VER}_amd64.deb`), base, [
    'Package: teldra', 'Section: utils', 'Priority: optional',
    'Depends: fuse3, libc6 (>= 2.28)', 'Recommends: teldra-ffmpeg, python3-gi, xdg-utils, xclip, wmctrl',
    // A janela própria (pacote teldra-navegador) saiu: instalar este pacote tira a antiga
    'Conflicts: teldra-navegador', 'Replaces: teldra-navegador',
    // A descrição dos pacotes .deb vai em inglês, como é costume no Debian (o painel escolhe o idioma sozinho)
    'Description: Telegram (TeleDrive format) and Google Drive as a disk',
    ' Teldra mounts Telegram and Google Drive as local disks with rclone',
    ' and FUSE. It ships with Node and rclone built in. ffmpeg comes in the',
    ' teldra-ffmpeg package (optional). The panel opens in the system browser',
    ' (Portuguese or English). Each user\'s data stays in ~/.local/share/teldra',
    ' and is never deleted by uninstalling.'], {
    postinst: '#!/bin/sh\nset -e\ncommand -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true\nexit 0\n',
    prerm: '#!/bin/sh\nset -e\nif pgrep -f "/opt/teldra/server.js" >/dev/null 2>&1; then\n  pkill -TERM -f "/opt/teldra/server.js" || true\n  sleep 3\nfi\nexit 0\n',
    postrm: '#!/bin/sh\nset -e\nif [ "$1" = "remove" ] || [ "$1" = "purge" ]; then\n  case "${LANG:-}" in\n    pt*) echo "Teldra removido. Os dados de cada utilizador ficaram em ~/.local/share/teldra."\n         echo "Para os apagar: rm -rf ~/.local/share/teldra" ;;\n    *) echo "Teldra removed. Each user\'s data was kept in ~/.local/share/teldra."\n       echo "To delete it: rm -rf ~/.local/share/teldra" ;;\n  esac\nfi\nexit 0\n',
  })]);
  if (!deps) return feitos;
  if (reutilizar) {
    for (const f of debsDependencias()) { log('Reutilizado (já existia): ' + f); feitos.push(['Linux (.deb, reutilizado)', f]); }
    return feitos;
  }

  // 2) teldra-ffmpeg
  const ffE = [];
  for (const f of ff.bin) ffE.push([O + 'vendor/ffmpeg/bin/' + path.basename(f), fs.readFileSync(f), 0o755]);
  for (const [f, nome] of ff.lib) ffE.push([O + 'vendor/ffmpeg/lib/' + nome, fs.readFileSync(f), 0o644]);
  if (fs.existsSync(ff.licenca)) ffE.push([O + 'vendor/ffmpeg/LICENSE-ffmpeg.txt', fs.readFileSync(ff.licenca)]);
  feitos.push(['Linux (.deb)', escreverDeb(path.join(DIST, `teldra-ffmpeg_${VER}_amd64.deb`), ffE, [
    'Package: teldra-ffmpeg', 'Section: video', 'Priority: optional', `Depends: teldra (>= ${TELDRA_MIN_FFMPEG})`,
    'Description: FFmpeg for Teldra (embedded subtitles, audio and conversion)',
    ' ffmpeg and ffprobe (GPL v3, BtbN builds) only for Teldra, in /opt/teldra/vendor/ffmpeg.'])]);

  return feitos;
}

// ---------------------------------------------------------------- .exe (Inno Setup)
function correr(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.error) return { ok: false, erro: r.error.message };
  return { ok: r.status === 0, status: r.status };
}
function procurarIscc() {
  const raizes = [];
  if (NO_WINDOWS) {
    raizes.push(process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'));
  } else {
    const c = path.join(process.env.WINEPREFIX || path.join(os.homedir(), '.wine'), 'drive_c');
    raizes.push(path.join(c, 'Program Files (x86)'), path.join(c, 'Program Files'), path.join(c, 'users', os.userInfo().username, 'AppData', 'Local', 'Programs'));
  }
  for (const r of raizes.filter(Boolean)) {
    if (!fs.existsSync(r)) continue;
    for (const d of fs.readdirSync(r).filter((n) => /^Inno Setup/i.test(n)).sort().reverse()) {
      const p = path.join(r, d, 'ISCC.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
function temComando(c) { return spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0; }
async function garantirIscc() {
  let iscc = procurarIscc();
  if (iscc) return iscc;
  if (NO_WINDOWS) {
    log('Inno Setup não encontrado. A instalar com o winget...');
    correr('winget', ['install', '--id', 'JRSoftware.InnoSetup', '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements']);
  } else {
    if (!temComando('wine')) falha('No Linux o instalador Windows faz-se com o Wine. Instala-o com: sudo apt install wine   e volta a correr.');
    const is = await descarregar('https://jrsoftware.org/download.php/is.exe', path.join(CACHE, 'innosetup.exe'));
    log('A instalar o Inno Setup dentro do Wine (só na 1.ª vez)...');
    correr('wine', [is, '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER']);
  }
  iscc = procurarIscc();
  if (!iscc) falha('Não encontrei o Inno Setup. Instala-o de https://jrsoftware.org/isdl.php e volta a correr.');
  return iscc;
}
function caminhoWin(p) {
  if (NO_WINDOWS) return p;
  const r = spawnSync('winepath', ['-w', p], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'Z:' + p.replace(/\//g, '\\');
}

async function construirExe({ deps = true } = {}) {
  verificarBase();
  log(`\n== Teldra ${VER}: instalador Windows (.exe${deps ? '' : ', leve: sem ffmpeg'}) ==`);
  for (const f of ['winfsp.msi', 'LICENSE-winfsp.txt']) {
    if (!fs.existsSync(path.join(APP, 'vendor', f))) falha(`Falta vendor/${f}. Copia a pasta vendor do PC Windows para aqui.`);
  }
  const nodeV = await versaoNode();
  const nodeNome = `node-${nodeV}-win-x64`;
  const nodeZip = await descarregar(`https://nodejs.org/dist/${nodeV}/${nodeNome}.zip`, path.join(CACHE, nodeNome + '.zip'), `https://nodejs.org/dist/${nodeV}/SHASUMS256.txt`);
  let rcloneExe = path.join(APP, 'vendor', 'rclone.exe');
  if (!fs.existsSync(rcloneExe)) {
    const rcNome = `rclone-${RCLONE_VER}-windows-amd64`;
    const z = await lerZip(await descarregar(`${RCLONE_BASE}/${rcNome}.zip`, path.join(CACHE, rcNome + '.zip'), `${RCLONE_BASE}/SHA256SUMS`));
    rcloneExe = path.join(CACHE, 'rclone.exe');
    fs.writeFileSync(rcloneExe, await z.file(`${rcNome}/rclone.exe`).async('nodebuffer'));
  }
  const ff = deps ? await obterFfmpeg('windows') : null;
  const iscc = await garantirIscc();

  const raiz = path.join(DIST, '_stage-windows');
  fs.rmSync(raiz, { recursive: true, force: true });
  const stage = path.join(raiz, 'app'); // o ffmpeg fica à parte: é um componente que se pode escolher
  for (const rel of ficheirosDaApp('windows')) {
    const dest = path.join(stage, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(APP, rel), dest);
  }
  for (const d of ['vendor', 'node', 'licencas']) fs.mkdirSync(path.join(stage, d), { recursive: true });
  fs.copyFileSync(rcloneExe, path.join(stage, 'vendor', 'rclone.exe'));
  fs.copyFileSync(path.join(APP, 'vendor', 'winfsp.msi'), path.join(stage, 'vendor', 'winfsp.msi'));
  // Modo só Teldra (só na versão instalada do Windows): vive em 03_Instaladores e vai para scripts\
  fs.copyFileSync(path.join(__dirname, 'modo-so-teldra.ps1'), path.join(stage, 'scripts', 'modo-so-teldra.ps1'));
  if (deps) {
    fs.mkdirSync(path.join(raiz, 'ffmpeg', 'bin'), { recursive: true });
    for (const f of ff.bin) fs.copyFileSync(f, path.join(raiz, 'ffmpeg', 'bin', path.basename(f)));
    if (fs.existsSync(ff.licenca)) fs.copyFileSync(ff.licenca, path.join(raiz, 'ffmpeg', 'LICENSE-ffmpeg.txt'));
  }
  const z = await lerZip(nodeZip);
  fs.writeFileSync(path.join(stage, 'node', 'node.exe'), await z.file(`${nodeNome}/node.exe`).async('nodebuffer'));
  const lic = z.file(`${nodeNome}/LICENSE`);
  if (lic) fs.writeFileSync(path.join(stage, 'licencas', 'LICENSE-node.txt'), await lic.async('nodebuffer'));
  fs.copyFileSync(path.join(APP, 'vendor', 'LICENSE-winfsp.txt'), path.join(stage, 'licencas', 'LICENSE-winfsp.txt'));
  for (const f of fs.readdirSync(path.join(__dirname, 'licencas'))) fs.copyFileSync(path.join(__dirname, 'licencas', f), path.join(stage, 'licencas', f));
  fs.writeFileSync(path.join(stage, 'instalado.txt'), `Teldra ${VER} instalado pelo instalador Windows. Dados em %LOCALAPPDATA%\\Teldra.\r\n`);

  const args = [`/DAppVer=${VER}`, `/DStage=${caminhoWin(raiz)}`, `/DSaida=${caminhoWin(DIST)}`, ...(deps ? [] : ['/DSemDeps=1']), caminhoWin(path.join(__dirname, 'teldra.iss'))];
  const r = NO_WINDOWS ? correr(iscc, args) : correr('wine', [iscc, ...args]);
  if (!r.ok) falha('O Inno Setup falhou' + (r.erro ? ': ' + r.erro : ` (código ${r.status}).`));
  fs.rmSync(raiz, { recursive: true, force: true });
  const exe = path.join(DIST, `Teldra-Setup-${VER}${deps ? '' : '-light'}.exe`);
  log('Pronto: ' + exe);
  return exe;
}

// ---------------------------------------------------------------- perguntas
const ARGS = process.argv.slice(2);
const temArg = (...f) => f.some((x) => ARGS.includes(x));

// Esc numa pergunta: volta à anterior; na primeira, sai (sem erro, a janela fecha sozinha)
const VOLTAR = Symbol('voltar');

/** Lê uma tecla em modo raw: número da opção, Enter = omissão, Esc = voltar, Ctrl+C = sair. */
function lerTecla() {
  return new Promise((resolve) => {
    const entrada = process.stdin;
    entrada.setRawMode(true);
    entrada.resume();
    entrada.setEncoding('utf8');
    const ao = (k) => {
      entrada.removeListener('data', ao);
      entrada.setRawMode(false);
      entrada.pause();
      resolve(k);
    };
    entrada.on('data', ao);
  });
}
async function perguntar(texto, opcoes, omissao, primeira) {
  log('\n' + texto);
  opcoes.forEach((o, i) => log(`  ${i + 1}) ${o[1]}${i === omissao ? '   [Enter]' : ''}`));
  log(primeira ? '  Esc) Sair' : '  Esc) Voltar atrás');
  let mostrar = true;
  for (;;) {
    if (mostrar) process.stdout.write('Escolha: ');
    mostrar = true;
    const k = await lerTecla();
    if (k === '\u0003') { process.stdout.write('\n'); process.exit(130); }   // Ctrl+C
    if (k === '\u001b') { process.stdout.write(primeira ? 'Esc (sair)\n' : 'Esc (voltar)\n'); return VOLTAR; }
    if (k === '\r' || k === '\n') { log(String(omissao + 1)); return opcoes[omissao][0]; }
    const n = Number(k);
    if (Number.isInteger(n) && n >= 1 && n <= opcoes.length) { log(k); return opcoes[n - 1][0]; }
    // Setas e outras teclas especiais chegam como sequências que começam por Esc: ignoram-se em silêncio
    if (k.startsWith('\u001b')) { mostrar = false; continue; }
    log(`\nPrime um número de 1 a ${opcoes.length}, Enter ou Esc.`);
  }
}

/** Decide o que construir: pelos argumentos, ou perguntando (Enter = omissão, Esc = voltar). Sem terminal, usa as omissões. */
async function escolherOpcoes() {
  const interativo = !!process.stdin.isTTY && typeof process.stdin.setRawMode === 'function' && !temArg('--sim');
  const antigo = (ARGS.find((a) => !a.startsWith('--')) || '').toLowerCase();
  if (antigo && !['linux', 'windows', 'todos'].includes(antigo)) falha('Argumento desconhecido: ' + antigo + '. Vê as opções no início de 03_Instaladores/construir.js.');
  const argSistema = temArg('--os-dois', '--todos') ? 'todos' : temArg('--linux') ? 'linux' : temArg('--windows') ? 'windows' : (antigo || null);
  const argTotal = temArg('--total');
  const argDeps = argTotal ? true : temArg('--sem-deps') ? false : temArg('--com-deps') ? true : null;
  const omissaoSistema = NO_WINDOWS ? 'windows' : 'linux';
  const r = { sistema: argSistema || omissaoSistema, deps: argDeps === null ? true : argDeps, leve: argTotal, reutilizar: false };
  // Passos que só existem se a resposta não veio nos argumentos; cada um diz se se aplica
  const passos = [
    {
      aplica: () => !argSistema,
      fazer: (p) => perguntar('Que instaladores queres construir?', [['windows', 'Windows (.exe)'], ['linux', 'Linux (.deb)'], ['todos', 'Os dois']], omissaoSistema === 'windows' ? 0 : 1, p),
      guardar: (v) => { r.sistema = v; },
    },
    {
      aplica: () => argDeps === null,
      // «Total» (pedido do Bruno, 15/12): os 4 ficheiros da release de uma vez (o .exe completo, o -light.exe e os 2 .deb)
      fazer: (p) => perguntar('O que entra?', [['so', 'Só o Teldra (rápido)'], ['deps', 'O Teldra e as dependências (ffmpeg)'],
        ...(r.sistema !== 'linux' ? [['total', 'Total: o Teldra, as dependências (ffmpeg) e o instalador leve para Windows']] : [])], 1, p),
      guardar: (v) => { r.deps = v !== 'so'; r.leve = v === 'total'; },
    },
    {
      aplica: () => r.deps && r.sistema !== 'windows' && !temArg('--forcar') && debsDependencias().every((f) => fs.existsSync(f)),
      fazer: (p) => perguntar(`O pacote de dependências ${VER} (teldra-ffmpeg) já existe em dist.`, [['sim', 'Reutilizá-los (rápido)'], ['nao', 'Refazê-los']], 0, p),
      guardar: (v) => { r.reutilizar = v === 'sim'; },
      semPergunta: () => { r.reutilizar = true; },
    },
  ];
  if (!interativo) {
    for (const p of passos) if (p.semPergunta && p.aplica()) p.semPergunta();
    return r;
  }
  const feitos = [];   // índices dos passos respondidos, para o Esc saber para onde voltar
  let i = 0;
  while (i < passos.length) {
    const p = passos[i];
    if (!p.aplica()) { i++; continue; }
    const v = await p.fazer(feitos.length === 0);
    if (v === VOLTAR) {
      if (!feitos.length) { log('Nada foi construído.'); process.exit(0); }
      i = feitos.pop();
      continue;
    }
    p.guardar(v);
    feitos.push(i);
    i++;
  }
  return r;
}

// ---------------------------------------------------------------- principal
async function principal() {
  const { sistema: alvo, deps, leve, reutilizar } = await escolherOpcoes();
  log(`\nA construir: ${alvo === 'todos' ? 'Windows e Linux' : (alvo === 'linux' ? 'Linux' : 'Windows')}, ${deps ? 'com dependências' + (reutilizar ? ' (reutiliza os .deb que já existem)' : '') : 'só o Teldra'}${deps && leve && alvo !== 'linux' ? ' + instalador leve para Windows' : ''}.`);
  fs.mkdirSync(CACHE, { recursive: true });
  const feitos = [], avisos = [];
  if (alvo === 'linux' || alvo === 'todos') feitos.push(...await construirDeb({ deps, reutilizar }));
  if (alvo === 'windows' || alvo === 'todos') {
    if (alvo === 'todos' && !NO_WINDOWS && !temComando('wine')) {
      avisos.push('Instalador Windows não construído: no Linux precisa do Wine (sudo apt install wine). Ou constrói-o no Windows.');
    } else {
      feitos.push(['Windows (.exe)', await construirExe({ deps })]);
      if (deps && leve) feitos.push(['Windows leve (.exe)', await construirExe({ deps: false })]);
    }
  }
  if (!deps && alvo !== 'windows') avisos.push('Sem dependências: o .deb do ffmpeg não foi feito. Se já o tiveres instalado, fica como está.');
  if (!deps && alvo !== 'linux') avisos.push('O instalador leve atualiza o Teldra e mantém o ffmpeg que já estiver instalado.');
  log('\n===== Instaladores prontos =====');
  for (const [nome, f] of feitos) log(`  ${nome}: ${f}`);
  for (const a of avisos) log('  [AVISO] ' + a);
  if (alvo !== 'windows') {
    log(deps
      ? `  Linux: tudo com  sudo apt install ./teldra_${VER}_amd64.deb ./teldra-ffmpeg_${VER}_amd64.deb\n         (o segundo é opcional)`
      : `  Linux: sudo apt install ./teldra_${VER}_amd64.deb`);
  }
  // Dá tempo para ler o resumo antes de a janela fechar sozinha
  if (process.stdout.isTTY) await new Promise((r) => setTimeout(r, 8000));
}

module.exports = { ficheirosDaApp, POSTINSTALL_ES5EXT, unusedFile };
if (require.main === module) {
  principal().catch((e) => {
    console.error('\n[ERRO] ' + (e.teldra ? e.message : (e.stack || e.message)));
    process.exit(1);
  });
}
