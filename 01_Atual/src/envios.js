'use strict';
/**
 * Panorama dos envios para a nuvem, para o processo inteiro: junta os envios em curso de
 * todos os servidores (disco ativo, discos secundários, painel) com a fila que o rclone
 * ainda tem por enviar (ficheiros copiados para o disco montado), e conta o "lote" atual:
 * ficheiros e bytes já enviados, velocidade e tempo restante.
 */
const http = require('http');

const servidores = new Set();
const montagens = new Set();
const fontesFila = new Set(); // funções que devolvem [{ nome, caminho, bytes, origem, par }] (ex.: sincronização de pastas)
const TIPO_ENVIO = /^(enviando|guardando)/;
const LOTE_FIM_MS = 20000; // sem nada por enviar durante 20 s, o lote seguinte começa do zero

let lote = null;

function novoLote() {
  return { inicio: Date.now(), feitos: 0, bytesFeitos: 0, falhados: 0, amostras: [], ultimoComTrabalho: Date.now() };
}

function registarServidor(srv) { servidores.add(srv); }
/** The server (any disk) that has transfer `id` in its list: the panel's ✕ reaches the other disks too. */
function servidorDaTransferencia(id) {
  for (const s of servidores) if (s && s.active && s.active.has(id)) return s;
  return null;
}
function retirarServidor(srv) { servidores.delete(srv); }
/** Junta uma fila própria ao panorama: fn() devolve [{ nome, caminho, bytes, origem, par }] só com o que falta. */
function registarFonteFila(fn) { if (typeof fn === 'function') fontesFila.add(fn); return () => fontesFila.delete(fn); }
function registarMontagem(m) { if (m && m.rc) montagens.add(m); }
function retirarMontagem(m) { montagens.delete(m); }

/** Chamado quando um envio sai da lista: conta como feito se chegou ao fim. */
function envioTerminado(t) {
  if (!t || !TIPO_ENVIO.test(String(t.type || ''))) return;
  if (!lote) lote = novoLote();
  const total = Number(t.total) || 0;
  const feito = total === 0 || (Number(t.done) || 0) >= total * 0.99;
  if (feito) { lote.feitos++; lote.bytesFeitos += total; } else lote.falhados++;
  lote.ultimoComTrabalho = Date.now();
}

function pedidoRc(rc, metodo, corpo = {}) {
  return new Promise((resolve, reject) => {
    const dados = Buffer.from(JSON.stringify(corpo));
    const req = http.request({
      host: '127.0.0.1', port: rc.porta, path: '/' + metodo, method: 'POST', timeout: 1500,
      headers: { 'Content-Type': 'application/json', 'Content-Length': dados.length, Authorization: 'Basic ' + Buffer.from(rc.user + ':' + rc.pass).toString('base64') },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(txt || '{}'); } catch {}
        if (res.statusCode >= 400) return reject(new Error(j.error || ('rc ' + res.statusCode)));
        resolve(j);
      });
    });
    req.on('timeout', () => req.destroy(new Error('rc sem resposta')));
    req.on('error', reject);
    req.end(dados);
  });
}

/** Ficheiros que o rclone ainda tem por enviar nesta montagem: [{nome, tamanho, aSubir}]. */
async function filaDaMontagem(m) {
  try {
    const r = await pedidoRc(m.rc, 'vfs/queue');
    return (r.queue || []).map((q) => ({ nome: String(q.name || '').split('/').pop(), caminho: String(q.name || ''), tamanho: Number(q.size) || 0, aSubir: !!q.uploading, disco: m.volname || '' }));
  } catch (e) {
    // rclone antigo sem vfs/queue: só se sabe quantos são.
    try {
      const s = await pedidoRc(m.rc, 'vfs/stats');
      const dc = s.diskCache || {};
      const n = (Number(dc.uploadsQueued) || 0) + (Number(dc.uploadsInProgress) || 0);
      return Array.from({ length: n }, () => ({ nome: '', caminho: '', tamanho: 0, aSubir: false, disco: m.volname || '', semDetalhe: true }));
    } catch { return []; }
  }
}

/** Pede ao rclone que envie já o que tem em espera nesta montagem (rclone antigo sem esta função: não faz nada). */
async function acelerarFila(m) {
  if (!m || !m.rc) return;
  const r = await pedidoRc(m.rc, 'vfs/queue');
  for (const q of r.queue || []) if (!q.uploading) await pedidoRc(m.rc, 'vfs/queue-set-expiry', { id: q.id, expiry: 0 });
}

function ativosDeTodos() {
  const out = [];
  for (const s of servidores) {
    try { out.push(...s._activeList()); } catch {}
  }
  return out;
}

/**
 * { ficheirosFeitos, ficheirosTotal, bytesFeitos, bytesTotal, pct, velocidade (B/s), segundosRestantes,
 *   emCurso: [...], fila: [...] } ou null quando não há nada a enviar.
 */
