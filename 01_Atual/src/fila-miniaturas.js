'use strict';
/**
 * Miniaturas em BAIXA PRIORIDADE (partilhado por todos os discos do processo).
 *
 * O painel nunca pode ficar à espera de miniaturas. Por isso:
 *  - poucas de cada vez, por origem (Google Drive, Telegram, fotogramas de vídeo);
 *  - a mais recente primeiro (é a que está no ecrã), e a fila tem tamanho máximo: as mais antigas são descartadas;
 *  - enquanto houver um pedido do painel a decorrer (listar, abrir, mover…), não começa nenhuma nova;
 *  - um pedido cancelado (o painel mudou de pasta, de página ou deixou de a ver) sai da fila logo;
 *  - se a Google responder com limite de pedidos, as miniaturas do Drive param durante um minuto;
 *  - as que falham não se voltam a tentar durante uns minutos;
 *  - as que chegam ficam guardadas no disco (dados/miniaturas), com tamanho máximo, e sobrevivem a reinícios.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIMITES = { gdrive: 2, telegram: 2, video: 1 };
const FILA_MAX = 24;            // por origem; acima disto descarta as mais antigas
const FOLGA_MS = 350;           // depois de um pedido do painel, espera isto antes de começar outra miniatura
const PRIMEIRO_PLANO_MAX_MS = 3000; // um pedido longo (cópia, vídeo a tocar) só trava as miniaturas no início
const FALHA_MS = 10 * 60 * 1000;

const filas = new Map();
const primeiroPlano = new Map(); // id -> início
let seqPP = 0;
let ultimoPrimeiroPlano = 0;
const pausas = new Map();
const falhas = new Map();
let temporizador = null;

function erro(code, msg) { return Object.assign(new Error(msg || code), { code }); }
function fila(nome) {
  let f = filas.get(nome);
  if (!f) { f = { ativas: 0, espera: [] }; filas.set(nome, f); }
  return f;
}

/** Marca o início de um pedido do painel (ou de um programa); devolve a função que marca o fim. */
function inicioPrimeiroPlano() {
  const id = ++seqPP;
  primeiroPlano.set(id, Date.now());
  ultimoPrimeiroPlano = Date.now();
  return () => {
    if (primeiroPlano.delete(id)) { ultimoPrimeiroPlano = Date.now(); agendar(FOLGA_MS + 10); }
  };
}
function ocupado() {
  const agora = Date.now();
  if (agora - ultimoPrimeiroPlano < FOLGA_MS) return true;
  for (const t of primeiroPlano.values()) if (agora - t < PRIMEIRO_PLANO_MAX_MS) return true;
  return false;
}

function pausado(nome) { return (pausas.get(nome) || 0) > Date.now(); }
/** Para as miniaturas de uma origem durante `ms` (ex.: limite de pedidos da Google) e larga as que esperavam. */
function pausar(nome, ms) {
  pausas.set(nome, Date.now() + ms);
  const f = fila(nome);
  for (const e of f.espera.splice(0)) e.falha(erro('PAUSA', 'Miniaturas em pausa'));
}

function agendar(ms) {
  if (temporizador) return;
  temporizador = setTimeout(() => { temporizador = null; bombear(); }, ms);
  if (temporizador.unref) temporizador.unref();
}
function bombear() {
  let espera = false;
  for (const [nome, f] of filas) {
    if (!f.espera.length) continue;
    if (ocupado()) { espera = true; break; }
    while (f.ativas < (LIMITES[nome] || 1) && f.espera.length) {
      const e = f.espera.pop(); // a mais recente primeiro
      f.ativas++;
      e.ok();
    }
  }
  if (espera) agendar(150);
}

/**
 * Espera pela vez de fazer uma miniatura. Devolve a função que liberta a vez.
 * Rejeita com code ABORT (cancelada), DESCARTADA (fila cheia) ou PAUSA.
 */
