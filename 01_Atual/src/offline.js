'use strict';
/**
 * «Available offline» (same as the Android app): files and folders of a Telegram disk marked by the
 * user get a full copy on the PC, in dados/offline, apart from the read cache (1 GB, 5 min), so cleaning
 * the cache never removes them. The disk server serves that copy (panel and mounted disk) while it matches
 * the file on the disk; when the file changes (size or Telegram messages), it is downloaded again on its own.
 * A marked folder covers everything inside it, including files added later.
 *
 * Marks are kept per disk (the Telegram channel id) in dados/offline.json:
 *   { versao: 1, discos: { [disco]: { marcas: { [caminho]: true }, copias: { [caminho]: { ficheiro, etag, bytes, quando } } } } }
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const INTERVALO_MS = 2 * 60 * 1000;

let dir = null;
let ficheiroIdx = null;
let dados = { versao: 1, discos: {} };
let temporizadorGravar = null;
const discos = new Map(); // disco → { srv, ocupado, kick, erros: Map(caminho → mensagem) }

function iniciar(dadosDir) {
  dir = dadosDir ? path.join(dadosDir, 'offline') : null;
  ficheiroIdx = dadosDir ? path.join(dadosDir, 'offline.json') : null;
  dados = { versao: 1, discos: {} };
  if (!ficheiroIdx) return;
  try {
    const j = JSON.parse(fs.readFileSync(ficheiroIdx, 'utf8'));
    if (j && j.discos && typeof j.discos === 'object') dados.discos = j.discos;
  } catch {}
}

function gravarJa() {
  if (temporizadorGravar) { clearTimeout(temporizadorGravar); temporizadorGravar = null; }
  if (!ficheiroIdx) return;
  try {
    fs.mkdirSync(path.dirname(ficheiroIdx), { recursive: true });
    fs.writeFileSync(ficheiroIdx + '.tmp', JSON.stringify(dados));
    fs.renameSync(ficheiroIdx + '.tmp', ficheiroIdx);
  } catch {}
}
function gravar() {
  if (temporizadorGravar || !ficheiroIdx) return;
  temporizadorGravar = setTimeout(gravarJa, 1500);
  if (temporizadorGravar.unref) temporizadorGravar.unref();
}

function doDisco(disco, criar = false) {
  if (!disco) return null;
  let d = dados.discos[disco];
  if (!d && criar) d = dados.discos[disco] = { marcas: {}, copias: {} };
  if (d) { d.marcas = d.marcas || {}; d.copias = d.copias || {}; }
  return d || null;
}

const pai = (p) => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };

/** Same identity as the ETag of the disk server: messages of every part + size. */
function etagDe(node, tagParte) {
  return (node.parts || []).map(tagParte).join('-') + '-' + (node.size || 0);
}

/** True when the path itself or a folder above it is marked. */
function estaMarcado(disco, caminho) {
  const d = doDisco(disco);
  if (!d) return false;
  let p = caminho;
  for (;;) {
    if (d.marcas[p]) return true;
    if (p === '/' || !p) return false;
    p = pai(p);
  }
}
function marcadoDiretamente(disco, caminho) { const d = doDisco(disco); return !!(d && d.marcas[caminho]); }

function marcar(disco, caminho, sim) {
  if (!disco || !caminho) return;
  const d = doDisco(disco, true);
  if (sim) d.marcas[caminho] = true;
  else {
    delete d.marcas[caminho];
    // Unmarking a folder also unmarks what was marked inside it (as on Android).
    const pref = caminho.endsWith('/') ? caminho : caminho + '/';
    for (const k of Object.keys(d.marcas)) if (k.startsWith(pref)) delete d.marcas[k];
  }
  gravar();
  acordar(disco);
}

function marcas(disco) { const d = doDisco(disco); return d ? Object.keys(d.marcas) : []; }

/** Local copy that still matches the node on the disk, or null. */
function copiaValida(disco, node, tagParte) {
  const d = doDisco(disco);
  if (!d || !node || node.type !== 'file') return null;
  const c = d.copias[node.path];
  if (!c || !dir) return null;
  if (c.etag !== etagDe(node, tagParte)) return null;
  const f = path.join(dir, c.ficheiro);
  try { const st = fs.statSync(f); if (st.size !== (node.size || 0)) return null; } catch { return null; }
  return f;
}

/** State of a file or folder for the panel: 'ok' | 'falta' | 'a-descarregar' | 'erro' | null (not offline). */
function estadoDe(disco, node, tagParte) {
  if (!node || !estaMarcado(disco, node.path)) return null;
  const ent = discos.get(disco);
  if (node.type === 'dir') return 'ok';
  if (ent && ent.atual === node.path) return 'a-descarregar';
  if (copiaValida(disco, node, tagParte)) return 'ok';
  if (ent && ent.erros.has(node.path)) return 'erro';
  return 'falta';
}

/** Files that should have a copy: marked files plus every file under marked folders. */
function desejados(disco, index) {
  const d = doDisco(disco);
  const out = new Map();
  if (!d || !index) return out;
  const visitar = (p) => {
    const n = index.get(p);
    if (!n) return;
    if (n.type === 'file') { if (!n.placeholder) out.set(n.path, n); return; }
    const pilha = [n.path];
    while (pilha.length) {
      const atual = pilha.pop();
      for (const c of index.list(atual)) {
        if (c.type === 'dir') pilha.push(c.path);
        else if (!c.placeholder) out.set(c.path, c);
      }
    }
  };
  for (const p of Object.keys(d.marcas)) visitar(p);
  return out;
}

