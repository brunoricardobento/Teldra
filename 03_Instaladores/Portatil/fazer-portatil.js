#!/usr/bin/env node
'use strict';
/**
 * Faz o Teldra portátil (pasta pronta a correr, num .zip), a partir do Windows ou do Linux.
 * Pergunta o sistema e se o zip vai vazio (por omissão) ou com os teus dados (01_Atual/dados).
 * Resultado em 03_Instaladores/Portatil/saida/. Para correr sem perguntas:
 *   --windows | --linux       sistema (por omissão, o sistema onde corre)
 *   --vazio | --com-dados     sem dados (omissão) ou com a pasta dados/ (sessões, tokens e chaves: não partilhar!)
 *   --sim                     aceita as respostas por omissão sem perguntar
 * O zip vazio não leva a chave da API do Telegram (chave-api.dat): cada um mete a sua no primeiro arranque.
 */
const fs = require('fs');
const path = require('path');

const { POSTINSTALL_ES5EXT } = require('../construir.js');

const APP = path.resolve(__dirname, '..', '..', '01_Atual');
const SAIDA = path.join(__dirname, 'saida');
const VER = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
const NO_WINDOWS = process.platform === 'win32';
const ARGS = process.argv.slice(2);
const temArg = (...f) => f.some((x) => ARGS.includes(x));
const log = (...a) => console.log(...a);
function falha(msg) { const e = new Error(msg); e.teldra = true; throw e; }

let JSZip;
try { JSZip = require(path.join(APP, 'node_modules', 'jszip')); } catch { falha('Falta o node_modules (corre npm install na pasta 01_Atual).'); }

// O que entra (relativo a 01_Atual). node_modules vai sempre: sem ele o portátil não arranca.
const ITENS = ['server.js', 'package.json', 'package-lock.json', 'README.md', 'GUIA-DE-USO.md', 'src', 'scripts', 'tests', 'node_modules', 'vendor', 'node'];
const ITENS_SO = {
  windows: ['Iniciar-Teldra-Windows.bat', 'Parar-Teldra-Windows.bat', 'Criar-Atalho-Windows.bat'],
  linux: ['Iniciar-Teldra-Linux.sh', 'Parar-Teldra-Linux.sh', 'Criar-Atalho-Linux.sh', 'Instalar-Linux.sh'],
};
// Ficheiros do outro sistema que não fazem falta
const FORA = {
  windows: /(^scripts[\\/](.*\.sh|bandeja-linux\.py|teldra\.service)$)|(^vendor[\\/]rclone$)|(^node[\\/]bin[\\/])/,
  linux: /(^scripts[\\/](.*\.ps1|.*\.vbs)$)|(^vendor[\\/].*\.(exe|msi|dll)$)|(^node[\\/]node\.exe$)/,
};
const CHAVE = /(^|[\\/])chave-api\.dat$/;
// Com dados: o que se refaz sozinho fica de fora (cache, prévias, temporários, perfil da janela, registos, estado do servidor)
const DADOS_FORA = /^dados[\\/]((cache|previas|temp|janela)([\\/]|$)|servidor\.json$|.*\.log$)/;

function listar(base, rel = '') {
  const abs = path.join(base, rel);
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return [];
  if (st.isFile()) return [rel];
  const out = [];
  for (const n of fs.readdirSync(abs).sort()) out.push(...listar(base, rel ? path.join(rel, n) : n));
  return out;
}

// Uma só interface e uma fila de linhas: respostas escritas antes da pergunta não se perdem
let _rl = null, _fila = [], _espera = null;
function proximaLinha() {
  if (!_rl) {
    _rl = require('readline').createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    _rl.on('line', (l) => { if (_espera) { const f = _espera; _espera = null; f(l); } else _fila.push(l); });
    _rl.on('close', () => { if (_espera) { const f = _espera; _espera = null; f(''); } });
  }
  if (_fila.length) return Promise.resolve(_fila.shift());
  return new Promise((r) => { _espera = r; });
}
async function perguntar(texto, opcoes, omissao) {
  log('\n' + texto);
  opcoes.forEach((o, i) => log(`  ${i + 1}) ${o[1]}${i === omissao ? '   [Enter]' : ''}`));
  for (;;) {
    process.stdout.write('Escolha: ');
    const t = String(await proximaLinha()).trim();
    if (!t) return opcoes[omissao][0];
    const n = Number(t);
    if (Number.isInteger(n) && n >= 1 && n <= opcoes.length) return opcoes[n - 1][0];
    log(`Responde com um número de 1 a ${opcoes.length}, ou Enter.`);
  }
}