async function panorama() {
  const agora = Date.now();
  const emCurso = ativosDeTodos().filter((t) => TIPO_ENVIO.test(String(t.type || '')));
  let fila = [];
  for (const m of montagens) fila.push(...(await filaDaMontagem(m)));
  for (const fn of fontesFila) {
    try {
      for (const f of (await fn()) || []) fila.push({ nome: String(f.nome || ''), caminho: String(f.caminho || ''), tamanho: Number(f.bytes) || 0, aSubir: false, disco: f.par || f.origem || '' });
    } catch {}
  }
  // O que o rclone já está a enviar aparece também no servidor (como 'enviando'): não contar duas vezes.
  const nomesEmCurso = new Set(emCurso.map((t) => t.name));
  fila = fila.filter((f) => !(f.nome && nomesEmCurso.has(f.nome)));

  const haTrabalho = emCurso.length > 0 || fila.length > 0;
  if (!haTrabalho) {
    if (lote && agora - lote.ultimoComTrabalho > LOTE_FIM_MS) lote = null;
    if (!lote) return null;
  } else {
    if (!lote) lote = novoLote();
    lote.ultimoComTrabalho = agora;
  }

  const bytesEmCursoFeitos = emCurso.reduce((s, t) => s + (Number(t.done) || 0), 0);
  const bytesEmCursoTotal = emCurso.reduce((s, t) => s + (Number(t.total) || 0), 0);
  const bytesFila = fila.reduce((s, f) => s + f.tamanho, 0);
  const bytesFeitos = lote.bytesFeitos + bytesEmCursoFeitos;
  const bytesTotal = lote.bytesFeitos + bytesEmCursoTotal + bytesFila;

  lote.amostras.push([agora, bytesFeitos]);
  while (lote.amostras.length > 2 && agora - lote.amostras[0][0] > 20000) lote.amostras.shift();
  const [t0, b0] = lote.amostras[0];
  const velocidade = agora - t0 >= 2000 ? Math.max(0, (bytesFeitos - b0) / ((agora - t0) / 1000)) : 0;
  const restantes = Math.max(0, bytesTotal - bytesFeitos);

  return {
    ficheirosFeitos: lote.feitos,
    ficheirosTotal: lote.feitos + emCurso.length + fila.length,
    falhados: lote.falhados,
    bytesFeitos,
    bytesTotal,
    filaSemTamanho: fila.some((f) => f.semDetalhe),
    pct: bytesTotal ? Math.min(100, Math.round((bytesFeitos / bytesTotal) * 100)) : (haTrabalho ? 0 : 100),
    velocidade: Math.round(velocidade),
    segundosRestantes: velocidade > 0 ? Math.round(restantes / velocidade) : null,
    terminado: !haTrabalho,
    emCurso: emCurso.map((t) => ({ id: t.id, nome: t.name, tipo: t.type, feito: t.done, total: t.total, cancelavel: t.cancelable })),
    fila: fila.slice(0, 200).map((f) => ({ nome: f.nome, tamanho: f.tamanho, disco: f.disco })),
    filaMais: Math.max(0, fila.length - 200),
  };
}

function _repor() { lote = null; servidores.clear(); montagens.clear(); fontesFila.clear(); }

const TIPO_SUBIDA = /^(enviando|guardando|sincroniza)/;
const TIPO_DESCIDA = /^(a descarregar|baixando|a transmitir)/;

/**
 * Para a dica do ícone da bandeja: o ficheiro que está a subir e o que está a descer.
 * { envio: { nome, pct, mais } | null, rececao: { nome, mais } | null }. «mais» = outros ao mesmo tempo.
 * Escolhe o que já começou a andar e, entre esses, o mais antigo (o que está a correr há mais tempo).
 * As leituras (rececao) são pedaços do disco montado: a percentagem não diz nada, por isso não vai.
 */
function ficheirosEmCurso() {
  const ativos = ativosDeTodos();
  const escolher = (re, comPct) => {
    const l = ativos.filter((t) => re.test(String(t.type || '')) && t.name);
    if (!l.length) return null;
    l.sort((a, b) => ((Number(b.done) > 0) - (Number(a.done) > 0)) || ((a.started || 0) - (b.started || 0)));
    const t = l[0];
    const nomes = new Set(l.map((x) => x.name));
    const r = { nome: String(t.name), mais: nomes.size - 1 };
    if (comPct && Number(t.total) > 0) r.pct = Math.max(0, Math.min(100, Math.floor((Number(t.done) || 0) * 100 / Number(t.total))));
    return r;
  };
  return { envio: escolher(TIPO_SUBIDA, true), rececao: escolher(TIPO_DESCIDA, false) };
}

module.exports = {
  pedidoRc, acelerarFila, servidorDaTransferencia, ficheirosEmCurso, registarServidor, retirarServidor, registarFonteFila, registarMontagem, retirarMontagem, envioTerminado, panorama, _repor };
