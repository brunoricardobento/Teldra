'use strict';
/**
 * Ponte bidirecional TeleDrive (Mahmud0808 / DrDisagree, v1.5/v1.6+) — 100% compatível com Android, Windows e Linux.
 *
 * Protocolo verificado diretamente no TeleDrive v1.6.0 (ManifestCodec, RemoteFileManifest,
 * RemoteFolderState, RemoteFolderEntry, FolderPathResolver, FolderStateSynchronizer, FileParts, TelegramLimits):
 *   - Canal privado com título contendo "teledrive" (descrição "#teledrive-storage").
 *   - Ficheiros <= 2000 MiB (2 097 152 000 B): 1 documento com nome real e legenda `td1:{"v":1,...}`.
 *   - Ficheiros >  2000 MiB: fatias exatas de 512 MiB (536 870 912 B) chamadas `<uuid>.0.part`,
 *     `<uuid>.1.part`, ... com legenda `td1:{"v":2,...,"pc":N,"pi":i,"po":offset,"ps":tamParte}`.
 *   - Pastas aninhadas: ficheiro interno `teledrive.folders.json` (legenda `#teledrive-folders`,
 *     MIME `application/json`) com `{"f":[{"id","p"(parentId),"n","ct","mt","ca"}],"d":[{"id","at"}]}`.
 *     Cada ficheiro leva `"p":"Pasta/Subpasta"` (sem barra inicial) e `"fid":"<uuid-da-pasta>"`.
 *   - Ficheiros internos (`teledrive.*`, `#teledrive-*`, `teledisco-indice.json`, `#teledisco-*`)
 *     NUNCA são expostos e têm proteção rígida contra escrita ou eliminação pelo utilizador.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm, parentOf, baseOf } = require('./index-store');
const cifra = require('./cifra');
const cronometro = require('./cronometro');

const TD1 = 'td1:';
const TDE1 = 'tde1:';
const TDK1 = 'tdk1:'; // TeleDrive 1.8+: manifesto cifrado com a chave própria do disco
// Releitura completa em segundo plano: 3 s entre páginas de 100 mensagens (~20 pedidos/min).
const ESPERA_RELEITURA_SEG = 3;
let PARTE_512 = 512 * 1024 * 1024;             // 536 870 912 B (FileParts.PART_SIZE)
let LIMITE_PARTE_UNICA = 2000 * 1024 * 1024;   // 2 097 152 000 B (TelegramLimits.maxFileBytes)
const ARQ_PASTAS = 'teledrive.folders.json';
const MARCA_PASTAS = '#teledrive-folders';
const CANAL_TITULO_PADRAO = 'TeleDrive';
const CANAL_MARCA_STORAGE = '#teledrive-storage';
// teledrive.folders.json: tentativas de descarga antes de desistir (a árvore de pastas nunca se perde por isso).
const TENTATIVAS_PASTAS = 3;
// Com a encriptação ligada, o TeleDrive/Teldra Android sela o folders.json: "TDFS" + nonce(12) + AES-256-GCM + tag(16),
// com a chave de conteúdo (FolderStateSynchronizer.seal). Os antigos, em JSON simples, continuam a ler-se.
const MAGIC_PASTAS = Buffer.from('TDFS', 'latin1');
const ERRO_PASTAS_POR_LER = 'Ainda não consegui ler as pastas do Telegram (teledrive.folders.json). Para não estragar as pastas dos outros aparelhos, o Teldra não grava pastas agora. Tenta daqui a um minuto.';

/** É a mensagem do `teledrive.folders.json` (pelo nome ou pela legenda)? */
function ehMsgPastas(msg, info) {
  const cap = String((msg && (msg.message || msg.caption)) || '');
  const fn = (info && info.name) || '';
  return fn.toLowerCase() === ARQ_PASTAS || cap.startsWith(MARCA_PASTAS);
}

/** Texto útil de um erro (alguns erros do gramJS chegam sem `message`). */
function descreverErro(e) {
  if (!e) return 'erro desconhecido';
  const partes = [e.message, e.errorMessage, e.code, e.name].filter((x) => x !== undefined && x !== null && String(x).trim());
  if (e.seconds) partes.push(`espera ${e.seconds}s`);
  return partes.length ? [...new Set(partes.map(String))].join(' · ') : String(e) || 'erro sem descrição';
}

const INTERNOS = new Set([
  'teledrive.index.json.gz',
  'teledrive.folders.json',
  'teledrive.keybackup',
  'teldra.keybackup',
  'teledisco-indice.json',
]);
const MARCAS = [
  '#teledrive-index',
  '#teledrive-folders',
  '#teledrive-keybackup',
  '#teldra-keybackup',
  '#teledrive-icon',
  '#teledisco-v1',
];

const MIME_MAP = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv', '.3gp': 'video/3gpp',
  '.rmvb': 'application/vnd.rn-realmedia-vbr', '.rm': 'application/vnd.rn-realmedia',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.opus': 'audio/opus', '.aac': 'audio/aac',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.heic': 'image/heic',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv',
  '.json': 'application/json', '.xml': 'application/xml', '.html': 'text/html',
  '.zip': 'application/zip', '.7z': 'application/x-7z-compressed', '.rar': 'application/vnd.rar',
  '.tar': 'application/x-tar', '.gz': 'application/gzip', '.iso': 'application/x-iso9660-image',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.apk': 'application/vnd.android.package-archive',
};