(async () => {
  const interativo = !!process.stdin.isTTY && !temArg('--sim');
  let sistema = temArg('--windows') ? 'windows' : temArg('--linux') ? 'linux' : null;
  if (!sistema) {
    sistema = interativo
      ? await perguntar('Para que sistema é o portátil?', [['windows', 'Windows'], ['linux', 'Linux']], NO_WINDOWS ? 0 : 1)
      : (NO_WINDOWS ? 'windows' : 'linux');
  }
  let comDados = temArg('--com-dados') ? true : temArg('--vazio') ? false : null;
  if (comDados === null) {
    comDados = interativo
      ? await perguntar('O zip vai vazio ou com os teus dados?', [['vazio', 'Vazio: sem contas, sem chaves (para dar a outra pessoa ou começar do zero)'], ['dados', 'Com os meus dados (sessão do Telegram, Google Drive, chaves e definições)']], 0) === 'dados'
      : false;
  }
  if (comDados) {
    log('\n  ┌──────────────────────────────────────────────────────────────────┐');
    log('  │ ATENÇÃO: este zip leva a sessão do Telegram, os tokens do Google, │');
    log('  │ as chaves de encriptação e a chave da API. Quem o tiver entra nas │');
    log('  │ tuas contas. É só para ti: não o partilhes nem o ponhas na nuvem. │');
    log('  └──────────────────────────────────────────────────────────────────┘');
    if (!fs.existsSync(path.join(APP, 'dados'))) falha('Não há pasta 01_Atual/dados neste PC (na versão instalada os dados ficam noutro sítio).');
  }
  if (_rl) { _rl.close(); _rl = null; }

  const nome = `Teldra-Portatil-${sistema === 'windows' ? 'Windows' : 'Linux'}-${VER}${comDados ? '-COM-DADOS' : ''}`;
  log(`\nA fazer ${nome}.zip ...`);
  const zip = new JSZip();
  const raiz = zip.folder(nome);
  let n = 0;
  const itens = [...ITENS, ...ITENS_SO[sistema], ...(comDados ? ['dados'] : [])];
  for (const it of itens) {
    if (!fs.existsSync(path.join(APP, it))) continue;
    for (const rel of listar(APP, it)) {
      if (FORA[sistema].test(rel) || POSTINSTALL_ES5EXT.test(rel) || /(^|[\\/])instalado\.txt$/.test(rel)) continue;
      if (!comDados && CHAVE.test(rel)) continue;
      if (comDados && DADOS_FORA.test(rel)) continue;
      const relU = rel.split(path.sep).join('/');
      let dados = fs.readFileSync(path.join(APP, rel));
      const exec = /\.(sh|py)$/.test(relU) || relU === 'vendor/rclone' || relU === 'node/bin/node' || /^vendor\/ffmpeg\/bin\/ff(mpeg|probe)$/.test(relU);
      if (sistema === 'linux' && /\.(sh|py)$/.test(relU)) dados = Buffer.from(dados.toString('utf8').replace(/\r\n/g, '\n'));
      raiz.file(relU, dados, { unixPermissions: exec ? 0o755 : 0o644, createFolders: true });
      n++;
    }
  }
  fs.mkdirSync(SAIDA, { recursive: true });
  const destino = path.join(SAIDA, nome + '.zip');
  await new Promise((ok, erro) => {
    zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 6 }, platform: 'UNIX' })
      .pipe(fs.createWriteStream(destino)).on('finish', ok).on('error', erro);
  });
  const mb = (fs.statSync(destino).size / 1048576).toFixed(1);
  log(`\n===== Portátil pronto =====\n  ${destino}  (${n} ficheiros, ${mb} MB)`);
  log(sistema === 'windows'
    ? '  Noutro PC: extrai o zip e corre Iniciar-Teldra-Windows.bat (precisa do Node, ou da pasta node/ dentro).'
    : '  Noutro PC: unzip, depois ./Instalar-Linux.sh uma vez (instala o que faltar) e o menu do sistema.');
  if (comDados) log('  [AVISO] Este zip tem as tuas contas e chaves. Não o partilhes.');
  else log('  Vai vazio: sem contas e sem a chave da API (pede-a no primeiro arranque).');
  if (process.stdout.isTTY) await new Promise((r) => setTimeout(r, 8000));
})().catch((e) => {
  console.error('\n[ERRO] ' + (e.teldra ? e.message : (e.stack || e.message)));
  process.exit(1);
});
