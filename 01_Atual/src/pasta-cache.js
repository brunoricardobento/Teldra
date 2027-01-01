'use strict';
/**
 * Pasta da cache escolhida pelo utilizador (Definições > Cache), por exemplo noutro disco, para poupar o SSD.
 *
 * Dentro da pasta escolhida o Teldra cria a sua «Teldra-cache», com uma marca (teldra-cache.json). Só mexe e só
 * apaga aí dentro, e só se a marca for desta instalação:
 *   cache/  cache do rclone (discos montados), com os ficheiros copiados para o disco à espera de subir
 *   temp/   partes de envios, transferências entre nuvens, conversões e outros temporários
 *   tv/     leitura antecipada das transmissões para a TV
 * Ficam na pasta de dados: definições, sessões, miniaturas, prévias e ficheiros off-line.
 *
 * A troca só se aplica no arranque seguinte. Os envios por acabar que estejam numa pasta anterior não se movem
 * nem se apagam: continuam na lista «por enviar» (cache-manager, pendentesRclone) até o utilizador decidir.
 * Sem escolha feita, os caminhos são os de sempre.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const NOME = 'Teldra-cache';
const MARCA = 'teldra-cache.json';
const MINIMO_LIVRE = 1024 * 1024 * 1024;

const erro = (msg) => Object.assign(new Error(msg), { status: 400 });
const chave = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };

/** `p` é a pasta `raiz` ou está dentro dela? («T:» conta como a unidade toda.) */
function dentroDe(p, raiz) {
  if (!p || !raiz) return false;
  const abs = (x) => (/^[A-Za-z]:$/.test(x) ? x + '\\' : x);
  const rel = path.relative(chave(abs(raiz)), chave(abs(p)));
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

function lerMarca(pasta) {
  try { return String(JSON.parse(fs.readFileSync(path.join(pasta, MARCA), 'utf8')).id || ''); } catch { return ''; }
}

function normalizar(c) {
  const o = c && typeof c === 'object' ? c : {};
  const pasta = typeof o.pasta === 'string' && path.isAbsolute(o.pasta) ? o.pasta : '';
  const id = typeof o.id === 'string' ? o.id : '';
  const anteriores = (Array.isArray(o.anteriores) ? o.anteriores : [])
    .filter((p) => typeof p === 'string' && path.isAbsolute(p) && (!pasta || chave(p) !== chave(pasta)));
  return { pasta, id, anteriores: anteriores.filter((p, i) => anteriores.findIndex((q) => chave(q) === chave(p)) === i) };
}

/** Escreve e apaga um ficheiro pequeno: a pasta aceita mesmo escrita? */
function sondarEscrita(pasta) {
  const f = path.join(pasta, '.escrita-' + crypto.randomBytes(4).toString('hex'));
  try { fs.writeFileSync(f, Buffer.alloc(4096, 1)); } finally { try { fs.rmSync(f, { force: true }); } catch {} }
}

/** A pasta «Teldra-cache» está lá, é desta instalação e aceita escrita? (Nunca a cria: o disco pode ser outro.) */
function disponivel(pasta, id) {
  if (!pasta || !id || lerMarca(pasta) !== id) return false;
  try { sondarEscrita(pasta); return true; } catch { return false; }
}

const locaisDe = (pasta) => ({ pasta, cache: path.join(pasta, 'cache'), temp: path.join(pasta, 'temp'), tv: path.join(pasta, 'tv') });
const locaisPadrao = (dadosDir) => ({ pasta: '', cache: path.join(dadosDir, 'cache'), temp: path.join(dadosDir, 'temp'), tv: path.join(os.tmpdir(), 'teldra-tv') });

/**
 * Os caminhos desta sessão. Se a pasta escolhida não estiver acessível (disco desligado, sem permissão), usa a do
 * costume e `falta` diz qual falta: a escolha não se perde e volta a valer no arranque seguinte com o disco ligado.
 */
function resolver(dadosDir, cfgPasta) {
  const c = normalizar(cfgPasta);
  if (c.pasta && disponivel(c.pasta, c.id)) return { ...locaisDe(c.pasta), falta: '' };
  return { ...locaisPadrao(dadosDir), falta: c.pasta };
}

/** Como resolver(), mas dá tempo a um disco externo que ainda esteja a ligar com o PC. */
async function resolverComEspera(dadosDir, cfgPasta, { esperaMs = 15000, passoMs = 1000, log = () => {} } = {}) {
  let l = resolver(dadosDir, cfgPasta);
  if (!l.falta) return l;
  log(`[Cache] A pasta da cache escolhida ainda não está acessível (${l.falta}); espero uns segundos pelo disco.`);
  for (const fim = Date.now() + esperaMs; l.falta && Date.now() < fim;) {
    await new Promise((r) => setTimeout(r, passoMs));
    l = resolver(dadosDir, cfgPasta);
  }
  return l;
}

/** Pastas de cache do rclone fora de uso nesta sessão, onde podem estar envios por acabar. */
function cachesAntigas(dadosDir, cfgPasta, locais) {
  const c = normalizar(cfgPasta);
  const out = [path.join(dadosDir, 'cache')];
  // Só as que têm a marca desta instalação: na mesma letra pode estar agora outro disco.
  for (const p of [...c.anteriores, c.pasta]) if (p && c.id && lerMarca(p) === c.id) out.push(path.join(p, 'cache'));
  return out.filter((p) => chave(p) !== chave(locais.cache));
}

/** Sistema de ficheiros do disco onde está `p`: 'NTFS', 'FAT32', 'fuse.rclone'… ('' = não se sabe). */
function sistemaDeFicheiros(p) {
  if (process.platform === 'win32') {
    const raiz = path.parse(path.resolve(p)).root;
    if (!/^[A-Za-z]:\\$/.test(raiz)) return '';
    const r = spawnSync('fsutil', ['fsinfo', 'volumeinfo', raiz], { encoding: 'latin1', windowsHide: true, timeout: 10000 });
    // O texto vem na língua do Windows; o nome do sistema de ficheiros vem depois do nome do disco (que também
    // se pode chamar «Teldra»), por isso conta a última linha que acaba num nome conhecido.
    const linhas = String(r.stdout || '').split(/\r?\n/).map((l) => /[\s:](NTFS|ReFS|exFAT|FAT32|FAT|Teldra|FUSE-rclone)\s*$/i.exec(l)).filter(Boolean);
    return linhas.length ? linhas[linhas.length - 1][1] : '';
  }
  try {
    let melhor = { ponto: '', tipo: '' };
    for (const linha of fs.readFileSync('/proc/mounts', 'utf8').split('\n')) {
      const [, pontoCru, tipo] = linha.split(' ');
      if (!tipo) continue;
      const ponto = pontoCru.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
      if (dentroDe(p, ponto) && ponto.length >= melhor.ponto.length) melhor = { ponto, tipo };
    }
    return melhor.tipo;
  } catch { return ''; }
}

function espacoLivre(p) {
  try { const s = fs.statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

/** O caminho verdadeiro (atalhos e junções seguidos); se não der para o saber, o próprio. */
function real(p) { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } }

/**
 * Valida a pasta escolhida e cria lá a «Teldra-cache» com a marca. Devolve a configuração nova (cfg.pastaCache).
 * pontos: letras/pastas dos discos do Teldra (montados ou guardados); sincronizadas: pastas do PC que se
 * sincronizam com a nuvem (a cache lá dentro seria enviada).
 */
function escolher(entrada, { dadosDir, cfgPasta, pontos = [], sincronizadas = [], sistema = sistemaDeFicheiros, livre = espacoLivre } = {}) {
  const c = normalizar(cfgPasta);
  let base = String(entrada || '').trim().replace(/^"(.*)"$/, '$1');
  if (process.platform !== 'win32') base = base.replace(/^~(?=$|\/)/, os.homedir());
  if (/^[A-Za-z]:$/.test(base) && process.platform === 'win32') base += '\\';
  if (!base || !path.isAbsolute(base)) throw erro('Indica a pasta com o caminho completo.');
  base = path.resolve(base);
  // Antes de tocar no caminho: perguntar por uma pasta de um disco do Teldra podia ir à Internet.
  const naNuvem = (p) => pontos.some((x) => x && dentroDe(p, x));
  const recusaNuvem = () => erro('Essa pasta está num disco da nuvem montado neste PC, como os do Teldra. Escolhe uma pasta num disco do próprio PC.');
  if (naNuvem(base)) throw recusaNuvem();
  let st = null;
  try { st = fs.statSync(base); } catch {}
  if (!st || !st.isDirectory()) throw erro('Essa pasta não existe ou o disco não está ligado.');
  base = real(base);
  if (naNuvem(base)) throw recusaNuvem();
  const tipo = sistema(base);
  if (/^(Teldra|FUSE-rclone|fuse\.rclone)$/i.test(tipo)) throw recusaNuvem();
  if (/^(FAT32|FAT|vfat|msdos)$/i.test(tipo)) throw erro('Esse disco está em FAT32, que não aceita ficheiros com mais de 4 GB. Escolhe um disco em NTFS, exFAT ou ext4.');
  if (dentroDe(base, real(dadosDir))) throw erro('Essa pasta é dos dados do Teldra. Escolhe outra, ou volta à pasta do costume.');
  if (sincronizadas.some((x) => x && dentroDe(base, real(x)))) throw erro('Essa pasta é sincronizada com a nuvem: a cache seria enviada também. Escolhe outra.');

  // A própria «Teldra-cache» (ou uma pasta lá dentro) escolhida na janela.
  let pasta = '';
  for (let p = base; ; p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, MARCA))) {
      if (!c.id || lerMarca(p) !== c.id || chave(p) !== chave(base)) throw erro('Essa pasta já é uma cache do Teldra. Escolhe a pasta de cima ou outra.');
      pasta = p;
    }
    if (path.dirname(p) === p) break;
  }

  if (livre(base) < MINIMO_LIVRE) throw erro('Esse disco tem menos de 1 GB livre. Escolhe outro ou liberta espaço.');

  const id = c.id || crypto.randomBytes(12).toString('hex');
  let nova = false;
  try {
    // Uma «Teldra-cache» que já lá esteja só serve se for desta instalação; senão fica intacta e usa-se outro nome.
    for (let n = 1; !pasta; n++) {
      const p = path.join(base, n === 1 ? NOME : `${NOME}-${n}`);
      if (lerMarca(p) === id) { pasta = p; break; }
      try { fs.mkdirSync(p, { mode: 0o700 }); } catch (e) { if (e.code === 'EEXIST' && n < 100) continue; throw e; }
      pasta = p; nova = true;
    }
    if (nova) fs.writeFileSync(path.join(pasta, MARCA), JSON.stringify({ programa: 'Teldra', id }));
    sondarEscrita(pasta);
  } catch (e) {
    if (nova) { try { fs.rmSync(path.join(pasta, MARCA), { force: true }); fs.rmdirSync(pasta); } catch {} }
    if (e.code === 'ENOSPC') throw erro('Esse disco tem menos de 1 GB livre. Escolhe outro ou liberta espaço.');
    if (['EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw erro('O Teldra não tem permissão para escrever nessa pasta.');
    throw erro('Não consegui escrever nessa pasta. Escolhe outra.');
  }
  return normalizar({ pasta, id, anteriores: [...c.anteriores, c.pasta] });
}

/** Volta à pasta do costume (a escolhida fica na lista das anteriores até não ter envios por acabar). */
function voltarAoPadrao(cfgPasta) {
  const c = normalizar(cfgPasta);
  return normalizar({ pasta: '', id: c.id, anteriores: [...c.anteriores, c.pasta] });
}

/** Tira pastas vazias, de baixo para cima. Um ficheiro lá dentro, seja qual for, trava tudo. */
function tirarVazias(dir) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) if (e.isDirectory()) tirarVazias(path.join(dir, e.name));
  try { fs.rmdirSync(dir); } catch {}
}