function mimePorNome(nome) {
  const ext = path.extname(String(nome || '')).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

const sanitizarNome = (s) =>
  String(s || 'teledrive').replace(/[\\/:*?"<>|]/g, '_').trim() || 'teledrive';

/**
 * Caminho com cada nome tal como fica guardado no Telegram (sem espaços nas pontas nem caracteres proibidos).
 * Quem procura ou compara tem de usar este nome e não o do PC. Caso real de 29/12: a pasta « Season 1» nunca era
 * encontrada como «Season 1», e cada sincronização enviava tudo outra vez sem substituir o que lá estava.
 */
const limparCaminho = (p) => String(p || '').split('/').map((s) => (s ? sanitizarNome(s) : s)).join('/');

/** Normaliza um caminho relativo de pasta para o formato TeleDrive (sem barra inicial: "" ou "Filmes/2025"). */
function caminhoRelativoTd(p) {
  const n = norm(String(p || '/'));
  return n === '/' ? '' : n.slice(1);
}

/** Normaliza para caminho com barra inicial ou "" para raiz ("/Filmes/2025" ou ""). */
function pastaComBarra(p) {
  const n = norm(String(p || '/'));
  return n === '/' ? '' : n;
}

/** Bloqueio rígido de ficheiros internos de metadados. */
function ehProtegido(nome, legenda) {
  const base = baseOf(String(nome || '')).toLowerCase();
  const cap = String(legenda || '').trim();
  if (base && (INTERNOS.has(base) || base.startsWith('teledrive.'))) return true;
  if (cap && MARCAS.some((m) => cap.startsWith(m))) return true;
  return false;
}

/** Codifica legenda `td1:` compatível com TeleDrive v1.6.0 (encodeDefaults = false). */
function codificarManifesto({
  id, name, folderPath = '', folderId = null, mime = '', size = 0,
  createdAt, modifiedAt, trashedAt = null, favorite = false,
  partCount = 1, partIndex = 0, partOffset = 0, partSize = 0,
}) {
  const now = Date.now();
  const pc = Math.max(1, Number(partCount) || 1);
  const pi = Math.max(0, Number(partIndex) || 0);
  const po = Math.max(0, Number(partOffset) || 0);
  const ps = Math.max(0, Number(partSize) || 0);
  const obj = {
    v: pc > 1 ? 2 : 1,
    id: String(id),
    n: String(name),
    p: caminhoRelativoTd(folderPath),
  };
  if (folderId) obj.fid = String(folderId);
  obj.m = mime || mimePorNome(name);
  obj.s = Math.max(0, Number(size) || 0);
  if (favorite) obj.fv = true;
  if (trashedAt && Number(trashedAt) > 0) obj.tr = Number(trashedAt);
  obj.ct = Number(createdAt) || now;
  obj.mt = Number(modifiedAt) || obj.ct;
  if (pc > 1) {
    obj.pc = pc;
    if (pi > 0) obj.pi = pi;
    if (po > 0) obj.po = po;
    if (ps > 0) obj.ps = ps;
  }
  return TD1 + JSON.stringify(obj);
}

/** Decodifica legenda `td1:` para objeto normalizado ou null. */
function decodificarManifesto(legenda) {
  const cap = String(legenda || '');
  if (!cap.startsWith(TD1)) return null;
  try {
    const mf = JSON.parse(cap.slice(TD1.length));
    if (!mf || typeof mf !== 'object' || !mf.id || !mf.n) return null;
    return mf;
  } catch {
    return null;
  }
}

/** Mescla dois RemoteFolderState (remoto + local) seguindo o relógio `ca` e tombstones `d` do TeleDrive. */
function mesclarEstadoPastas(remoto, local) {
  const r = remoto && typeof remoto === 'object' ? remoto : {};
  const l = local && typeof local === 'object' ? local : {};
  const clockOf = (e) => Number(e.ca || e.mt || e.ct || 0);

  const tomb = new Map();
  for (const list of [r.d, l.d]) {
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (!t || !t.id) continue;
      const at = Number(t.at || 0);
      const prev = tomb.get(t.id) || 0;
      if (at >= prev) tomb.set(t.id, at);
    }
  }

  const folders = new Map();
  for (const list of [r.f, l.f]) {
    if (!Array.isArray(list)) continue;
    for (const f of list) {
      if (!f || !f.id || !f.n) continue;
      const prev = folders.get(f.id);
      if (!prev || clockOf(f) >= clockOf(prev)) {
        folders.set(f.id, { ...f });
      }
    }
  }

  // Tombstones mais recentes vencem a entrada da pasta
  const fOut = [];
  for (const [id, entry] of folders.entries()) {
    const delAt = tomb.get(id);
    if (delAt !== undefined && delAt >= clockOf(entry)) continue;
    const clean = { id: String(entry.id), n: String(entry.n) };
    if (entry.p) clean.p = String(entry.p);
    if (entry.hd) clean.hd = true;
    if (entry.ar) clean.ar = true;
    if (entry.fv) clean.fv = true;
    if (entry.tr) clean.tr = Number(entry.tr);
    if (entry.pt) clean.pt = String(entry.pt);
    clean.ct = Number(entry.ct || Date.now());
    clean.mt = Number(entry.mt || clean.ct);
    clean.ca = Number(entry.ca || clean.mt);
    // Preserva eventuais campos extras desconhecidos do TeleDrive
    for (const [k, v] of Object.entries(entry)) {
      if (!(k in clean) && v !== undefined && v !== null) clean[k] = v;
    }
    fOut.push(clean);
  }
  fOut.sort((a, b) => a.id.localeCompare(b.id));

  const dOut = [...tomb.entries()]
    .filter(([id]) => !fOut.some((x) => x.id === id))
    .map(([id, at]) => ({ id, at }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const out = {};
  if (r.v && r.v !== 1) out.v = r.v;
  else if (l.v && l.v !== 1) out.v = l.v;
  out.f = fOut;
  if (dOut.length) out.d = dOut;
  if (r.ix !== undefined && r.ix !== null) out.ix = r.ix;
  else if (l.ix !== undefined && l.ix !== null) out.ix = l.ix;
  // Preserva eventuais campos extras desconhecidos no topo
  for (const src of [r, l]) {
    for (const [k, v] of Object.entries(src)) {
      if (!['v', 'f', 'd', 'ix'].includes(k) && !(k in out) && v !== undefined && v !== null) out[k] = v;
    }
  }
  return out;
}

/** Constrói mapa bidirecional id <-> caminho ("/Filmes/2025") para pastas ativas (não no lixo). */
function construirMapaPastas(pastaEstado) {
  const lista = Array.isArray(pastaEstado?.f) ? pastaEstado.f : [];
  const porId = new Map();
  for (const f of lista) {
    if (f && f.id && f.n) porId.set(f.id, f);
  }
  const idParaCaminho = new Map();
  const caminhoParaId = new Map();
  const ativas = [];

  for (const f of lista) {
    if (!f || !f.id || !f.n || f.tr) continue;
    const segs = [];
    let cur = f;
    let trashedAncestor = false;
    const vistos = new Set();
    for (let depth = 0; depth < 64 && cur; depth++) {
      if (vistos.has(cur.id)) break;
      vistos.add(cur.id);
      if (cur.tr) { trashedAncestor = true; break; }
      segs.unshift(sanitizarNome(cur.n));
      cur = cur.p ? porId.get(cur.p) : null;
    }
    if (trashedAncestor || !segs.length) continue;
    const full = '/' + segs.join('/');
    const rel = segs.join('/');
    idParaCaminho.set(f.id, full);
    caminhoParaId.set(full.toLowerCase(), f.id);
    ativas.push({ id: f.id, path: full, relPath: rel, parentId: f.p || null, name: f.n, entry: f });
  }
  ativas.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  return { porId, idParaCaminho, caminhoParaId, ativas };
}

class PonteTeleDrive {
  /**
   * @param canal opcional {id, hash, title}: fixa a ponte a um canal (disco) concreto. Cada canal
   *   guarda o seu índice em `teledrive-<id>.json`, para a troca entre discos ser imediata.
   *   Sem `canal`, a ponte procura/cria o canal sozinha (comportamento antigo, `teledrive.json`).
   */
  constructor({ storage, dadosDir, tmpDir, log, canal }) {
    this.storage = storage;
    this.dadosDir = dadosDir;
    this.tmpDir = tmpDir || path.join(dadosDir, 'temp');
    this.log = log || (() => {});
    this.canalFixo = canal && canal.id
      ? { type: 'channel', id: String(canal.id), hash: String(canal.hash || '0'), title: canal.title || CANAL_TITULO_PADRAO }
      : null;
    this.arquivo = this.canalFixo
      ? PonteTeleDrive.arquivoDoCanal(dadosDir, this.canalFixo.id)
      : path.join(dadosDir, 'teledrive.json');
    if (this.canalFixo) this._migrarEstadoAntigo();
    this.estado = {
      canal: null,
      ultimoMsgId: 0,
      varridoTotalEm: 0,
      ficheiros: {},
      lixoFicheiros: {},
      avulsos: [],
      pastaEstado: { f: [] },
      pastaMsgIds: [],
    };
    this.subRaiz = null;
    this._lock = Promise.resolve();
    this.chaveiro = cifra.obterChaveiro(dadosDir);
    this.carregar();
    if (this.canalFixo) {
      const c = this.estado.canal;
      if (!c || String(c.id) !== this.canalFixo.id) {
        this._resetarEstadoLocal();
        this.estado.canal = { ...this.canalFixo };
      } else {
        this.estado.canal = { ...c, hash: this.canalFixo.hash, title: this.canalFixo.title };
      }
    }
  }

  static arquivoDoCanal(dadosDir, id) {
    return path.join(dadosDir, `teledrive-${String(id).replace(/[^0-9-]/g, '')}.json`);
  }

  /** Aproveita o índice de `teledrive.json` (versões antigas, um só canal) se for deste canal. */
  _migrarEstadoAntigo() {
    try {
      if (fs.existsSync(this.arquivo)) return;
      const antigo = path.join(this.dadosDir, 'teledrive.json');
      const e = JSON.parse(fs.readFileSync(antigo, 'utf8'));
      if (e && e.canal && String(e.canal.id) === this.canalFixo.id) {
        fs.mkdirSync(path.dirname(this.arquivo), { recursive: true });
        fs.copyFileSync(antigo, this.arquivo);
      }
    } catch {}
  }

  /** Apaga o índice local deste canal (depois de o canal ser apagado no Telegram). */
  apagarEstadoLocal() {
    try { fs.rmSync(this.arquivo, { force: true }); } catch {}
  }

  _comLock(fn) {
    // Mede o tempo à espera da vez (as escritas do mesmo disco correm uma de cada vez).
    const pedido = Date.now();
    const correr = () => { cronometro.estat.vezMs += Date.now() - pedido; return fn(); };
    const next = this._lock.then(correr, correr);
    this._lock = next.catch(() => {});
    return next;
  }

  carregar() {
    try {
      const e = JSON.parse(fs.readFileSync(this.arquivo, 'utf8'));
      if (e && typeof e === 'object' && e.ficheiros && typeof e.ficheiros === 'object') {
        this.estado = Object.assign(this.estado, e);
        if (!this.estado.lixoFicheiros || typeof this.estado.lixoFicheiros !== 'object') {
          this.estado.lixoFicheiros = {};
        }
        if (!this.estado.pastaEstado || !Array.isArray(this.estado.pastaEstado.f)) {
          this.estado.pastaEstado = { f: [] };
        }
        if (!Array.isArray(this.estado.pastaMsgIds)) this.estado.pastaMsgIds = [];
        if (!Array.isArray(this.estado.avulsos)) this.estado.avulsos = [];
      }
    } catch {}
  }

  /**
   * Grava o estado. `leitura`: a mudança veio de ler o canal (não de uma operação deste PC), por isso não
   * invalida uma releitura completa em curso (antes, qualquer leitura das novidades deitava-a fora e os
   * apagamentos feitos no telemóvel nunca chegavam ao PC).
   */
  guardar({ leitura = false } = {}) {
    if (!leitura) this._geracao = (this._geracao || 0) + 1;
    try {
      fs.mkdirSync(path.dirname(this.arquivo), { recursive: true });
      const t = this.arquivo + '.tmp';
      fs.writeFileSync(t, JSON.stringify(this.estado));
      fs.renameSync(t, this.arquivo);
    } catch (e) { this.log('Não consegui guardar o estado local:', e.message); }
  }

  _refCanal() {
    const c = this.estado.canal;
    if (!c || !c.id) return null;
    return { type: 'channel', id: c.id, hash: c.hash };
  }

  _resetarEstadoLocal() {
    this.estado = {
      canal: null,
      ultimoMsgId: 0,
      varridoTotalEm: 0,
      ficheiros: {},
      lixoFicheiros: {},
      avulsos: [],
      pastaEstado: { f: [] },
      pastaMsgIds: [],
    };
  }

  /** Garante que `#teledrive-storage` consta na descrição do canal adotado/criado (como `writeMarker` no TeleDrive). */
  async _tentarGravarMarcaAbout(ref, aboutAtual = '') {
    const cur = String(aboutAtual || '');
    if (cur.includes(CANAL_MARCA_STORAGE)) return;
    const novo = cur.trim() ? `${cur.trim()}\n${CANAL_MARCA_STORAGE}` : CANAL_MARCA_STORAGE;
    try {
      const { Api } = require('telegram');
      await this.storage.client.invoke(new Api.messages.EditChatAbout({
        peer: this.storage._peerDe(ref),
        about: novo,
      }));
    } catch {}
  }

  /**
   * Procura na conta um canal privado de transmissão próprio do TeleDrive.
   * Propaga erros de rede/RPC ao listar diálogos para evitar criar canais duplicados em falhas transitórias.
   */
  async acharCanal() {
    const { Api } = require('telegram');
    const candidatas = [];
    for await (const d of this.storage.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || !e.creator || e.left || e.username) continue;
      // Só títulos que começam por "TeleDrive" (como o TeleDrive e a lista de discos); antes aceitava
      // "teledrive" em qualquer parte e podia adotar um canal alheio (auditoria M2).
      if (!/^teledrive(\s|$)/i.test((e.title || '').trim())) continue;
      candidatas.push(e);
    }
    let adotavel = null;
    const comPista = [];
    for (const e of candidatas) {
      const ref = { type: 'channel', id: e.id.toString(), hash: (e.accessHash || 0).toString() };
      try {
        // Verifica descrição #teledrive-storage ou mensagens td1:/tde1:/teledrive.*
        let about = '';
        try {
          const full = await this.storage.client.invoke(new Api.channels.GetFullChannel({ channel: e }));
          about = full.fullChat.about || '';
        } catch {}
        const msgs = await this.storage.client.getMessages(this.storage._peerDe(ref), { limit: 40 });
        const pista = about.includes(CANAL_MARCA_STORAGE) || msgs.some((m) => {
          if (!m || !m.media) return false;
          const cap = String(m.message || m.caption || '');
          const nome = m.media.document?.attributes?.find((a) => a.fileName)?.fileName || '';
          return cap.startsWith(TD1) || cap.startsWith(TDE1) || cap.startsWith(TDK1) || nome.startsWith('teledrive.');
        });
        if (pista) { comPista.push({ e, ref, about }); continue; }
        // Igual ao adoptStorageChat do TeleDrive: adota canal privado próprio chamado "TeleDrive" mesmo vazio/sem descrição
        if (!adotavel && /^teledrive(\s+.*)?$/i.test((e.title || '').trim())) {
          adotavel = { e, ref, about };
        }
      } catch {}
    }
    if (comPista.length) {
      // Com vários, prefere o chamado exatamente "TeleDrive" (o predefinido do TeleDrive).
      const esc = comPista.find((c) => (c.e.title || '').trim().toLowerCase() === CANAL_TITULO_PADRAO.toLowerCase()) || comPista[0];
      if (comPista.length > 1) this.log(`Há ${comPista.length} canais TeleDrive; escolhi "${esc.e.title}". Os outros aparecem em "Discos Telegram".`);
      await this._tentarGravarMarcaAbout(esc.ref, esc.about);
      this.estado.canal = { ...esc.ref, title: esc.e.title || CANAL_TITULO_PADRAO };
      this.guardar();
      this.log(`Canal do TeleDrive encontrado: "${esc.e.title}" (id ${esc.ref.id}).`);
      return this.estado.canal;
    }
    if (adotavel) {
      await this._tentarGravarMarcaAbout(adotavel.ref, adotavel.about);
      this.estado.canal = { ...adotavel.ref, title: adotavel.e.title || CANAL_TITULO_PADRAO };
      this.guardar();
      this.log(`Canal do TeleDrive adotado: "${this.estado.canal.title}" (id ${adotavel.ref.id}).`);
      return this.estado.canal;
    }
    return null;
  }

  /** Cria um canal privado de transmissão compatível com o TeleDrive (título "TeleDrive", descrição "#teledrive-storage"). */
  async criarCanalTeleDrive(titulo = CANAL_TITULO_PADRAO) {
    const { Api } = require('telegram');
    const title = String(titulo || CANAL_TITULO_PADRAO).trim().slice(0, 128) || CANAL_TITULO_PADRAO;
    const res = await this.storage.client.invoke(new Api.channels.CreateChannel({
      title,
      about: CANAL_MARCA_STORAGE,
      broadcast: true,
    }));
    const ch = (res && Array.isArray(res.chats) ? res.chats : []).find((c) => c instanceof Api.Channel);
    if (!ch) throw new Error('O Telegram não devolveu o canal TeleDrive recém-criado.');
    const ref = { type: 'channel', id: ch.id.toString(), hash: (ch.accessHash || 0).toString() };
    this._resetarEstadoLocal();
    this.estado.canal = { ...ref, title: ch.title || title };
    // Garante que a marca #teledrive-storage ficou persistida mesmo se o servidor ignorar `about` na criação
    try {
      const full = await this.storage.client.invoke(new Api.channels.GetFullChannel({ channel: ch }));
      await this._tentarGravarMarcaAbout(ref, full?.fullChat?.about || '');
    } catch {
      await this._tentarGravarMarcaAbout(ref, '');
    }
    this.guardar();
    this.log(`Canal do TeleDrive criado: "${this.estado.canal.title}" (id ${ref.id}).`);
    return this.estado.canal;
  }

  async garantirCanal({ criarSeAusente = false } = {}) {
    if (this.canalFixo) {
      const ok = await this.storage.canalExiste(this.canalFixo).catch(() => true);
      if (ok) {
        if (!this.estado.canal) this.estado.canal = { ...this.canalFixo };
        return this.estado.canal;
      }
      this.log(`O canal "${this.canalFixo.title}" já não existe no Telegram.`);
      return null;
    }
    const st = this.estado.canal;
    if (st && st.id && st.hash) {
      const ok = await this.storage.canalExiste({ type: 'channel', id: st.id, hash: st.hash }).catch(() => false);
      if (ok) return this.estado.canal;
      this.log('O canal do TeleDrive guardado já não existe; a guardar uma cópia do estado local e procurar de novo...');
      // Guarda uma cópia antes de limpar (lixo, pastas e favoritos ainda por publicar) — auditoria M3.
      try { if (fs.existsSync(this.arquivo)) fs.copyFileSync(this.arquivo, `${this.arquivo}.antes-${Date.now()}.json`); } catch {}
      this._resetarEstadoLocal();
      this.guardar();
    }
    const achado = await this.acharCanal();
    if (achado) return achado;
    if (criarSeAusente) return await this.criarCanalTeleDrive(CANAL_TITULO_PADRAO);
    return null;
  }

  async preparar({ criarSeAusente = true } = {}) {
    return await this.garantirCanal({ criarSeAusente });
  }

  precisaVarreduraTotal() {
    if (!this.estado.varridoTotalEm) return true;
    return Date.now() - this.estado.varridoTotalEm > 12 * 60 * 60 * 1000;
  }

  /** Interpreta UMA mensagem do canal e atualiza o mapa de ficheiros (ativos e no lixo). */
  processarMensagem({ id, legenda, info }) {
    const F = this.estado.ficheiros;
    const L = this.estado.lixoFicheiros || (this.estado.lixoFicheiros = {});
    const cap = String(legenda || '');
    const nomeDoc = info?.name || '';
    if (ehProtegido(nomeDoc, cap)) {
      if (nomeDoc.toLowerCase() === ARQ_PASTAS || cap.startsWith(MARCA_PASTAS)) return 'pastas';
      if (cifra.ehCopiaChaveDisco(cap)) {
        // Cópia da chave própria deste disco feita pelo TeleDrive 1.8+ (#drivekey): conta como Chave Teldra.
        if (!(this.estado.copiaTeldraMsgId > id)) this.estado.copiaTeldraMsgId = id;
      } else if (nomeDoc.toLowerCase() === cifra.ARQ_COPIA || cap.startsWith(cifra.MARCA_COPIA)) {
        if (!(this.estado.copiaChaveMsgId > id)) this.estado.copiaChaveMsgId = id;
      } else if (nomeDoc.toLowerCase() === cifra.ARQ_COPIA_TELDRA || cap.startsWith(cifra.MARCA_COPIA_TELDRA)) {
        if (!(this.estado.copiaTeldraMsgId > id)) this.estado.copiaTeldraMsgId = id;
      }
      return 'interno';
    }
    let cifrado = false;
    let mf = null;
    let kid = null;
    if (cap.startsWith(TDE1) || cap.startsWith(TDK1)) {
      // Ficheiro cifrado pelo TeleDrive: só aparece com a chave deste canal. Sem ela fica à espera
      // (cifradosPendentes) e nunca lhe tocamos; ao restaurar a chave volta a ser lido sem varrer o canal.
      const P = this.estado.cifradosPendentes || (this.estado.cifradosPendentes = {});
      const chaves = this.chaveiro.chaves();
      const r = cifra.decifrarLegendaComChaves(chaves, cap);
      if (r) { try { mf = JSON.parse(r.json); } catch { mf = null; } }
      if (!mf || typeof mf !== 'object' || !mf.id || !mf.n) {
        P[id] = { legenda: cap, info: info ? { name: info.name || '', size: info.size || 0 } : null };
        return chaves.length ? 'cifrado-outra-chave' : 'cifrado';
      }
      delete P[id];
      cifrado = true;
      kid = cifra.idChave(r.chave);
      if (cap.startsWith(TDK1)) {
        // Chave própria do disco no formato do TeleDrive 1.8+: os ficheiros novos ou alterados com esta
        // chave continuam com tdk1:, para o TeleDrive os abrir.
        const K = this.estado.kidsTdk1 || (this.estado.kidsTdk1 = {});
        K[kid] = true;
      }
    } else if (cap.startsWith(TD1)) {
      mf = decodificarManifesto(cap);
      if (!mf) return 'legenda-invalida';
    }
    if (mf) {
      const fidStr = String(mf.id);
      const isTrash = !!(mf.tr && Number(mf.tr) > 0);
      const targetMap = isTrash ? L : F;
      if (isTrash) delete F[fidStr]; else delete L[fidStr];
      const f = targetMap[fidStr] || (targetMap[fidStr] = { partes: {} });
      f.id = fidStr;
      f.n = String(mf.n);
      f.p = pastaComBarra(mf.p);
      if (mf.fid) f.fid = String(mf.fid);
      else if (f.fid === undefined) f.fid = null;
      f.m = String(mf.m || f.m || mimePorNome(f.n));
      f.s = Number(mf.s) || f.s || 0;
      f.fv = !!mf.fv;
      if (isTrash) f.tr = Number(mf.tr);
      else delete f.tr;
      f.ct = Number(mf.ct) || f.ct || Date.now();
      f.mt = Number(mf.mt) || f.mt || f.ct;
      f.pc = Number(mf.pc) || 1;
      const pi = Math.max(0, Number(mf.pi) || 0);
      const guardado = info ? Number(info.size) || 0 : 0;
      const tamNoCanal = cifrado ? cifra.tamanhoClaro(guardado) : guardado;
      const tamanhoParte = Number(mf.ps) || (f.pc > 1 ? tamNoCanal : (f.s || tamNoCanal));
      const po = Number(mf.po) || (pi * PARTE_512);
      f.partes[pi] = cifrado ? { msgId: id, size: tamanhoParte, offset: po, guardado } : { msgId: id, size: tamanhoParte, offset: po };
      if (cifrado) { f.e = true; f.kid = kid; } else { delete f.e; delete f.kid; }
      return isTrash ? (cifrado ? 'lixo-cifrado' : 'lixo') : (cifrado ? 'ficheiro-cifrado' : 'ficheiro');
    }
    if (info) {
      this.estado.avulsos = this.estado.avulsos.filter((a) => a.msgId !== id);
      this.estado.avulsos.push({ msgId: id, name: info.name || `arquivo_${id}`, size: info.size || 0 });
      return 'avulso';
    }
    return 'sem-midia';
  }

  /** Ids das mensagens de pastas que ficaram por ler (descarga falhada). */
  _pastasPorLer() {
    return (Array.isArray(this.estado.pastasPorLer) ? this.estado.pastasPorLer : []).filter((x) => Number.isInteger(x));
  }

  /**
   * A árvore de pastas parece incompleta: há ficheiros que apontam (fid) para pastas que o índice não
   * conhece. Acontece quando o `teledrive.folders.json` não foi lido (ex.: descarga falhada a meio
   * de uma releitura). Nesse caso vale a pena procurá-lo no canal.
   */
  _faltamPastas() {
    if (this._pastasPorLer().length) return true;
    const conhecidas = new Set(((this.estado.pastaEstado && this.estado.pastaEstado.f) || []).map((e) => e && e.id));
    for (const f of Object.values(this.estado.ficheiros || {})) {
      if (f && f.fid && !conhecidas.has(f.fid)) return true;
    }
    return false;
  }

  /** Procura o `teledrive.folders.json` com a pesquisa do Telegram (1 pedido; 2 se a legenda não tiver a marca). */
  async _procurarMsgsPastas(ref) {
    if (typeof this.storage.procurarNoCanal !== 'function') return [];
    const achados = new Map();
    for (const termo of [MARCA_PASTAS, ARQ_PASTAS]) {
      try {
        for (const { msg, info } of await this.storage.procurarNoCanal(ref, termo)) if (ehMsgPastas(msg, info)) achados.set(msg.id, msg);
      } catch (e) {
        this.log('Aviso ao procurar teledrive.folders.json:', descreverErro(e));
      }
      if (achados.size) break;
    }
    return [...achados.values()];
  }

  /**
   * Descarrega e interpreta um `teledrive.folders.json`, com novas tentativas (espera o FloodWait que o
   * Telegram pedir e volta a pedir a mensagem, para a referência do ficheiro estar fresca).
   * Lança ENOENT se a mensagem já não existe.
   */
  async _descarregarPastas(m, ref) {
    const unidade = this._esperaPastasMs === undefined ? 1000 : this._esperaPastasMs;
    let ultimo;
    for (let tentativa = 0; tentativa < TENTATIVAS_PASTAS; tentativa++) {
      try {
        let alvo = m;
        if (tentativa > 0 && typeof this.storage.mensagensPorIds === 'function') {
          const [novo] = await this.storage.mensagensPorIds([m.id], ref);
          if (!novo) throw Object.assign(new Error('a mensagem já não existe no canal'), { code: 'ENOENT' });
          alvo = novo.msg;
        }
        const buf = await this.storage.downloadMessage(alvo);
        if (!buf || !buf.length) throw new Error('descarga vazia');
        let parsed;
        try {
          parsed = JSON.parse(this._abrirPastas(buf).toString('utf8'));
        } catch (e) {
          throw Object.assign(e, { semRepetir: true }); // a descarga correu bem: repetir não muda nada
        }
        if (!parsed || typeof parsed !== 'object') throw Object.assign(new Error('conteúdo inválido'), { semRepetir: true });
        return parsed;
      } catch (e) {
        ultimo = e;
        if (e && (e.code === 'ENOENT' || e.semRepetir)) throw e;
        if (tentativa < TENTATIVAS_PASTAS - 1) {
          const seg = Math.min(60, Number(e && e.seconds) > 0 ? Number(e.seconds) + 1 : (tentativa ? 5 : 2));
          if (unidade) await new Promise((r) => setTimeout(r, seg * unidade));
        }
      }
    }
    throw ultimo || new Error('descarga falhada');
  }

  /** Conteúdo de um folders.json: JSON simples ou selado ("TDFS"), aberto com as chaves deste PC. */
  _abrirPastas(buf) {
    if (buf.length < MAGIC_PASTAS.length || !buf.subarray(0, MAGIC_PASTAS.length).equals(MAGIC_PASTAS)) return buf;
    const corpo = buf.subarray(MAGIC_PASTAS.length);
    const disco = this.idDisco();
    const chaves = [];
    for (const k of [disco ? this.chaveiro.chaveDoDisco(disco) : null, ...this.chaveiro.chaves()]) {
      if (k && !chaves.some((x) => x.equals(k))) chaves.push(k);
    }
    for (const k of chaves) {
      try { return cifra.decifrarBytes(k, corpo); } catch {}
    }
    throw Object.assign(new Error(chaves.length
      ? 'as pastas estão cifradas (TDFS) com uma chave que este Teldra não tem'
      : 'as pastas estão cifradas (TDFS) e este Teldra não tem a chave: restaura-a em «Encriptação»'), { code: 'EACCES' });
  }

  /** O folders.json a publicar: selado ("TDFS") quando os envios deste disco vão cifrados, como o TeleDrive. */
  _selarPastas(jsonBuf) {
    if (!this.cifrarEnviosAtivo()) return jsonBuf;
    const k = this.chaveDeEnvio();
    return k ? Buffer.concat([MAGIC_PASTAS, cifra.cifrarBytes(k, jsonBuf)]) : jsonBuf;
  }

  /**
   * Lê e junta uma lista de mensagens `teledrive.folders.json`. Devolve o estado combinado, os ids lidos,
   * os que falharam e os que já não existem.
   */
  async _lerMsgsPastas(msgs, ref, base) {
    let combinado = base || { f: [] };
    const lidos = [], falhas = [], sumidos = [];
    for (const m of [...msgs].sort((a, b) => a.id - b.id)) {
      try {
        combinado = mesclarEstadoPastas(combinado, await this._descarregarPastas(m, ref));
        lidos.push(m.id);
      } catch (e) {
        if (e && e.code === 'ENOENT') { sumidos.push(m.id); continue; }
        falhas.push(m.id);
        this.log(`Não li teledrive.folders.json (mensagem ${m.id}) depois de ${TENTATIVAS_PASTAS} tentativas: ${descreverErro(e)}. Fica a árvore de pastas anterior; volto a tentar na próxima leitura.`);
      }
    }
    return { estado: combinado, lidos, falhas, sumidos };
  }

  /** Lê e mescla o estado mais recente de `teledrive.folders.json` diretamente do canal. */
  async _lerEstadoPastasRemoto(ref) {
    const porId = new Map();
    const desde = Number(this.estado.ultimoMsgId) || 0;
    const conhecidos = [...new Set([...(this.estado.pastaMsgIds || []), ...this._pastasPorLer()])].filter((x) => Number.isInteger(x));
    if (desde > 0 && typeof this.storage.mensagensPorIds === 'function') {
      // Rápido: as mensagens de pastas que já conhecemos (um pedido) e só as mensagens novas
      // desde a última leitura. Antes relia o canal inteiro a cada pasta criada, movida ou
      // apagada: com ~3500 mensagens eram ~25 s (o Telegram entrega 100 de cada vez).
      for (const { msg, info } of await this.storage.mensagensPorIds(conhecidos, ref)) if (ehMsgPastas(msg, info)) porId.set(msg.id, msg);
      // Recua 100 mensagens (uma só página) por segurança: os envios deste Teldra avançam o
      // contador e podiam saltar um folders.json que o telemóvel publicou entretanto.
      for await (const { msg, info } of this.storage.varrerCanal(ref, Math.max(0, desde - 100))) if (ehMsgPastas(msg, info)) porId.set(msg.id, msg);
      // Árvore incompleta (folders.json por ler): procura-o no canal antes de publicar por cima.
      if (this._faltamPastas()) for (const m of await this._procurarMsgsPastas(ref)) porId.set(m.id, m);
    } else {
      for await (const { msg, info } of this.storage.varrerCanal(ref, 0)) if (ehMsgPastas(msg, info)) porId.set(msg.id, msg);
    }
    const msgs = [...porId.values()].sort((a, b) => a.id - b.id);
    // Se o único teledrive.folders.json do canal é o que este Teldra publicou, o conteúdo é
    // o estado local: escusa de o descarregar outra vez.
    if (msgs.length === 1 && this.estado.pastaPublicadaId && msgs[0].id === this.estado.pastaPublicadaId && !this._pastasPorLer().length) {
      return { estado: JSON.parse(JSON.stringify(this.estado.pastaEstado || { f: [] })), msgIds: [msgs[0].id] };
    }
    const r = await this._lerMsgsPastas(msgs, ref);
    if (r.falhas.length) {
      // Nunca publicar (e apagar os antigos) sem ter lido a árvore dos outros aparelhos.
      this.estado.pastasPorLer = [...new Set([...this._pastasPorLer(), ...r.falhas])];
      this.guardar({ leitura: true });
      throw Object.assign(new Error(ERRO_PASTAS_POR_LER), { code: 'EAGAIN' });
    }
    const resolvidos = new Set([...r.lidos, ...r.sumidos]);
    this.estado.pastasPorLer = this._pastasPorLer().filter((id) => !resolvidos.has(id));
    return { estado: r.estado, msgIds: r.lidos };
  }

  async varrer(total) {
    const canal = await this.garantirCanal();
    if (!canal) return { ok: false, motivo: 'canal não encontrado' };
    const ref = this._refCanal();
    const antes = this.estado.ultimoMsgId;
    // A chave pode ter sido restaurada enquanto este disco estava fechado.
    if (!total && this.chaveiro.chaves().length && this.contarCifradosPendentes()) this.reprocessarCifrados();
    // A árvore de pastas anterior só é trocada quando o folders.json do canal é lido com sucesso.
    const pastasAntes = this.estado.pastaEstado;
    const pastaIdsAntes = this.estado.pastaMsgIds || [];
    if (total) {
      this.estado.ficheiros = {};
      this.estado.lixoFicheiros = {};
      this.estado.avulsos = [];
      this.estado.pastaEstado = { f: [] };
      this.estado.pastaMsgIds = [];
      this.estado.cifradosPendentes = {};
      delete this.estado.copiaChaveMsgId;
      delete this.estado.copiaTeldraMsgId;
    }
    let maxId = antes, lidas = 0;
    this.lidasAgora = 0; // para o painel mostrar o andamento da primeira leitura (src/fila-discos.js)
    const contagem = {};
    const nota = (k) => (contagem[k] = (contagem[k] || 0) + 1);
    const pastaMsgs = [];
    for await (const { msg, info } of this.storage.varrerCanal(ref, total ? 0 : antes, this._lerDevagar ? ESPERA_RELEITURA_SEG : 1)) {
      this.lidasAgora = ++lidas;
      if (msg.id > maxId) maxId = msg.id;
      const tipo = this.processarMensagem({ id: msg.id, legenda: msg.message || msg.caption || '', info });
      nota(tipo);
      if (tipo === 'pastas') pastaMsgs.push(msg);
    }
    // Pastas que ficaram por ler numa leitura anterior: tenta outra vez (pelos números, 1 pedido).
    const porLer = this._pastasPorLer().filter((id) => !pastaMsgs.some((m) => m.id === id));
    let procurar = false;
    if (porLer.length && typeof this.storage.mensagensPorIds === 'function') {
      try {
        const achadas = (await this.storage.mensagensPorIds(porLer, ref)).filter(({ msg, info }) => ehMsgPastas(msg, info));
        for (const { msg } of achadas) pastaMsgs.push(msg);
        // Sumiu (o telemóvel publicou outro e apagou este): procura o atual.
        if (achadas.length < porLer.length) procurar = true;
        this.estado.pastasPorLer = this._pastasPorLer().filter((id) => achadas.some((a) => a.msg.id === id));
      } catch (e) {
        this.log('Aviso ao voltar a pedir teledrive.folders.json:', descreverErro(e));
      }
    }
    // Árvore incompleta sem folders.json à vista (ex.: falhou numa leitura antiga): procura-o no canal.
    if (!pastaMsgs.length && (procurar || (!total && this._faltamPastas()))) {
      for (const m of await this._procurarMsgsPastas(ref)) if (!pastaMsgs.some((x) => x.id === m.id)) pastaMsgs.push(m);
    }
    if (pastaMsgs.length) {
      const base = total ? { f: [] } : this.estado.pastaEstado;
      const r = await this._lerMsgsPastas(pastaMsgs, ref, base);
      const resolvidos = new Set([...r.lidos, ...r.sumidos]);
      let porLerAgora = this._pastasPorLer().filter((id) => !resolvidos.has(id));
      if (r.falhas.length) {
        // Falhou: nunca ficar sem árvore. Junta o que leu à árvore anterior e tenta outra vez depois.
        this.estado.pastaEstado = total ? mesclarEstadoPastas(pastasAntes, r.estado) : r.estado;
        porLerAgora = [...new Set([...porLerAgora, ...r.falhas])];
        if (total) for (const id of pastaIdsAntes) if (!this.estado.pastaMsgIds.includes(id)) this.estado.pastaMsgIds.push(id);
      } else {
        this.estado.pastaEstado = r.estado;
      }
      this.estado.pastasPorLer = porLerAgora;
      for (const id of r.lidos) if (!this.estado.pastaMsgIds.includes(id)) this.estado.pastaMsgIds.push(id);
    } else if (total && pastasAntes && Array.isArray(pastasAntes.f) && pastasAntes.f.length && this._faltamPastas()) {
      // O canal tem ficheiros em pastas mas nenhum folders.json foi encontrado: mantém a árvore conhecida.
      this.estado.pastaEstado = pastasAntes;
      this.estado.pastaMsgIds = pastaIdsAntes.slice();
    }
    this.estado.ultimoMsgId = Math.max(this.estado.ultimoMsgId, maxId);
    if (total) { this.estado.varridoTotalEm = Date.now(); this.estado.cifradosGuardados = true; }
    this.guardar({ leitura: true });
    return { ok: true, total, lidas, maxId, contagem };
  }

  /**
   * Mensagens que desapareceram do canal (apagadas noutro aparelho): tira do índice os ficheiros com
   * alguma parte nelas, os avulsos e os folders.json conhecidos. Devolve quantos itens saíram.
   */
  esquecerMensagens(ids) {
    const apagar = new Set((ids || []).map(Number).filter((x) => Number.isInteger(x)));
    if (!apagar.size) return 0;
    if (this._eventosNaReleitura) this._eventosNaReleitura.push({ tipo: 'apagadas', ids: [...apagar] });
    let n = 0;
    for (const mapa of [this.estado.ficheiros || {}, this.estado.lixoFicheiros || {}]) {
      for (const [id, f] of Object.entries(mapa)) {
        if (Object.values((f && f.partes) || {}).some((pt) => pt && apagar.has(Number(pt.msgId)))) { delete mapa[id]; n++; }
      }
    }
    const av = this.estado.avulsos || [];
    this.estado.avulsos = av.filter((a) => !apagar.has(Number(a.msgId)));
    n += av.length - this.estado.avulsos.length;
    for (const k of ['pastaMsgIds', 'pastasPorLer']) {
      if (Array.isArray(this.estado[k])) this.estado[k] = this.estado[k].filter((x) => !apagar.has(x));
    }
    if (this.estado.cifradosPendentes) for (const id of apagar) delete this.estado.cifradosPendentes[id];
    if (n) this.guardar({ leitura: true });
    return n;
  }

  /**
   * Parts deleted by this PC (a failed or cancelled upload): out of the index entries that already had them,
   * and an entry left with no parts goes away. Other parts of the same entry (an upload to resume) stay.
   */
  _tirarPartes(ids) {
    const fora = new Set((ids || []).map(Number));
    let mudou = false;
    for (const mapa of [this.estado.ficheiros || {}, this.estado.lixoFicheiros || {}]) {
      for (const [id, f] of Object.entries(mapa)) {
        for (const [pi, pt] of Object.entries((f && f.partes) || {})) if (pt && fora.has(Number(pt.msgId))) { delete f.partes[pi]; mudou = true; }
        if (f && f.partes && !Object.keys(f.partes).length) { delete mapa[id]; mudou = true; }
      }
    }
    if (mudou) { this.guardar({ leitura: true }); this._indiceDesatualizado = true; }
    return mudou;
  }

  /** Como estão no índice os ficheiros/avulsos que usam a mensagem `id` (para saber se uma edição mudou algo). */
  _retratoDaMensagem(id) {
    const out = [];
    for (const [nome, mapa] of [['F', this.estado.ficheiros || {}], ['L', this.estado.lixoFicheiros || {}]]) {
      for (const [k, f] of Object.entries(mapa)) {
        if (Object.values((f && f.partes) || {}).some((pt) => pt && Number(pt.msgId) === id)) out.push(nome + k + JSON.stringify(f));
      }
    }
    for (const a of this.estado.avulsos || []) if (Number(a.msgId) === id) out.push('A' + JSON.stringify(a));
    return out.join('|');
  }

  /**
   * Aviso em tempo real do Telegram para o canal deste disco:
   *   { tipo: 'apagadas', ids } | { tipo: 'editada', id, legenda, info } | { tipo: 'nova', id }.
   * Devolve { mudou, novidades }: `novidades` pede uma leitura das mensagens novas (folders.json incluído).
   */
  aplicarEventoRemoto(ev) {
    if (!ev || !this.estado.canal) return { mudou: false, novidades: false };
    if (ev.tipo === 'apagadas') return { mudou: this.esquecerMensagens(ev.ids) > 0, novidades: false };
    if (ev.tipo === 'nova') return { mudou: false, novidades: Number(ev.id) > (Number(this.estado.ultimoMsgId) || 0) };
    if (ev.tipo === 'editada') {
      const id = Number(ev.id);
      // Só mensagens que este índice já leu; as outras chegam pela leitura das novidades.
      if (!Number.isInteger(id) || id > (Number(this.estado.ultimoMsgId) || 0)) return { mudou: false, novidades: true };
      if (this._eventosNaReleitura) this._eventosNaReleitura.push(ev);
      const antes = this._retratoDaMensagem(id);
      const tipo = this.processarMensagem({ id, legenda: ev.legenda || '', info: ev.info || null });
      if (tipo === 'pastas') return { mudou: false, novidades: false };
      // As edições feitas por este PC (mover, renomear) também chegam aqui: sem diferença, nada a fazer.
      if (this._retratoDaMensagem(id) === antes) return { mudou: false, novidades: false };
      this.guardar({ leitura: true });
      return { mudou: true, novidades: false };
    }
    return { mudou: false, novidades: false };
  }

  /** Volta a ler os ficheiros cifrados que ficaram à espera da chave (depois de a restaurar). */
  reprocessarCifrados() {
    const P = this.estado.cifradosPendentes || {};
    const ids = Object.keys(P).map(Number).sort((a, b) => a - b);
    let lidos = 0;
    for (const id of ids) {
      const r = P[id];
      const tipo = this.processarMensagem({ id, legenda: r.legenda, info: r.info });
      if (tipo !== 'cifrado' && tipo !== 'cifrado-outra-chave') lidos++;
    }
    if (ids.length) this.guardar();
    return { lidos, pendentes: Object.keys(this.estado.cifradosPendentes || {}).length };
  }

  /**
   * Depois de apagar a chave: os ficheiros cifrados saem do índice e a próxima sincronização varre o
   * canal todo, para eles voltarem a ficar à espera da chave (sem tocar em nada no Telegram).
   */
  esquecerCifrados() {
    let n = 0;
    for (const mapa of [this.estado.ficheiros || {}, this.estado.lixoFicheiros || {}]) {
      for (const [id, f] of Object.entries(mapa)) {
        if (f.e) { delete mapa[id]; n++; }
      }
    }
    this.estado.varridoTotalEm = 0;
    this.guardar();
    return n;
  }

  /** Quantos ficheiros cifrados este disco tem à espera de chave. */
  contarCifradosPendentes() {
    return Object.keys(this.estado.cifradosPendentes || {}).length;
  }

  /** Os envios para este disco vão cifrados? (interruptor por disco + chave presente) */
  /** Id do disco (canal) desta ponte, como string. */
  idDisco() { const c = this.estado.canal || this.canal; return c && c.id != null ? String(c.id) : null; }

  /** Chave com que este disco cifra os envios: a Chave Teldra dele, se tiver, senão a Chave TeleDrive. */
  chaveDeEnvio() { return this.chaveiro.chaveDoDisco(this.idDisco()); }

  /** Contagem dos ficheiros cifrados por chave: { teledrive, teldra, retirada, desconhecida }. */
  contarPorChave() {
    const disco = this.idDisco();
    const c = { teledrive: 0, teldra: 0, retirada: 0, desconhecida: 0 };
    for (const f of this.listarCifrados()) c[this.chaveiro.tipoChave(f.kid, disco) || 'desconhecida']++;
    return c;
  }

  cifrarEnviosAtivo() {
    const c = this.estado.canal;
    return !!(c && this.chaveiro.cifrarEnvios(c.id));
  }

  /**
   * Legenda de uma parte: `td1:` normal ou, para ficheiros cifrados (`f.e`), `tde1:` com o manifesto
   * cifrado com a chave de conteúdo e "e": true, como o ManifestCodec do TeleDrive.
   */
  _legenda(f, params) {
    const cap = codificarManifesto(params);
    if (!f || !f.e) return cap;
    // O manifesto vai sempre com a chave que cifrou o conteúdo (ficheiros de antes de uma troca de chave).
    const chave = this.chaveiro.chavePorId(f.kid);
    if (!chave) throw Object.assign(new Error('Este ficheiro está cifrado e o Teldra não tem a chave: restaura a chave em "Encriptação".'), { code: 'EACCES' });
    const obj = JSON.parse(cap.slice(TD1.length));
    const ordenado = {};
    for (const k of Object.keys(obj)) { if (k === 'ct') ordenado.e = true; ordenado[k] = obj[k]; }
    if (!ordenado.e) ordenado.e = true;
    const leg = cifra.cifrarLegenda(chave, JSON.stringify(ordenado), this._prefixoCifrado(f.kid));
    if (leg.length > 1024) throw Object.assign(new Error('O nome ou a pasta são demasiado longos para guardar este ficheiro cifrado (limite de legenda do Telegram).'), { code: 'ENAMETOOLONG' });
    return leg;
  }

  /**
   * Prefixo da legenda cifrada para um ficheiro com a chave `kid`: tdk1: quando essa chave é a chave
   * própria do disco no formato do TeleDrive 1.8+ (vista em legendas tdk1: deste canal, ou Chave Teldra
   * restaurada de uma cópia #drivekey); senão tde1:, como sempre.
   */
  _prefixoCifrado(kid) {
    if (kid && this.estado.kidsTdk1 && this.estado.kidsTdk1[kid]) return TDK1;
    const disco = this.idDisco();
    if (kid && this.chaveiro.formatoTeleDrive(disco) && cifra.idChave(this.chaveiro.chavePropria(disco)) === kid) return TDK1;
    return TDE1;
  }

  varreduraTotal() { return this.varrer(true); }

  /**
   * Releitura completa sem esvaziar o índice em uso: lê o canal todo para uma cópia e só no fim troca.
   * Se o disco mudou entretanto (envio, apagar, mover...), deita a cópia fora para não ressuscitar
   * ficheiros apagados; a próxima sincronização completa trata disso.
   */
  async varreduraTotalSombra() {
    const geracao = this._geracao || 0;
    const sombra = Object.create(this);
    sombra.estado = { ...this.estado };
    sombra.guardar = () => {};
    // Em segundo plano não há pressa: páginas mais espaçadas, bem abaixo do ritmo que provoca FloodWait.
    sombra._lerDevagar = true;
    // Apagamentos e edições avisados pelo Telegram enquanto a cópia é lida: repõem-se depois da troca.
    const eventos = this._eventosNaReleitura = [];
    let r;
    try {
      r = await PonteTeleDrive.prototype.varrer.call(sombra, true);
    } finally {
      if (this._eventosNaReleitura === eventos) this._eventosNaReleitura = null;
    }
    if (!r.ok) return r;
    return this._comLock(async () => {
      if ((this._geracao || 0) !== geracao) return { ok: false, motivo: 'o disco mudou durante a releitura' };
      const ultimoAntes = this.estado.ultimoMsgId;
      for (const k of ['ficheiros', 'lixoFicheiros', 'avulsos', 'pastaEstado', 'pastaMsgIds', 'pastasPorLer', 'cifradosPendentes', 'varridoTotalEm', 'cifradosGuardados']) {
        this.estado[k] = sombra.estado[k];
      }
      for (const k of ['copiaChaveMsgId', 'copiaTeldraMsgId']) {
        if (k in sombra.estado) this.estado[k] = sombra.estado[k];
        else delete this.estado[k];
      }
      // Mensagens que chegaram depois de a cópia passar por elas: volta a lê-las por cima.
      this.estado.ultimoMsgId = Math.min(ultimoAntes, r.maxId || ultimoAntes);
      for (const ev of eventos) this.aplicarEventoRemoto(ev);
      this.guardar({ leitura: true });
      const inc = await this.varrer(false);
      return { ...r, lidas: r.lidas + ((inc && inc.lidas) || 0) };
    });
  }

  /**
   * Formata o disco: apaga no Telegram todas as mensagens com ficheiros do canal (ficheiros,
   * partes, pastas, índices e o que está na Reciclagem). O canal, a descrição com a marca
   * #teledrive-storage e o aviso fixado (texto) ficam. A cópia da chave (teledrive.keybackup)
   * fica, a não ser que `apagarCopiaChave`. No fim volta a ler o canal (índice vazio).
   * IRREVERSÍVEL.
   */
  async formatar({ apagarCopiaChave = false } = {}) {
    return this._comLock(async () => {
      const canal = await this.garantirCanal();
      if (!canal) throw new Error('Canal do disco não encontrado.');
      const ref = this._refCanal();
      const apagar = [];
      let mantidas = 0;
      for await (const { msg, info } of this.storage.varrerCanal(ref, 0)) {
        const nome = String((info && info.name) || '').toLowerCase();
        const legenda = String(msg.message || msg.caption || '');
        const ehCopiaChave = nome === 'teledrive.keybackup' || legenda.startsWith('#teledrive-keybackup');
        if (ehCopiaChave && !apagarCopiaChave) { mantidas++; continue; }
        apagar.push(msg.id);
      }
      if (apagar.length) await this.storage.deleteMessages(apagar, ref);
      this.log(`[Formatar] ${apagar.length} mensagem(ns) apagada(s) no canal "${(this.estado.canal && this.estado.canal.title) || ''}"${mantidas ? `; ${mantidas} cópia(s) da chave mantida(s)` : ''}.`);
      return { apagadas: apagar.length, copiasChaveMantidas: mantidas };
    }).then(async (r) => {
      await this.varreduraTotal();
      return r;
    });
  }
  varreduraIncremental() { return this.varrer(false); }

  /** Resolve o caminho com barra inicial ("/Filmes/2025" ou "") de um ficheiro `td1:`. */
  _pastaDoFicheiro(f, mapaPastas) {
    if (f.fid && mapaPastas.idParaCaminho.has(f.fid)) {
      return mapaPastas.idParaCaminho.get(f.fid);
    }
    return pastaComBarra(f.p);
  }

  /** (Re)injeta a árvore do TeleDrive em `subRaiz` ("/" quando só Telegram, ou "/Telegram" quando multi-nuvem). */
  aplicar(index, subRaiz = this.subRaiz || '/') {
    const canal = this.estado.canal;
    if (!canal) return null;
    const sr = norm(subRaiz || '/');
    this.subRaiz = sr;
    const prefix = sr === '/' ? '' : sr;
    if (sr === '/') {
      index._reset();
      const rootNode = index.get('/');
      if (rootNode) { rootNode.origem = 'teledrive'; }
    } else {
      if (index.get(sr)) index.remove(sr);
      const rootNode = index.mkdirp(sr, true);
      if (rootNode) { rootNode.origem = 'teledrive'; }
    }

    const ref = this._refCanal();
    const mapaPastas = construirMapaPastas(this.estado.pastaEstado);

    // 1) Injeta todas as pastas e subpastas aninhadas (inclusive vazias!)
    for (const pasta of mapaPastas.ativas) {
      const fullDir = prefix + pasta.path;
      try {
        const nd = index.mkdirp(fullDir, true);
        if (nd) {
          nd.origem = 'teledrive';
          nd.tdFolderId = pasta.id;
          nd.fav = !!pasta.entry.fv;
          nd.mtime = pasta.entry.mt || Date.now();
          nd.ctime = pasta.entry.ct || nd.mtime;
        }
      } catch {}
    }

    // 2) Injeta ficheiros td1: (grandes já remontados)
    let ficheiros = 0, incompletos = 0;
    const ocupados = new Set();
    for (const [id, f] of Object.entries(this.estado.ficheiros)) {
      if (ehProtegido(f.n, '')) continue;
      const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
      if (!ordem.length) { incompletos++; continue; }
      const partes = ordem.map((pi) => {
        const pt = f.partes[pi];
        const x = { backend: 'teledrive', chat: ref, msgId: pt.msgId, size: pt.size || 0 };
        if (f.e) { x.enc = true; x.guardado = pt.guardado || cifra.tamanhoCifrado(pt.size || 0); if (f.kid) x.kid = f.kid; }
        return x;
      });
      const somaPartes = partes.reduce((t, x) => t + (x.size || 0), 0);
      if (f.pc > 1 && partes.length < f.pc) {
        incompletos++;
        this.log(`"${f.n}": só ${partes.length}/${f.pc} partes visíveis.`);
      }
      const pasta = this._pastaDoFicheiro(f, mapaPastas); // "" ou "/Filmes/2025"
      const dir = prefix + pasta || '/';
      if (dir !== '/') {
        try {
          index.mkdirp(dir, true);
          let cur = dir;
          while (cur.length >= sr.length && cur !== '/') {
            const dnd = index.get(cur);
            if (dnd) dnd.origem = 'teledrive';
            if (cur === sr) break;
            cur = parentOf(cur);
          }
        } catch {}
      }
      const caminho = prefix + (pasta || '') + '/' + sanitizarNome(f.n);
      const existente = index.get(caminho);
      if (existente && (existente.mtime || 0) > (f.mt || 0)) continue;
      try {
        index.putFile(caminho, { size: f.s || somaPartes, parts: partes, mtime: f.mt || Date.now() });
        const nd = index.get(caminho);
        if (nd) {
          nd.origem = 'teledrive';
          nd.tdId = id;
          nd.fav = !!f.fv;
          nd.partCount = f.pc || partes.length;
          // Envio cortado a meio (ex.: PC desligado à força): faltam partes no canal. Fica marcado para a
          // sincronização o voltar a enviar em vez de o dar como igual só porque o tamanho bate certo.
          if (f.pc > 1 && partes.length < f.pc) { nd.incompleto = true; nd.partesVisiveis = partes.length; } else { delete nd.incompleto; delete nd.partesVisiveis; }
          nd.mime = f.m || mimePorNome(f.n);
          if (f.e) { nd.cifrado = true; if (f.kid) nd.kid = f.kid; else delete nd.kid; } else { delete nd.cifrado; delete nd.kid; }
        }
        ocupados.add(caminho.toLowerCase());
        ficheiros++;
      } catch (e) { this.log('Não injectei', caminho, '-', e.message); }
    }

    // 3) Injeta documentos soltos (não protegidos) na raiz do TeleDrive
    let avulsos = 0;
    for (const a of this.estado.avulsos) {
      if (ehProtegido(a.name, '')) continue;
      const caminho = prefix + '/' + sanitizarNome(a.name);
      if (ocupados.has(caminho.toLowerCase()) || index.get(caminho)) continue;
      try {
        index.putFile(caminho, { size: a.size || 0, parts: [{ backend: 'teledrive', chat: ref, msgId: a.msgId, size: a.size || 0 }], mtime: Date.now() });
        const nd = index.get(caminho);
        if (nd) {
          nd.origem = 'teledrive';
          nd.avulso = true;
          nd.avulsoMsgId = a.msgId;
          nd.partCount = 1;
          nd.mime = mimePorNome(a.name);
        }
        avulsos++;
      } catch {}
    }
    return { subRaiz: sr, ficheiros, avulsos, incompletos, pastas: mapaPastas.ativas.length };
  }

  ehCaminhoTeleDrive(p) {
    if (!this.subRaiz) return false;
    const n = norm(p).toLowerCase();
    const r = this.subRaiz.toLowerCase();
    if (r === '/') return true;
    return n === r || n.startsWith(r + '/');
  }

  caminhoInterno(p) {
    const n = norm(p || '/');
    if (this.subRaiz === '/') return limparCaminho(n);
    if (n.toLowerCase() === this.subRaiz.toLowerCase()) return '/';
    if (n.toLowerCase().startsWith(this.subRaiz.toLowerCase() + '/')) return limparCaminho(norm(n.slice(this.subRaiz.length)));
    return '/';
  }

  // ==================== OPERAÇÕES DE ESCRITA SEGURA (FORMATO NATIVO TELEDRIVE v1.6) ====================

  /** Publica `teledrive.folders.json` fazendo merge com o remoto antes de enviar (evita conflitos com Android). */
  async _publicarEstadoPastas() {
    const ref = this._refCanal();
    if (!ref) throw new Error('Canal TeleDrive não ligado');
    const { estado: remoto, msgIds: antigos } = await this._lerEstadoPastasRemoto(ref);
    const mesclado = mesclarEstadoPastas(remoto, this.estado.pastaEstado);
    const jsonBuf = this._selarPastas(Buffer.from(JSON.stringify(mesclado), 'utf8'));
    const enviado = await this.storage.uploadBuffer(jsonBuf, ARQ_PASTAS, MARCA_PASTAS, ref);
    if (antigos.length) {
      try { await this.storage.deleteMessages(antigos, ref); } catch (e) {
        this.log('Aviso ao limpar teledrive.folders.json antigos:', e.message);
      }
    }
    this.estado.pastaEstado = mesclado;
    this.estado.pastaMsgIds = [enviado.msgId];
    this.estado.pastaPublicadaId = enviado.msgId;
    if (enviado.msgId > this.estado.ultimoMsgId) this.estado.ultimoMsgId = enviado.msgId;
    this.guardar();
    return mesclado;
  }

  /** Garante que a cadeia de subpastas (ex.: "/Filmes/2025/Acao") existe em `pastaEstado` e sincroniza com o Telegram. */
  async _garantirPastaSemLock(caminhoInternoPasta, publicarSeAlterou = true) {
    const n = norm(caminhoInternoPasta || '/');
    if (n === '/') return { id: null, path: '', relPath: '' };
    const segs = n.slice(1).split('/').filter(Boolean).map(sanitizarNome);
    for (const seg of segs) {
      if (ehProtegido(seg, '')) throw Object.assign(new Error('Nome reservado do sistema'), { code: 'EPERM' });
    }
    let mapa = construirMapaPastas(this.estado.pastaEstado);
    const existente = mapa.caminhoParaId.get(('/' + segs.join('/')).toLowerCase());
    if (existente) {
      const full = mapa.idParaCaminho.get(existente);
      return { id: existente, path: full, relPath: full.slice(1) };
    }

    let parentId = null;
    let curPath = '';
    let mudou = false;
    const now = Date.now();
    for (const seg of segs) {
      curPath += '/' + seg;
      const ja = mapa.caminhoParaId.get(curPath.toLowerCase());
      if (ja) {
        parentId = ja;
        continue;
      }
      const id = crypto.randomUUID();
      const entry = { id, n: seg, ct: now, mt: now, ca: now };
      if (parentId) entry.p = parentId;
      this.estado.pastaEstado.f.push(entry);
      if (Array.isArray(this.estado.pastaEstado.d)) {
        this.estado.pastaEstado.d = this.estado.pastaEstado.d.filter((x) => x.id !== id);
      }
      parentId = id;
      mudou = true;
      mapa = construirMapaPastas(this.estado.pastaEstado);
    }
    if (mudou) {
      this.guardar();
      if (publicarSeAlterou) await this._publicarEstadoPastas();
    }
    return { id: parentId, path: curPath, relPath: curPath.slice(1) };
  }

  /**
   * Cria várias pastas de uma vez (sincronizar pastas): publica o `teledrive.folders.json` uma só vez no fim,
   * em vez de uma vez por pasta (cada publicação lê, envia e apaga mensagens no canal).
   */
  async criarPastas(caminhosDrive, index, onProgresso) {
    return this._comLock(async () => {
      let mudou = false, feitas = 0;
      const antes = this.estado.pastaEstado.f.length;
      for (const c of caminhosDrive) {
        if (!this.ehCaminhoTeleDrive(c)) throw Object.assign(new Error(`Só é permitido criar pastas dentro de ${this.subRaiz}`), { code: 'EPERM' });
        const interno = this.caminhoInterno(c);
        if (interno !== '/') await this._garantirPastaSemLock(interno, false);
        feitas++;
        if (onProgresso) onProgresso(feitas, caminhosDrive.length);
      }
      mudou = this.estado.pastaEstado.f.length !== antes;
      if (mudou) await this._publicarEstadoPastas();
      if (index) this.aplicar(index);
      if (mudou) this.log(`Criadas ${this.estado.pastaEstado.f.length - antes} pasta(s) de uma vez.`);
      return { criadas: this.estado.pastaEstado.f.length - antes };
    });
  }

  /** Cria uma pasta (e pais se necessário) no canal TeleDrive e no IndexStore. */
  async criarPasta(caminhoDrive, index) {
    return this._comLock(async () => {
      if (!this.ehCaminhoTeleDrive(caminhoDrive)) {
        throw Object.assign(new Error(`Só é permitido criar pastas dentro de ${this.subRaiz}`), { code: 'EPERM' });
      }
      const interno = this.caminhoInterno(caminhoDrive);
      if (interno === '/') throw Object.assign(new Error('Pasta raiz já existe'), { code: 'EEXIST' });
      const res = await this._garantirPastaSemLock(interno, true);
      if (index) this.aplicar(index);
      return res;
    });
  }

  /**
   * Envia um ficheiro local para o canal TeleDrive no formato nativo `td1:` v1/v2 (100% compatível com Android).
   * Se > 2000 MiB, fatia em blocos exatos de 512 MiB (`<uuid>.0.part`, `.1.part`, ...).
   */
  /**
   * Envia um ficheiro local para o canal no formato do TeleDrive: `td1:` (nome real, ou "<uuid>.<i>.part"
   * acima de 2000 MiB) ou, com `cifrarCom` (chave), cifrado como o PartUploader: cada parte cifrada à
   * parte, "<uuid>.<i>.part", application/octet-stream, legenda tde1:. Se falhar a meio, apaga as partes
   * já enviadas (como PartUploader.discardParts). Devolve { partes, msgIds }.
   */
  /**
   * `ler` (optional): sequential reader of the file's bytes (read(n) -> Buffer) instead of `caminhoLocal`.
   * The parts then go straight from it to the Telegram (cipher block by block), with no file on disk;
   * `meta.size` must be the exact size.
   */
  async _enviarPartes(caminhoLocal, meta, { cifrarCom = null, onProgress = null, ref = this._refCanal(), jaEnviadas = null, ler = null } = {}) {
    const tamanho = ler ? Number(meta.size) || 0 : fs.statSync(caminhoLocal).size;
    const fileId = meta.id;
    const nome = meta.name;
    const partes = {};
    const msgIds = [];
    fs.mkdirSync(this.tmpDir, { recursive: true });
    const base = {
      id: fileId, name: nome, folderPath: meta.folderPath || '', folderId: meta.folderId || null,
      mime: meta.mime || mimePorNome(nome), size: tamanho, createdAt: meta.createdAt, modifiedAt: meta.modifiedAt,
      favorite: !!meta.favorite, trashedAt: meta.trashedAt || null,
    };
    const fCifra = cifrarCom ? { e: true, kid: cifra.idChave(cifrarCom) } : null;
    // Como TransferExecutor.splitsIntoParts: com cifra conta o tamanho já cifrado.
    const tamDecisao = cifrarCom ? cifra.tamanhoCifrado(tamanho) : tamanho;
    const totalPartes = tamDecisao <= LIMITE_PARTE_UNICA ? 1 : Math.ceil(tamanho / PARTE_512);
    let enviadosBytes = 0;
    try {
      for (let pi = 0; pi < totalPartes; pi++) {
        const offset = totalPartes === 1 ? 0 : pi * PARTE_512;
        const tamParte = totalPartes === 1 ? tamanho : Math.min(PARTE_512, tamanho - offset);
        // Retomar um envio cortado a meio: a parte já está no canal, não volta a subir.
        if (jaEnviadas && jaEnviadas[pi]) {
          partes[pi] = { ...jaEnviadas[pi] };
          enviadosBytes += tamParte;
          if (onProgress) onProgress(enviadosBytes, tamanho);
          continue;
        }
        const params = totalPartes === 1 ? { ...base, partCount: 1 }
          : { ...base, partCount: totalPartes, partIndex: pi, partOffset: offset, partSize: tamParte };
        const nomeParte = (cifrarCom || totalPartes > 1) ? `${fileId}.${pi}.part` : nome;
        let origem = caminhoLocal;
        let tmpParte = null;
        let guardado = null;
        if (ler) {
          // Straight from the stream: the part (encrypted on the fly if needed) is never written to disk.
          origem = null;
          if (cifrarCom) guardado = cifra.tamanhoCifrado(tamParte);
        } else if (cifrarCom) {
          tmpParte = path.join(this.tmpDir, `up-${fileId}-${pi}.tde`);
          guardado = await cifra.cifrarFicheiro(cifrarCom, caminhoLocal, tmpParte, offset, tamParte);
          origem = tmpParte;
        } else if (totalPartes > 1) {
          tmpParte = path.join(this.tmpDir, `up-${fileId}-${pi}.part`);
          await copiarTrecho(caminhoLocal, tmpParte, offset, tamParte);
          origem = tmpParte;
        }
        try {
          // Ficheiro grande: se o Telegram pediu uma pausa (FloodWait) a meio, espera por ela em vez de
          // recusar esta parte e deitar fora as que já subiram.
          if (pi > 0 && typeof this.storage.esperarPausaFlood === 'function') await this.storage.esperarPausaFlood();
          const legenda = fCifra ? this._legenda(fCifra, params) : codificarManifesto(params);
          const progresso = (frac) => onProgress && onProgress(enviadosBytes + Math.round(frac * tamParte), tamanho);
          const r = ler
            ? await this.storage.uploadSequencial(cifrarCom ? cifra.cifradorSequencial(cifrarCom, ler, tamParte) : ler,
              cifrarCom ? guardado : tamParte, nomeParte, legenda, progresso, ref)
            : await this.storage.uploadFile(origem, nomeParte, legenda, progresso, ref);
          msgIds.push(r.msgId);
          partes[pi] = guardado != null ? { msgId: r.msgId, size: tamParte, offset, guardado } : { msgId: r.msgId, size: tamParte, offset };
          enviadosBytes += tamParte;
        } finally {
          if (tmpParte) { try { fs.rmSync(tmpParte, { force: true }); } catch {} }
        }
      }
    } catch (err) {
      if (msgIds.length) {
        // Envio falhado a meio: as partes que já subiram não ficam no canal (o ficheiro nunca aparece meio feito).
        try {
          await this.storage.deleteMessages(msgIds, ref);
          // The channel scan may already have picked these parts up as an incomplete file (e.g. «2/6p»):
          // forget them, or the panel keeps showing a file whose messages are gone (18/12).
          this._tirarPartes(msgIds);
          this.log(`"${nome}": envio falhou na parte ${msgIds.length + 1}/${totalPartes} (${err.message}); apaguei as ${msgIds.length} parte(s) que já tinham subido.`);
        } catch (e2) {
          this.log(`"${nome}": envio falhou na parte ${msgIds.length + 1}/${totalPartes} e não consegui apagar as ${msgIds.length} parte(s) já enviadas (${e2.message}). Fica incompleto no disco: apaga-o à mão.`);
        }
      }
      throw err;
    }
    return { partes, msgIds };
  }

  /**
   * O conteúdo de `f` abriu com `chave`, que não era a do kid: corrige o kid no índice. Assim o selo
   * «chave antiga» e o «Atualizar cifra» passam a saber deste ficheiro. Devolve true se mudou.
   */
  _corrigirKid(f, chave) {
    const kid = cifra.idChave(chave);
    if (!f || !f.e || !kid || f.kid === kid) return false;
    f.kid = kid;
    this.guardar();
    this.log(`"${f.n}" abriu com outra chave deste PC (${kid}); índice corrigido.`);
    return true;
  }

  /** Corrige o kid do ficheiro que tem a parte `msgId` (leituras pelo disco, que só conhecem a parte). */
  corrigirKidDaParte(msgId, chave) {
    for (const mapa of [this.estado.ficheiros || {}, this.estado.lixoFicheiros || {}]) {
      for (const f of Object.values(mapa)) {
        if (f.e && Object.values(f.partes || {}).some((pt) => pt.msgId === msgId)) return this._corrigirKid(f, chave);
      }
    }
    return false;
  }

  /** Ficheiros cifrados com uma chave retirada (selo «⚠ Chave retirada»). */
  contarChaveAntiga() { return this.contarPorChave().retirada; }

  /** Ficheiros cifrados deste disco (ativos e na Reciclagem), para o motor de troca de chave / tirar a cifra. */
  listarCifrados() {
    const out = [];
    for (const [mapa, lixo] of [[this.estado.ficheiros || {}, false], [this.estado.lixoFicheiros || {}, true]]) {
      for (const [id, f] of Object.entries(mapa)) {
        if (!f.e) continue;
        const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
        out.push({ id, nome: f.n, bytes: Number(f.s) || 0, kid: f.kid || null, lixo, msgIds: ordem.map((pi) => f.partes[pi].msgId) });
      }
    }
    return out;
  }

  /** Escreve em `destino` o conteúdo original (decifrado) de um ficheiro do índice. Devolve o SHA-256. */
  async _descarregarClaro(f, destino, onProgress) {
    const ref = this._refCanal();
    const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
    if (f.pc > 1 && ordem.length < f.pc) throw new Error(`"${f.n}" está incompleto no canal (${ordem.length}/${f.pc} partes).`);
    // A chave do kid primeiro; se não abrir, as outras deste PC (ficheiros de antes de uma troca de chave).
    const chaves = f.e ? this.chaveiro.chavesPara(f.kid) : [];
    if (f.e && !chaves.length) throw Object.assign(new Error(`Falta a chave para abrir "${f.n}".`), { code: 'EACCES' });
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destino);
    const escrever = (b) => new Promise((res, rej) => { out.write(b, (e) => (e ? rej(e) : res())); });
    let feitos = 0;
    try {
      for (const pi of ordem) {
        const pt = f.partes[pi];
        const parte = { backend: 'teledrive', chat: ref, msgId: pt.msgId, size: pt.size || 0 };
        let fonte;
        if (f.e) {
          const guardado = pt.guardado || cifra.tamanhoCifrado(pt.size || 0);
          const bruta = { ...parte, size: guardado };
          fonte = cifra.decifrarIntervalo({ chaves, aoChave: (k) => this._corrigirKid(f, k), guardado, inicio: 0, fim: (pt.size || 0) - 1, lerGuardado: (a, b) => this.storage.readRange(bruta, a, b) });
        } else {
          fonte = this.storage.readRange(parte, 0, (pt.size || 0) - 1);
        }
        if ((pt.size || 0) > 0) {
          for await (const b of fonte) { hash.update(b); await escrever(b); feitos += b.length; if (onProgress) onProgress(feitos); }
        }
      }
    } finally {
      await new Promise((res) => out.end(res));
    }
    if (feitos !== (Number(f.s) || feitos)) throw new Error(`"${f.n}": li ${feitos} B mas o ficheiro tem ${f.s} B.`);
    return hash.digest('hex');
  }

  /**
   * Volta a enviar um ficheiro (ativo ou na Reciclagem) com outra cifra: `cifrarCom` = chave nova, ou null
   * para o enviar sem cifra. Mantém nome, pasta, datas, favorito e Reciclagem. Só apaga as mensagens
   * originais depois de confirmar que as novas existem no canal. `novoId` permite retomar sem duplicar.
   */
  async reenviarFicheiro(id, { cifrarCom = null, novoId = crypto.randomUUID(), onProgress = null, index = null } = {}) {
    return this._comLock(async () => {
      const ref = this._refCanal();
      if (!ref) throw new Error('Canal TeleDrive não disponível');
      const F = this.estado.ficheiros;
      const L = this.estado.lixoFicheiros || (this.estado.lixoFicheiros = {});
      const lixo = !F[id] && !!L[id];
      const f = F[id] || L[id];
      if (!f) throw Object.assign(new Error('Ficheiro já não está no índice (foi apagado?).'), { code: 'ENOENT' });
      const antigos = Object.values(f.partes || {}).map((pt) => pt.msgId).filter(Number.isInteger);
      fs.mkdirSync(this.tmpDir, { recursive: true });
      const tmp = path.join(this.tmpDir, `reenv-${novoId}.bin`);
      const total = (Number(f.s) || 0) * 2;
      try {
        await this._descarregarClaro(f, tmp, (n) => onProgress && onProgress(n, total));
        const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
        const r = await this._enviarPartes(tmp, {
          id: novoId, name: f.n, folderPath: caminhoRelativoTd(this._pastaDoFicheiro(f, mapaPastas)), folderId: f.fid || null,
          mime: f.m || mimePorNome(f.n), size: f.s, createdAt: f.ct, modifiedAt: f.mt, favorite: !!f.fv,
          trashedAt: lixo ? (f.tr || Date.now()) : null,
        }, { cifrarCom, ref, onProgress: (n) => onProgress && onProgress((Number(f.s) || 0) + n, total) });
        // Confirma que as partes novas estão no canal antes de tocar nas originais.
        if (this.storage.mensagensExistem) {
          const existem = await this.storage.mensagensExistem(ref, r.msgIds);
          if (!existem.every(Boolean)) {
            await this.storage.deleteMessages(r.msgIds, ref).catch(() => {});
            throw new Error(`O Telegram não confirmou a cópia nova de "${f.n}"; o original ficou intacto.`);
          }
        }
        const novo = { ...f, id: novoId, partes: r.partes, pc: Object.keys(r.partes).length };
        if (cifrarCom) { novo.e = true; novo.kid = cifra.idChave(cifrarCom); } else { delete novo.e; delete novo.kid; }
        (lixo ? L : F)[novoId] = novo;
        delete F[id]; delete L[id];
        this.estado.ultimoMsgId = Math.max(this.estado.ultimoMsgId, ...r.msgIds);
        this.guardar();
        const protegidos = new Set(this.estado.pastaMsgIds || []);
        const apagar = antigos.filter((m) => !protegidos.has(m));
        if (apagar.length) await this.storage.deleteMessages(apagar, ref);
        if (index) this.aplicar(index);
        this.log(`Reenviado ${cifrarCom ? 'com a chave nova' : 'sem cifra'}: ${f.n} (${f.s} B).`);
        return { novoId, novosMsgIds: r.msgIds, antigosMsgIds: apagar };
      } finally {
        try { fs.rmSync(tmp, { force: true }); } catch {}
      }
    });
  }

  /** Apaga mensagens antigas que ficaram para trás quando um reenvio foi interrompido depois de enviar. */
  async apagarMensagensRestantes(msgIds) {
    return this._comLock(async () => {
      const ref = this._refCanal();
      const usados = new Set();
      for (const mapa of [this.estado.ficheiros || {}, this.estado.lixoFicheiros || {}]) {
        for (const f of Object.values(mapa)) for (const pt of Object.values(f.partes || {})) usados.add(pt.msgId);
      }
      const protegidos = new Set(this.estado.pastaMsgIds || []);
      const ids = (msgIds || []).filter((m) => Number.isInteger(m) && !usados.has(m) && !protegidos.has(m));
      if (ids.length) await this.storage.deleteMessages(ids, ref);
      return ids.length;
    });
  }

  /**
   * Uma linha por envio no servidor.log (tamanho, tempo, velocidade e workers), para se perceber
   * depois porque é que a velocidade mudou: Telegram mais lento, ritmo reduzido por FloodWait ou fila.
   */
  _registarEnvio(nome, tamanho, ms) {
    try {
      const mb = tamanho / 1048576;
      const seg = Math.max(0.001, ms / 1000);
      const vel = mb / seg;
      const st = this.storage;
      const w = st && typeof st.uploadWorkersEfetivos === 'function' ? st.uploadWorkersEfetivos() : null;
      const max = st && st.uploadWorkers;
      const rec = w != null && max && w < max ? ` · ${w} de ${max} workers (ritmo reduzido depois de um FloodWait)` : '';
      const fmt = (n, d) => n.toFixed(d).replace('.', ',');
      this.log(`[Envio] "${nome}" · ${fmt(mb, mb < 10 ? 2 : 1)} MB em ${fmt(seg, 1)} s (${vel >= 1 ? fmt(vel, 2) + ' MB/s' : Math.round(vel * 1024) + ' KB/s'})${rec}`);
    } catch {}
  }

  /**
   * `ler` + `tamanho` (optional) instead of `caminhoLocal`: the bytes come in order from a stream (upload
   * dragged onto the panel) and go straight to the channel, with no temporary copy. No resuming then.
   */
  async uploadArquivo({ caminhoLocal, caminhoDrive, onProgress, index, desistir = null, ler = null, tamanho: tamanhoFluxo = null }) {
    if (ler && (!this.storage || typeof this.storage.uploadSequencial !== 'function')) throw new Error('Envio direto não disponível');
    return this._comLock(async () => {
      // Uploads to the same disk wait in line; one whose client already hung up is not started.
      if (desistir && desistir()) throw Object.assign(new Error('Upload dropped: the client gave up before its turn.'), { code: 'ECANCELED' });
      if (!this.ehCaminhoTeleDrive(caminhoDrive)) {
        throw Object.assign(new Error(`Escrita permitida apenas dentro de ${this.subRaiz}`), { code: 'EPERM' });
      }
      const interno = this.caminhoInterno(caminhoDrive);
      const nome = sanitizarNome(baseOf(interno));
      const pastaInterna = parentOf(interno);
      if (!nome || ehProtegido(nome, '')) {
        throw Object.assign(new Error('Nome de ficheiro protegido ou inválido'), { code: 'EPERM' });
      }
      const ref = this._refCanal();
      if (!ref) throw new Error('Canal TeleDrive não disponível');

      const tamanho = ler ? Number(tamanhoFluxo) || 0 : fs.statSync(caminhoLocal).size;
      const mime = mimePorNome(nome);
      const now = Date.now();
      const pastaInfo = await this._garantirPastaSemLock(pastaInterna, true);

      // Se já existir ficheiro com exatamente o mesmo caminho, guarda os msgIds antigos para limpar só após o novo subir
      let existentesParaSubstituir = this._encontrarPorCaminhoInterno(interno);
      const cifrarJa = this.cifrarEnviosAtivo();
      const retomar = ler ? null : await this._incompletoParaRetomar(existentesParaSubstituir, caminhoLocal, tamanho, cifrarJa, pastaInfo.id);
      if (retomar) existentesParaSubstituir = existentesParaSubstituir.filter((x) => x.f !== retomar);

      const fileId = retomar ? retomar.id : crypto.randomUUID();
      const partes = {};
      const enviadosMsgIds = [];
      fs.mkdirSync(this.tmpDir, { recursive: true });
      const cifrar = cifrarJa;

      const tEnvio0 = Date.now();
      let r0;
      try {
        r0 = await this._enviarPartes(caminhoLocal, {
          id: fileId, name: nome, folderPath: pastaInfo.relPath, folderId: pastaInfo.id,
          mime: retomar ? (retomar.m || mime) : mime, size: tamanho,
          createdAt: retomar ? (retomar.ct || now) : now, modifiedAt: retomar ? (retomar.mt || now) : now,
        }, { cifrarCom: cifrar ? this.chaveDeEnvio() : null, onProgress, ref, jaEnviadas: retomar ? retomar.partes : null, ler });
      } catch (e) {
        // The parts that went up were deleted: the panel must not keep showing them.
        if (this._indiceDesatualizado && index) { this._indiceDesatualizado = false; this.aplicar(index); }
        throw e;
      }
      if (retomar) this.log(`Retomado: "${nome}" — enviei só as ${r0.msgIds.length} parte(s) em falta de ${Object.keys(r0.partes).length}.`);
      Object.assign(partes, r0.partes);
      enviadosMsgIds.push(...r0.msgIds);
      const bytesNovos = retomar ? Object.entries(r0.partes).filter(([pi]) => !retomar.partes[pi]).reduce((t, [, x]) => t + (x.size || 0), 0) : tamanho;
      this._registarEnvio(nome, bytesNovos, Date.now() - tEnvio0);

      // Remove a versão anterior se era substituição (nunca toca em ficheiros internos!)
      for (const ant of existentesParaSubstituir) {
        await this._removerEntradaSemLock(ant, { lixo: false });
      }

      this.estado.ficheiros[fileId] = {
        id: fileId,
        n: nome,
        p: pastaInfo.path,
        fid: pastaInfo.id,
        m: mime,
        s: tamanho,
        ct: retomar ? (retomar.ct || now) : now,
        mt: retomar ? (retomar.mt || now) : now,
        pc: Object.keys(partes).length,
        partes,
        ...(retomar && retomar.fv ? { fv: true } : {}),
      };
      if (cifrar) { this.estado.ficheiros[fileId].e = true; this.estado.ficheiros[fileId].kid = cifra.idChave(this.chaveDeEnvio()); }
      const maxNovo = Math.max(...enviadosMsgIds, this.estado.ultimoMsgId);
      this.estado.ultimoMsgId = maxNovo;
      this.guardar();
      if (index) this.aplicar(index);
      this.log(`Enviado (${cifrar ? 'tde1:, cifrado' : 'td1:'}): ${pastaInfo.path}/${nome} (${tamanho} B, ${Object.keys(partes).length} parte(s)).`);
      return { id: fileId, name: nome, folderPath: pastaInfo.relPath, folderId: pastaInfo.id, size: tamanho, parts: enviadosMsgIds.length };
    });
  }

  /**
   * Envio cortado a meio (faltam partes no canal) do MESMO ficheiro que se está a enviar? Só se o tamanho,
   * a cifra, a chave e a pasta forem iguais e se os primeiros 64 KB da 1.ª e da última parte que já
   * subiram forem iguais aos do ficheiro do PC. Devolve a entrada para retomar, ou null (envia tudo).
   */
  async _incompletoParaRetomar(existentes, caminhoLocal, tamanho, cifrar, pastaId) {
    for (const ant of existentes) {
      const f = ant.tipo === 'td1' ? ant.f : null;
      if (!f || !(f.pc > 1) || Number(f.s) !== tamanho || String(f.fid || '') !== String(pastaId || '')) continue;
      const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
      if (!ordem.length || ordem.length >= f.pc) continue;
      if (!!f.e !== !!cifrar) continue;
      if (cifrar && f.kid && f.kid !== cifra.idChave(this.chaveDeEnvio())) continue;
      if (Math.ceil(tamanho / PARTE_512) !== f.pc) continue;
      try {
        const ref = this._refCanal();
        const chaves = f.e ? this.chaveiro.chavesPara(f.kid) : [];
        const fd = fs.openSync(caminhoLocal, 'r');
        try {
          for (const pi of [...new Set([ordem[0], ordem[ordem.length - 1]])]) {
            const pt = f.partes[pi];
            const n = Math.min(65536, pt.size || 0);
            if (!n || Number(pt.offset) !== pi * PARTE_512) throw new Error('parte sem tamanho/posição');
            const parte = { backend: 'teledrive', chat: ref, msgId: pt.msgId, size: pt.size || 0 };
            let fonte;
            if (f.e) {
              const guardado = pt.guardado || cifra.tamanhoCifrado(pt.size || 0);
              fonte = cifra.decifrarIntervalo({ chaves, guardado, inicio: 0, fim: n - 1, lerGuardado: (a, b) => this.storage.readRange({ ...parte, size: guardado }, a, b) });
            } else fonte = this.storage.readRange(parte, 0, n - 1);
            const bufs = []; for await (const b of fonte) bufs.push(b);
            const remoto = Buffer.concat(bufs).subarray(0, n);
            const local = Buffer.alloc(n);
            fs.readSync(fd, local, 0, n, pt.offset);
            if (!remoto.equals(local)) throw new Error(`conteúdo diferente na parte ${pi + 1}`);
          }
        } finally { fs.closeSync(fd); }
        return f;
      } catch (e) {
        this.log(`"${f.n}": não retomo o envio incompleto (${e.message}); envio o ficheiro todo.`);
      }
    }
    return null;
  }

  _encontrarPorCaminhoInterno(interno) {
    const alvo = norm(interno).toLowerCase();
    const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
    const achados = [];
    for (const [id, f] of Object.entries(this.estado.ficheiros)) {
      const p = norm(this._pastaDoFicheiro(f, mapaPastas) + '/' + sanitizarNome(f.n)).toLowerCase();
      if (p === alvo) achados.push({ tipo: 'td1', id, f });
    }
    for (const a of this.estado.avulsos) {
      const p = norm('/' + sanitizarNome(a.name)).toLowerCase();
      if (p === alvo) achados.push({ tipo: 'avulso', a });
    }
    return achados;
  }

  /**
   * Cópias repetidas dentro de uma pasta: o mesmo caminho, tamanho e cifra mais do que uma vez no canal. Fica a mais
   * recente, que é a que o painel mostra. Se essa estiver incompleta, ou se as outras tiverem outro tamanho ou outra
   * chave, não se mexe. Não gasta pedidos ao Telegram.
   */
  listarRepetidos(caminhoDrive) {
    if (!this.ehCaminhoTeleDrive(caminhoDrive)) throw Object.assign(new Error('Fora do TeleDrive'), { code: 'EPERM' });
    const raiz = this.caminhoInterno(caminhoDrive).toLowerCase();
    const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
    const completo = (f) => Object.keys(f.partes || {}).length >= (f.pc || 1);
    // O caminho só se calcula para nomes que aparecem mais do que uma vez: com dezenas de milhares de ficheiros, demorava.
    const porNome = new Map();
    for (const [id, f] of Object.entries(this.estado.ficheiros)) {
      const n = sanitizarNome(f.n), k = n.toLowerCase(), l = porNome.get(k);
      if (l) l.push({ id, f, n }); else porNome.set(k, [{ id, f, n }]);
    }
    const grupos = new Map();
    for (const { id, f, n } of [...porNome.values()].filter((l) => l.length > 1).flat()) {
      if (ehProtegido(f.n, '')) continue;
      const caminho = norm(this._pastaDoFicheiro(f, mapaPastas) + '/' + n);
      const k = caminho.toLowerCase();
      if (raiz !== '/' && !k.startsWith(raiz + '/')) continue;
      if (!grupos.has(k)) grupos.set(k, { caminho, copias: [] });
      grupos.get(k).copias.push({ id, f });
    }
    const out = [];
    for (const { caminho, copias } of grupos.values()) {
      if (copias.length < 2) continue;
      let fica = copias[0];
      for (const c of copias) if ((c.f.mt || 0) >= (fica.f.mt || 0)) fica = c;
      if (!completo(fica.f)) continue;
      const aMais = copias.filter((c) => c !== fica && c.f.s === fica.f.s && !!c.f.e === !!fica.f.e && (c.f.kid || '') === (fica.f.kid || ''));
      if (aMais.length) out.push({ caminho, bytes: fica.f.s || 0, ids: aMais.map((c) => c.id) });
    }
    return out.sort((a, b) => a.caminho.localeCompare(b.caminho));
  }

  /** Manda para a Reciclagem do Teldra as cópias pedidas, mas só as que continuam a ser repetidas neste momento. */
  async limparRepetidos(caminhoDrive, ids, { index = null } = {}) {
    return this._comLock(async () => {
      const aMais = new Set(this.listarRepetidos(caminhoDrive).flatMap((g) => g.ids));
      let feitas = 0;
      try {
        for (const id of ids) {
          if (!aMais.has(id) || !this.estado.ficheiros[id]) continue;
          await this._removerEntradaSemLock({ tipo: 'td1', id, f: this.estado.ficheiros[id] }, { lixo: true });
          feitas++;
        }
      } finally {
        if (feitas) {
          this.guardar();
          if (index) this.aplicar(index);
          this.log(`Cópias repetidas para o lixo: ${feitas}.`);
        }
      }
      return { feitas };
    });
  }

  async _removerEntradaSemLock(item, { lixo = false } = {}) {
    const ref = this._refCanal();
    const protegidosIds = new Set(this.estado.pastaMsgIds || []);
    if (item.tipo === 'td1') {
      const f = item.f;
      if (ehProtegido(f.n, '')) throw Object.assign(new Error('Ficheiro interno protegido'), { code: 'EPERM' });
      const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
      const ids = ordem.map((pi) => f.partes[pi].msgId).filter((id) => Number.isInteger(id) && !protegidosIds.has(id));
      if (lixo && this.storage.editCaption) {
        const trAt = Date.now();
        const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
        const relP = caminhoRelativoTd(this._pastaDoFicheiro(f, mapaPastas));
        for (const pi of ordem) {
          const pt = f.partes[pi];
          if (!Number.isInteger(pt.msgId) || protegidosIds.has(pt.msgId)) continue;
          const cap = this._legenda(f, {
            id: item.id, name: f.n, folderPath: relP, folderId: f.fid || null,
            mime: f.m || mimePorNome(f.n), size: f.s || 0, createdAt: f.ct, modifiedAt: Date.now(),
            trashedAt: trAt, favorite: !!f.fv, partCount: f.pc || ordem.length, partIndex: pi,
            partOffset: pt.offset ?? (pi * PARTE_512), partSize: pt.size || 0,
          });
          try {
            await this.storage.editCaption(pt.msgId, cap, ref);
          } catch (e) {
            if (!/MESSAGE_ID_INVALID/.test(String(e && (e.errorMessage || e.message)))) throw e;
            // The message is no longer in the channel (e.g. a cancelled upload whose parts were already
            // deleted): nothing to put in the Recycle Bin. Delete what is left and drop the entry.
            const resto = ids.filter((x) => x !== pt.msgId);
            if (resto.length) { try { await this.storage.deleteMessages(resto, ref); } catch {} }
            delete this.estado.ficheiros[item.id];
            this.log(`"${f.n}": its parts were no longer in the channel; removed from the index.`);
            return ids.length;
          }
        }
        if (!this.estado.lixoFicheiros) this.estado.lixoFicheiros = {};
        this.estado.lixoFicheiros[item.id] = { ...f, tr: trAt };
      } else if (ids.length) {
        await this.storage.deleteMessages(ids, ref);
      }
      delete this.estado.ficheiros[item.id];
      return ids.length;
    } else if (item.tipo === 'avulso') {
      const a = item.a;
      if (ehProtegido(a.name, '')) throw Object.assign(new Error('Ficheiro interno protegido'), { code: 'EPERM' });
      if (Number.isInteger(a.msgId) && !protegidosIds.has(a.msgId)) {
        await this.storage.deleteMessages([a.msgId], ref);
      }
      this.estado.avulsos = this.estado.avulsos.filter((x) => x.msgId !== a.msgId);
      return 1;
    }
    return 0;
  }

  /** Apaga um ficheiro OU uma pasta (e respetivo conteúdo) dentro de `/TeleDrive`. Nunca toca em metadados internos. */
  async apagar(caminhoDrive, { lixo = false, index = null } = {}) {
    return this._comLock(async () => {
      if (!this.ehCaminhoTeleDrive(caminhoDrive)) {
        throw Object.assign(new Error(`Apagamento permitido apenas dentro de ${this.subRaiz}`), { code: 'EPERM' });
      }
      const interno = this.caminhoInterno(caminhoDrive);
      if (interno === '/') {
        throw Object.assign(new Error('Não é permitido apagar a pasta raiz TeleDrive'), { code: 'EPERM' });
      }
      if (ehProtegido(baseOf(interno), '')) {
        throw Object.assign(new Error('Ficheiro interno protegido'), { code: 'EPERM' });
      }

      // 1) Tenta como ficheiro exato
      const itens = this._encontrarPorCaminhoInterno(interno);
      if (itens.length) {
        let msgsApagadas = 0;
        for (const it of itens) msgsApagadas += await this._removerEntradaSemLock(it, { lixo });
        this.guardar();
        if (index) this.aplicar(index);
        this.log(`${lixo ? 'Movido para o lixo' : 'Apagado'}: ${interno} (${msgsApagadas} msg).`);
        return { tipo: 'file', deletedMessages: msgsApagadas, trashed: !!lixo };
      }

      // 2) Tenta como pasta (apaga ficheiros dentro + adiciona tombstones em teledrive.folders.json)
      const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
      const alvoLower = interno.toLowerCase();
      const pastasAlvo = mapaPastas.ativas.filter(
        (p) => p.path.toLowerCase() === alvoLower || p.path.toLowerCase().startsWith(alvoLower + '/'),
      );
      // Também pode haver ficheiros numa pasta virtual (só via campo `p`) que ainda não estava em folders.json
      const ficheirosDentro = [];
      for (const [id, f] of Object.entries(this.estado.ficheiros)) {
        const pf = this._pastaDoFicheiro(f, mapaPastas).toLowerCase();
        if (pf === alvoLower || pf.startsWith(alvoLower + '/')) {
          ficheirosDentro.push({ tipo: 'td1', id, f });
        }
      }
      if (!pastasAlvo.length && !ficheirosDentro.length) {
        throw Object.assign(new Error('Item não encontrado em TeleDrive'), { code: 'ENOENT' });
      }

      let msgsApagadas = 0;
      for (const it of ficheirosDentro) {
        msgsApagadas += await this._removerEntradaSemLock(it, { lixo });
      }
      if (pastasAlvo.length) {
        const now = Date.now();
        const idsPasta = new Set(pastasAlvo.map((p) => p.id));
        if (lixo) {
          for (const e of this.estado.pastaEstado.f) {
            if (idsPasta.has(e.id)) {
              if (e.p) e.pt = e.p;
              e.tr = now;
              e.mt = now;
              e.ca = now;
            }
          }
        } else {
          this.estado.pastaEstado.f = this.estado.pastaEstado.f.filter((e) => !idsPasta.has(e.id));
          if (!Array.isArray(this.estado.pastaEstado.d)) this.estado.pastaEstado.d = [];
          for (const id of idsPasta) {
            this.estado.pastaEstado.d = this.estado.pastaEstado.d.filter((t) => t.id !== id);
            this.estado.pastaEstado.d.push({ id, at: now });
          }
        }
        this.guardar();
        await this._publicarEstadoPastas();
      } else {
        this.guardar();
      }
      if (index) this.aplicar(index);
      this.log(`Pasta ${lixo ? 'movida para o lixo' : 'apagada'}: ${interno} (${pastasAlvo.length} pasta(s), ${msgsApagadas} msg).`);
      return { tipo: 'dir', deletedFolders: pastasAlvo.length, deletedMessages: msgsApagadas, trashed: !!lixo };
    });
  }

  /** Renomeia ou move ficheiro ou pasta dentro de `/TeleDrive` sem reenviar bytes (edita legenda `td1:` / `folders.json`). */
  async mover(deDrive, paraDrive, { index = null } = {}) {
    return this._comLock(async () => {
      if (!this.ehCaminhoTeleDrive(deDrive) || !this.ehCaminhoTeleDrive(paraDrive)) {
        throw Object.assign(new Error(`Mover/renomear permitido apenas dentro de ${this.subRaiz}`), { code: 'EPERM' });
      }
      const deInt = this.caminhoInterno(deDrive);
      const paraInt = this.caminhoInterno(paraDrive);
      if (deInt === '/' || paraInt === '/') throw Object.assign(new Error('Operação inválida na raiz'), { code: 'EPERM' });
      if (deInt === paraInt) return { ok: true };
      const novoNome = sanitizarNome(baseOf(paraInt));
      if (ehProtegido(novoNome, '')) throw Object.assign(new Error('Nome reservado do sistema'), { code: 'EPERM' });

      const ref = this._refCanal();
      const itens = this._encontrarPorCaminhoInterno(deInt);
      if (itens.length) {
        const destPasta = await this._garantirPastaSemLock(parentOf(paraInt), true);
        const now = Date.now();
        for (const it of itens) {
          if (it.tipo === 'td1') {
            const f = it.f;
            const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
            for (const pi of ordem) {
              const pt = f.partes[pi];
              const cap = this._legenda(f, {
                id: it.id, name: novoNome, folderPath: destPasta.relPath, folderId: destPasta.id,
                mime: mimePorNome(novoNome), size: f.s || 0, createdAt: f.ct, modifiedAt: now,
                favorite: !!f.fv, partCount: f.pc || ordem.length, partIndex: pi,
                partOffset: pt.offset ?? (pi * PARTE_512), partSize: pt.size || 0,
              });
              await this.storage.editCaption(pt.msgId, cap, ref);
            }
            f.n = novoNome;
            f.p = destPasta.path;
            f.fid = destPasta.id;
            f.m = mimePorNome(novoNome);
            f.mt = now;
          } else if (it.tipo === 'avulso') {
            // Promove ficheiro solto para manifesto td1: v1 com o novo nome e pasta!
            const a = it.a;
            const fileId = crypto.randomUUID();
            const cap = codificarManifesto({
              id: fileId, name: novoNome, folderPath: destPasta.relPath, folderId: destPasta.id,
              mime: mimePorNome(novoNome), size: a.size || 0, createdAt: now, modifiedAt: now, partCount: 1,
            });
            await this.storage.editCaption(a.msgId, cap, ref);
            this.estado.avulsos = this.estado.avulsos.filter((x) => x.msgId !== a.msgId);
            this.estado.ficheiros[fileId] = {
              id: fileId, n: novoNome, p: destPasta.path, fid: destPasta.id,
              m: mimePorNome(novoNome), s: a.size || 0, ct: now, mt: now, pc: 1,
              partes: { 0: { msgId: a.msgId, size: a.size || 0, offset: 0 } },
            };
          }
        }
        this.guardar();
        if (index) this.aplicar(index);
        this.log(`Movido/renomeado: ${deInt} → ${paraInt}`);
        return { ok: true, tipo: 'file' };
      }

      // Caso contrário, tenta mover/renomear pasta em `pastaEstado`
      if ((paraInt.toLowerCase() + '/').startsWith(deInt.toLowerCase() + '/')) {
        throw Object.assign(new Error('Não é possível mover uma pasta para dentro dela própria'), { code: 'EINVAL' });
      }
      const mapaAntes = construirMapaPastas(this.estado.pastaEstado);
      const folderId = mapaAntes.caminhoParaId.get(deInt.toLowerCase());
      if (!folderId) throw Object.assign(new Error('Origem não encontrada em TeleDrive'), { code: 'ENOENT' });
      const novoPai = await this._garantirPastaSemLock(parentOf(paraInt), false);
      const entry = this.estado.pastaEstado.f.find((x) => x.id === folderId);
      if (!entry) throw Object.assign(new Error('Pasta não encontrada'), { code: 'ENOENT' });
      const now = Date.now();
      entry.n = novoNome;
      if (novoPai.id) entry.p = novoPai.id;
      else delete entry.p;
      entry.mt = now;
      entry.ca = now;
      await this._publicarEstadoPastas();

      // Files are found by their folder id (`fid`), here and in the Android app, and that id does not
      // change when a folder moves: publishing folders.json is enough. Editing every caption just to
      // refresh the `p` text cost one request per file and made Telegram ask for pauses (FloodWait).
      // Only files without a known folder id are found by `p`: those captions do need the new path.
      const mapaDepois = construirMapaPastas(this.estado.pastaEstado);
      const dirAntes = mapaAntes.idParaCaminho.get(folderId);
      const dirDepois = mapaDepois.idParaCaminho.get(folderId);
      for (const [id, f] of Object.entries(this.estado.ficheiros)) {
        if (f.fid && mapaDepois.idParaCaminho.has(f.fid)) { f.p = mapaDepois.idParaCaminho.get(f.fid); continue; }
        const dir = pastaComBarra(f.p);
        if (!(dir.toLowerCase() + '/').startsWith(dirAntes.toLowerCase() + '/')) continue;
        const novoDir = dirDepois + dir.slice(dirAntes.length);
        const novoFid = f.fid || mapaDepois.caminhoParaId.get(novoDir.toLowerCase()) || null;
        const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
        for (const pi of ordem) {
          const pt = f.partes[pi];
          const cap = this._legenda(f, {
            id, name: f.n, folderPath: caminhoRelativoTd(novoDir), folderId: novoFid,
            mime: f.m || mimePorNome(f.n), size: f.s || 0, createdAt: f.ct, modifiedAt: now,
            favorite: !!f.fv, partCount: f.pc || ordem.length, partIndex: pi,
            partOffset: pt.offset ?? (pi * PARTE_512), partSize: pt.size || 0,
          });
          await this.storage.editCaption(pt.msgId, cap, ref).catch((e) => this.log(`Mover: não atualizei a legenda de "${f.n}": ${e.message}`));
        }
        f.p = novoDir;
        f.fid = novoFid;
        f.mt = now;
      }
      this.guardar();
      if (index) this.aplicar(index);
      this.log(`Pasta movida/renomeada: ${deInt} → ${paraInt}`);
      return { ok: true, tipo: 'dir' };
    });
  }

  // ==================== LIXO E FAVORITOS (SINCRONIZADOS COM TELEDRIVE ANDROID) ====================

  /** Lista pastas e ficheiros no Lixo do TeleDrive (tr > 0). */
  listarLixo() {
    const now = Date.now();
    const dias30 = 30 * 24 * 60 * 60 * 1000;
    const prefix = this.subRaiz && this.subRaiz !== '/' ? this.subRaiz : '';
    const itens = [];
    const pastasLixo = (this.estado.pastaEstado?.f || []).filter((e) => e && e.tr && Number(e.tr) > 0);
    for (const e of pastasLixo) {
      const trAt = Number(e.tr);
      const diasRest = Math.max(0, Math.ceil((trAt + dias30 - now) / (24 * 60 * 60 * 1000)));
      itens.push({
        id: e.id,
        backend: 'teledrive',
        tipo: 'dir',
        name: e.n,
        size: 0,
        partCount: 0,
        trashedAt: trAt,
        daysLeft: diasRest,
        originalPath: norm(prefix + '/' + e.n),
      });
    }
    const lixoF = this.estado.lixoFicheiros || {};
    for (const [id, f] of Object.entries(lixoF)) {
      const trAt = Number(f.tr || now);
      const diasRest = Math.max(0, Math.ceil((trAt + dias30 - now) / (24 * 60 * 60 * 1000)));
      const orig = norm(prefix + (f.p || '') + '/' + f.n);
      itens.push({
        id,
        backend: 'teledrive',
        tipo: 'file',
        name: f.n,
        size: f.s || 0,
        partCount: f.pc || Object.keys(f.partes || {}).length || 1,
        // Upload cut midway: the Recycle Bin shows «3/6p» too, as the folder view does.
        ...(f.pc > 1 && Object.keys(f.partes || {}).length < f.pc ? { incompleto: true, partesVisiveis: Object.keys(f.partes || {}).length } : {}),
        mime: f.m || mimePorNome(f.n),
        trashedAt: trAt,
        daysLeft: diasRest,
        originalPath: orig,
      });
    }
    itens.sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
    return itens;
  }

  /** Restaura um ficheiro ou pasta do Lixo do TeleDrive (remove `tr`, sincronizando com o Android). */
  async restaurarDoLixo(id, tipo, index) {
    return this._comLock(async () => {
      const ref = this._refCanal();
      if (!ref) throw new Error('Canal TeleDrive não ligado');
      const now = Date.now();
      const lixoF = this.estado.lixoFicheiros || {};

      if (tipo === 'dir') {
        const entry = (this.estado.pastaEstado?.f || []).find((e) => e.id === id && e.tr);
        if (!entry) throw Object.assign(new Error('Pasta não encontrada no lixo'), { code: 'ENOENT' });
        // Restaura pasta e eventuais subpastas filhas que estavam no lixo
        const idsRestaurados = new Set([entry.id]);
        let mudou = true;
        while (mudou) {
          mudou = false;
          for (const e of this.estado.pastaEstado.f) {
            if (e.tr && !idsRestaurados.has(e.id) && (idsRestaurados.has(e.p) || idsRestaurados.has(e.pt))) {
              idsRestaurados.add(e.id);
              mudou = true;
            }
          }
        }
        const ativasIds = new Set((this.estado.pastaEstado.f || []).filter((e) => !e.tr).map((e) => e.id));
        for (const e of this.estado.pastaEstado.f) {
          if (!idsRestaurados.has(e.id)) continue;
          const paiAlvo = e.pt || e.p;
          delete e.tr;
          delete e.pt;
          if (paiAlvo && (ativasIds.has(paiAlvo) || idsRestaurados.has(paiAlvo))) e.p = paiAlvo;
          else delete e.p;
          e.mt = now;
          e.ca = now;
        }
        await this._publicarEstadoPastas();
        const mapa = construirMapaPastas(this.estado.pastaEstado);
        // Restaura também ficheiros no lixo que pertenciam a essas pastas
        for (const [fid, f] of Object.entries(lixoF)) {
          if (f.fid && idsRestaurados.has(f.fid)) {
            await this._restaurarFicheiroSemLock(fid, f, mapa, ref, now);
          }
        }
        this.guardar();
        if (index) this.aplicar(index);
        this.log(`Pasta restaurada do lixo: ${entry.n}`);
        return { ok: true, restoredFolders: idsRestaurados.size };
      }

      const f = lixoF[id];
      if (!f) throw Object.assign(new Error('Ficheiro não encontrado no lixo'), { code: 'ENOENT' });
      const mapa = construirMapaPastas(this.estado.pastaEstado);
      await this._restaurarFicheiroSemLock(id, f, mapa, ref, now);
      this.guardar();
      if (index) this.aplicar(index);
      this.log(`Ficheiro restaurado do lixo: ${f.n}`);
      return { ok: true, restoredFiles: 1 };
    });
  }

  async _restaurarFicheiroSemLock(id, f, mapa, ref, now) {
    const pastaExiste = f.fid && mapa.idParaCaminho.has(f.fid);
    const novoDir = pastaExiste ? mapa.idParaCaminho.get(f.fid) : '';
    const novoFid = pastaExiste ? f.fid : null;
    const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
    for (const pi of ordem) {
      const pt = f.partes[pi];
      const cap = this._legenda(f, {
        id, name: f.n, folderPath: caminhoRelativoTd(novoDir), folderId: novoFid,
        mime: f.m || mimePorNome(f.n), size: f.s || 0, createdAt: f.ct, modifiedAt: now,
        favorite: !!f.fv, partCount: f.pc || ordem.length, partIndex: pi,
        partOffset: pt.offset ?? (pi * PARTE_512), partSize: pt.size || 0,
      });
      await this.storage.editCaption(pt.msgId, cap, ref);
    }
    const clean = { ...f, p: novoDir, fid: novoFid, mt: now };
    delete clean.tr;
    this.estado.ficheiros[id] = clean;
    delete this.estado.lixoFicheiros[id];
  }

  /** Apaga definitivamente 1 item do Lixo do TeleDrive. */
  async apagarDoLixo(id, tipo, index) {
    return this._comLock(async () => {
      const ref = this._refCanal();
      if (!ref) throw new Error('Canal TeleDrive não ligado');
      const protegidosIds = new Set(this.estado.pastaMsgIds || []);
      const lixoF = this.estado.lixoFicheiros || {};

      if (tipo === 'dir') {
        const entry = (this.estado.pastaEstado?.f || []).find((e) => e.id === id && e.tr);
        if (!entry) throw Object.assign(new Error('Pasta não encontrada no lixo'), { code: 'ENOENT' });
        const idsPasta = new Set([entry.id]);
        let mudou = true;
        while (mudou) {
          mudou = false;
          for (const e of this.estado.pastaEstado.f) {
            if (e.tr && !idsPasta.has(e.id) && (idsPasta.has(e.p) || idsPasta.has(e.pt))) {
              idsPasta.add(e.id);
              mudou = true;
            }
          }
        }
        const msgIds = [];
        for (const [fid, f] of Object.entries(lixoF)) {
          if (f.fid && idsPasta.has(f.fid)) {
            for (const pt of Object.values(f.partes || {})) {
              if (Number.isInteger(pt.msgId) && !protegidosIds.has(pt.msgId)) msgIds.push(pt.msgId);
            }
            delete lixoF[fid];
          }
        }
        if (msgIds.length) await this.storage.deleteMessages(msgIds, ref);
        const now = Date.now();
        this.estado.pastaEstado.f = this.estado.pastaEstado.f.filter((e) => !idsPasta.has(e.id));
        if (!Array.isArray(this.estado.pastaEstado.d)) this.estado.pastaEstado.d = [];
        for (const pid of idsPasta) {
          this.estado.pastaEstado.d = this.estado.pastaEstado.d.filter((t) => t.id !== pid);
          this.estado.pastaEstado.d.push({ id: pid, at: now });
        }
        await this._publicarEstadoPastas();
        this.guardar();
        if (index) this.aplicar(index);
        return { ok: true, deletedMessages: msgIds.length, deletedFolders: idsPasta.size };
      }

      const f = lixoF[id];
      if (!f) throw Object.assign(new Error('Ficheiro não encontrado no lixo'), { code: 'ENOENT' });
      const ids = Object.values(f.partes || {}).map((p) => p.msgId).filter((m) => Number.isInteger(m) && !protegidosIds.has(m));
      if (ids.length) await this.storage.deleteMessages(ids, ref);
      delete lixoF[id];
      this.guardar();
      if (index) this.aplicar(index);
      return { ok: true, deletedMessages: ids.length };
    });
  }

  /** Esvazia todo o Lixo do TeleDrive permanentemente. */
  async esvaziarLixo(index) {
    return this._comLock(async () => {
      const ref = this._refCanal();
      if (!ref) throw new Error('Canal TeleDrive não ligado');
      const protegidosIds = new Set(this.estado.pastaMsgIds || []);
      const lixoF = this.estado.lixoFicheiros || {};
      const msgIds = [];
      for (const f of Object.values(lixoF)) {
        for (const pt of Object.values(f.partes || {})) {
          if (Number.isInteger(pt.msgId) && !protegidosIds.has(pt.msgId)) msgIds.push(pt.msgId);
        }
      }
      if (msgIds.length) await this.storage.deleteMessages(msgIds, ref);
      this.estado.lixoFicheiros = {};

      const pastasLixo = (this.estado.pastaEstado?.f || []).filter((e) => e && e.tr);
      if (pastasLixo.length) {
        const now = Date.now();
        const ids = new Set(pastasLixo.map((e) => e.id));
        this.estado.pastaEstado.f = this.estado.pastaEstado.f.filter((e) => !ids.has(e.id));
        if (!Array.isArray(this.estado.pastaEstado.d)) this.estado.pastaEstado.d = [];
        for (const pid of ids) {
          this.estado.pastaEstado.d = this.estado.pastaEstado.d.filter((t) => t.id !== pid);
          this.estado.pastaEstado.d.push({ id: pid, at: now });
        }
        await this._publicarEstadoPastas();
      } else {
        this.guardar();
      }
      if (index) this.aplicar(index);
      this.log(`Lixo esvaziado: ${msgIds.length} msg, ${pastasLixo.length} pasta(s).`);
      return { ok: true, deletedMessages: msgIds.length, deletedFolders: pastasLixo.length };
    });
  }

  /** Marca ou desmarca favorito (`fv: true`) no formato nativo TeleDrive (sincronizado com Android!). */
  async alternarFavorito(caminhoDrive, fav, index) {
    return this._comLock(async () => {
      if (!this.ehCaminhoTeleDrive(caminhoDrive)) {
        throw Object.assign(new Error('Fora do TeleDrive'), { code: 'EPERM' });
      }
      const interno = this.caminhoInterno(caminhoDrive);
      const ref = this._refCanal();
      const now = Date.now();
      const itens = this._encontrarPorCaminhoInterno(interno);
      if (itens.length) {
        const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
        for (const it of itens) {
          if (it.tipo === 'td1') {
            const f = it.f;
            const relP = caminhoRelativoTd(this._pastaDoFicheiro(f, mapaPastas));
            const ordem = Object.keys(f.partes || {}).map(Number).sort((a, b) => a - b);
            for (const pi of ordem) {
              const pt = f.partes[pi];
              const cap = this._legenda(f, {
                id: it.id, name: f.n, folderPath: relP, folderId: f.fid || null,
                mime: f.m || mimePorNome(f.n), size: f.s || 0, createdAt: f.ct, modifiedAt: now,
                favorite: !!fav, partCount: f.pc || ordem.length, partIndex: pi,
                partOffset: pt.offset ?? (pi * PARTE_512), partSize: pt.size || 0,
              });
              await this.storage.editCaption(pt.msgId, cap, ref);
            }
            f.fv = !!fav;
            f.mt = now;
          } else if (it.tipo === 'avulso') {
            const a = it.a;
            const fileId = crypto.randomUUID();
            const cap = codificarManifesto({
              id: fileId, name: a.name, folderPath: '', folderId: null,
              mime: mimePorNome(a.name), size: a.size || 0, createdAt: now, modifiedAt: now,
              favorite: !!fav, partCount: 1,
            });
            await this.storage.editCaption(a.msgId, cap, ref);
            this.estado.avulsos = this.estado.avulsos.filter((x) => x.msgId !== a.msgId);
            this.estado.ficheiros[fileId] = {
              id: fileId, n: a.name, p: '', fid: null, m: mimePorNome(a.name),
              s: a.size || 0, fv: !!fav, ct: now, mt: now, pc: 1,
              partes: { 0: { msgId: a.msgId, size: a.size || 0, offset: 0 } },
            };
          }
        }
        this.guardar();
        if (index) this.aplicar(index);
        return { ok: true, fav: !!fav };
      }

      const mapa = construirMapaPastas(this.estado.pastaEstado);
      const fid = mapa.caminhoParaId.get(interno.toLowerCase());
      if (!fid) throw Object.assign(new Error('Item não encontrado'), { code: 'ENOENT' });
      const entry = this.estado.pastaEstado.f.find((e) => e.id === fid);
      if (fav) entry.fv = true; else delete entry.fv;
      entry.mt = now;
      entry.ca = now;
      await this._publicarEstadoPastas();
      if (index) this.aplicar(index);
      return { ok: true, fav: !!fav };
    });
  }

  resumo() {
    const fs2 = Object.values(this.estado.ficheiros);
    const bytes = fs2.reduce((t, f) => t + (f.s || 0), 0)
      + this.estado.avulsos.reduce((t, a) => t + (a.size || 0), 0);
    const grandes = fs2.filter((f) => (f.pc || 1) > 1).length;
    const mapaPastas = construirMapaPastas(this.estado.pastaEstado);
    const lixoCount = Object.keys(this.estado.lixoFicheiros || {}).length
      + (this.estado.pastaEstado?.f || []).filter((e) => e && e.tr).length;
    return {
      canal: this.estado.canal ? { id: this.estado.canal.id, title: this.estado.canal.title } : null,
      subRaiz: this.subRaiz,
      ficheiros: fs2.length,
      grandes,
      avulsos: this.estado.avulsos.length,
      pastas: mapaPastas.ativas.length,
      lixo: lixoCount,
      bytes,
      ultimoMsgId: this.estado.ultimoMsgId,
      varridoTotalEm: this.estado.varridoTotalEm,
    };
  }
}

/** Copia exatamente [offset, offset + length) de src para dst usando stream (pouca RAM). */
function copiarTrecho(src, dst, offset, length) {
  return new Promise((resolve, reject) => {
    if (length <= 0) {
      fs.writeFileSync(dst, Buffer.alloc(0));
      return resolve();
    }
    const r = fs.createReadStream(src, { start: offset, end: offset + length - 1, highWaterMark: 4 * 1024 * 1024 });
    const w = fs.createWriteStream(dst, { highWaterMark: 4 * 1024 * 1024 });
    r.on('error', reject);
    w.on('error', reject);
    w.on('finish', resolve);
    r.pipe(w);
  });
}

module.exports = {
  PonteTeleDrive,
  TD1, TDE1, TDK1, INTERNOS, MARCAS, PARTE_512, LIMITE_PARTE_UNICA, ARQ_PASTAS, MARCA_PASTAS,
  CANAL_TITULO_PADRAO, CANAL_MARCA_STORAGE,
  ehProtegido, mimePorNome, sanitizarNome, limparCaminho, caminhoRelativoTd, pastaComBarra,
  codificarManifesto, decodificarManifesto, mesclarEstadoPastas, construirMapaPastas,
  // Só para os testes: partes pequenas em vez de 512 MiB.
  _tamanhosParaTestes(parte, unica) { PARTE_512 = parte; LIMITE_PARTE_UNICA = unica; },
};