function resumo(disco, index, tagParte) {
  const quer = desejados(disco, index);
  let ok = 0, falta = 0, bytesFalta = 0;
  for (const n of quer.values()) {
    if (copiaValida(disco, n, tagParte)) ok++; else { falta++; bytesFalta += n.size || 0; }
  }
  const ent = discos.get(disco);
  return { ficheiros: quer.size, ok, falta, bytesFalta, aDescarregar: ent && ent.atual ? ent.atual : null, erros: ent ? ent.erros.size : 0 };
}

/** Bytes used by every offline copy on this PC. */
function espaco() {
  let bytes = 0, ficheiros = 0;
  if (!dir) return { bytes, ficheiros };
  for (const d of Object.values(dados.discos)) {
    for (const c of Object.values(d.copias || {})) {
      try { bytes += fs.statSync(path.join(dir, c.ficheiro)).size; ficheiros++; } catch {}
    }
  }
  return { bytes, ficheiros };
}

/** «Delete offline copies» in Settings › Cache: removes the copies and the marks. */
function apagarTudo() {
  const antes = espaco();
  if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  dados.discos = {};
  for (const ent of discos.values()) ent.erros.clear();
  gravarJa();
  return antes;
}

/**
 * The disk server of `disco` takes care of its copies: srv must have index, tagParte and
 * descarregarPara(node, ficheiroDestino) (which shows the download in the transfers box).
 */
function registarDisco(disco, srv) {
  if (!disco || !srv) return () => {};
  let ent = discos.get(disco);
  if (!ent) { ent = { srv, ocupado: false, atual: null, erros: new Map(), temporizador: null }; discos.set(disco, ent); }
  ent.srv = srv;
  if (!ent.temporizador) {
    ent.temporizador = setInterval(() => { verificar(disco).catch(() => {}); }, INTERVALO_MS);
    if (ent.temporizador.unref) ent.temporizador.unref();
  }
  setTimeout(() => { verificar(disco).catch(() => {}); }, 5000).unref?.();
  return () => {
    const e = discos.get(disco);
    if (e && e.srv === srv) { clearInterval(e.temporizador); discos.delete(disco); }
  };
}

function acordar(disco) {
  if (discos.has(disco)) setTimeout(() => { verificar(disco).catch(() => {}); }, 300).unref?.();
}

/** Downloads what is missing or changed, removes copies no longer wanted. One file at a time per disk. */
async function verificar(disco) {
  const ent = discos.get(disco);
  if (!ent || ent.ocupado || !dir) return;
  const srv = ent.srv;
  if (!srv || !srv.index) return;
  ent.ocupado = true;
  try {
    const d = doDisco(disco, true);
    const quer = desejados(disco, srv.index);
    // Copies no longer wanted (unmarked, deleted on the disk): out.
    for (const [p, c] of Object.entries(d.copias)) {
      if (!quer.has(p)) {
        try { fs.rmSync(path.join(dir, c.ficheiro), { force: true }); } catch {}
        delete d.copias[p];
        ent.erros.delete(p);
        gravar();
      }
    }
    for (const err of [...ent.erros.keys()]) if (!quer.has(err)) ent.erros.delete(err);
    for (const [p, node] of quer) {
      if (!discos.has(disco)) break;
      const tag = etagDe(node, srv.tagParte);
      const c = d.copias[p];
      if (c && c.etag === tag && copiaValida(disco, node, srv.tagParte)) continue;
      const nomeLocal = path.join(String(disco).replace(/[^\w.-]/g, '_'),
        crypto.createHash('sha1').update(p).digest('hex').slice(0, 20) + (path.extname(p).slice(0, 12) || ''));
      const destino = path.join(dir, nomeLocal);
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      const parcial = destino + '.parcial';
      ent.atual = p;
      try {
        await srv.descarregarPara(node, parcial);
        // The file may have changed during the download: only keep it if it is still the same.
        const agora = srv.index.get(p);
        if (!agora || etagDe(agora, srv.tagParte) !== tag) { try { fs.rmSync(parcial, { force: true }); } catch {} continue; }
        fs.renameSync(parcial, destino);
        d.copias[p] = { ficheiro: nomeLocal, etag: tag, bytes: node.size || 0, quando: Date.now() };
        ent.erros.delete(p);
        gravar();
      } catch (e) {
        try { fs.rmSync(parcial, { force: true }); } catch {}
        ent.erros.set(p, e && e.message ? e.message : String(e));
        // No connection: stop this round, try again at the next one.
        if (e && /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network|rede|offline|sem ligação/i.test(String(e.code || '') + ' ' + String(e.message || ''))) break;
      } finally {
        ent.atual = null;
      }
    }
  } finally {
    ent.ocupado = false;
  }
}

/** Renamed/moved on the disk: the marks and copies follow the new path. */
function renomear(disco, de, para) {
  const d = doDisco(disco);
  if (!d || !de || !para || de === para) return;
  const mudar = (obj) => {
    for (const k of Object.keys(obj)) {
      if (k === de || k.startsWith(de + '/')) {
        const novo = para + k.slice(de.length);
        obj[novo] = obj[k];
        delete obj[k];
      }
    }
  };
  mudar(d.marcas);
  mudar(d.copias);
  gravar();
}

function _repor() {
  for (const e of discos.values()) clearInterval(e.temporizador);
  discos.clear();
  dados = { versao: 1, discos: {} };
  dir = null; ficheiroIdx = null;
  if (temporizadorGravar) { clearTimeout(temporizadorGravar); temporizadorGravar = null; }
}

module.exports = {
  iniciar, marcar, marcas, estaMarcado, marcadoDiretamente, copiaValida, estadoDe, resumo, espaco, apagarTudo,
  registarDisco, verificar, acordar, renomear, etagDe, gravarJa, _repor,
};