/**
 * No arranque, depois de mudar de pasta: liberta o que ficou nas pastas fora de uso (cópias de leitura e temporários).
 * Os envios por acabar ficam. Uma pasta anterior sem nada por enviar desaparece; uma num disco desligado
 * espera na lista. Devolve a lista de anteriores que ainda conta.
 */
function limparAntigas(dadosDir, cfgPasta, locais, log = () => {}) {
  const { limparCacheRclone, limparTempOrfaos } = require('./cache-manager');
  const c = normalizar(cfgPasta);
  if (!c.pasta && !c.anteriores.length) return c.anteriores;
  let bytes = 0;
  if (locais.pasta) {
    bytes += limparCacheRclone(path.join(dadosDir, 'cache'), { soConfirmados: true }).bytes;
    bytes += limparTempOrfaos(path.join(dadosDir, 'temp'), 0).bytes;
  }
  const ficam = [];
  for (const p of c.anteriores) {
    if (locais.pasta && chave(p) === chave(locais.pasta)) continue;
    if (!c.id || lerMarca(p) !== c.id) {
      // Disco desligado: fica na lista. Pasta apagada pelo utilizador, com o disco ligado: sai.
      if (!fs.existsSync(path.dirname(p)) || fs.existsSync(p)) ficam.push(p);
      continue;
    }
    const l = locaisDe(p);
    bytes += limparCacheRclone(l.cache, { soConfirmados: true }).bytes;
    bytes += limparTempOrfaos(l.temp, 0).bytes + limparTempOrfaos(l.tv, 0).bytes;
    for (const d of [l.cache, l.temp, l.tv]) tirarVazias(d);
    if (fs.existsSync(l.cache)) { ficam.push(p); continue; }
    try { fs.rmSync(path.join(p, MARCA), { force: true }); fs.rmdirSync(p); } catch {}
  }
  if (bytes) log(`[Cache] Libertados ${(bytes / 1048576).toFixed(1)} MB nas pastas da cache que deixaram de ser usadas.`);
  return ficam;
}

module.exports = { NOME, MARCA, MINIMO_LIVRE, dentroDe, normalizar, disponivel, resolver, resolverComEspera, cachesAntigas, sistemaDeFicheiros, espacoLivre, escolher, voltarAoPadrao, limparAntigas };