function vez(nome, signal) {
  if (signal && signal.aborted) return Promise.reject(erro('ABORT'));
  if (pausado(nome)) return Promise.reject(erro('PAUSA', 'Miniaturas em pausa'));
  const f = fila(nome);
  return new Promise((resolve, reject) => {
    let solto = false;
    const soltar = () => {
      if (solto) return; solto = true;
      f.ativas = Math.max(0, f.ativas - 1);
      bombear();
    };
    const e = {
      ok: () => { tirarSinal(); resolve(soltar); },
      falha: (err) => { tirarSinal(); reject(err); },
    };
    const aoCancelar = () => {
      const i = f.espera.indexOf(e);
      if (i >= 0) { f.espera.splice(i, 1); reject(erro('ABORT')); }
    };
    const tirarSinal = () => { if (signal) signal.removeEventListener('abort', aoCancelar); };
    if (signal) signal.addEventListener('abort', aoCancelar);
    f.espera.push(e);
    while (f.espera.length > FILA_MAX) f.espera.shift().falha(erro('DESCARTADA', 'Fila de miniaturas cheia'));
    bombear();
  });
}

// ---------------------------------------------------------------- falhas recentes
function falhou(chave) {
  const t = falhas.get(chave);
  if (!t) return false;
  if (t < Date.now()) { falhas.delete(chave); return false; }
  return true;
}
function marcarFalha(chave) {
  falhas.set(chave, Date.now() + FALHA_MS);
  if (falhas.size > 3000) falhas.delete(falhas.keys().next().value);
}

// ---------------------------------------------------------------- cache no disco
// Por omissão as miniaturas nunca se apagam sozinhas (maxBytes 0 = sem limite): refazê-las obriga a
// ler outra vez o Telegram, que é lento. Só com um limite escolhido nas Definições é que as mais antigas saem.
const disco = { dir: '', maxBytes: 0, escritas: 0 };
function configurar(o = {}) {
  if (o.dir) disco.dir = o.dir;
  if (o.maxBytes !== undefined) disco.maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : 0;
  if (disco.dir && disco.maxBytes > 0) setTimeout(enxugar, 15000).unref?.();
}
const ficheiroDe = (chave) => path.join(disco.dir, 'm' + crypto.createHash('sha1').update(chave).digest('hex').slice(0, 31) + '.img');
function mimeDe(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.length > 6 && b.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  return '';
}
/** Miniatura guardada no disco: { mime, dados } ou null. */
function lerDoDisco(chave) {
  if (!disco.dir) return null;
  try {
    const b = fs.readFileSync(ficheiroDe(chave));
    const mime = mimeDe(b);
    return mime ? { mime, dados: b } : null;
  } catch { return null; }
}
/** Guarda uma miniatura (só JPEG/PNG/WebP/GIF; os ícones SVG fazem-se num instante). */
function guardarNoDisco(chave, dados) {
  if (!disco.dir || !dados || !mimeDe(dados) || dados.length > 2 * 1024 * 1024) return;
  try {
    fs.mkdirSync(disco.dir, { recursive: true });
    fs.writeFileSync(ficheiroDe(chave), dados);
    if (disco.maxBytes > 0 && ++disco.escritas % 100 === 0) setImmediate(enxugar);
  } catch {}
}
/** Com um limite escolhido, mantém a pasta abaixo dele, apagando as mais antigas. Sem limite não faz nada. */
function enxugar() {
  if (!disco.dir || !(disco.maxBytes > 0)) return;
  try {
    const itens = fs.readdirSync(disco.dir).map((n) => {
      try { const s = fs.statSync(path.join(disco.dir, n)); return s.isFile() ? { n, t: s.mtimeMs, b: s.size } : null; } catch { return null; }
    }).filter(Boolean);
    let total = itens.reduce((a, x) => a + x.b, 0);
    if (total <= disco.maxBytes) return;
    itens.sort((a, b) => a.t - b.t);
    for (const x of itens) {
      if (total <= disco.maxBytes * 0.8) break;
      try { fs.unlinkSync(path.join(disco.dir, x.n)); total -= x.b; } catch {}
    }
  } catch {}
}

function estado() {
  const o = {};
  for (const [nome, f] of filas) o[nome] = { ativas: f.ativas, espera: f.espera.length, pausada: pausado(nome) };
  return { filas: o, ocupado: ocupado() };
}

/** Só para os testes. */
function _repor() {
  filas.clear(); primeiroPlano.clear(); pausas.clear(); falhas.clear(); ultimoPrimeiroPlano = 0;
  if (temporizador) { clearTimeout(temporizador); temporizador = null; }
}

module.exports = {
  vez, inicioPrimeiroPlano, ocupado, pausar, pausado, falhou, marcarFalha,
  configurar, lerDoDisco, guardarNoDisco, enxugar, estado, mimeDe, LIMITES, FILA_MAX, _repor,
};
