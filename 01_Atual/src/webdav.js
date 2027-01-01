'use strict';
/**
 * Servidor WebDAV + API REST + Interface Web local (127.0.0.1) — v3.0 (Multi-nuvem adaptativa).
 * - Só Telegram ligado → Raiz `/` (compatível com o formato TeleDrive `td1:` v1/v2).
 * - Só Google Drive ligado → Raiz `/` é Google Drive API v3 (changes.list em tempo real).
 * - Ambos ligados → `/Telegram` + `/GoogleDrive` com transferência direta entre nuvens!
 * - Inclui controlo total de Cache, OAuth Google Drive, Auth Telegram e Montagem ao vivo.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm, parentOf, baseOf } = require('./index-store');
const { ehProtegido, mimePorNome, construirMapaPastas } = require('./teledrive');
const { cabecalhosDoFicheiro, CSP_FICHEIRO } = require('./tipos-seguros');
const { ehLegenda, converterParaVtt } = require('./subtitles');
const { encontrarFerramentaMedia, listarFaixasEmbutidas, extrairFaixaEmbutidaVtt, criarStreamAudioFfmpeg, sondarFormato, criarStreamCompat, pontoDeImagem, deslocarVtt } = require('./media-subs');
const { lerEtiquetasAudio, capaDaPasta } = require('./capas-audio');
const { gerarMiniatura, videoLigado, miniaturaVideo, miniaturaVideoEmCache } = require('./miniaturas');
const filaMini = require('./fila-miniaturas');
/** Pedidos que não contam como «o painel está a ser usado» (perguntas periódicas e as próprias miniaturas). */
const PEDIDOS_DE_FUNDO = /^\/_api\/(miniatura|audio-capa|transferencias|status|janela)\b/;
const { tipoDocumento, lerDocumento, gerarDocumento, criarDocumentoVazio } = require('./office-editor');
const { renderUi, dicionarioJs } = require('./ui');
const { linguaDe } = require('./idiomas');
const { decifrarIntervalo, idChave } = require('./cifra');
const areaTransferencia = require('./area-transferencia');
const envios = require('./envios');
const { pastaListada } = require('./pastas-montagem');
const historico = require('./historico');
const offline = require('./offline');
const conversao = require('./conversao-video');
const transmitir = require('./transmitir');
const firewall = require('./firewall');
const { LeitorFluxo } = require('./leitor-fluxo');
const { EnvioDoPc } = require('./envio-do-pc');
// Identifica esta execução do servidor: depois de «Reiniciar», o painel só recarrega quando responder o novo
const ARRANQUE_SERVIDOR = Date.now().toString(36) + '-' + process.pid;
const cronometro = require('./cronometro');
const { AsyncLocalStorage } = require('async_hooks');

// Operação do painel em curso (criar pasta, mover, copiar, apagar…): o painel mostra-a com
// o tempo a passar e um botão Cancelar. O cancelamento é verificado entre ficheiros; o que já
// foi feito no Telegram fica feito.
const opAtual = new AsyncLocalStorage();
const CANCELADO = 'ECANCELADO';
function verCancelado() {
  const op = opAtual.getStore();
  if (op && op.cancelado) throw Object.assign(new Error('Cancelado.'), { code: CANCELADO });
}
function contarFeito() { const op = opAtual.getStore(); if (op) op.feitos++; }

const FAKE_TOTAL = 1024 ** 5; // 1 PB virtual
/**
 * No disco do Google Drive os ficheiros ficam dentro da pasta «O meu disco», como no Google Drive para
 * computador da Google (G:\O meu disco\...): os mesmos caminhos servem os dois programas.
 */
const PASTA_MEU_DISCO = 'O meu disco';

/** Documentos da Google no disco: «Nome.gsheet», «Nome.gdoc», «Nome.gform»… (ver src/tipos-google.js). */
const tiposGoogle = require('./tipos-google');
const FILTROS_GLOBAIS = new Set(['video', 'audio', 'image', 'doc']);

const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const hrefOf = (p, isDir) => {
  const enc = p.split('/').map((s) => encodeURIComponent(s)).join('/');
  return isDir && !enc.endsWith('/') ? enc + '/' : enc;
};
const tagParte = (x) => (x.gdId ? `gd.${x.gdId}` : (x.chat ? `${x.chat.type[0]}${x.chat.id || ''}.${x.msgId}` : x.msgId));

function ehLixoSO(p) {
  const b = baseOf(p).toLowerCase();
  if (!b) return false;
  if (['desktop.ini', 'thumbs.db', '.ds_store', 'autorun.inf', '.directory'].includes(b)) return true;
  if (b.startsWith('._') || b.startsWith('~$') || b.startsWith('.trash-') || b.startsWith('.fuse_hidden')) return true;
  return false;
}

/**
 * Ficheiros temporários que os programas criam e apagam ao gravar (Office, LibreOffice, editores).
 * Ao apagar pelo disco, estes vão de vez; tudo o resto vai para a Reciclagem.
 */
function ehTemporarioDePrograma(p) {
  const b = baseOf(p).toLowerCase();
  return b.endsWith('.tmp') || b.startsWith('.~lock.') || b.endsWith('.swp') || b.endsWith('~');
}

// Aba «Documentos»: PDF, Office (Word, Excel, PowerPoint, incluindo modelos e
// apresentações de diapositivos), OpenDocument, texto e legendas.
const EXT_DOCUMENTOS = new Set([
  '.pdf', '.rtf', '.txt', '.md', '.json', '.csv', '.tsv',
  '.doc', '.docx', '.docm', '.dot', '.dotx', '.dotm',
  '.xls', '.xlsx', '.xlsm', '.xlsb', '.xlt', '.xltx', '.xltm',
  '.ppt', '.pptx', '.pptm', '.pps', '.ppsx', '.ppsm', '.pot', '.potx', '.potm',
  '.odt', '.ods', '.odp', '.odg', '.ott', '.ots', '.otp',
  '.srt', '.vtt', '.ass', '.ssa', '.sub', '.sbv',
]);

function categoriaItem(node) {
  if (node.type === 'dir') return 'dir';
  const ext = path.extname(node.path).toLowerCase();
  if (['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v', '.3gp', '.rmvb', '.rm'].includes(ext)) return 'video'; // RealMedia: vídeo, mas abre no VLC
  if (['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac'].includes(ext)) return 'audio';
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.heic'].includes(ext)) return 'image';
  if (node.isGoogleDoc) return 'doc'; // Docs, Folhas e Apresentações nativos do Google não têm extensão
  if (EXT_DOCUMENTOS.has(ext)) return 'doc';
  return 'other';
}


// Link do Drive web para um ficheiro do disco Google Drive, quando o índice
// não guardou o webViewLink (ficheiros acabados de enviar ou índices antigos).
function linkDriveDe(n, origem) {
  if (!n || n.type !== 'file' || origem !== 'gdrive') return '';
  const id = n.gdId || (Array.isArray(n.parts) && n.parts[0] && n.parts[0].gdId) || '';
  return id ? 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view' : '';
}

class DriveServer {
  constructor({ index, storage, ponte, gdrive, tmpDir, previasDir, token, log, onActivity, ganchos, metaInfo, onSync, ctrl }) {
    this.index = index;
    this.storage = storage || null;
    this.ponte = ponte || null;
    this.gdrive = gdrive || null;
    this.tmpDir = tmpDir;
    this.previasDir = previasDir || path.join(tmpDir, '..', 'previas');
    this.token = token || null;
    this.log = log || (() => {});
    this.onActivity = onActivity || (() => {});
    this.ganchos = ganchos || {};
    this.metaInfo = metaInfo || {};
    this.onSync = onSync || null;
    this.ctrl = ctrl || null;
    this.server = null;
    this.port = 0;
    this.noPainel = null; // disco secundário do painel: { id, servidor: () => o servidor que escuta } (server.js, ligarPainel)
    this.active = new Map();
    fs.mkdirSync(tmpDir, { recursive: true });
  }

  setBackends({ storage, ponte, gdrive, ganchos }) {
    if (storage !== undefined) this.storage = storage;
    if (ponte !== undefined) this.ponte = ponte;
    if (gdrive !== undefined) this.gdrive = gdrive;
    if (ganchos !== undefined) this.ganchos = ganchos || {};
  }

  listen(port = 0) {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => this._fail(res, e)));
      this.server.requestTimeout = 0;
      this.server.headersTimeout = 60000;
      this.server.keepAliveTimeout = 30000;
      this.server.on('error', reject);
      this.server.listen(port, '127.0.0.1', () => { this.port = this.server.address().port; envios.registarServidor(this); resolve(this.port); });
    });
  }

  close() {
    // As ligações vivas das janelas (EventSource) e o keep-alive impediam o close() de terminar.
    for (const r of this.janelas || []) { try { r.end(); } catch {} }
    envios.retirarServidor(this);
    if (this._envioDoPc) { this._envioDoPc.fechar(); this._envioDoPc.fila.length = 0; }
    return new Promise((r) => {
      if (!this.server) return r();
      this.server.close(() => r());
      try { this.server.closeIdleConnections && this.server.closeIdleConnections(); } catch {}
      setTimeout(() => { try { this.server.closeAllConnections && this.server.closeAllConnections(); } catch {} r(); }, 1500).unref();
    });
  }

  _fail(res, e) {
    if (res.writableEnded) return; // e.g. an upload cancelled from the transfer box (already answered)
    const map = { ECANCELED: 409, ENOENT: 404, EEXIST: 412, EISDIR: 405, ENOTDIR: 409, EPERM: 403, EINVAL: 400, EACCES: 403, EGDLOGIN: 403, ECONFLICT: 409, ENAMETOOLONG: 400 };
    const code = map[e.code] || 500;
    if (code === 500) this.log('Erro:', e.stack || e.message);
    if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(e.code ? { error: String(e.message || e), code: String(e.code) } : { error: String(e.message || e) }));
  }

  _track(type, name, total, cancelFn = null) {
    const id = crypto.randomBytes(4).toString('hex');
    const t = { id, type, name, done: 0, total: total || 0, started: Date.now(), _cancel: cancelFn };
    this.active.set(id, t);
    this.onActivity();
    return t;
  }
  _untrack(t) {
    if (this.active.delete(t.id)) {
      envios.envioTerminado(t);
      try { historico.registarTransferencia(t); } catch {}
    }
    this.onActivity();
  }

  /** Telegram disk id for «Available offline» (null without Telegram); registers this server as its keeper. */
  _discoOffline() {
    if (!this._temTelegram() || typeof this.ponte.idDisco !== 'function') return null;
    const id = this.ponte.idDisco();
    if (!id) return null;
    if (this._offlineDisco !== id) {
      if (this._offlineSair) this._offlineSair();
      this._offlineDisco = id;
      this._offlineSair = offline.registarDisco(id, this);
    }
    return id;
  }
  get tagParte() { return tagParte; }
  _estadoOffline(n) {
    const o = n.origem || (this._backendDe(n.path)?.kind || '');
    if (o !== 'teledrive') return null;
    const d = this._discoOffline();
    return d ? offline.estadoDe(d, n, tagParte) : null;
  }

  /** What the user marked «available offline» on this disk (files and folders), for the /_offline view. */
  _nosOffline() {
    const d = this._discoOffline();
    if (!d) return [];
    return offline.marcas(d).map((p) => this.index.get(p)).filter((n) => n && !n.placeholder && !ehProtegido(baseOf(n.path), ''));
  }

  /** Full copy of a disk file for «Available offline»; shows in the transfers box and in the history. */
  async descarregarPara(node, destino) {
    const t = this._track('a descarregar (off-line)', baseOf(node.path), node.size || 0);
    t.historico = 'descarga';
    const w = fs.createWriteStream(destino, { highWaterMark: 4 * 1024 * 1024 });
    try {
      for (const part of node.parts || []) {
        if (!part.size) continue;
        for await (const buf of this._readPartRange(part, 0, part.size - 1)) {
          t.done += buf.length;
          if (!w.write(buf)) await new Promise((r) => w.once('drain', r));
        }
      }
      await new Promise((r, rej) => { w.on('error', rej); w.end(r); });
    } catch (e) {
      t.erro = e && e.message ? e.message : String(e);
      w.destroy();
      throw e;
    } finally {
      this._untrack(t);
    }
  }
  _activeList() {
    const lista = [];
    const tv = new Map(); // a TV, a leitura antecipada e as legendas leem o mesmo ficheiro ao mesmo tempo: uma só linha
    for (const { _cancel, ...rest } of this.active.values()) {
      const t = { ...rest, cancelable: typeof _cancel === 'function' };
      const outra = t.type === 'a transmitir' ? tv.get(t.name) : null;
      if (!outra) { lista.push(t); if (t.type === 'a transmitir') tv.set(t.name, t); continue; }
      const frac = (x) => (x.total ? x.done / x.total : 0);
      if (frac(t) > frac(outra)) { outra.done = t.done; outra.total = t.total; }
    }
    return lista;
  }

  _urlOf(req) { return new URL(req.url, 'http://127.0.0.1'); }
  _pathOf(req) {
    const u = this._urlOf(req);
    let p;
    try { p = decodeURIComponent(u.pathname); } catch { p = u.pathname; }
    return norm(p);
  }

  _temTelegram() { return !!(this.ponte && this.ponte.subRaiz && this.storage); }
  _temGoogle() { return !!(this.gdrive && this.gdrive.estaConectado()); }
  _pronto() { return this._temTelegram() || this._temGoogle(); }
  _modoDuplo() { return this._temTelegram() && this._temGoogle(); }

  _backendDe(p) {
    const n = norm(p || '/');
    if (this._temGoogle() && this.gdrive.ehCaminhoGoogleDrive(n)) return { kind: 'gdrive', b: this.gdrive };
    if (this._temTelegram() && this.ponte.ehCaminhoTeleDrive(n)) return { kind: 'teledrive', b: this.ponte };
    return null;
  }

  /** Situação real da conta Google Drive (também quando está desativada e this.gdrive é null). */
  _estadoGoogle() {
    if (this.ctrl && typeof this.ctrl.gdriveEstado === 'function') return this.ctrl.gdriveEstado();
    return this.gdrive ? this.gdrive.estado() : null;
  }

  _ehRaizDeNuvem(p) {
    const n = norm(p || '/').toLowerCase();
    if (n === '/') return true;
    if (this._temTelegram() && this.ponte.subRaiz !== '/' && n === this.ponte.subRaiz.toLowerCase()) return true;
    if (this._temGoogle() && this.gdrive.subRaiz !== '/' && n === this.gdrive.subRaiz.toLowerCase()) return true;
    return false;
  }

  /** vivo(): false quando quem pediu já se foi embora (ex.: salto no vídeo); deixa de pedir mais ao Telegram. */
  async *_readPartRange(part, start, end, vivo = null, calma = false) {
    if (part.backend === 'gdrive') {
      if (!this.gdrive) throw Object.assign(new Error('Google Drive desligado'), { code: 'ENOENT' });
      yield* this.gdrive.readRange(part, start, end);
      return;
    }
    if (!this.storage) throw Object.assign(new Error('Telegram desligado'), { code: 'ENOENT' });
    if (part.enc) {
      // Parte cifrada pelo formato do TeleDrive: lê os blocos guardados (que ficam assim, cifrados,
      // na cache de prévias) e decifra só o pedaço pedido.
      const chaveiro = this.ponte && this.ponte.chaveiro;
      // A chave do kid primeiro e depois as outras deste PC (auditoria N1: ficheiros de antes de uma troca).
      const chaves = chaveiro ? chaveiro.chavesPara(part.kid) : [];
      if (!chaves.length) throw Object.assign(new Error('Ficheiro cifrado: falta a chave (restaura-a em "Encriptação").'), { code: 'EACCES' });
      const bruta = { ...part, enc: false, size: part.guardado };
      yield* decifrarIntervalo({
        chaves, guardado: part.guardado, inicio: start, fim: end,
        lerGuardado: (a, b) => this.storage.readRange(bruta, a, b, vivo, calma),
        chaveCache: tagParte(part), cacheSal: chaveiro.cacheSal, cacheChave: chaveiro.cacheChave,
        // Abriu com outra chave: o índice fica a saber (selo «chave antiga» e «Atualizar cifra»).
        aoChave: (k) => {
          const kid = idChave(k);
          part.kid = kid;
          const nd = this._noDaParte(part);
          if (nd) { nd.kid = kid; for (const x of nd.parts || []) if (x.enc && x.msgId !== undefined) x.kid = kid; }
          if (this.ponte && this.ponte.corrigirKidDaParte) this.ponte.corrigirKidDaParte(part.msgId, k);
        },
      });
      return;
    }
    yield* this.storage.readRange(part, start, end, vivo, calma);
  }

  /**
   * Cria um endereço local, válido 24 h, que dá só este ficheiro (com Range) sem pedir token.
   * Aceita caminhos de discos do painel (/_disco/<id>/...). Devolve null se o ficheiro não existir.
   */
  criarBilhete(caminho) {
    const c = norm(caminho || '/');
    const pai = this.noPainel && this.noPainel.servidor();
    if (pai) return pai.criarBilhete('/_disco/' + this.noPainel.id + c);
    const m = /^\/_disco\/(-?[0-9]+)(\/.*)?$/.exec(c);
    let no = null;
    if (m) { const sub = this.subServidor && this.subServidor(m[1]); no = sub ? sub.index.get(norm(m[2] || '/')) : null; }
    else no = this.index.get(c);
    if (!no || no.type !== 'file' || !this.port) return null;
    if (!this.bilhetes) this.bilhetes = new Map();
    const agora = Date.now();
    for (const [k, v] of this.bilhetes) if (v.expira < agora) this.bilhetes.delete(k);
    const t = crypto.randomBytes(18).toString('hex');
    this.bilhetes.set(t, { caminho: c, expira: agora + 24 * 3600 * 1000 });
    return `http://127.0.0.1:${this.port}/_abrir/${t}/${encodeURIComponent(baseOf(c))}`;
  }

  /**
   * Endereço local de um ficheiro, para o ffprobe e o ffmpeg. O servidor de um disco secundário do painel não
   * escuta numa porta: lê-se pelo servidor principal, em /_disco/<id>/... (senão pediam à porta 0 e falhava tudo).
   */
  _enderecoMedia(caminho) {
    const pai = this.noPainel && this.noPainel.servidor();
    const srv = pai || this;
    return {
      url: `http://127.0.0.1:${srv.port}${pai ? '/_disco/' + this.noPainel.id : ''}${hrefOf(caminho, false)}`,
      auth: srv.token ? `Bearer ${srv.token}` : '',
      pronto: !!srv.port,
    };
  }

  _cookieAuthed(req) {
    if (!this.token) return true;
    const cookies = String(req.headers.cookie || '').split(';').map((s) => s.trim());
    return cookies.includes(`td_auth=${this.token}`);
  }

  _relPathOf(nodePath, origem) {
    const n = norm(nodePath || '/');
    const sub = origem === 'gdrive'
      ? norm(this.gdrive?.subRaiz || '/')
      : norm(this.ponte?.subRaiz || '/');
    if (sub === '/') return n;
    if (n.toLowerCase() === sub.toLowerCase()) return '/';
    if (n.toLowerCase().startsWith(sub.toLowerCase() + '/')) return norm(n.slice(sub.length));
    return n;
  }

  _realPathFor(kind, vpath) {
    const vp = norm(vpath || '/');
    const sub = kind === 'gdrive'
      ? norm(this.gdrive?.subRaiz || '/')
      : norm(this.ponte?.subRaiz || '/');
    if (sub === '/') return vp;
    return vp === '/' ? sub : norm(sub + vp);
  }

  _resolverDavMount(reqPath) {
    const n = norm(reqPath || '/');
    if (n === '/_dav/telegram' || n.startsWith('/_dav/telegram/')) {
      if (!this._temTelegram()) return { errorStatus: 503, errorMsg: 'Telegram não ligado.' };
      const subRaiz = norm(this.ponte.subRaiz || '/');
      const rel = norm(n.slice('/_dav/telegram'.length) || '/');
      const internalPath = subRaiz === '/' ? rel : (rel === '/' ? subRaiz : norm(subRaiz + rel));
      return { kind: 'telegram', urlPrefix: '/_dav/telegram', subRaiz, internalPath };
    }
    if (n === '/_dav/gdrive' || n.startsWith('/_dav/gdrive/')) {
      if (!this._temGoogle()) return { errorStatus: 503, errorMsg: 'Google Drive não ligado.' };
      const subRaiz = norm(this.gdrive.subRaiz || '/');
      const relDisco = norm(n.slice('/_dav/gdrive'.length) || '/');
      // Raiz do disco: só tem a pasta «O meu disco».
      if (relDisco === '/') return { kind: 'gdrive', raizVirtual: true, urlPrefix: '/_dav/gdrive', subRaiz, internalPath: null };
      const pasta = '/' + PASTA_MEU_DISCO.toLowerCase();
      const low = relDisco.toLowerCase();
      if (low !== pasta && !low.startsWith(pasta + '/')) return { errorStatus: 404, foraDoMeuDisco: true, errorMsg: 'Fora de «' + PASTA_MEU_DISCO + '».' };
      const rel = norm(relDisco.slice(pasta.length) || '/');
      const internalPath = subRaiz === '/' ? rel : (rel === '/' ? subRaiz : norm(subRaiz + rel));
      return { kind: 'gdrive', urlPrefix: '/_dav/gdrive/' + PASTA_MEU_DISCO, subRaiz, internalPath };
    }
    return null;
  }

  _hrefExterno(nodePath, isDir, davMount) {
    if (!davMount) return hrefOf(nodePath, isDir);
    const n = norm(nodePath || '/');
    const sub = davMount.subRaiz;
    let rel = n;
    if (sub !== '/') {
      if (n.toLowerCase() === sub.toLowerCase()) rel = '/';
      else if (n.toLowerCase().startsWith(sub.toLowerCase() + '/')) rel = norm(n.slice(sub.length));
    }
    const extPath = rel === '/' ? davMount.urlPrefix : (davMount.urlPrefix + rel);
    return hrefOf(extPath, isDir);
  }

  async _handle(req, res) {
    const u = this._urlOf(req);
    const p = this._pathOf(req);
    res.setHeader('X-Content-Type-Options', 'nosniff'); // o navegador respeita o tipo, em vez de adivinhar HTML pelo conteúdo

    // Pedidos do painel (e de programas, como o explorador de ficheiros) passam à frente das miniaturas:
    // enquanto decorrem, não começa nenhuma miniatura nova (src/fila-miniaturas.js).
    if (!req._teldraPP && req.headers['x-teldra-interno'] !== '1' && !PEDIDOS_DE_FUNDO.test(p)) {
      req._teldraPP = true;
      const fim = filaMini.inicioPrimeiroPlano();
      res.once('close', fim); res.once('finish', fim);
    }

    // Endereço de um só ficheiro para programas externos (VLC), que não mandam o token: /_abrir/<bilhete>/<nome>
    if (p.startsWith('/_abrir/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const b = this.bilhetes && this.bilhetes.get(p.split('/')[2] || '');
      if (!b || b.expira < Date.now()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Endereço expirado. Volta a abrir o ficheiro pelo painel do Teldra.'); }
      req.url = hrefOf(b.caminho, false);
      if (this.token) req.headers.authorization = `Bearer ${this.token}`;
      return this._handle(req, res);
    }

    // Dicionário da língua do painel (textos públicos da interface, sem dados): /_idioma/<l>.js
    if (p.startsWith('/_idioma/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const m = /^\/_idioma\/([A-Za-z-]{2,5})\.js$/.exec(p);
      const js = m && dicionarioJs(m[1]);
      if (!js) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? '' : js);
    }

    // Callback OAuth 2.0 da Google (autenticado via parâmetro CSRF `state` aleatório)
    if (p === '/_api/gdrive/oauth/callback' && req.method === 'GET') {
      return this._handleGdriveOAuthCallback(req, res, u);
    }

    if (this.token) {
      const auth = req.headers.authorization || '';
      const bearerOk = auth === `Bearer ${this.token}`;
      // A API de um disco secundário do painel (/_disco/<id>/_api/...) conta como a do disco principal:
      // sem isto, apagar, mover ou renomear nesses discos dava 401 (o painel só tem o cookie).
      const isBrowserFlow = req.method === 'GET' || req.method === 'HEAD' || p.startsWith('/_api/') || /^\/_disco\/-?[0-9]+\/_api\//.test(p);
      if (!bearerOk) {
        if ((req.method === 'GET' || req.method === 'HEAD') && u.searchParams.get('token') === this.token) {
          u.searchParams.delete('token');
          const clean = u.pathname + (u.search || '');
          res.writeHead(302, {
            Location: clean || '/',
            'Set-Cookie': `td_auth=${this.token}; HttpOnly; SameSite=Strict; Path=/`,
          });
          return res.end();
        }
        if (!(isBrowserFlow && this._cookieAuthed(req))) {
          res.writeHead(401, { 'WWW-Authenticate': 'Bearer', 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Autenticação necessária (Bearer token ou cookie local).');
        }
      }
    }

    // Discos Telegram secundários ativos no painel: /_disco/<id>/... é servido pelo servidor desse disco.
    if (this.subServidor && (p === '/_disco' || p.startsWith('/_disco/'))) {
      const m = /^\/_disco\/(-?[0-9]+)(\/.*)?$/.exec(u.pathname);
      const sub = m && this.subServidor(m[1]);
      if (!sub) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Disco não está no painel.'); }
      req.url = (m[2] || '/') + (u.search || '');
      return sub._handle(req, res);
    }
    // Pedidos à API com caminhos de um disco secundário (?path=/_disco/<id>/...) vão para o servidor desse disco.
    if (this.subServidor && p.startsWith('/_api/') && u.search.includes('_disco')) {
      let alvo = null, misto = false, foraDoDisco = false;
      const qs = new URLSearchParams(u.search);
      for (const [k, v] of [...qs]) {
        const m = /^\/_disco\/(-?[0-9]+)(\/.*)?$/.exec(v);
        if (m) {
          if (alvo !== null && alvo !== m[1]) misto = true;
          alvo = m[1];
          qs.set(k, m[2] || '/');
        } else if (v.startsWith('/')) foraDoDisco = true;
      }
      if (alvo !== null) {
        if (misto || foraDoDisco) return this._json(res, 400, { error: 'Não dá para misturar ficheiros de discos diferentes no mesmo pedido.' });
        const sub = this.subServidor(alvo);
        if (!sub) return this._json(res, 404, { error: 'Disco não está no painel.' });
        req.url = p + '?' + qs.toString();
        return sub._handle(req, res);
      }
    }

    if (p.startsWith('/_api/')) return this._apiCronometrada(req, res, p, u);

    const davMount = this._resolverDavMount(p);
    if (davMount && davMount.errorStatus) {
      // Criar coisas ao lado de «O meu disco» (desktop.ini, pastas novas na raiz) é recusado, não "não existe".
      const leitura = ['GET', 'HEAD', 'PROPFIND', 'OPTIONS'].includes(req.method);
      const st = davMount.foraDoMeuDisco && !leitura ? 403 : davMount.errorStatus;
      if (req.method !== 'GET' && req.method !== 'HEAD') await this._drain(req);
      res.writeHead(st, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(davMount.errorMsg);
    }
    if (req.method === 'PROPFIND' && req.headers.depth !== '0') pastaListada(req);
    if (davMount && davMount.raizVirtual) return this._raizGoogleDrive(req, res);
    if (davMount && davMount.kind === 'gdrive') {
      const r = this._resolverAtalhoGdoc(davMount.internalPath);
      if (r.oculto) { if (req.method !== 'GET' && req.method !== 'HEAD') await this._drain(req); res.writeHead(404); return res.end(); }
      if (r.node) {
        davMount.internalPath = r.node.path;
        davMount.atalho = r.node;
        if (req.method === 'GET' || req.method === 'HEAD') {
          const buf = tiposGoogle.conteudo(r.node, this.gdrive?.auth?.email);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Length': buf.length,
            'Last-Modified': new Date(r.node.mtime || Date.now()).toUTCString(),
          });
          return res.end(req.method === 'HEAD' ? undefined : buf);
        }
        if (req.method === 'PUT' || req.method === 'COPY') {
          // Gravar por cima do atalho estragaria o documento da Google.
          await this._drain(req); res.writeHead(403); return res.end('Documento da Google: edite-o no navegador.');
        }
        if (req.method === 'LOCK' || req.method === 'UNLOCK' || req.method === 'PROPPATCH') {
          await this._drain(req);
          res.writeHead(req.method === 'UNLOCK' ? 204 : 200, { 'Content-Type': 'application/xml; charset=utf-8' });
          return res.end(req.method === 'UNLOCK' ? '' : '<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"/>');
        }
      }
    }
    if (davMount && davMount.kind === 'gdrive' && (req.method === 'MOVE' || req.method === 'DELETE' || req.method === 'COPY')
      && norm(davMount.internalPath).toLowerCase() === davMount.subRaiz.toLowerCase()) {
      // «O meu disco» não se apaga nem muda de nome.
      res.writeHead(403); return res.end();
    }
    const targetPath = davMount ? davMount.internalPath : p;

    res.setHeader('DAV', '1,2');
    res.setHeader('MS-Author-Via', 'DAV');
    switch (req.method) {
      case 'OPTIONS':
        res.writeHead(200, { Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK' });
        return res.end();
      case 'PROPFIND': return this._propfind(req, res, targetPath, davMount);
      case 'PROPPATCH': return this._proppatch(req, res, targetPath, davMount);
      case 'GET': case 'HEAD': return this._get(req, res, targetPath, u);
      case 'PUT': return this._put(req, res, targetPath);
      case 'DELETE': return this._delete(req, res, targetPath);
      case 'MKCOL': return this._mkcol(req, res, targetPath);
      case 'MOVE': case 'COPY': return this._moveCopy(req, res, targetPath, davMount);
      case 'LOCK': return this._lock(req, res, targetPath);
      case 'UNLOCK': res.writeHead(204); return res.end();
      default: res.writeHead(405); return res.end();
    }
  }

  async _handleGdriveOAuthCallback(req, res, u) {
    const err = u.searchParams.get('error');
    const code = u.searchParams.get('code');
    const state = u.searchParams.get('state');
    // Esta página abre no navegador: fala a língua que o navegador pedir (uma das 8 do Teldra), senão inglês.
    const lingua = linguaDe(String(req.headers['accept-language'] || 'pt').split(',')[0]);
    // Outras línguas (es, it, id, ru e pt-BR), pela frase inglesa; o pt-BR usa o PT onde não houver.
    const OUTRAS = {
      "Google Drive connected!": { es: "¡Google Drive conectado!", it: "Google Drive collegato!", id: "Google Drive terhubung!", ru: "Google Drive подключён!", 'pt-BR': "Google Drive conectado!" },
      "Connection failed": { es: "Error de conexión", it: "Connessione non riuscita", id: "Koneksi gagal", ru: "Не удалось подключиться", 'pt-BR': "Falha na conexão" },
      "This window closes by itself. If it does not, you can close it and go back to Teldra.": { es: "Esta ventana se cierra sola. Si no se cierra, puedes cerrarla y volver a Teldra.", it: "Questa finestra si chiude da sola. Se non si chiude, puoi chiuderla e tornare a Teldra.", id: "Jendela ini akan tertutup sendiri. Jika tidak, Anda dapat menutupnya dan kembali ke Teldra.", ru: "Это окно закроется само. Если нет, закройте его и вернитесь в Teldra.", 'pt-BR': "Esta janela fecha sozinha. Se não fechar, você pode fechá-la e voltar ao Teldra." },
      "You can close this window and go back to Teldra.": { es: "Puedes cerrar esta ventana y volver a Teldra.", it: "Puoi chiudere questa finestra e tornare a Teldra.", id: "Anda dapat menutup jendela ini dan kembali ke Teldra.", ru: "Можно закрыть это окно и вернуться в Teldra.", 'pt-BR': "Você pode fechar esta janela e voltar ao Teldra." },
      "Authorisation refused: ": { es: "Autorización denegada: ", it: "Autorizzazione negata: ", id: "Otorisasi ditolak: ", ru: "В авторизации отказано: " },
      "Authorisation code missing.": { es: "Falta el código de autorización.", it: "Codice di autorizzazione mancante.", id: "Kode otorisasi tidak ada.", ru: "Нет кода авторизации." },
      "Account connected: ": { es: "Cuenta conectada: ", it: "Account collegato: ", id: "Akun terhubung: ", ru: "Аккаунт подключён: ", 'pt-BR': "Conta conectada: " },
      ". Teldra is reading your files and the panel will update by itself.": { es: ". Teldra está leyendo tus archivos y el panel se actualizará solo.", it: ". Teldra sta leggendo i tuoi file e il pannello si aggiornerà da solo.", id: ". Teldra sedang membaca file Anda dan panel akan diperbarui sendiri.", ru: ". Teldra читает ваши файлы, панель обновится сама.", 'pt-BR': ". O Teldra está lendo seus arquivos e o painel se atualiza sozinho." },
    };
    const T = (pt, ing, zh) => (lingua === 'pt' ? pt : lingua === 'zh' && zh ? zh
      : (OUTRAS[ing] && OUTRAS[ing][lingua]) || (lingua === 'pt-BR' ? pt : ing));
    const page = (ok, msg) => {
      // The panel is waiting for this sign-in and cannot see the browser window: tell it when it failed.
      if (!ok) this.metaInfo.gdriveLoginErro = String(msg).slice(0, 300);
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="${lingua === 'zh' ? 'zh-CN' : lingua}"><meta charset="utf-8"><title>Google Drive — Teldra</title>
<body style="background:#0d1117;color:#e6edf6;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px">
<div style="background:#141b24;border:1px solid #263244;border-radius:14px;padding:26px;max-width:440px">
<div style="font-size:40px;margin-bottom:8px">${ok ? '✅' : '❌'}</div>
<h2 style="margin:0 0 8px">${ok ? T('Google Drive ligado!', 'Google Drive connected!', 'Google Drive 已连接！') : T('Falha na ligação', 'Connection failed', '连接失败')}</h2>
<p style="color:#8b9bb4;line-height:1.5">${esc(msg)}</p>
<p style="color:#8b9bb4;font-size:12px">${ok ? T('Esta janela fecha-se sozinha. Se não fechar, pode fechá-la e voltar ao Teldra.', 'This window closes by itself. If it does not, you can close it and go back to Teldra.', '此窗口会自动关闭。如果没有关闭，你可以手动关闭它并返回 Teldra。') : T('Pode fechar esta janela e voltar ao Teldra.', 'You can close this window and go back to Teldra.', '你可以关闭此窗口并返回 Teldra。')}</p>
</div>${ok ? '<script>setTimeout(function(){try{window.close()}catch(e){}},2500)</script>' : ''}</body></html>`);
    };
    if (err) return page(false, T('Autorização recusada: ', 'Authorisation refused: ', '授权被拒绝：') + err);
    if (!code || !this.ctrl) return page(false, T('Código de autorização ausente.', 'Authorisation code missing.', '缺少授权码。'));
    try {
      const r = await this.ctrl.gdriveCallback(code, state);
      return page(true, T('Conta ligada: ', 'Account connected: ', '账号已连接：') + (r.email || 'Google Drive') + T('. O Teldra está a ler os seus ficheiros e o painel atualiza-se sozinho.', '. Teldra is reading your files and the panel will update by itself.', '。Teldra 正在读取你的文件，面板会自动更新。'));
    } catch (e) {
      return page(false, e.message || String(e));
    }
  }

  _readBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const ch = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total <= maxBytes) ch.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(ch).toString('utf8')));
      req.on('error', reject);
    });
  }

  _drain(req) {
    return new Promise((r) => { req.on('data', () => {}); req.on('end', r); req.on('error', r); });
  }

  _janelaViva(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    if (!this.janelas) this.janelas = new Set();
    this.janelas.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
    const fim = () => {
      clearInterval(ping);
      if (this.janelas.delete(res) && this.aoMudarJanelas) this.aoMudarJanelas(this.janelas.size);
    };
    req.on('close', fim);
    res.on('close', fim);
    if (this.aoMudarJanelas) this.aoMudarJanelas(this.janelas.size);
  }

  avisarJanelas(evento, dados) {
    for (const r of this.janelas || []) {
      try { r.write(`event: ${evento}\ndata: ${JSON.stringify(dados || {})}\n\n`); } catch {}
    }
  }


  /** Lê as etiquetas e a capa de um ficheiro de música pelo próprio servidor (com Range); guarda as últimas 40. */
  async _etiquetasAudio(node, signal) {
    const chave = `${node.path}:${node.size || 0}:${node.mtime || 0}`;
    if (!this._capasCache) this._capasCache = new Map();
    const c = this._capasCache.get(chave);
    if (c) { this._capasCache.delete(chave); this._capasCache.set(chave, c); return c; }
    const tamanho = node.size || 0;
    const ler = this._lerParcial(node, signal);
    const info = tamanho ? await lerEtiquetasAudio(ler, tamanho) : { titulo: '', artista: '', album: '', capa: null };
    if (signal && signal.aborted) throw Object.assign(new Error('Cancelado'), { code: 'ABORT' }); // não guarda um «sem capa» falso
    this._capasCache.set(chave, info);
    while (this._capasCache.size > 40) this._capasCache.delete(this._capasCache.keys().next().value);
    return info;
  }

  /**
   * Miniatura de um ficheiro, em baixa prioridade (src/fila-miniaturas.js). Respostas:
   *  200 a imagem; 404 sem miniatura (o painel mostra o ícone); 503 agora não (fila cheia, pausa, painel ocupado).
   * Se o painel desistir (mudou de pasta, de página, ou deixou de a ver), o trabalho é cancelado logo.
   * Google Drive: usa a miniatura que a Google já tem (não descarrega o ficheiro); fotogramas de vídeo só no Telegram.
   */
  async _miniatura(req, res, node) {
    const chave = `${node.path}:${node.size || 0}:${node.mtime || 0}`;
    const enviar = (mime, dados) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': dados.length, 'Cache-Control': 'private, max-age=604800', 'Content-Security-Policy': CSP_FICHEIRO });
      res.end(dados);
    };
    const semMiniatura = () => { if (!res.writableEnded && !res.destroyed) { res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'private, max-age=600' }); res.end(); } };
    const agoraNao = () => { if (!res.writableEnded && !res.destroyed) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '3', 'Cache-Control': 'no-store' }); res.end(); } };

    if (!this._miniCache) this._miniCache = new Map();
    const naMemoria = this._miniCache.get(chave);
    if (naMemoria) return enviar(naMemoria.mime, naMemoria.dados);
    const noDisco = filaMini.lerDoDisco(chave);
    if (noDisco) return enviar(noDisco.mime, noDisco.dados);
    const cat = categoriaItem(node);
    if (cat === 'video') { const v = miniaturaVideoEmCache(chave); if (v) return enviar('image/jpeg', v); }
    if (filaMini.falhou(chave)) return semMiniatura();

    const parte = (node.parts || [])[0] || {};
    const doGoogle = parte.backend === 'gdrive' && !!parte.gdId && !parte.isGoogleDoc && !!this.gdrive;
    if (cat === 'video' && !doGoogle && !videoLigado()) return semMiniatura();
    const origem = doGoogle ? 'gdrive' : (cat === 'video' ? 'video' : 'telegram');

    const ctrl = new AbortController();
    let tempo = false;
    const desistiu = () => { if (!res.writableEnded) ctrl.abort(); };
    res.on('close', desistiu);
    const relogio = setTimeout(() => { tempo = true; ctrl.abort(); }, cat === 'video' && !doGoogle ? 100000 : 30000);
    const guardar = (r) => {
      this._miniCache.set(chave, r);
      while (this._miniCache.size > 300) this._miniCache.delete(this._miniCache.keys().next().value);
      if (r.mime !== 'image/svg+xml') filaMini.guardarNoDisco(chave, r.dados);
    };
    let soltar = null;
    try {
      soltar = await filaMini.vez(origem, ctrl.signal);
      let r = null;
      if (doGoogle) {
        try { r = await this.gdrive.miniatura(parte.gdId, { signal: ctrl.signal }); }
        catch (e) {
          // Conta recusada pela Google: fica para depois (sem guardar um ícone no lugar da miniatura).
          if (e && (e.code === 'EQUOTA' || e.code === 'EGDLOGIN')) { filaMini.pausar('gdrive', 60000); throw Object.assign(e, { code: 'PAUSA' }); }
          if (ctrl.signal.aborted) throw e;
          r = null;
        }
      }
      if (!r && cat === 'video' && !doGoogle) {
        const b = await miniaturaVideo(chave, `http://127.0.0.1:${this.port}${hrefOf(node.path, false)}`, this.token ? `Bearer ${this.token}` : '', ctrl.signal);
        if (b) r = { mime: 'image/jpeg', dados: b };
      } else if (!r && cat === 'audio') {
        const info = await this._etiquetasAudio(node, ctrl.signal);
        if (info.capa) r = { mime: info.capa.mime, dados: info.capa.dados };
      } else if (!r && cat !== 'video') {
        // Do Google Drive sem miniatura da Google: só o ícone (não descarrega bocados do ficheiro)
        const ler = doGoogle ? () => Promise.reject(new Error('sem leitura')) : this._lerParcial(node, ctrl.signal);
        const g = await gerarMiniatura(baseOf(node.path), node.size || 0, ler);
        if (ctrl.signal.aborted) throw Object.assign(new Error('Cancelado'), { code: 'ABORT' });
        if (g.inteira && doGoogle) r = { mime: 'image/svg+xml', dados: require('./miniaturas').svgIcone((baseOf(node.path).match(/\.([^./]+)$/) || [, ''])[1]) };
        else if (g.inteira) {
          // Imagem pequena do Telegram sem miniatura própria: vai inteira (o navegador guarda-a uma semana)
          await new Promise((resolve) => {
            const rq = http.get({ host: '127.0.0.1', port: this.port, path: hrefOf(node.path, false), headers: Object.assign({ 'X-Teldra-Interno': '1' }, this.token ? { Authorization: `Bearer ${this.token}` } : {}) }, (rr) => {
              if (rr.statusCode !== 200) { rr.resume(); semMiniatura(); return resolve(); }
              res.writeHead(200, Object.assign({ 'Content-Type': g.mime, 'Cache-Control': 'private, max-age=604800', 'Content-Security-Policy': CSP_FICHEIRO }, rr.headers['content-length'] ? { 'Content-Length': rr.headers['content-length'] } : {}));
              rr.pipe(res);
              rr.on('end', resolve); rr.on('error', resolve); rr.on('close', resolve);
            });
            const cortar = () => { rq.destroy(); resolve(); };
            ctrl.signal.addEventListener('abort', cortar, { once: true });
            rq.on('error', () => { semMiniatura(); resolve(); });
          });
          return;
        } else r = g;
      }
      if (ctrl.signal.aborted) throw Object.assign(new Error('Cancelado'), { code: 'ABORT' });
      if (!r) { filaMini.marcarFalha(chave); return semMiniatura(); }
      guardar(r);
      return enviar(r.mime, r.dados);
    } catch (e) {
      const code = e && e.code;
      if (tempo) { filaMini.marcarFalha(chave); return semMiniatura(); }
      if (ctrl.signal.aborted || code === 'ABORT') return; // o painel desistiu: nada a responder
      if (code === 'DESCARTADA' || code === 'PAUSA') return agoraNao();
      filaMini.marcarFalha(chave);
      return semMiniatura();
    } finally {
      clearTimeout(relogio);
      res.off('close', desistiu);
      if (soltar) soltar();
    }
  }

  /** Leitor de pedaços de um ficheiro pelo próprio servidor (Range), já decifrado: ler(inicio, fim) → Buffer. */
  _lerParcial(node, signal) {
    const tamanho = node.size || 0;
    return (ini, fim) => new Promise((resolve, reject) => {
      fim = Math.min(fim, tamanho);
      if (fim <= ini) return resolve(Buffer.alloc(0));
      if (signal && signal.aborted) return reject(Object.assign(new Error('Cancelado'), { code: 'ABORT' }));
      // X-Teldra-Interno: leitura do próprio servidor (miniaturas, etiquetas); não aparece nas transferências
      const req = http.get({ host: '127.0.0.1', port: this.port, path: hrefOf(node.path, false), headers: Object.assign({ Range: `bytes=${ini}-${fim - 1}`, 'X-Teldra-Interno': '1' }, this.token ? { Authorization: `Bearer ${this.token}` } : {}) }, (r) => {
        if (r.statusCode !== 206 && r.statusCode !== 200) { r.resume(); return reject(new Error('HTTP ' + r.statusCode)); }
        const partes = []; let n = 0; const quer = fim - ini;
        r.on('data', (d) => { partes.push(d); n += d.length; if (r.statusCode === 200 && n >= ini + quer) r.destroy(); });
        r.on('close', () => { const b = Buffer.concat(partes); resolve(r.statusCode === 200 ? b.slice(ini, ini + quer) : b.slice(0, quer)); });
        r.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(60000, () => req.destroy(new Error('Tempo esgotado')));
      if (signal) {
        const cancelar = () => req.destroy(Object.assign(new Error('Cancelado'), { code: 'ABORT' }));
        signal.addEventListener('abort', cancelar, { once: true });
        req.on('close', () => signal.removeEventListener('abort', cancelar));
      }
    });
  }
  _json(res, code, data) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  async _lerNoBuffer(node, maxBytes = 15 * 1024 * 1024) {
    if (!node || node.type !== 'file') throw Object.assign(new Error('Ficheiro não encontrado'), { code: 'ENOENT' });
    const size = node.size || 0;
    if (size === 0 && !node.isGoogleDoc) return Buffer.alloc(0);
    if (size > maxBytes) throw Object.assign(new Error('Ficheiro demasiado grande para leitura em memória'), { code: 'EINVAL' });
    const chunks = [];
    for (const part of node.parts || []) {
      if (!part.size && !part.isGoogleDoc) continue;
      for await (const buf of this._readPartRange(part, 0, Math.max(0, (part.size || 1) - 1))) {
        chunks.push(buf);
      }
    }
    return Buffer.concat(chunks);
  }

  async _baixarNoParaTemp(node) {
    const tmp = path.join(this.tmpDir, `xfer-${crypto.randomBytes(8).toString('hex')}.bin`);
    const w = fs.createWriteStream(tmp, { highWaterMark: 4 * 1024 * 1024 });
    try {
      for (const part of node.parts || []) {
        if (!part.size && !part.isGoogleDoc) continue;
        for await (const buf of this._readPartRange(part, 0, Math.max(0, (part.size || 1) - 1))) {
          if (!w.write(buf)) await new Promise((r) => w.once('drain', r));
        }
      }
      await new Promise((r, rej) => { w.on('error', rej); w.end(r); });
      return tmp;
    } catch (e) {
      w.destroy();
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw e;
    }
  }

  /** Mover/renomear unificado (suporta dentro da mesma nuvem instantâneo E transferência Telegram ↔ Google Drive!). */
  async _moverMulti(from, to) {
    from = norm(from);
    to = norm(to);
    if (this._ehRaizDeNuvem(from) || to === '/') {
      throw Object.assign(new Error('Não é possível mover uma pasta raiz de nuvem.'), { code: 'EPERM' });
    }
    if (ehProtegido(baseOf(from), '') || ehProtegido(baseOf(to), '')) {
      throw Object.assign(new Error('Item protegido.'), { code: 'EPERM' });
    }
    const bFrom = this._backendDe(from);
    const bTo = this._backendDe(to);
    if (!bFrom || !bTo) throw Object.assign(new Error('Destino fora de uma nuvem ativa.'), { code: 'EPERM' });

    // Ficheiro vazio acabado de criar (0 bytes): ainda não existe no Telegram nem no Drive,
    // só no índice local. Renomear/mover é só mudar o nome no índice. Sem isto o Explorador
    // dava erro 0x8007045D ao renomear um "Novo Documento" vazio.
    const nodeFrom = this.index.get(from);
    if (nodeFrom && nodeFrom.type === 'file' && nodeFrom.placeholder) {
      const destino = this.index.get(to);
      if (destino && !destino.placeholder) {
        throw Object.assign(new Error('Já existe um item com esse nome.'), { code: 'EEXIST' });
      }
      const pai = this.index.get(parentOf(to));
      if (!pai || pai.type !== 'dir') throw Object.assign(new Error('Pasta de destino não existe.'), { code: 'ENOENT' });
      if (destino) this.index.remove(to);
      this.index.remove(from);
      this.index.putFile(to, { size: 0, parts: [] });
      const nd = this.index.get(to);
      if (nd) { nd.placeholder = true; nd.origem = bTo.kind; }
      return { ok: true, from, to };
    }

    if (bFrom.kind === bTo.kind) {
      const r = await bFrom.b.mover(from, to, { index: this.index });
      // The offline marks and copies follow the file (same Telegram messages: no new download).
      if (bFrom.kind === 'teledrive') { const d = this._discoOffline(); if (d) offline.renomear(d, from, to); }
      return r;
    }

    // Transferência entre nuvens (Telegram ↔ Google Drive)!
    const node = this.index.get(from);
    if (!node) throw Object.assign(new Error('Origem não encontrada.'), { code: 'ENOENT' });
    if (node.type === 'file') {
      const tmp = await this._baixarNoParaTemp(node);
      try {
        await bTo.b.uploadArquivo({ caminhoLocal: tmp, caminhoDrive: to, index: this.index });
      } finally {
        try { fs.rmSync(tmp, { force: true }); } catch {}
      }
      await bFrom.b.apagar(from, { lixo: false, index: this.index });
      this.log(`Transferido entre nuvens: ${from} → ${to}`);
      return { ok: true, crossCloud: true };
    }

    // Pasta inteira entre nuvens
    await bTo.b.criarPasta(to, this.index);
    const filhos = this.index.list(from).slice();
    for (const c of filhos) {
      if (ehProtegido(baseOf(c.path), '')) continue;
      await this._moverMulti(c.path, to + '/' + baseOf(c.path));
    }
    await bFrom.b.apagar(from, { lixo: false, index: this.index });
    return { ok: true, crossCloud: true };
  }

  /** Nome livre na pasta de destino: «nome (cópia).ext», «nome (cópia 2).ext»… */
  _nomeLivre(destDir, nome) {
    const base = (destDir === '/' ? '' : destDir) + '/';
    if (!this.index.get(norm(base + nome))) return norm(base + nome);
    const m = /^(.*?)(\.[^.\/]{1,10})?$/.exec(nome);
    const raiz = m[1] || nome, ext = m[2] || '';
    for (let i = 1; i < 1000; i++) {
      const cand = norm(base + raiz + (i === 1 ? ' (cópia)' : ` (cópia ${i})`) + ext);
      if (!this.index.get(cand)) return cand;
    }
    return norm(base + raiz + ' (cópia ' + Date.now() + ')' + ext);
  }

  async _enviarComProgresso(bTo, caminhoLocal, to, bytes) {
    const lbl = bTo.kind === 'gdrive' ? 'enviando (Google Drive)' : 'enviando (Telegram td1:)';
    const tUp = this._track(lbl, baseOf(to), bytes);
    try {
      return await bTo.b.uploadArquivo({
        caminhoLocal, caminhoDrive: to, index: this.index,
        onProgress: (done, total) => { tUp.done = done; tUp.total = total; this.onActivity(); },
      });
    } finally {
      this._untrack(tUp);
    }
  }

  _criarVazio(to, bTo) {
    this.index.putFile(to, { size: 0, parts: [] });
    const nd = this.index.get(to);
    if (nd) { nd.placeholder = true; nd.origem = bTo.kind; }
  }

  // ---------- Conflitos de nomes ao enviar, colar ou copiar ----------
  // conflito = { decisoes: { 'rel/caminho': 'substituir'|'saltar'|'manter' }, padrao } (vem da pergunta do painel)
  _decidir(rel, conflito, omissao) {
    return (conflito && conflito.decisoes && conflito.decisoes[rel]) || (conflito && conflito.padrao) || omissao;
  }
  /** Caminho de destino de um ficheiro, ou null para o saltar. */
  _destinoFicheiro(destDir, nome, rel, conflito, omissao = 'manter') {
    const alvo = norm((destDir === '/' ? '' : destDir) + '/' + nome);
    const ex = this.index.get(alvo);
    if (!ex) return alvo;
    if (ex.type === 'dir') return this._nomeLivre(destDir, nome);
    const acao = this._decidir(rel, conflito, omissao);
    if (acao === 'saltar') return null;
    if (acao === 'manter') return this._nomeLivre(destDir, nome);
    return alvo; // substituir: o envio novo troca o antigo (só o apaga depois de enviado)
  }
  /** Pasta de destino: junta-se à que já existe (como no Explorador), exceto ao copiar para a mesma pasta. */
  async _destinoPasta(destDir, nome, mesmoSitio) {
    const alvo = norm((destDir === '/' ? '' : destDir) + '/' + nome);
    const ex = this.index.get(alvo);
    if (ex && ex.type === 'dir' && !mesmoSitio) return alvo;
    const to = ex ? this._nomeLivre(destDir, nome) : alvo;
    const bTo = this._backendDe(to);
    if (!bTo || ehProtegido(baseOf(to), '')) throw Object.assign(new Error('Destino protegido ou fora de uma nuvem ativa.'), { code: 'EPERM' });
    await bTo.b.criarPasta(to, this.index);
    return to;
  }
  /** Ficheiros que já existem no destino. itens = [{ rel, tamanho, mtime }]. */
  _conflitos(destDir, itens) {
    const out = [];
    for (const it of itens || []) {
      const rel = String(it.rel || '').replace(/^\/+/, '');
      if (!rel) continue;
      const node = this.index.get(norm((destDir === '/' ? '' : destDir) + '/' + rel));
      if (!node || node.type !== 'file') continue;
      const tamanho = Number(it.tamanho) || 0, mtime = Number(it.mtime) || 0;
      // Iguais: mesmo tamanho e a cópia no disco não é mais antiga do que a nova.
      // Um envio cortado a meio (faltam partes no canal) nunca conta como igual: tem de se poder substituir.
      const igual = !node.incompleto && (node.size || 0) === tamanho && !!node.mtime && (!mtime || node.mtime >= mtime - 2000);
      const existente = { tamanho: node.size || 0, mtime: node.mtime || 0 };
      if (node.incompleto) { existente.incompleto = true; existente.partesVisiveis = node.partesVisiveis || 0; existente.partCount = node.partCount || 0; }
      out.push({ rel, nome: baseOf(rel), existente, novo: { tamanho, mtime }, igual });
    }
    return out;
  }
  _itensDoIndice(from, rel = '') {
    const node = this.index.get(norm(from));
    if (!node) return [];
    rel = rel ? rel + '/' + baseOf(from) : baseOf(from);
    if (node.type !== 'dir') return [{ rel, tamanho: node.size || 0, mtime: node.mtime || 0 }];
    const out = [];
    for (const c of this.index.list(from)) if (!ehProtegido(baseOf(c.path), '')) out.push(...this._itensDoIndice(c.path, rel));
    return out;
  }
  _itensLocais(caminho, rel = '') {
    let st;
    try { st = fs.statSync(caminho); } catch { return []; }
    rel = rel ? rel + '/' + path.basename(caminho) : path.basename(caminho);
    if (st.isFile()) return [{ rel, tamanho: st.size, mtime: st.mtimeMs }];
    if (!st.isDirectory()) return [];
    const out = [];
    for (const n of fs.readdirSync(caminho)) out.push(...this._itensLocais(path.join(caminho, n), rel));
    return out;
  }

  /** Copia um ficheiro ou pasta do Teldra para outra pasta (do mesmo disco ou de outro). */
  async _copiarMulti(from, destDir, conflito = null, rel = '') {
    from = norm(from);
    destDir = norm(destDir || '/');
    const node = this.index.get(from);
    if (!node) throw Object.assign(new Error('Origem não encontrada.'), { code: 'ENOENT' });
    if (this._ehRaizDeNuvem(from) || ehProtegido(baseOf(from), '')) throw Object.assign(new Error('Item protegido.'), { code: 'EPERM' });
    if (destDir === from || destDir.startsWith(from + '/')) throw Object.assign(new Error('Não se pode copiar uma pasta para dentro dela própria.'), { code: 'EINVAL' });
    const pai = this.index.get(destDir);
    if (!pai || pai.type !== 'dir') throw Object.assign(new Error('Pasta de destino não existe.'), { code: 'ENOENT' });
    const mesmoSitio = !rel && parentOf(from) === destDir; // copiar para a mesma pasta: fica «(cópia)»
    rel = rel ? rel + '/' + baseOf(from) : baseOf(from);
    if (node.type === 'dir') {
      const to = await this._destinoPasta(destDir, baseOf(from), mesmoSitio);
      let n = 0, s = 0;
      for (const c of this.index.list(from).slice()) {
        if (ehProtegido(baseOf(c.path), '')) continue;
        const r = await this._copiarMulti(c.path, to, conflito, rel);
        n += r.copiados || 0;
        s += r.saltados || 0;
      }
      return { ok: true, to, copiados: n, saltados: s };
    }
    verCancelado();
    const to = mesmoSitio ? this._nomeLivre(destDir, baseOf(from)) : this._destinoFicheiro(destDir, baseOf(from), rel, conflito);
    contarFeito();
    if (!to) return { ok: true, saltado: true, copiados: 0, saltados: 1 };
    const bTo = this._backendDe(to);
    if (!bTo) throw Object.assign(new Error('Destino fora de uma nuvem ativa.'), { code: 'EPERM' });
    if (!node.size || node.placeholder) { this._criarVazio(to, bTo); return { ok: true, to, copiados: 1 }; }
    const tDown = this._track('a descarregar', baseOf(from), node.size || 0);
    let tmp;
    try { tmp = await this._baixarNoParaTemp(node); } finally { this._untrack(tDown); }
    try {
      await this._enviarComProgresso(bTo, tmp, to, node.size || 0);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    this.log(`Copiado: ${from} → ${to}`);
    return { ok: true, to, copiados: 1 };
  }

  /**
   * Move um ficheiro ou pasta para outra pasta, a respeitar a pergunta de conflitos (como o Explorador):
   * uma pasta com o mesmo nome junta-se à que já existe; um ficheiro com o mesmo nome é saltado,
   * fica com «(cópia)» ou substitui o antigo (que vai para a Reciclagem). Sem decisão, mantém os dois.
   */
  async _moverComConflitos(from, destDir, conflito = null, rel = '') {
    from = norm(from);
    destDir = norm(destDir || '/');
    const node = this.index.get(from);
    if (!node) throw Object.assign(new Error('Origem não encontrada.'), { code: 'ENOENT' });
    if (destDir === from || destDir.startsWith(from + '/')) throw Object.assign(new Error('Não se pode mover uma pasta para dentro dela própria.'), { code: 'EINVAL' });
    if (!rel && parentOf(from) === destDir) return { ok: true, movidos: 0, saltados: 0 }; // já está nesta pasta
    const nome = baseOf(from);
    rel = rel ? rel + '/' + nome : nome;
    const alvo = norm((destDir === '/' ? '' : destDir) + '/' + nome);
    const ex = this.index.get(alvo);
    if (!ex) { await this._moverMulti(from, alvo); return { ok: true, movidos: 1, saltados: 0 }; }
    if (node.type === 'dir') {
      if (ex.type !== 'dir') { await this._moverMulti(from, this._nomeLivre(destDir, nome)); return { ok: true, movidos: 1, saltados: 0 }; }
      let m = 0, s = 0;
      for (const c of this.index.list(from).slice()) {
        if (ehProtegido(baseOf(c.path), '')) continue;
        const r = await this._moverComConflitos(c.path, alvo, conflito, rel);
        m += r.movidos || 0; s += r.saltados || 0;
      }
      // A pasta de origem só desaparece se ficou vazia (os saltados ficam lá).
      if (!this.index.list(from).some((c) => !ehProtegido(baseOf(c.path), ''))) {
        const b = this._backendDe(from);
        if (b) { try { await b.b.apagar(from, { lixo: false, index: this.index }); } catch (e) { this.log(`Mover: não apaguei a pasta vazia ${from}: ${e.message}`); } }
      }
      return { ok: true, movidos: m, saltados: s };
    }
    verCancelado();
    const to = this._destinoFicheiro(destDir, nome, rel, conflito);
    if (!to) return { ok: true, movidos: 0, saltados: 1 };
    if (to === alvo && ex.type === 'file') {
      // Substituir: o antigo vai para a Reciclagem antes de o novo ocupar o nome.
      const b = this._backendDe(alvo);
      if (!b) throw Object.assign(new Error('Destino fora de uma nuvem ativa.'), { code: 'EPERM' });
      await b.b.apagar(alvo, { lixo: true, index: this.index });
    }
    await this._moverMulti(from, to);
    return { ok: true, movidos: 1, saltados: 0 };
  }

  /** Envia um ficheiro ou pasta do PC (copiado no Explorador/Nemo) para uma pasta do Teldra. Devolve quantos ficheiros enviou. */
  async _enviarLocal(caminhoLocal, destDir, conflito = null, rel = '') {
    const st = fs.statSync(caminhoLocal);
    const nome = path.basename(caminhoLocal);
    rel = rel ? rel + '/' + nome : nome;
    if (st.isDirectory()) {
      const to = await this._destinoPasta(destDir, nome, false);
      let n = 0;
      for (const filho of fs.readdirSync(caminhoLocal)) {
        n += await this._enviarLocal(path.join(caminhoLocal, filho), to, conflito, rel);
      }
      return n;
    }
    if (!st.isFile()) return 0;
    const to = this._destinoFicheiro(destDir, nome, rel, conflito);
    if (!to) return 0;
    const bTo = this._backendDe(to);
    if (!bTo || ehProtegido(baseOf(to), '')) throw Object.assign(new Error('Destino protegido ou fora de uma nuvem ativa.'), { code: 'EPERM' });
    if (!st.size) { this._criarVazio(to, bTo); return 1; }
    await this._enviarComProgresso(bTo, caminhoLocal, to, st.size);
    return 1;
  }

  /** Nó do índice que tem esta parte do Telegram (para corrigir o kid depois de uma leitura). */
  _noDaParte(part) {
    for (const n of this.index.nodes.values()) {
      if (n.type === 'file' && n.cifrado && (n.parts || []).some((x) => x.msgId === part.msgId)) return n;
    }
    return null;
  }

  /**
   * Que chave abre o ficheiro: 'teledrive' (abre também no telemóvel), 'teldra' (Chave Teldra deste
   * disco, só no Teldra), 'retirada' (chave trocada, só neste PC: pede «Atualizar cifra») ou null.
   */
  _tipoChave(n) {
    if (!n || !n.cifrado || !n.kid) return null;
    const ch = this.ponte && this.ponte.chaveiro;
    if (!ch || !ch.tipoChave) return null;
    return ch.tipoChave(n.kid, this.ponte.idDisco ? this.ponte.idDisco() : null);
  }

  /** Quando foi feita a chave que abre o ficheiro (ms), para distinguir chaves diferentes. */
  _dataChave(n) {
    if (!n || !n.cifrado || !n.kid) return null;
    const ch = this.ponte && this.ponte.chaveiro;
    if (!ch || !ch.datasDaChave) return null;
    const r = ch.datasDaChave(n.kid, this.ponte.idDisco ? this.ponte.idDisco() : null);
    return r.desde || null;
  }

  _serializarItem(n) {
    const dir = parentOf(n.path);
    const isRootCloud = this._ehRaizDeNuvem(n.path);
    const origem = n.origem || (this._backendDe(n.path)?.kind || 'teledrive');
    const vpath = this._relPathOf(n.path, origem);
    return {
      path: n.path,
      vpath,
      parentDir: dir,
      vParentDir: parentOf(vpath),
      name: baseOf(n.path),
      type: n.type,
      category: categoriaItem(n),
      size: n.size || 0,
      mtime: n.mtime || 0,
      ctime: n.ctime || n.mtime || 0,
      origem,
      writable: !isRootCloud,
      inTeleDrive: origem === 'teledrive',
      inGoogleDrive: origem === 'gdrive',
      isGoogleDoc: !!n.isGoogleDoc,
      webViewLink: n.webViewLink || linkDriveDe(n, origem),
      fav: !!n.fav,
      offline: this._estadoOffline(n) || undefined,
      partCount: n.partCount || (n.parts ? n.parts.length : 0),
      incompleto: !!n.incompleto,
      partesVisiveis: n.incompleto ? (n.partesVisiveis || (n.parts ? n.parts.length : 0)) : undefined,
      cifrado: !!n.cifrado,
      chaveTipo: this._tipoChave(n),
      chaveAntiga: this._tipoChave(n) === 'retirada',
      chaveData: this._dataChave(n),
      tdId: n.cifrado ? (n.tdId || null) : undefined,
      mime: n.mime || mimePorNome(n.path),
      avulso: !!n.avulso,
    };
  }

  // ==================== TRANSMITIR (Chromecast / DLNA) ====================
  /** A legenda pedida pelo painel, pronta para a TV ({} = nenhuma). */
  _legendaTransmitir(body, node, origem) {
    const r = {};
    // Legenda: faixa embutida ({ embutida }), ficheiro da pasta (legendaCaminho, que o painel reencaminha
    // para o disco certo) ou ficheiro escolhido do PC no leitor (legendaTexto, já em WebVTT)
    const leg = body.legenda || (body.legendaCaminho ? { caminho: String(body.legendaCaminho) } : (body.legendaTexto ? { texto: String(body.legendaTexto).slice(0, 4e6) } : null));
    if (leg) {
      const desvio = Number(body.legendaAtraso || 0) || 0;
      if (leg.texto) {
        r.legendaNome = String(body.legendaNome || 'Legendas');
        r.legendaVtt = async () => deslocarVtt(leg.texto.startsWith('WEBVTT') ? leg.texto : 'WEBVTT\n\n' + leg.texto, desvio);
      } else if (leg.caminho) {
        const ln = this.index.get(norm(leg.caminho));
        if (ln && ln.type === 'file') {
          r.legendaNome = baseOf(ln.path);
          r.legendaVtt = async () => {
            const conv = converterParaVtt(await this._lerNoBuffer(ln), baseOf(ln.path), { fps: 23.976, offsetMs: desvio * 1000 });
            return conv.ok ? conv.vtt : null;
          };
        }
      } else if (Number.isInteger(leg.embutida) && leg.embutida >= 0) {
        // Embutidas: o ffmpeg tem de ler o filme inteiro. Vai em segundo plano (src/transmitir.js) e o vídeo
        // começa já sem elas; quando estiverem prontas, aparecem (a DLNA tem de recarregar, no mesmo ponto).
        r.legendaNome = String(leg.nome || 'Legendas');
        const indice = leg.embutida;
        r.legendaEmbutida = {
          // Só um bocado do filme, com os tempos do filme (o Chromecast recebe-as aos poucos)
          janela: (sinal, de, dur) => extrairFaixaEmbutidaVtt({ videoUrl: origem, authHeader: '', subIndex: indice, startSec: de, durSec: dur, sinal, tempoMax: 0, rotulo: 'tv' }),
          chave: `${node.path}:${node.size || 0}:${node.mtime || 0}#${indice}`,
          atraso: desvio,
          extrair: (sinal) => extrairFaixaEmbutidaVtt({
            videoUrl: origem, authHeader: '', subIndex: indice, offsetSec: 0, sinal, tempoMax: 0, rotulo: 'tv',
            cacheKey: `${node.path}:${node.size || 0}:${node.mtime || 0}`, cacheDir: this.previasDir,
          }),
        };
      }
    }
    return r;
  }

  async _transmitir(req, res, p, u) {
    try {
      if (p === '/_api/transmitir/aparelhos' && req.method === 'GET') {
        // Sem «procurar=1» responde logo com o que já se sabe; o painel mostra-o e procura sempre por trás
        const lista = u.searchParams.get('procurar') === '1' ? await transmitir.procurar() : transmitir.listaAparelhos();
        return this._json(res, 200, { aparelhos: lista, ffmpeg: !!encontrarFerramentaMedia('ffmpeg') });
      }
      if (p === '/_api/transmitir/firewall' && req.method === 'GET') return this._json(res, 200, await firewall.estado());
      if (p === '/_api/transmitir/estado' && req.method === 'GET') return this._json(res, 200, transmitir.estado());
      if (req.method !== 'POST') return this._json(res, 405, { error: 'Método não suportado' });
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      if (p === '/_api/transmitir/firewall') return this._json(res, 200, await firewall.permitir());
      if (p === '/_api/transmitir/tv') return this._json(res, 200, { aparelhos: await transmitir.adicionarTv(body.ip, body.url) });
      if (p === '/_api/transmitir/tv-remover') return this._json(res, 200, { aparelhos: transmitir.removerTv(String(body.id || '')) });
      if (p === '/_api/transmitir/iniciar') {
        const caminho = norm(body.caminho || '');
        const node = this.index.get(caminho);
        if (!node || node.type !== 'file') return this._json(res, 404, { error: 'Ficheiro não encontrado' });
        const origem = this.criarBilhete(caminho);
        if (!origem) return this._json(res, 404, { error: 'Ficheiro não encontrado' });
        const tipo = body.tipo === 'image' ? 'imagem' : String(body.tipo || '');
        const fonte = { origem, nome: baseOf(node.path), caminho };
        // Velocidade conhecida do Telegram (medida nas Definições ou vista em leituras contínuas): aviso dos vídeos pesados
        const ehDrive = (node.parts || []).some((x) => x && x.backend === 'gdrive');
        const vel = !ehDrive && this.storage && this.storage.velocidadeDescarga ? this.storage.velocidadeDescarga() : null;
        fonte.velocidade = vel ? Math.max((vel.medida && vel.medida.mbs) || 0, (vel.ultima && Date.now() - vel.ultima.em < 30 * 60 * 1000 && vel.ultima.mbs) || 0) : 0;
        let titulo = String(body.titulo || '') || baseOf(node.path);
        let artista = '', album = '';
        if (tipo === 'audio') {
          try {
            const info = await this._etiquetasAudio(node);
            if (info.titulo) titulo = info.titulo;
            artista = info.artista || ''; album = info.album || '';
            if (info.capa) fonte.capaDados = { mime: info.capa.mime, dados: info.capa.dados };
            else {
              const nomeCapa = capaDaPasta(this.index.list(parentOf(node.path)).filter((n) => n && n.type === 'file').map((n) => baseOf(n.path)));
              if (nomeCapa) { fonte.capa = this.criarBilhete(norm(parentOf(node.path) + '/' + nomeCapa)); fonte.capaNome = nomeCapa; }
            }
          } catch {}
        }
        if (tipo === 'video') Object.assign(fonte, this._legendaTransmitir(body, node, origem));
        fonte.caminhoPainel = body.painel ? String(body.painel.caminho || '') : '';
        fonte.legendaPainel = body.painel ? String(body.painel.legenda || '') : undefined;
        const r = await transmitir.iniciar({ aparelhoId: String(body.aparelho || ''), tipo, fonte, inicio: Number(body.inicio) || 0, faixaAudio: Number(body.faixaAudio) || 0, titulo, artista, album, estilo: body.legendaEstilo && typeof body.legendaEstilo === 'object' ? body.legendaEstilo : null });
        return this._json(res, 200, r);
      }
      if (p === '/_api/transmitir/legenda') {
        const caminho = norm(body.caminho || '');
        const node = this.index.get(caminho);
        const origem = node && node.type === 'file' ? this.criarBilhete(caminho) : null;
        if (!origem) return this._json(res, 404, { error: 'Ficheiro não encontrado' });
        return this._json(res, 200, await transmitir.trocarLegenda(caminho, this._legendaTransmitir(body, node, origem),
          body.legendaEstilo && typeof body.legendaEstilo === 'object' ? body.legendaEstilo : null, body.painel ? String(body.painel.legenda || '') : undefined));
      }
      if (p === '/_api/transmitir/comando') return this._json(res, 200, await transmitir.comando(String(body.acao || ''), body.valor));
      return this._json(res, 404, { error: 'Pedido desconhecido' });
    } catch (e) {
      return this._json(res, 400, { error: e.message || String(e) });
    }
  }

  // ==================== API REST ====================
  /** Pedidos que mudam alguma coisa e demoram mais de 1,5 s ficam no registo, com a origem da demora. */
  async _apiCronometrada(req, res, p, u) {
    if (req.method !== 'POST' || p === '/_api/upload' || p === '/_api/operacao/cancelar') return this._handleApi(req, res, p, u);
    const t0 = Date.now(), antes = cronometro.foto();
    try { return await this._handleApi(req, res, p, u); }
    finally {
      const ms = Date.now() - t0;
      if (ms >= 1500) { try { this.log(`Lento: ${p} demorou ${cronometro.seg(ms)}. ${cronometro.resumo(antes, cronometro.foto())}.`); } catch {} }
    }
  }

  /** Corre fn como operação do painel com o id que o painel mandou (para o Cancelar). */
  async _comOperacao(opId, rotulo, total, fn) {
    if (!opId) return fn();
    if (!this._ops) this._ops = new Map();
    const op = { id: String(opId).slice(0, 40), rotulo, total: total || 0, feitos: 0, inicio: Date.now(), cancelado: false };
    this._ops.set(op.id, op);
    try { return await opAtual.run(op, fn); }
    finally { this._ops.delete(op.id); }
  }
  _listaOperacoes() {
    return [...(this._ops || new Map()).values()].map(({ id, rotulo, total, feitos, inicio, cancelado }) => ({ id, rotulo, total, feitos, segundos: Math.round((Date.now() - inicio) / 1000), cancelado }));
  }

  async _handleApi(req, res, p, u) {
    if (p === '/_api/operacao/cancelar' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      const op = this._ops && this._ops.get(String(body.id || ''));
      if (op) op.cancelado = true;
      return this._json(res, 200, { ok: true, encontrada: !!op });
    }
    // Sincronizar pastas do PC com um disco (src/sincronizacao.js).
    if (this.sincronizacao && (p === '/_api/sincronizar-pastas' || p.startsWith('/_api/sincronizar-pastas/'))) return this.sincronizacao.tratarPedido(req, res, p, this);
    if (p === '/_api/velocidade-telegram' && req.method === 'GET') {
      const v = this.storage && this.storage.velocidadeDescarga ? this.storage.velocidadeDescarga() : null;
      return this._json(res, 200, { mbs: v && v.ultima && Date.now() - v.ultima.em < 30 * 60 * 1000 ? v.ultima.mbs : 0 });
    }
    if (p === '/_api/status' && req.method === 'GET') {
      const td = this._temTelegram() ? this.ponte.resumo() : null;
      const gd = this._temGoogle() ? this.gdrive.resumo() : null;
      const folders = [];
      if (this._temTelegram()) {
        const pref = this.ponte.subRaiz === '/' ? '' : this.ponte.subRaiz;
        for (const f of construirMapaPastas(this.ponte.estado.pastaEstado).ativas) {
          folders.push({ id: f.id, path: pref + f.path, vpath: f.path, name: f.name, origem: 'teledrive' });
        }
      }
      // Pastas dos outros discos Telegram que estão no painel (a árvore junta-as pelo caminho lógico).
      for (const [id, sub] of (this.subServidoresLista ? this.subServidoresLista() : [])) {
        try {
          for (const f of construirMapaPastas(sub.ponte.estado.pastaEstado).ativas) {
            folders.push({ id: f.id, path: '/_disco/' + id + f.path, vpath: f.path, name: f.name, origem: 'teledrive', disco: id });
          }
        } catch {}
      }
      if (this._temGoogle()) {
        const pref = this.gdrive.subRaiz === '/' ? '' : this.gdrive.subRaiz;
        const { pastas } = this.gdrive._construirArvore();
        for (const f of pastas.slice(0, 200)) {
          folders.push({ id: f.id, path: pref + f.path, vpath: f.path, name: f.name, origem: 'gdrive' });
        }
      }
      const mounts = this.metaInfo.mounts || { telegram: this.metaInfo.mount || '', gdrive: '' };
      return this._json(res, 200, {
        arranque: ARRANQUE_SERVIDOR,
        loggedIn: this._pronto(),
        telegramLoggedIn: this._temTelegram(),
        telegramACarregar: !!this.metaInfo.telegramACarregar,
        gdriveLoggedIn: this._temGoogle(),
        gdriveLigacao: this._estadoGoogle(),
        gdriveALer: !!this.metaInfo.gdriveALer,
        gdriveLoginErro: this.metaInfo.gdriveLoginErro || '',
        autoMount: this.metaInfo.autoMount || null,
        dualCloud: this._modoDuplo(),
        account: this.metaInfo.account || (gd?.email || ''),
        accountTelegram: this.metaInfo.account || '',
        accountGdrive: gd?.email || '',
        mount: this.metaInfo.mount || mounts.telegram || mounts.gdrive || '',
        mounts,
        platform: process.platform,
        port: this.port,
        index: this.index.stats(),
        teledrive: td,
        gdrive: gd,
        lixoTotal: (td?.lixo || 0) + (gd?.lixo || 0),
        lixoTelegram: td?.lixo || 0,
        lixoGdrive: gd?.lixo || 0,
        syncPaused: !!this.metaInfo.syncPaused,
        ffmpegAvailable: !!encontrarFerramentaMedia('ffmpeg'),
        conversaoVideo: conversao.obterPreferencia(),
        miniVideo: videoLigado(),
        folders,
        discos: this.ctrl && this.ctrl.discosResumo ? this.ctrl.discosResumo() : [],
        active: this._activeList(),
        envios: await envios.panorama().catch(() => null),
      });
    }

    if (p === '/_api/transfer/cancel' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      let cancelled = 0;
      if (body.all) {
        for (const t of [...this.active.values()]) {
          t.cancelado = true;
          try { if (typeof t._cancel === 'function') t._cancel(); } catch {}
          this.active.delete(t.id);
          try { historico.registarTransferencia(t); } catch {}
          cancelled++;
        }
      } else if (body.id) {
        // The ✕ may belong to another disk's server (e.g. a copy to U: in the Explorer).
        const dono = this.active.has(body.id) ? this : envios.servidorDaTransferencia(body.id);
        if (dono) {
          const t = dono.active.get(body.id);
          // ✕ de uma transmissão: para a TV (só cortar a leitura fazia-a voltar a pedir o ficheiro)
          if (t.type === 'a transmitir') {
            for (const x of [...dono.active.values()]) if (x !== t && x.type === t.type && x.name === t.name) { try { x._cancel(); } catch {} dono.active.delete(x.id); }
            if (transmitir.estado().ativo) transmitir.parar().catch(() => {});
          }
          t.cancelado = true;
          try { if (typeof t._cancel === 'function') t._cancel(); } catch {}
          dono.active.delete(body.id);
          try { historico.registarTransferencia(t); } catch {}
          dono.onActivity();
          cancelled = 1;
        }
      }
      this.onActivity();
      return this._json(res, 200, { ok: true, cancelled });
    }

    if (p === '/_api/sync/pause' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      if (this.ctrl && typeof this.ctrl.setSyncPaused === 'function') {
        return this._json(res, 200, this.ctrl.setSyncPaused(!!body.paused));
      }
      this.metaInfo.syncPaused = !!body.paused;
      return this._json(res, 200, { ok: true, syncPaused: !!body.paused });
    }

    // ---- Discos do Telegram (canais ao estilo do TeleDrive) ----
    if (p === '/_api/cifra' && req.method === 'GET') {
      if (!this.ctrl || !this.ctrl.cifraEstado) return this._json(res, 200, { ligado: false, temChave: false, discos: [] });
      return this._json(res, 200, await this.ctrl.cifraEstado());
    }
    if (p === '/_api/canais' && req.method === 'GET') {
      if (!this.ctrl || !this.ctrl.canaisListar) return this._json(res, 200, { discos: [], semMarca: [] });
      return this._json(res, 200, await this.ctrl.canaisListar());
    }
    {
      const acoesCanais = {
        '/_api/canais/criar': 'canalCriar',
        '/_api/canais/ativar': 'canalAtivar',
        '/_api/canais/painel': 'canalPainel',
        '/_api/canais/renomear': 'canalRenomear',
        '/_api/canais/apagar': 'canalApagar',
        '/_api/canais/montar': 'canalMontar',
        '/_api/canais/desmontar': 'canalDesmontar',
        '/_api/canais/reconstruir': 'canalReconstruir',
        '/_api/canais/formatar': 'canalFormatar',
        '/_api/canais/marcar': 'canalMarcar',
        '/_api/canais/compativel': 'canalCompativel',
        '/_api/canais/arranque': 'canalArranque',
        '/_api/canais/letra': 'canalLetra',
        '/_api/cifra/copia': 'cifraCopia',
        '/_api/cifra/restaurar': 'cifraRestaurar',
        '/_api/cifra/ligar': 'cifraLigar',
        '/_api/cifra/desligar': 'cifraDesligar',
        '/_api/cifra/apagar-chave': 'cifraApagarChave',
        '/_api/cifra/mudar-frase': 'cifraMudarFrase',
        '/_api/cifra/estimar': 'cifraEstimar',
        '/_api/cifra/tarefa/iniciar': 'cifraTarefaIniciar',
        '/_api/cifra/atualizar': 'cifraAtualizar',
        '/_api/cifra/separar': 'cifraSeparar',
        '/_api/cifra/voltar': 'cifraVoltar',
        '/_api/cifra/disco/restaurar': 'cifraRestaurarPropria',
        '/_api/cifra/disco/mudar-frase': 'cifraMudarFrasePropria',
        '/_api/cifra/disco/trocar': 'cifraTrocarPropria',
        '/_api/cifra/disco/apagar': 'cifraApagarPropria',
        '/_api/cifra/recuperacao/criar': 'cifraRecuperacaoCriar',
        '/_api/cifra/passar/criar': 'cifraPassarCriar',
        '/_api/cifra/passar/cancelar': 'cifraPassarCancelar',
        '/_api/cifra/codigo/usar': 'cifraCodigoUsar',
        '/_api/cifra/pedido/criar': 'cifraPedidoCriar',
        '/_api/cifra/pedido/estado': 'cifraPedidoEstado',
        '/_api/cifra/pedido/cancelar': 'cifraPedidoCancelar',
        '/_api/cifra/pedido/responder': 'cifraPedidoResponder',
        '/_api/cifra/tarefa/pausar': 'cifraTarefaPausar',
        '/_api/cifra/tarefa/retomar': 'cifraTarefaRetomar',
        '/_api/cifra/tarefa/cancelar': 'cifraTarefaCancelar',
        '/_api/cifra/tarefa/limpar': 'cifraTarefaLimpar',
        '/_api/abrir-explorador': 'abrirNoExplorador',
        '/_api/abrir-sistema': 'abrirNoSistema',
        '/_api/abrir-google': 'abrirNoGoogle',
        '/_api/abrir-link': 'abrirLink',
        '/_api/caminho-sistema': 'caminhoNoSistema',
        '/_api/janela/abrir': 'janelaAbrir',
        '/_api/janela/fechar': 'janelaFechar',
        '/_api/servidor/reiniciar': 'servidorReiniciar',
        '/_api/cache/pasta': 'cachePastaMudar',
        '/_api/atualizacoes/procurar': 'atualizacoesProcurar',
        '/_api/atualizacoes/responder': 'atualizacoesResponder',
        '/_api/atualizacoes/cancelar': 'atualizacoesCancelar',
        '/_api/servidor/sair': 'servidorSair',
        '/_api/quiosque/wifi': 'quiosqueWifiLista',
        '/_api/quiosque/wifi/ligar': 'quiosqueWifiLigar',
        '/_api/quiosque/energia': 'quiosqueEnergia',
      };
      const acao = acoesCanais[p];
      if (acao && req.method === 'POST') {
        if (!this.ctrl || !this.ctrl[acao]) return this._json(res, 400, { error: 'Controlador indisponível.' });
        const body = JSON.parse((await this._readBody(req)) || '{}');
        return this._json(res, 200, await this.ctrl[acao](body));
      }
    }

    // ---- Janela do painel: ligação viva para o servidor saber se está aberta ----
    if (p === '/_api/janela/vivo' && req.method === 'GET') return this._janelaViva(req, res);
    if (p === '/_api/janela/estado' && req.method === 'GET') {
      if (this.ctrl && this.ctrl.janelaEstado) return this._json(res, 200, this.ctrl.janelaEstado());
      return this._json(res, 200, { abertas: this.janelas ? this.janelas.size : 0 });
    }

    if (p === '/_api/atualizacoes' && req.method === 'GET') {
      if (this.ctrl && this.ctrl.atualizacoesEstado) return this._json(res, 200, this.ctrl.atualizacoesEstado());
      return this._json(res, 200, { ligado: false, novaDisponivel: false });
    }

    // ---- Settings, Mount, Cache, Telegram Auth, Google Drive OAuth ----
    if (p === '/_api/settings' && req.method === 'GET') {
      if (!this.ctrl) return this._json(res, 200, { loggedIn: this._pronto(), platform: process.platform, mount: { active: false }, mounts: { telegram: { active: false }, gdrive: { active: false } }, freeLetters: [], autoStart: false });
      return this._json(res, 200, await this.ctrl.getSettings());
    }
    if (p === '/_api/settings' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.updateSettings(JSON.parse((await this._readBody(req)) || '{}')));
    }
    if (p === '/_api/proxy' && req.method === 'POST') {
      if (!this.ctrl || !this.ctrl.proxyAcao) return this._json(res, 400, { error: 'Controlador indisponível.' });
      try {
        return this._json(res, 200, await this.ctrl.proxyAcao(JSON.parse((await this._readBody(req)) || '{}')));
      } catch (e) {
        return this._json(res, e.status || 500, { error: e.message || String(e) });
      }
    }
    if (p === '/_api/mount/start' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      const body = JSON.parse((await this._readBody(req)) || '{}');
      return this._json(res, 200, await this.ctrl.mountStart(body.point, body.target));
    }
    if (p === '/_api/mount/stop' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      const body = JSON.parse((await this._readBody(req)) || '{}');
      return this._json(res, 200, await this.ctrl.mountStop(body.target));
    }

    // Cache endpoints
    if (p === '/_api/cache' && req.method === 'GET') {
      if (!this.ctrl) return this._json(res, 200, { totalBytes: 0, vfsBytes: 0, previasBytes: 0, tempBytes: 0, limits: {} });
      return this._json(res, 200, this.ctrl.getCache());
    }
    if (p === '/_api/cache/settings' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.updateCacheSettings(JSON.parse((await this._readBody(req)) || '{}')));
    }
    if (p === '/_api/cache/miniaturas/clear' && req.method === 'POST') {
      if (!this.ctrl || typeof this.ctrl.clearMiniaturas !== 'function') return this._json(res, 400, { error: 'Controlador indisponível.' });
      if (this._miniCache) this._miniCache.clear();
      return this._json(res, 200, await this.ctrl.clearMiniaturas());
    }
    if (p === '/_api/cache/clear' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.clearCache());
    }

    // Telegram Auth
    if (p === '/_api/auth/credentials' && req.method === 'POST') {
      return this._json(res, 200, await this.ctrl.saveCredentials(JSON.parse((await this._readBody(req)) || '{}')));
    }
    if (p === '/_api/auth/qr/start' && req.method === 'POST') return this._json(res, 200, await this.ctrl.qrStart());
    if (p === '/_api/auth/qr/status' && req.method === 'GET') return this._json(res, 200, this.ctrl.qrStatus());
    if (p === '/_api/auth/qr/cancel' && req.method === 'POST') return this._json(res, 200, await this.ctrl.qrCancel());
    if (p === '/_api/auth/phone/send' && req.method === 'POST') {
      return this._json(res, 200, await this.ctrl.phoneSend(JSON.parse((await this._readBody(req)) || '{}').phone));
    }
    if (p === '/_api/auth/phone/code' && req.method === 'POST') {
      return this._json(res, 200, await this.ctrl.phoneCode(JSON.parse((await this._readBody(req)) || '{}').code));
    }
    if (p === '/_api/auth/2fa' && req.method === 'POST') {
      return this._json(res, 200, await this.ctrl.submit2FA(JSON.parse((await this._readBody(req)) || '{}').password));
    }
    if (p === '/_api/auth/logout' && req.method === 'POST') return this._json(res, 200, await this.ctrl.logout());

    // Google Drive Auth
    if (p === '/_api/gdrive/credentials' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.gdriveSaveCredentials(JSON.parse((await this._readBody(req)) || '{}')));
    }
    if (p === '/_api/gdrive/auth/start' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.gdriveAuthStart(JSON.parse((await this._readBody(req)) || '{}')));
    }
    if (p === '/_api/gdrive/auth/quick' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.gdriveAuthQuick());
    }
    if (p === '/_api/gdrive/auth/quick/status' && req.method === 'GET') {
      if (!this.ctrl) return this._json(res, 200, { state: 'idle' });
      return this._json(res, 200, this.ctrl.gdriveQuickStatus());
    }
    if (p === '/_api/gdrive/auth/quick/cancel' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 200, { ok: true });
      return this._json(res, 200, await this.ctrl.gdriveQuickCancel());
    }
    if (p === '/_api/gdrive/pausar' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      const body = JSON.parse((await this._readBody(req)) || '{}');
      return this._json(res, 200, await this.ctrl.gdrivePausar(body.pausar !== false));
    }
    if (p === '/_api/gdrive/logout' && req.method === 'POST') {
      if (!this.ctrl) return this._json(res, 400, { error: 'Controlador indisponível.' });
      return this._json(res, 200, await this.ctrl.gdriveLogout());
    }

    // ---- Rotas de Drive ----
    if (!this._pronto()) {
      return this._json(res, 503, { error: 'Ligue uma conta Telegram ou Google Drive em Definições.', needLogin: true, telegramACarregar: !!(this.metaInfo && this.metaInfo.telegramACarregar) });
    }

    if (p === '/_api/folders' && req.method === 'GET') {
      const dirs = [...this.index.nodes.values()]
        .filter((n) => n.type === 'dir' && !n.placeholder && !ehProtegido(baseOf(n.path), ''))
        .sort((a, b) => a.path.localeCompare(b.path, 'pt'))
        .map((n) => {
          const b = this._backendDe(n.path);
          return {
            path: n.path,
            name: n.path === '/' ? 'Meu Drive (Raiz)' : baseOf(n.path),
            origem: b ? b.kind : 'root',
            writable: !!b,
          };
        });
      return this._json(res, 200, { folders: dirs });
    }

    if (p === '/_api/list' && req.method === 'GET') {
      const rawPath = u.searchParams.get('path') || '/';
      const q = String(u.searchParams.get('q') || '').trim().toLowerCase();
      const typeFilter = String(u.searchParams.get('type') || 'all').toLowerCase();
      const sortBy = String(u.searchParams.get('sort') || 'name').toLowerCase();
      const sortDir = String(u.searchParams.get('dir') || 'asc').toLowerCase() === 'desc' ? -1 : 1;
      const sourcesParam = String(u.searchParams.get('sources') || '').trim();

      // ---- Modo com seletor de fontes (Telegram ON/OFF, Google Drive ON/OFF, ou Fundido) ----
      if (sourcesParam) {
        const reqSet = new Set(sourcesParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
        let wantTd = reqSet.has('telegram') && this._temTelegram();
        let wantGd = reqSet.has('gdrive') && this._temGoogle();
        if (!wantTd && !wantGd) {
          wantTd = this._temTelegram();
          wantGd = this._temGoogle();
        }
        const activeSources = [...(wantTd ? ['telegram'] : []), ...(wantGd ? ['gdrive'] : [])];
        const mergedMode = wantTd && wantGd;
        const pertence = (n) => {
          const orig = n.origem || (this._backendDe(n.path)?.kind || '');
          if (orig === 'teledrive') return wantTd;
          if (orig === 'gdrive') return wantGd;
          return false;
        };

        if (rawPath === '/_trash') {
          const lixo = [
            ...(wantTd ? this.ponte.listarLixo() : []),
            ...(wantGd ? this.gdrive.listarLixo() : []),
          ].sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
          return this._json(res, 200, {
            path: '/_trash',
            writable: false,
            isTrash: true,
            mergedMode,
            activeSources,
            writeTargets: [],
            items: lixo,
          });
        }

        let items = [];
        let currentPath = norm(rawPath);
        let isSpecial = false;
        let globalFilter = false;
        let writeTargets = [];

        if (rawPath === '/_recent') {
          isSpecial = true;
          currentPath = '/_recent';
          items = [...this.index.nodes.values()]
            .filter((n) => n.type === 'file' && !n.placeholder && !ehProtegido(baseOf(n.path), '') && pertence(n))
            .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
            .slice(0, 120)
            .map((n) => this._serializarItem(n));
        } else if (rawPath === '/_offline') {
          isSpecial = true;
          currentPath = '/_offline';
          items = this._nosOffline().filter((n) => pertence(n)).map((n) => this._serializarItem(n));
        } else if (rawPath === '/_starred') {
          isSpecial = true;
          currentPath = '/_starred';
          items = [...this.index.nodes.values()]
            .filter((n) => n.path !== '/' && !this._ehRaizDeNuvem(n.path) && n.fav && !n.placeholder && !ehProtegido(baseOf(n.path), '') && pertence(n))
            .map((n) => this._serializarItem(n));
        } else if (FILTROS_GLOBAIS.has(typeFilter)) {
          globalFilter = true;
          items = [...this.index.nodes.values()]
            .filter((n) => n.type === 'file' && !n.placeholder && !ehProtegido(baseOf(n.path), '') && pertence(n) && categoriaItem(n) === typeFilter)
            .map((n) => this._serializarItem(n));
        } else {
          // Navegação por caminho lógico unificado (ex.: '/', '/Filmes', '/Documentos')
          let tdReal = wantTd ? this._realPathFor('telegram', currentPath) : null;
          let gdReal = wantGd ? this._realPathFor('gdrive', currentPath) : null;
          let tdDir = tdReal ? this.index.get(tdReal) : null;
          let gdDir = gdReal ? this.index.get(gdReal) : null;
          if (tdDir && tdDir.type !== 'dir') tdDir = null;
          if (gdDir && gdDir.type !== 'dir') gdDir = null;
          if (currentPath !== '/' && !tdDir && !gdDir && u.searchParams.get('manter') !== '1') {
            currentPath = '/';
            tdReal = wantTd ? this._realPathFor('telegram', '/') : null;
            gdReal = wantGd ? this._realPathFor('gdrive', '/') : null;
            tdDir = tdReal ? this.index.get(tdReal) : null;
            gdDir = gdReal ? this.index.get(gdReal) : null;
          }

          if (q) {
            const vPref = currentPath === '/' ? '/' : currentPath.toLowerCase() + '/';
            items = [...this.index.nodes.values()]
              .filter((n) => {
                if (n.path === '/' || this._ehRaizDeNuvem(n.path) || n.placeholder || ehProtegido(baseOf(n.path), '')) return false;
                if (!pertence(n)) return false;
                const orig = n.origem || (this._backendDe(n.path)?.kind || 'teledrive');
                const vp = this._relPathOf(n.path, orig);
                if (currentPath !== '/' && !vp.toLowerCase().startsWith(vPref)) return false;
                return baseOf(n.path).toLowerCase().includes(q) || vp.toLowerCase().includes(q);
              })
              .map((n) => this._serializarItem(n));
          } else {
            const rawNodes = [];
            if (tdDir) {
              for (const c of this.index.list(tdDir.path)) {
                if (!c.placeholder && !ehProtegido(baseOf(c.path), '')) rawNodes.push(c);
              }
            }
            if (gdDir) {
              for (const c of this.index.list(gdDir.path)) {
                if (!c.placeholder && !ehProtegido(baseOf(c.path), '')) rawNodes.push(c);
              }
            }
            const dirMap = new Map();
            const fileItems = [];
            for (const n of rawNodes) {
              const ser = this._serializarItem(n);
              if (ser.type === 'dir' && mergedMode) {
                const key = ser.name.toLowerCase();
                const prev = dirMap.get(key);
                if (!prev) {
                  dirMap.set(key, { ...ser, merged: false, paths: [ser.path] });
                } else {
                  prev.merged = true;
                  prev.origem = 'both';
                  prev.inTeleDrive = true;
                  prev.inGoogleDrive = true;
                  prev.fav = prev.fav || ser.fav;
                  prev.mtime = Math.max(prev.mtime || 0, ser.mtime || 0);
                  prev.paths.push(ser.path);
                }
              } else if (ser.type === 'dir') {
                dirMap.set(ser.path.toLowerCase(), { ...ser, merged: false, paths: [ser.path] });
              } else {
                fileItems.push(ser);
              }
            }
            items = [...dirMap.values(), ...fileItems];
          }

          if (wantTd) writeTargets.push({ kind: 'teledrive', label: 'Telegram', basePath: tdReal, exists: !!tdDir });
          if (wantGd) writeTargets.push({ kind: 'gdrive', label: 'Google Drive', basePath: gdReal, exists: !!gdDir });
          writeTargets.sort((a, b) => (b.exists ? 1 : 0) - (a.exists ? 1 : 0));
        }

        if (q && (isSpecial || globalFilter)) {
          items = items.filter((it) => it.name.toLowerCase().includes(q) || (it.vpath || it.path).toLowerCase().includes(q));
        }
        if (!globalFilter && typeFilter && typeFilter !== 'all') {
          items = items.filter((it) => it.category === typeFilter);
        }
        if (!isSpecial || sortBy !== 'mtime') {
          items.sort((a, b) => {
            if (!isSpecial && !globalFilter && a.type !== b.type) return a.type === 'dir' ? -1 : 1;
            if (sortBy === 'size') return ((a.size || 0) - (b.size || 0)) * sortDir;
            if (sortBy === 'mtime') return ((a.mtime || 0) - (b.mtime || 0)) * sortDir;
            return a.name.localeCompare(b.name, 'pt') * sortDir;
          });
        }

        return this._json(res, 200, {
          path: currentPath,
          isSpecial,
          globalFilter,
          dualCloud: this._modoDuplo(),
          mergedMode,
          activeSources,
          writeTargets,
          currentBackend: mergedMode ? 'both' : (wantGd ? 'gdrive' : 'teledrive'),
          writable: !isSpecial && writeTargets.length > 0,
          items,
        });
      }

      if (rawPath === '/_trash') {
        const lixo = [
          ...(this._temTelegram() ? this.ponte.listarLixo() : []),
          ...(this._temGoogle() ? this.gdrive.listarLixo() : []),
        ].sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
        return this._json(res, 200, { path: '/_trash', writable: false, isTrash: true, items: lixo });
      }

      let lista = [];
      let currentPath = norm(rawPath);
      let isSpecial = false;
      let globalFilter = false;

      if (rawPath === '/_recent') {
        isSpecial = true;
        currentPath = '/_recent';
        lista = [...this.index.nodes.values()]
          .filter((n) => n.type === 'file' && !n.placeholder && !ehProtegido(baseOf(n.path), ''))
          .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
          .slice(0, 120);
      } else if (rawPath === '/_offline') {
        isSpecial = true;
        currentPath = '/_offline';
        lista = this._nosOffline();
      } else if (rawPath === '/_starred') {
        isSpecial = true;
        currentPath = '/_starred';
        lista = [...this.index.nodes.values()]
          .filter((n) => n.path !== '/' && n.fav && !n.placeholder && !ehProtegido(baseOf(n.path), ''));
      } else if (FILTROS_GLOBAIS.has(typeFilter)) {
        globalFilter = true;
        const node = this.index.get(currentPath);
        currentPath = node && node.type === 'dir' ? node.path : '/';
        lista = [...this.index.nodes.values()].filter(
          (n) => n.type === 'file' && !n.placeholder && !ehProtegido(baseOf(n.path), '') && categoriaItem(n) === typeFilter,
        );
      } else {
        const node = this.index.get(currentPath);
        if (!node || node.type !== 'dir') return this._json(res, 404, { error: `Pasta não encontrada: ${currentPath}` });
        currentPath = node.path;
        if (q) {
          const prefix = currentPath === '/' ? '/' : currentPath.toLowerCase() + '/';
          lista = [...this.index.nodes.values()].filter((n) => {
            if (n.path === '/' || n.placeholder || ehProtegido(baseOf(n.path), '')) return false;
            if (currentPath !== '/' && !n.path.toLowerCase().startsWith(prefix)) return false;
            return baseOf(n.path).toLowerCase().includes(q) || n.path.toLowerCase().includes(q);
          });
        } else {
          lista = this.index.list(currentPath).filter((n) => !n.placeholder && !ehProtegido(baseOf(n.path), ''));
        }
      }

      if (q && (isSpecial || globalFilter)) {
        lista = lista.filter((n) => baseOf(n.path).toLowerCase().includes(q) || n.path.toLowerCase().includes(q));
      }
      if (!globalFilter && typeFilter && typeFilter !== 'all') {
        lista = lista.filter((n) => categoriaItem(n) === typeFilter);
      }

      if (!isSpecial || sortBy !== 'mtime') {
        lista.sort((a, b) => {
          if (!isSpecial && !globalFilter && a.type !== b.type) return a.type === 'dir' ? -1 : 1;
          if (sortBy === 'size') return ((a.size || 0) - (b.size || 0)) * sortDir;
          if (sortBy === 'mtime') return ((a.mtime || 0) - (b.mtime || 0)) * sortDir;
          return baseOf(a.path).localeCompare(baseOf(b.path), 'pt') * sortDir;
        });
      }

      const curBackend = this._backendDe(currentPath);
      return this._json(res, 200, {
        path: currentPath,
        isSpecial,
        globalFilter,
        dualCloud: this._modoDuplo(),
        currentBackend: curBackend ? curBackend.kind : 'root',
        writable: !isSpecial && !!curBackend,
        items: lista.map((n) => this._serializarItem(n)),
      });
    }

    if (p === '/_api/info' && req.method === 'GET') {
      const alvo = norm(u.searchParams.get('path') || '/');
      const node = this.index.get(alvo);
      if (!node) return this._json(res, 404, { error: 'Não encontrado' });
      const item = this._serializarItem(node);
      let mountPath = '';
      const mounts = this.metaInfo.mounts || {};
      const mpBase = item.origem === 'gdrive' ? mounts.gdrive : mounts.telegram;
      const mp = mpBase && item.origem === 'gdrive'
        ? (process.platform === 'win32' ? mpBase.replace(/\\+$/, '') + '\\' + PASTA_MEU_DISCO : path.join(mpBase, PASTA_MEU_DISCO))
        : mpBase;
      if (mp) {
        const rel = item.vpath || '/';
        mountPath = process.platform === 'win32'
          ? mp + rel.replace(/\//g, '\\')
          : path.join(mp, rel);
      } else if (this.metaInfo.mount) {
        mountPath = process.platform === 'win32'
          ? this.metaInfo.mount + node.path.replace(/\//g, '\\')
          : path.join(this.metaInfo.mount, node.path);
      }
      return this._json(res, 200, { ...item, mountPath });
    }

    // ---- Transmitir para a TV (Chromecast e DLNA): src/transmitir.js ----
    if (p.startsWith('/_api/transmitir/')) return this._transmitir(req, res, p, u);

    if (p === '/_api/subtitles' && req.method === 'GET') {
      const videoPath = norm(u.searchParams.get('video') || '');
      const dir = parentOf(videoPath);
      const vidBase = baseOf(videoPath);
      const vidStem = vidBase.slice(0, vidBase.length - path.extname(vidBase).length).toLowerCase();
      const sibs = this.index.list(dir).filter((n) => n.type === 'file' && ehLegenda(n.path));
      // Num disco secundário, o caminho leva o disco: o painel e a TV pedem depois a legenda por ele
      const noPainel = this.noPainel ? '/_disco/' + this.noPainel.id : '';
      const subs = sibs.map((n) => {
        const name = baseOf(n.path);
        const ext = path.extname(name).toLowerCase();
        const stem = name.slice(0, name.length - ext.length).toLowerCase();
        const exact = stem === vidStem || stem.startsWith(vidStem + '.') || stem.startsWith(vidStem + '_') || stem.startsWith(vidStem + '-');
        return { path: noPainel + n.path, name, ext, match: exact, size: n.size || 0 };
      }).sort((a, b) => (b.match ? 1 : 0) - (a.match ? 1 : 0) || a.name.localeCompare(b.name, 'pt'));

      let embedded = [];
      let audioTracks = [];
      let ffmpegAvailable = !!encontrarFerramentaMedia('ffmpeg');
      const vidNode = this.index.get(videoPath);
      const media = vidNode && vidNode.type === 'file' ? this._enderecoMedia(vidNode.path) : null;
      if (media && media.pronto) {
        const videoUrl = media.url;
        const authHdr = media.auth;
        const cacheKey = `${vidNode.path}:${vidNode.size || 0}:${vidNode.mtime || 0}`;
        try {
          const emb = await listarFaixasEmbutidas(videoUrl, authHdr, cacheKey);
          ffmpegAvailable = ffmpegAvailable && emb.available;
          embedded = emb.tracks || [];
          audioTracks = emb.audioTracks || [];
        } catch {}
      }
      return this._json(res, 200, { video: videoPath, size: vidNode?.size || 0, subtitles: subs, embedded, audioTracks, ffmpegAvailable });
    }

    // ---- Miniaturas (vistas Miniaturas e Ícones): imagem, Office/ODF, texto, capa da música ou ícone por tipo ----
    if (p === '/_api/miniatura' && req.method === 'GET') {
      const node = this.index.get(norm(u.searchParams.get('path') || ''));
      if (!node || node.type !== 'file') return this._json(res, 404, { error: 'Ficheiro não encontrado' });
      return this._miniatura(req, res, node);
    }

    // ---- Música: etiquetas (título, artista, álbum) e capa — embutida no ficheiro ou cover.jpg/folder.jpg da pasta ----
    if ((p === '/_api/audio-info' || p === '/_api/audio-capa') && req.method === 'GET') {
      const node = this.index.get(norm(u.searchParams.get('path') || ''));
      if (!node || node.type !== 'file') return this._json(res, 404, { error: 'Ficheiro não encontrado' });
      const info = await this._etiquetasAudio(node);
      if (p === '/_api/audio-capa') {
        if (!info.capa) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end(); }
        res.writeHead(200, { 'Content-Type': info.capa.mime, 'Content-Length': info.capa.dados.length, 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': CSP_FICHEIRO });
        return res.end(info.capa.dados);
      }
      let pasta = null;
      if (!info.capa) {
        try { pasta = capaDaPasta(this.index.list(parentOf(node.path)).filter((n) => n && n.type === 'file').map((n) => baseOf(n.path))); } catch {}
      }
      return this._json(res, 200, { titulo: info.titulo, artista: info.artista, album: info.album, capa: info.capa ? 'embutida' : (pasta ? 'pasta' : ''), capaNome: pasta || '' });
    }

    if (p === '/_api/media-info' && req.method === 'GET') {
      const vidNode = this.index.get(norm(u.searchParams.get('path') || ''));
      if (!vidNode || vidNode.type !== 'file') return this._json(res, 404, { error: 'Vídeo não encontrado' });
      const media = this._enderecoMedia(vidNode.path);
      const info = await sondarFormato(media.url, media.auth, `${vidNode.path}:${vidNode.size || 0}:${vidNode.mtime || 0}`);
      return this._json(res, 200, info);
    }

    if (p === '/_api/video-ponto' && req.method === 'GET') {
      const vidNode = this.index.get(norm(u.searchParams.get('path') || ''));
      if (!vidNode || vidNode.type !== 'file') return this._json(res, 404, { error: 'Vídeo não encontrado' });
      const start = Math.max(0, Number(u.searchParams.get('start')) || 0);
      const media = this._enderecoMedia(vidNode.path);
      const inicio = await pontoDeImagem(media.url, media.auth, start);
      return this._json(res, 200, { inicio: inicio == null ? start : inicio });
    }

    if (p === '/_api/video-compat' && req.method === 'GET') {
      const vidNode = this.index.get(norm(u.searchParams.get('path') || ''));
      if (!vidNode || vidNode.type !== 'file') return this._json(res, 404, { error: 'Vídeo não encontrado' });
      const pick = (k, ok, def) => { const x = u.searchParams.get(k); return ok.includes(x) ? x : def; };
      const fmt = pick('fmt', ['mp4', 'webm'], 'mp4');
      const media = this._enderecoMedia(vidNode.path);
      let cp;
      try {
        cp = criarStreamCompat({
          videoUrl: media.url,
          authHeader: media.auth,
          fmt,
          v: pick('v', ['copy', 'h264', 'vp8'], 'copy'),
          a: pick('a', ['copy', 'aac', 'opus', 'none'], 'copy'),
          audioIndex: Number(u.searchParams.get('audio') || 0),
          startSec: Number(u.searchParams.get('start') || 0),
          videoCodec: String(u.searchParams.get('vc') || ''),
        });
      } catch (e) {
        return this._json(res, 503, { error: e.message });
      }
      res.writeHead(200, { 'Content-Type': fmt === 'webm' ? 'video/webm' : 'video/mp4', 'Cache-Control': 'no-store' });
      const cleanup = () => { try { cp.kill('SIGKILL'); } catch {} };
      res.on('close', cleanup);
      cp.stderr.resume();
      cp.stdout.pipe(res);
      cp.on('error', () => { try { res.end(); } catch {} });
      return;
    }

    if (p === '/_api/video-stream' && req.method === 'GET') {
      const videoPath = norm(u.searchParams.get('path') || '');
      const audioIndex = Number(u.searchParams.get('audio') || 0);
      const startSec = Number(u.searchParams.get('start') || 0);
      const vidNode = this.index.get(videoPath);
      if (!vidNode || vidNode.type !== 'file') return this._json(res, 404, { error: 'Vídeo não encontrado' });
      const { url: videoUrl, auth: authHdr } = this._enderecoMedia(vidNode.path);
      const cp = criarStreamAudioFfmpeg({ videoUrl, authHeader: authHdr, audioIndex, startSec });
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
      const cleanup = () => { try { cp.kill('SIGKILL'); } catch {} };
      res.on('close', cleanup);
      cp.stdout.pipe(res);
      cp.on('error', () => { try { res.end(); } catch {} });
      return;
    }

    if (p === '/_api/subtitle-embedded' && req.method === 'GET') {
      const videoPath = norm(u.searchParams.get('video') || '');
      const track = Number(u.searchParams.get('track') || 0);
      const offsetSec = Number(u.searchParams.get('offset') || 0);
      const startSec = Number(u.searchParams.get('start') || 0);
      const durSec = Number(u.searchParams.get('dur') || 0);
      const vidNode = this.index.get(videoPath);
      if (!vidNode || vidNode.type !== 'file') return this._json(res, 404, { error: 'Vídeo não encontrado' });
      const { url: videoUrl, auth: authHdr } = this._enderecoMedia(vidNode.path);
      const cacheKey = `${vidNode.path}:${vidNode.size || 0}:${vidNode.mtime || 0}`;
      // O leitor desistiu (fechado, saltou para outro ponto): o ffmpeg para logo e a leitura sai da caixa das transferências
      const ac = new AbortController();
      let acabou = false;
      res.on('close', () => { if (!acabou) ac.abort(); });
      const cabecalho = { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' };
      const vtt = await extrairFaixaEmbutidaVtt({
        sinal: ac.signal,
        videoUrl,
        authHeader: authHdr,
        subIndex: track,
        offsetSec,
        startSec,
        durSec,
        cacheKey,
        cacheDir: this.previasDir,
        // parcial=1: cada fala segue para o leitor mal é lida, sem esperar pelo resto do bocado
        aoLer: u.searchParams.get('parcial') === '1' ? (texto) => {
          if (ac.signal.aborted) return;
          if (!res.headersSent) res.writeHead(200, cabecalho);
          res.write(texto);
        } : null,
      }).catch((e) => {
        if (!res.headersSent) throw e;
        res.destroy(); // já tinha começado a responder: o leitor vê a leitura cortada e tenta outra vez
        return null;
      });
      acabou = true;
      if (vtt === null) return;
      if (res.headersSent) return res.end();
      res.writeHead(200, cabecalho);
      return res.end(vtt);
    }

    if (p === '/_api/doc/read' && req.method === 'GET') {
      const docPath = norm(u.searchParams.get('path') || '');
      const node = this.index.get(docPath);
      if (!node || node.type !== 'file') return this._json(res, 404, { error: 'Documento não encontrado' });
      const kind = tipoDocumento(baseOf(node.path));
      if (!kind) return this._json(res, 400, { error: 'Formato não suportado pelo editor embutido.' });
      if ((node.size || 0) > 25 * 1024 * 1024) {
        return this._json(res, 413, { error: 'Documento demasiado grande (>25 MB) para edição na janela Web. Abra pelo disco virtual.' });
      }
      const buf = await this._lerNoBuffer(node);
      const data = await lerDocumento(buf, baseOf(node.path));
      return this._json(res, 200, { ok: true, path: node.path, name: baseOf(node.path), ...data });
    }

    if (p === '/_api/doc/save' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const dest = norm(body.path || '');
      const b = this._backendDe(dest);
      if (!b || ehProtegido(baseOf(dest), '')) {
        return this._json(res, 403, { error: 'Destino protegido ou fora de uma nuvem ativa.' });
      }
      const buf = await gerarDocumento(body, baseOf(dest));
      const tmpFile = path.join(this.tmpDir, `doc-${crypto.randomBytes(8).toString('hex')}.bin`);
      fs.writeFileSync(tmpFile, buf);
      const tUp = this._track(`guardando (${b.kind === 'gdrive' ? 'Google Drive' : 'Telegram'})`, baseOf(dest), buf.length);
      try {
        await b.b.uploadArquivo({
          caminhoLocal: tmpFile,
          caminhoDrive: dest,
          index: this.index,
          onProgress: (done, total) => { tUp.done = done; tUp.total = total; this.onActivity(); },
        });
      } finally {
        this._untrack(tUp);
        try { fs.rmSync(tmpFile, { force: true }); } catch {}
      }
      return this._json(res, 200, { ok: true, path: dest, size: buf.length });
    }

    if (p === '/_api/doc/create' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const dest = norm(body.path || '');
      const kind = String(body.kind || tipoDocumento(baseOf(dest)) || 'text').toLowerCase();
      const b = this._backendDe(dest);
      if (!b || ehProtegido(baseOf(dest), '')) {
        return this._json(res, 403, { error: 'Destino protegido ou fora de uma nuvem ativa.' });
      }
      const buf = await criarDocumentoVazio(kind, body.title || baseOf(dest).replace(/\.[^.]+$/, ''));
      const tmpFile = path.join(this.tmpDir, `newdoc-${crypto.randomBytes(8).toString('hex')}.bin`);
      fs.writeFileSync(tmpFile, buf);
      try {
        await b.b.uploadArquivo({ caminhoLocal: tmpFile, caminhoDrive: dest, index: this.index });
      } finally {
        try { fs.rmSync(tmpFile, { force: true }); } catch {}
      }
      return this._json(res, 201, { ok: true, path: dest, kind, size: buf.length });
    }

    if (p === '/_api/subtitle' && req.method === 'GET') {
      const subPath = norm(u.searchParams.get('path') || '');
      const fps = Number(u.searchParams.get('fps') || 23.976);
      const offsetSec = Number(u.searchParams.get('offset') || 0);
      const node = this.index.get(subPath);
      if (!node || node.type !== 'file') return this._json(res, 404, { error: 'Legenda não encontrada' });
      const buf = await this._lerNoBuffer(node);
      const conv = converterParaVtt(buf, baseOf(node.path), { fps, offsetMs: offsetSec * 1000 });
      if (!conv.ok) {
        return this._json(res, 422, {
          bitmap: true,
          format: conv.format || 'vobsub',
          tracks: conv.tracks || [],
          error: conv.message || 'Legenda bitmap (.idx/.sub): use VLC/MPV diretamente pelo disco virtual montado.',
        });
      }
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(conv.vtt);
    }

    if (p === '/_api/mkdir' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const alvo = norm(body.path || '');
      if (ehProtegido(baseOf(alvo), '')) return this._json(res, 403, { error: 'Nome reservado.' });
      const b = this._backendDe(alvo);
      if (!b) return this._json(res, 403, { error: 'Entre em /Telegram ou /GoogleDrive para criar pastas.' });
      const r = await this._comOperacao(body.opId, 'A criar a pasta «' + baseOf(alvo) + '»', 0, async () => { verCancelado(); return b.b.criarPasta(alvo, this.index); });
      return this._json(res, 201, { ok: true, folder: r });
    }

    if (p === '/_api/rename' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const de = norm(body.from || ''), para = norm(body.to || '');
      const ex = this.index.get(para);
      if (ex && para !== de && ex !== this.index.get(de)) return this._json(res, 409, { error: 'Já existe um item com esse nome nesta pasta.' });
      const r = await this._comOperacao(body.opId, 'A mudar o nome para «' + baseOf(para) + '»', 0, async () => { verCancelado(); return this._moverMulti(de, para); });
      return this._json(res, 200, r);
    }

    if (p === '/_api/delete' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const alvo = norm(body.path || '');
      if (this._ehRaizDeNuvem(alvo) || ehProtegido(baseOf(alvo), '')) return this._json(res, 403, { error: 'Item protegido.' });
      const b = this._backendDe(alvo);
      if (!b) return this._json(res, 403, { error: 'Item protegido.' });
      const r = await b.b.apagar(alvo, { lixo: !!body.trash, index: this.index });
      return this._json(res, 200, { ok: true, ...r });
    }

    if (p === '/_api/star' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const alvo = norm(body.path || '');
      const b = this._backendDe(alvo);
      if (!b) return this._json(res, 403, { error: 'Item inválido.' });
      const r = await b.b.alternarFavorito(alvo, !!body.starred, this.index);
      return this._json(res, 200, r);
    }

    if (p === '/_api/restore' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      if (body.backend === 'gdrive' && this._temGoogle()) {
        return this._json(res, 200, await this.gdrive.restaurarDoLixo(body.id, this.index));
      }
      if (this._temTelegram()) {
        return this._json(res, 200, await this.ponte.restaurarDoLixo(body.id, body.tipo || 'file', this.index));
      }
      return this._json(res, 400, { error: 'Backend não disponível.' });
    }

    if (p === '/_api/trash-delete' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      if (body.backend === 'gdrive' && this._temGoogle()) {
        return this._json(res, 200, await this.gdrive.apagarDoLixo(body.id, this.index));
      }
      if (this._temTelegram()) {
        return this._json(res, 200, await this.ponte.apagarDoLixo(body.id, body.tipo || 'file', this.index));
      }
      return this._json(res, 400, { error: 'Backend não disponível.' });
    }

    if (p === '/_api/empty-trash' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      const srcs = Array.isArray(body.sources) && body.sources.length ? new Set(body.sources) : null;
      if (this._temTelegram() && (!srcs || srcs.has('telegram'))) await this.ponte.esvaziarLixo(this.index);
      if (this._temGoogle() && (!srcs || srcs.has('gdrive'))) await this.gdrive.esvaziarLixo(this.index);
      return this._json(res, 200, { ok: true });
    }

    if (p === '/_api/batch' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      if ((body.action === 'copy' || body.action === 'move') && body.verificar) {
        const destDir = norm(body.destDir || '/');
        const itens = [];
        for (const sp of (Array.isArray(body.paths) ? body.paths : [])) {
          if (parentOf(norm(sp)) === destDir) continue; // para a mesma pasta fica sempre «(cópia)»
          itens.push(...this._itensDoIndice(sp));
        }
        return this._json(res, 200, { ok: true, total: itens.length, conflitos: this._conflitos(destDir, itens) });
      }
      const action = String(body.action || '');
      const paths = Array.isArray(body.paths) ? body.paths : [];
      const errors = [];
      let done = 0, saltados = 0, cancelado = false;
      const ficheiros = action === 'copy' ? paths.reduce((n, sp) => n + this._itensDoIndice(sp).length, 0) : paths.length;
      const rotulo = ({ copy: 'A copiar', move: 'A mover', delete: body.trash ? 'A mover para a Reciclagem' : 'A apagar', star: 'A marcar', offline: 'A marcar' })[action] || 'A trabalhar';
      await this._comOperacao(body.opId, rotulo + ' ' + (paths.length === 1 ? '«' + baseOf(paths[0]) + '»' : paths.length + ' itens'), ficheiros, async () => {
      for (const itemPath of paths) {
        try {
          verCancelado();
          if (action === 'delete') {
            const b = this._backendDe(itemPath);
            if (!b || this._ehRaizDeNuvem(itemPath)) throw new Error('Protegido');
            await b.b.apagar(norm(itemPath), { lixo: !!body.trash, index: this.index });
          } else if (action === 'move') {
            const r = await this._moverComConflitos(itemPath, body.destDir || '/', body.conflito || null);
            saltados += r.saltados || 0;
          } else if (action === 'copy') {
            const r = await this._copiarMulti(itemPath, body.destDir || '/', body.conflito || null);
            saltados += r.saltados || 0;
          } else if (action === 'star') {
            const b = this._backendDe(itemPath);
            if (b) await b.b.alternarFavorito(norm(itemPath), !!body.starred, this.index);
          } else if (action === 'offline') {
            const b = this._backendDe(itemPath);
            const disco = this._discoOffline();
            if (!b || b.kind !== 'teledrive' || !disco || this._ehRaizDeNuvem(itemPath)) throw new Error('Só os discos Telegram ficam disponíveis off-line.');
            offline.marcar(disco, norm(itemPath), !!body.offline);
          }
          if (action !== 'copy') contarFeito();
          done++;
        } catch (e) {
          if (e.code === CANCELADO) { cancelado = true; break; }
          errors.push({ path: itemPath, error: e.message });
        }
      }
      });
      return this._json(res, 200, { ok: errors.length === 0, done, saltados, cancelado, errors });
    }

    // Área de transferência do sistema (ficheiros copiados no Explorador/Nemo, imagens).
    if (p === '/_api/area-transferencia' && req.method === 'GET') {
      try {
        const r = await areaTransferencia.ler();
        return this._json(res, 200, {
          ok: true,
          ficheiros: r.ficheiros.map((f) => ({ nome: path.basename(f), pasta: (() => { try { return fs.statSync(f).isDirectory(); } catch { return false; } })() })),
          imagem: !!r.imagem,
          texto: String(r.texto || '').slice(0, 20000),
        });
      } catch (e) {
        return this._json(res, 200, { ok: false, ficheiros: [], imagem: false, texto: '', error: e.message, code: e.code || '' });
      }
    }

    if (p === '/_api/colar-sistema' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const destDir = norm(body.destDir || '/');
      const pai = this.index.get(destDir);
      if (!pai || pai.type !== 'dir' || !this._backendDe(destDir === '/' ? '/x' : destDir + '/x')) {
        return this._json(res, 403, { error: 'Abre uma pasta de um disco para colar.' });
      }
      // Os caminhos vêm sempre da área de transferência lida aqui, nunca do pedido.
      const r = await areaTransferencia.ler();
      const errors = [];
      let done = 0;
      if (r.ficheiros.length && body.verificar) {
        const itens = [];
        for (const f of r.ficheiros) itens.push(...this._itensLocais(f));
        return this._json(res, 200, { ok: true, tipo: 'ficheiros', total: itens.length, conflitos: this._conflitos(destDir, itens) });
      }
      if (body.verificar) return this._json(res, 200, { ok: true, tipo: r.imagem ? 'imagem' : 'nada', total: 0, conflitos: [] });
      if (r.ficheiros.length) {
        for (const f of r.ficheiros) {
          try { done += await this._enviarLocal(f, destDir, body.conflito || null); }
          catch (e) { errors.push({ path: path.basename(f), error: e.message }); }
        }
        return this._json(res, 200, { ok: errors.length === 0, tipo: 'ficheiros', done, errors });
      }
      if (r.imagem) {
        const d = new Date();
        const z = (n) => String(n).padStart(2, '0');
        const nome = `Imagem colada ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}.png`;
        const tmp = path.join(this.tmpDir, `colar-${crypto.randomBytes(6).toString('hex')}.png`);
        try {
          if (!(await areaTransferencia.guardarImagem(tmp))) return this._json(res, 200, { ok: false, tipo: 'nada', done: 0, errors: [] });
          const to = this._nomeLivre(destDir, nome);
          await this._enviarComProgresso(this._backendDe(to), tmp, to, fs.statSync(tmp).size);
          return this._json(res, 200, { ok: true, tipo: 'imagem', done: 1, nome: baseOf(to), errors: [] });
        } finally {
          try { fs.rmSync(tmp, { force: true }); } catch {}
        }
      }
      return this._json(res, 200, { ok: false, tipo: 'nada', done: 0, errors: [] });
    }

    // Transfer history (same as the Android app): finished uploads and downloads of every disk.
    if (p === '/_api/historico' && req.method === 'GET') {
      return this._json(res, 200, { itens: historico.lista() });
    }
    if (p === '/_api/historico/limpar' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      const estados = Array.isArray(body.estados) ? body.estados.map(String) : null;
      return this._json(res, 200, { ok: true, apagados: historico.limpar(estados) });
    }
    // Available offline: summary for the /_offline view and Settings › Cache.
    if (p === '/_api/offline' && req.method === 'GET') {
      const d = this._discoOffline();
      return this._json(res, 200, { disco: d, resumo: d ? offline.resumo(d, this.index, tagParte) : null, espaco: offline.espaco() });
    }
    if (p === '/_api/offline/verificar' && req.method === 'POST') {
      const d = this._discoOffline();
      if (d) offline.verificar(d).catch(() => {});
      return this._json(res, 200, { ok: true });
    }
    if (p === '/_api/offline/apagar-tudo' && req.method === 'POST') {
      return this._json(res, 200, { ok: true, ...offline.apagarTudo() });
    }

    // Leve, para o painel perguntar a cada segundo e meio: transferências e panorama dos envios.
    if (p === '/_api/transferencias' && req.method === 'GET') {
      // «montagens»: assinatura curta dos discos montados; o painel relê o estado quando muda
      // (por exemplo, no arranque os discos montam depois de o painel abrir).
      const mt = this.metaInfo.mounts || {};
      let extrasSig = '';
      try { extrasSig = (this.ctrl && this.ctrl.discosResumo ? this.ctrl.discosResumo() : []).map((d) => d.id + '=' + (d.ponto || '')).join(','); } catch {}
      return this._json(res, 200, {
        active: this._activeList(),
        operacoes: this._listaOperacoes(),
        envios: await envios.panorama().catch(() => null),
        flood: this.storage && typeof this.storage.floodResumo === 'function' ? this.storage.floodResumo() : null,
        montagens: (mt.telegram || '') + '|' + (mt.gdrive || '') + '|' + extrasSig,
        versaoIndice: this.metaInfo.versaoIndice || 0,
        gdriveLigacao: this._estadoGoogle(),
        releitura: !!this.metaInfo.releituraEmCurso,
        leiturasDiscos: this.ctrl && this.ctrl.leiturasEmCurso ? this.ctrl.leiturasEmCurso() : [],
        perguntasConversao: conversao.listaPerguntas(),
        envioDoPc: this._envioDoPc ? this._envioDoPc.estado() : null,
        pendentesRclone: this.ctrl && this.ctrl.pendentesResumo ? (() => { try { return this.ctrl.pendentesResumo(); } catch { return []; } })() : [],
        // Another device asking for a key this PC has (Accept / Decline window).
        pedidosChave: this.ctrl && this.ctrl.pedidosChave ? this.ctrl.pedidosChave() : [],
      });
    }

    // Uploads rclone still holds from a previous session (disk not mounted): send now or discard.
    if ((p === '/_api/pendentes/enviar' || p === '/_api/pendentes/descartar') && req.method === 'POST') {
      if (!this.ctrl || typeof this.ctrl.pendentesEnviar !== 'function') return this._json(res, 400, { error: 'Controlador indisponível.' });
      const body = JSON.parse((await this._readBody(req)) || '{}');
      const sub = String(body.sub || '');
      if (!/^(telegram|gdrive)(-[\w-]+)?$/.test(sub)) return this._json(res, 400, { error: 'Disco inválido.' });
      return this._json(res, 200, p.endsWith('/enviar') ? await this.ctrl.pendentesEnviar(sub) : await this.ctrl.pendentesDescartar(sub));
    }

    if (p === '/_api/conflitos' && req.method === 'POST') {
      const body = JSON.parse((await this._readBody(req)) || '{}');
      return this._json(res, 200, { ok: true, conflitos: this._conflitos(norm(body.destDir || '/'), body.itens) });
    }

    // Vídeo que a TV não lê: a resposta do painel (converter antes de enviar, ou enviar assim).
    if (p === '/_api/conversao/responder' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      const ok = conversao.responder(String(body.id || ''), body.escolha, !!body.todos, !!body.lembrar,
        body.guardar === undefined ? undefined : !!body.guardar);
      return this._json(res, ok ? 200 : 404, { ok });
    }

    // «Converter para MP4»: vídeos que já estão na nuvem. O original vai para a Reciclagem.
    // Antes do «Converter para MP4»: formato exato e tamanho estimado do MP4 (lê só o início do ficheiro).
    if (p === '/_api/conversao/estimar' && req.method === 'GET') {
      const node = this.index.get(norm(u.searchParams.get('path') || ''));
      if (!node || node.type !== 'file') return this._json(res, 404, { error: 'Vídeo não encontrado' });
      if (!conversao.disponivel()) return this._json(res, 200, { ok: false });
      const media = this._enderecoMedia(node.path);
      const f = await sondarFormato(media.url, media.auth, `${node.path}:${node.size || 0}:${node.mtime || 0}`);
      if (!f || !f.ok || !f.video) return this._json(res, 200, { ok: false });
      const streams = [{ codec_type: 'video', codec_name: f.video.codec, profile: f.video.profile, pix_fmt: f.video.pixFmt, height: f.video.height },
        ...f.audio.map((a) => ({ codec_type: 'audio', codec_name: a.codec }))];
      const info = conversao.avaliar(streams, baseOf(node.path));
      info.duracao = f.duration;
      conversao.completarInfo(info, streams, baseOf(node.path), node.size || 0);
      return this._json(res, 200, { ok: true, compativel: info.compativel, motivo: info.motivo, formato: info.formato, tamanho: info.tamanho, estimativa: info.estimativa });
    }

    if (p === '/_api/conversao/converter' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      if (!conversao.disponivel()) return this._json(res, 400, { error: 'O ffmpeg não está instalado neste PC.' });
      const caminhos = (Array.isArray(body.paths) ? body.paths : []).map(norm);
      const guardar = body.guardar === undefined ? conversao.obterGuardar().modo === 'pasta' : !!body.guardar;
      this._converterExistentes(caminhos, { guardar, leve: !!body.leve }).catch((e) => this.log(`Converter para MP4: ${e.message}`));
      return this._json(res, 202, { ok: true, total: caminhos.length });
    }

    if (p === '/_api/upload' && req.method === 'POST') {
      let dest = norm(u.searchParams.get('path') || '');
      const conflitoUp = u.searchParams.get('conflito') || '';
      if (conflitoUp && this.index.get(dest)) {
        if (conflitoUp === 'saltar') { await this._drain(req); return this._json(res, 200, { ok: true, saltado: true }); }
        if (conflitoUp === 'manter') dest = this._nomeLivre(parentOf(dest), baseOf(dest));
      }
      const b = this._backendDe(dest);
      if (!b || ehProtegido(baseOf(dest), '')) {
        await this._drain(req);
        return this._json(res, 403, { error: 'Destino protegido ou fora de uma nuvem ativa.' });
      }
      if (b.kind === 'gdrive') { try { b.b.exigirSessao(); } catch (e) { await this._drain(req); throw e; } }
      const resUp = this._podeEnviarDireto(req, dest, b)
        ? await this._receberDireto(req, dest, b, res)
        : await this._receberEEnviar(req, dest, b, { res });
      if (res.headersSent) return;
      return this._json(res, 201, { ok: true, file: resUp });
    }

    // «Upload files» / «Upload folder»: the system's window gives the real paths; the originals go up
    // straight from the disk, with no temporary copy, even with the panel closed (src/envio-do-pc.js).
    if (p === '/_api/enviar-do-pc/escolher' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      return this._json(res, 200, await this._envioDoPcObj().escolher(String(body.modo || ''), String(body.titulo || '').slice(0, 200)));
    }
    if (p === '/_api/enviar-do-pc/iniciar' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      try {
        return this._json(res, 202, await this._envioDoPcObj().iniciar(String(body.id || ''), norm(body.destDir || '/'), body.decisoes || {}));
      } catch (e) { return this._json(res, e.status || 400, { error: e.message }); }
    }

    if (p === '/_api/sync' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse((await this._readBody(req)) || '{}'); } catch {}
      if (this.onSync) return this._json(res, 200, { ok: true, ...(await this.onSync(body)) });
      const srcs = Array.isArray(body.sources) && body.sources.length ? new Set(body.sources) : null;
      if (this._temTelegram() && (!srcs || srcs.has('telegram'))) { await this.ponte.varreduraTotal(); this.ponte.aplicar(this.index); }
      if (this._temGoogle() && (!srcs || srcs.has('gdrive'))) { await this.gdrive.varreduraTotal(); this.gdrive.aplicar(this.index); }
      return this._json(res, 200, { ok: true });
    }

    return this._json(res, 404, { error: 'Endpoint não encontrado' });
  }

  /**
   * Cancel of an upload the browser is still sending. Just closing the connection is not enough: the
   * browser takes a connection reset as a network hiccup and silently sends the whole upload again
   * (Bruno, 18/12: «Cancelar» seemed to stop and start over). Answer first, then close.
   */
  _cortarPedido(req, res) {
    try {
      if (res && !res.headersSent) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
        res.end(JSON.stringify({ error: 'Envio cancelado', cancelado: true }));
      }
    } catch {}
    setTimeout(() => { try { req.destroy(); } catch {} }, 200).unref?.();
  }

  /** A copy to the mounted disk cancelled in the panel: delete it from the disk, so rclone forgets it. */
  _tirarDoDiscoMontado(req, p) {
    const nd = this.index.get(p);
    if (nd && nd.placeholder) { try { this.index.remove(p); } catch {} }
    const url = this._pathOf(req);
    const m = /^\/_dav\/(telegram|gdrive)(\/.*)$/.exec(url);
    const ponto = m && this.metaInfo && this.metaInfo.mounts ? this.metaInfo.mounts[m[1]] : '';
    if (!m || !ponto) { this.log(`Could not find the disk of ${p}; the copy may be sent again by the disk.`); return; }
    const local = path.join(/^[A-Za-z]:$/.test(ponto) ? ponto + '\\' : ponto, ...m[2].split('/').filter(Boolean));
    setTimeout(() => fs.unlink(local, (e) => { if (e && e.code !== 'ENOENT') this.log(`Could not delete the cancelled copy ${local}: ${e.message}`); }), 800).unref?.();
  }

  _envioDoPcObj() {
    if (!this._envioDoPc) this._envioDoPc = new EnvioDoPc(this);
    return this._envioDoPc;
  }

  /**
   * Upload from the panel (drag and drop, browser picker) that can go straight to the Telegram as it
   * arrives, with no temporary copy: Telegram disk, known size, and not a video that may need the
   * MP4 conversion (that needs the whole file on disk). Everything else keeps the temporary copy.
   */
  _podeEnviarDireto(req, destPath, backend) {
    if (!backend || backend.kind !== 'teledrive') return false;
    if (!this.storage || typeof this.storage.uploadSequencial !== 'function') return false;
    if (!(Number(req.headers['content-length']) > 0)) return false;
    if (conversao.ehVideoPeloNome(destPath) && conversao.obterPreferencia() !== 'assim' && conversao.disponivel()) return false;
    return true;
  }

  /** The upload body goes straight to the channel (see _podeEnviarDireto). If the panel closes midway, nothing stays half sent. */
  async _receberDireto(req, destPath, backend, res = null) {
    const total = Number(req.headers['content-length']) || 0;
    const leitor = new LeitorFluxo(req);
    const t = this._track('enviando (Telegram td1:)', baseOf(destPath), total, () => { leitor.cancelar(); this._cortarPedido(req, res); });
    t.direto = true;
    try {
      return await backend.b.uploadArquivo({
        ler: leitor.ler,
        tamanho: total,
        caminhoDrive: destPath,
        index: this.index,
        desistir: () => !!(req.destroyed || (req.socket && req.socket.destroyed)),
        onProgress: (done, tot) => { t.done = done; t.total = tot; this.onActivity(); },
      });
    } catch (e) {
      if (leitor.erro) {
        const cancelado = leitor.erro.code === 'ECANCELED';
        this.log(cancelado ? `Upload from the panel cancelled: ${destPath}` : `Upload from the panel cut midway (the window closed or reloaded): ${destPath}`);
        throw Object.assign(new Error('Envio cancelado'), { code: cancelado ? 'ECANCELED' : 'ECONNRESET' });
      }
      throw e;
    } finally {
      this._untrack(t);
    }
  }

  /**
   * @param {object} [opts]
   * @param {boolean} [opts.largarSeClienteSair] Disk mount (rclone) PUT: if the client has already hung up when the
   *   upload's turn comes (rclone gave up or the disk was disconnected), drop it. rclone keeps the file in its
   *   cache and sends it again itself, so uploading this copy too would only send the same file twice.
   */
  async _receberEEnviar(req, destPath, backend, { largarSeClienteSair = false, res = null, aoCancelar = null } = {}) {
    const tmpFile = path.join(this.tmpDir, `recv-${crypto.randomBytes(8).toString('hex')}.bin`);
    const totalHdr = Number(req.headers['content-length']) || 0;
    let cancelado = false;
    const tRecv = this._track('recebendo', baseOf(destPath), totalHdr, () => {
      cancelado = true;
      if (aoCancelar) aoCancelar();
      if (res) this._cortarPedido(req, res); else { try { req.destroy(); } catch {} }
    });
    let bytes = 0;
    try {
      await new Promise((resolve, reject) => {
        const w = fs.createWriteStream(tmpFile, { highWaterMark: 4 * 1024 * 1024 });
        req.on('error', (e) => { w.destroy(); reject(e); });
        req.on('aborted', () => { w.destroy(); reject(new Error('Envio cancelado')); });
        w.on('error', reject);
        req.on('data', (c) => { bytes += c.length; tRecv.done = bytes; });
        w.on('finish', resolve);
        req.pipe(w);
      });
    } catch (e) {
      try { fs.rmSync(tmpFile, { force: true }); } catch {}
      this._untrack(tRecv);
      throw e;
    }
    this._untrack(tRecv);

    // Vídeo que a TV e os telemóveis não mostram (Xvid/DivX…): pergunta no painel e converte antes.
    let caminhoLocal = tmpFile;
    let convertido = null;
    let guardarMp4 = false;
    try {
      const plano = await this._prepararVideo(tmpFile, destPath, bytes);
      if (plano) { caminhoLocal = convertido = plano.ficheiro; destPath = plano.destino; bytes = plano.bytes; guardarMp4 = plano.guardar; }
    } catch (e) {
      try { fs.rmSync(tmpFile, { force: true }); } catch {}
      throw e;
    }

    const lbl = backend.kind === 'gdrive' ? 'enviando (Google Drive)' : 'enviando (Telegram td1:)';
    // ✕ in the transfer box: stops the upload to the cloud (copies made in the Explorer included, 18/12).
    const tUp = this._track(lbl, baseOf(destPath), bytes, () => { cancelado = true; if (aoCancelar) aoCancelar(); });
    try {
      const r = await backend.b.uploadArquivo({
        caminhoLocal,
        caminhoDrive: destPath,
        index: this.index,
        desistir: () => cancelado || (largarSeClienteSair && !!(req.socket && req.socket.destroyed)),
        onProgress: (done, total) => {
          if (cancelado) throw Object.assign(new Error('Envio cancelado'), { code: 'ECANCELED' });
          tUp.done = done; tUp.total = total; this.onActivity();
        },
      });
      if (convertido && guardarMp4) { this._guardarMp4(convertido, destPath); convertido = null; }
      return r;
    } finally {
      this._untrack(tUp);
      try { fs.rmSync(tmpFile, { force: true }); } catch {}
      if (convertido) try { fs.rmSync(convertido, { force: true }); } catch {}
    }
  }

  /**
   * Antes de enviar um vídeo: se a TV não o consegue mostrar, pergunta (ou segue a
   * preferência guardada) e converte para MP4. Devolve { ficheiro, destino, bytes } com o
   * MP4, ou null para enviar o original. Sem ffmpeg não faz nada.
   */
  async _prepararVideo(tmpFile, destPath, bytes) {
    if (!conversao.ehVideoPeloNome(destPath) || !conversao.disponivel()) return null;
    const info = await conversao.analisar(tmpFile, baseOf(destPath)).catch(() => null);
    if (!info || info.compativel) return null;
    const tPerg = this._track('à espera da tua escolha (vídeo ' + info.motivo + ')', baseOf(destPath), 0);
    let escolha;
    let guardar = false;
    try {
      ({ escolha, guardar } = await conversao.perguntar({ nome: baseOf(destPath), destino: parentOf(destPath), motivo: info.motivo, tamanho: bytes, formato: info.formato || '', estimativa: info.estimativa || null }));
    } finally { this._untrack(tPerg); }
    if (escolha !== 'converter') { this.log(`Vídeo enviado como está (${info.motivo}): ${destPath}`); return null; }
    const mp4 = await this._converterComProgresso(tmpFile, info, baseOf(destPath));
    if (!mp4) return null;
    let destino = destPath.replace(/\.[^./]+$/, '') + '.mp4';
    const ph = this.index.get(destPath);
    if (ph && ph.placeholder && destino.toLowerCase() !== destPath.toLowerCase()) this.index.remove(destPath);
    if (destino.toLowerCase() !== destPath.toLowerCase() && this.index.get(destino)) destino = this._nomeLivre(parentOf(destino), baseOf(destino));
    this.log(`Vídeo convertido para MP4 antes de enviar (${info.motivo}): ${destPath} → ${destino}`);
    return { ficheiro: mp4, destino, bytes: fs.statSync(mp4).size, guardar: !!guardar };
  }

  /** Fica com o MP4 convertido neste PC (pasta das Definições), em vez de o apagar. Nunca falha o envio. */
  _guardarMp4(mp4, destinoNuvem) {
    try {
      const alvo = conversao.guardarCopia(mp4, destinoNuvem);
      this.log(`Cópia do MP4 guardada neste PC: ${alvo}`);
      return alvo;
    } catch (e) {
      this.log(`Não foi possível guardar a cópia do MP4 (${destinoNuvem}): ${e.message}`);
      try { fs.rmSync(mp4, { force: true }); } catch {}
      return null;
    }
  }

  async _converterComProgresso(ficheiro, info, nome, { leve = false } = {}) {
    const ctl = new AbortController();
    const tConv = this._track(leve ? 'a criar a versão leve' : 'a converter para MP4', nome, 100, () => ctl.abort());
    try {
      return await conversao.converter(ficheiro, info, {
        leve,
        pastaTmp: this.tmpDir,
        sinal: ctl.signal,
        onProgresso: (f) => { tConv.done = Math.round(f * 100); this.onActivity(); },
      });
    } catch (e) {
      if (e.code === 'ECANCELED') throw e;
      this.log(`Conversão para MP4 falhou (${nome}): ${e.message}`);
      return null;
    } finally { this._untrack(tConv); }
  }

  /** «Converter para MP4» nos vídeos que já estão na nuvem: baixa, converte, envia o MP4 e recicla o original (com cópia opcional neste PC). */
  async _converterExistentes(caminhos, { guardar = false, leve = false } = {}) {
    for (const p of caminhos) {
      const node = this.index.get(p);
      const b = this._backendDe(p);
      if (!node || node.type !== 'file' || !b) continue;
      let tmp = null;
      let mp4 = null;
      try {
        tmp = await this._baixarNoParaTemp(node);
        const info = await conversao.analisar(tmp, baseOf(p));
        if (!info) continue;
        mp4 = await this._converterComProgresso(tmp, info, baseOf(p), { leve });
        if (!mp4) continue;
        if (leve) {
          // Versão leve: fica ao lado do original, que se mantém (para ver por streaming numa ligação lenta)
          let dl = p.replace(/\.[^./]+$/, '') + ' (leve).mp4';
          if (this.index.get(dl)) dl = this._nomeLivre(parentOf(dl), baseOf(dl));
          const tUp = this._track(b.kind === 'gdrive' ? 'enviando (Google Drive)' : 'enviando (Telegram td1:)', baseOf(dl), fs.statSync(mp4).size);
          try {
            await b.b.uploadArquivo({ caminhoLocal: mp4, caminhoDrive: dl, index: this.index, onProgress: (d, t) => { tUp.done = d; tUp.total = t; this.onActivity(); } });
          } finally { this._untrack(tUp); }
          if (guardar) { this._guardarMp4(mp4, dl); mp4 = null; }
          this.log(`Versão leve criada: ${p} → ${dl}`);
          continue;
        }
        let destino = p.replace(/\.[^./]+$/, '') + '.mp4';
        const mesmoNome = destino.toLowerCase() === p.toLowerCase();
        if (mesmoNome) destino = p.replace(/\.[^./]+$/, '') + ' (MP4).mp4';
        if (this.index.get(destino)) destino = this._nomeLivre(parentOf(destino), baseOf(destino));
        const tUp = this._track(b.kind === 'gdrive' ? 'enviando (Google Drive)' : 'enviando (Telegram td1:)', baseOf(destino), fs.statSync(mp4).size);
        try {
          await b.b.uploadArquivo({ caminhoLocal: mp4, caminhoDrive: destino, index: this.index, onProgress: (d, t) => { tUp.done = d; tUp.total = t; this.onActivity(); } });
        } finally { this._untrack(tUp); }
        await b.b.apagar(p, { lixo: true, index: this.index });
        if (mesmoNome) { try { await b.b.mover(destino, p, { index: this.index }); } catch {} }
        if (guardar) { this._guardarMp4(mp4, mesmoNome ? p : destino); mp4 = null; }
        this.log(`Convertido para MP4: ${p} (${info.motivo || 'formato'}) → ${mesmoNome ? p : destino}`);
      } catch (e) {
        this.log(`Converter para MP4 falhou (${p}): ${e.message}`);
      } finally {
        if (tmp) try { fs.rmSync(tmp, { force: true }); } catch {}
        if (mp4) try { fs.rmSync(mp4, { force: true }); } catch {}
      }
    }
  }

  // ==================== WEBDAV ====================
  _propXml(node, davMount = null) {
    const isDir = node.type === 'dir';
    const mtime = new Date(node.mtime || Date.now()).toUTCString();
    const ctime = new Date(node.ctime || node.mtime || Date.now()).toISOString();
    const isMountRoot = davMount
      ? (norm(node.path).toLowerCase() === davMount.subRaiz.toLowerCase())
      : (node.path === '/');
    const atalho = !!(davMount && davMount.kind === 'gdrive' && !isDir && node.isGoogleDoc);
    const name = isMountRoot
      ? (davMount ? (davMount.kind === 'gdrive' ? PASTA_MEU_DISCO : (this.nomeDisco || 'Teldra')) : (this.nomeDisco || 'Teldra'))
      : (atalho ? tiposGoogle.nomeNoDisco(node) : baseOf(node.path));
    let props = `<D:displayname>${esc(name)}</D:displayname><D:getlastmodified>${mtime}</D:getlastmodified><D:creationdate>${ctime}</D:creationdate>`;
    if (isDir) {
      props += '<D:resourcetype><D:collection/></D:resourcetype>';
      if (isMountRoot) {
        if (davMount && davMount.kind === 'gdrive' && this.gdrive?.auth?.quota?.limit > 0) {
          const used = Number(this.gdrive.auth.quota.usage || 0);
          const avail = Math.max(0, Number(this.gdrive.auth.quota.limit) - used);
          props += `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${avail}</D:quota-available-bytes>`;
        } else {
          const used = (davMount && davMount.kind === 'telegram' && this.ponte)
            ? (this.ponte.resumo().bytes || 0)
            : this.index.stats().bytes;
          props += `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${Math.max(0, FAKE_TOTAL - used)}</D:quota-available-bytes>`;
        }
      }
    } else if (atalho) {
      props += `<D:resourcetype/><D:getcontentlength>${tiposGoogle.conteudo(node, this.gdrive?.auth?.email).length}</D:getcontentlength><D:getcontenttype>application/json</D:getcontenttype><D:getetag>"atalho-${esc(String(node.gdId || ''))}-${new Date(node.mtime || 0).getTime()}"</D:getetag>`;
    } else {
      props += `<D:resourcetype/><D:getcontentlength>${node.size || 0}</D:getcontentlength><D:getcontenttype>${node.mime || mimePorNome(node.path)}</D:getcontenttype><D:getetag>"${(node.parts || []).map(tagParte).join('-')}-${node.size}"</D:getetag>`;
    }
    props += '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';
    const hrefPath = atalho ? norm(parentOf(node.path) + '/' + tiposGoogle.nomeNoDisco(node)) : node.path;
    return `<D:response><D:href>${esc(this._hrefExterno(hrefPath, isDir, davMount))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  }

  /**
   * Disco do Google Drive: «Folha.gsheet.url» → nó do índice «Folha.xlsx» (documento da Google).
   * O nome verdadeiro («Folha.xlsx») fica escondido no disco, para nenhum programa o tentar ler.
   */
  _resolverAtalhoGdoc(internalPath) {
    const n = norm(internalPath || '/');
    const direto = this.index.get(n);
    if (direto && direto.type === 'file' && direto.isGoogleDoc) return { oculto: true };
    if (direto) return {};
    const nome = baseOf(n);
    if (!tiposGoogle.tipoPorExt(path.extname(nome))) return {};
    for (const c of this.index.list(parentOf(n)) || []) {
      if (c.type === 'file' && c.isGoogleDoc && tiposGoogle.nomeNoDisco(c).toLowerCase() === nome.toLowerCase()) return { node: c };
    }
    return {};
  }

  /** Raiz do disco do Google Drive: uma pasta só de leitura com «O meu disco» lá dentro. */
  async _raizGoogleDrive(req, res) {
    res.setHeader('DAV', '1,2');
    if (req.method === 'OPTIONS') {
      res.writeHead(200, { Allow: 'OPTIONS, GET, HEAD, PROPFIND' });
      return res.end();
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end();
    }
    await this._drain(req);
    if (req.method === 'LOCK' || req.method === 'UNLOCK' || req.method === 'PROPPATCH') {
      // O Explorador tenta isto na raiz; aceitar sem mudar nada evita avisos.
      res.writeHead(req.method === 'UNLOCK' ? 204 : 200, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end(req.method === 'UNLOCK' ? '' : '<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"/>');
    }
    if (req.method !== 'PROPFIND') { res.writeHead(403); return res.end(); }
    const raiz = this.index.get(norm(this.gdrive.subRaiz || '/')) || {};
    const mtime = new Date(raiz.mtime || Date.now()).toUTCString();
    const q = this.gdrive?.auth?.quota || {};
    const quota = q.limit > 0
      ? `<D:quota-used-bytes>${Number(q.usage || 0)}</D:quota-used-bytes><D:quota-available-bytes>${Math.max(0, Number(q.limit) - Number(q.usage || 0))}</D:quota-available-bytes>`
      : `<D:quota-used-bytes>0</D:quota-used-bytes><D:quota-available-bytes>${FAKE_TOTAL}</D:quota-available-bytes>`;
    const pasta = (href, nome, extra = '') => `<D:response><D:href>${esc(href)}</D:href><D:propstat><D:prop><D:displayname>${esc(nome)}</D:displayname><D:getlastmodified>${mtime}</D:getlastmodified><D:resourcetype><D:collection/></D:resourcetype>${extra}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
    let xml = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">';
    xml += pasta(hrefOf('/_dav/gdrive', true), 'Google Drive', quota);
    if (req.headers.depth !== '0') xml += pasta(hrefOf('/_dav/gdrive/' + PASTA_MEU_DISCO, true), PASTA_MEU_DISCO);
    xml += '</D:multistatus>';
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    return res.end(xml);
  }

  async _propfind(req, res, p, davMount = null) {
    await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    const depth = req.headers.depth === '0' ? 0 : 1;
    let xml = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">';
    xml += this._propXml(node, davMount);
    if (depth > 0 && node.type === 'dir') {
      const filhos = this.index.list(p).filter((c) => !ehProtegido(baseOf(c.path), ''));
      for (const c of filhos) xml += this._propXml(c, davMount);
      if (this.ganchos.aoListar) { try { this.ganchos.aoListar(filhos.filter((c) => c.type === 'file' && c.origem === 'teledrive')); } catch {} }
    }
    xml += '</D:multistatus>';
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(xml);
  }

  async _proppatch(req, res, p, davMount = null) {
    const body = await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    const names = [...body.matchAll(/<(?:[\w-]+:)?(Win32\w+|getlastmodified|[\w-]+)\s*(?:xmlns[^>]*)?>/g)].map((m) => m[1]).filter((n) => !['propertyupdate', 'set', 'prop', 'remove'].includes(n));
    const props = [...new Set(names)].map((n) => `<Z:${n} xmlns:Z="urn:schemas-microsoft-com:"/>`).join('');
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${esc(this._hrefExterno(node.path, node.type === 'dir', davMount))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
  }

  async _get(req, res, p, u) {
    const node = this.index.get(p);
    if (!node) {
      if (String(req.headers.accept || '').includes('text/html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? '' : renderUi());
      }
      res.writeHead(404); return res.end();
    }
    if (node.type === 'dir') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? '' : renderUi());
    }
    if (ehProtegido(baseOf(node.path), '')) { res.writeHead(403); return res.end(); }

    const size = node.size || 0;
    const isGdoc = !!node.isGoogleDoc;
    let start = 0, end = size - 1, status = 200;
    const range = req.headers.range;
    if (range && size > 0 && !isGdoc) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        if (m[1] === '') start = Math.max(size - Number(m[2]), 0);
        else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
        if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        status = 206;
      }
    }
    const headers = {
      // Um documento da Google sai convertido por nós: o tipo é o da conversão, e não o que o nome sugere
      ...cabecalhosDoFicheiro(isGdoc ? '' : node.path, node.mime),
      'Accept-Ranges': isGdoc ? 'none' : 'bytes',
      'Last-Modified': new Date(node.mtime || Date.now()).toUTCString(),
      ETag: `"${(node.parts || []).map(tagParte).join('-')}-${size}"`,
    };
    if (!isGdoc) headers['Content-Length'] = size === 0 ? 0 : end - start + 1;
    if (u.searchParams.get('download') === '1') {
      const fn = baseOf(node.path);
      const safeAscii = fn.replace(/["\\\r\n]/g, '_');
      headers['Content-Disposition'] = `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fn)}`;
    }
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    // Conta recusada pela Google: erro claro já, em vez de um ficheiro cortado (e do explorador à espera).
    if (req.method === 'GET' && this.gdrive && (node.parts || []).some((x) => x && x.backend === 'gdrive')) this.gdrive.exigirSessao();
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || (!isGdoc && size === 0) || node.placeholder) return res.end();

    // «Available offline»: the copy on the PC is served while it still matches the file on the disk
    // (works without internet, for the panel and the mounted disk).
    const copiaOffline = !isGdoc && node.origem !== 'gdrive' && this._discoOffline() ? offline.copiaValida(this._discoOffline(), node, tagParte) : null;
    if (copiaOffline) {
      const rs = fs.createReadStream(copiaOffline, { start, end, highWaterMark: 1024 * 1024 });
      res.on('close', () => rs.destroy());
      rs.on('error', (e) => { this.log('Falha ao ler a cópia off-line', node.path, e.message); res.destroy(e); });
      rs.pipe(res);
      return;
    }

    let aborted = false;
    // Leituras do próprio servidor (miniaturas) não enchem a lista de transferências do painel
    const interno = req.headers['x-teldra-interno'] === '1';
    const calma = req.headers['x-teldra-calma'] === '1'; // legendas internas: o vídeo passa à frente
    const rotuloTv = req.headers['x-teldra-rotulo'] === 'tv'; // leituras da transmissão para a TV (src/transmitir.js)
    const t = interno ? { done: 0, interno: true } : this._track(rotuloTv ? 'a transmitir' : 'a descarregar', baseOf(node.path), isGdoc ? 0 : (end - start + 1), () => {
      aborted = true;
      try { res.destroy(); } catch {}
    });
    // «Download» in the panel (whole file) goes to the transfer history; reads of the mounted disk do not.
    if (!interno && u.searchParams.get('download') === '1' && start === 0) t.historico = 'descarga';
    res.on('close', () => { aborted = true; });
    try {
      let partStart = 0;
      for (const part of node.parts || []) {
        if (part.isGoogleDoc) {
          for await (const buf of this._readPartRange(part, 0, 0)) {
            if (aborted) break;
            t.done += buf.length;
            if (!res.write(buf)) await new Promise((r) => { const d = () => { res.off('drain', d); res.off('close', d); r(); }; res.once('drain', d); res.once('close', d); });
          }
          break;
        }
        const partEnd = partStart + part.size - 1;
        if (partEnd >= start && partStart <= end) {
          const s = Math.max(start, partStart) - partStart;
          const e = Math.min(end, partEnd) - partStart;
          for await (const buf of this._readPartRange(part, s, e, () => !aborted, calma)) {
            if (aborted) break;
            t.done += buf.length;
            if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); }
            if (!res.write(buf)) await new Promise((r) => {
              const done = () => { res.off('drain', done); res.off('close', done); r(); };
              res.once('drain', done);
              res.once('close', done);
            });
          }
        }
        if (aborted) break;
        partStart += part.size;
      }
      res.end();
    } catch (e) {
      if (!interno && !aborted) this.log('Falha ao ler', node.path, e.message); // quem pediu já se foi embora: não é uma falha
      res.destroy(e);
    } finally { if (!interno) this._untrack(t); }
  }

  async _put(req, res, p) {
    const b = this._backendDe(p);
    if (!b || ehProtegido(baseOf(p), '')) {
      await this._drain(req);
      res.writeHead(403);
      return res.end('Destino protegido.');
    }
    if (ehLixoSO(p)) { await this._drain(req); res.writeHead(204); return res.end(); }
    const existing = this.index.get(p);
    if (existing && existing.type === 'dir') { await this._drain(req); res.writeHead(405); return res.end(); }

    const cl = req.headers['content-length'];
    if (cl === '0' && !req.headers['transfer-encoding']) {
      await this._drain(req);
      if (!existing) {
        const parent = this.index.get(parentOf(p));
        if (parent && parent.type === 'dir') {
          this.index.putFile(p, { size: 0, parts: [] });
          const nd = this.index.get(p);
          if (nd) { nd.placeholder = true; nd.origem = b.kind; }
        }
      }
      res.writeHead(existing ? 204 : 201);
      return res.end();
    }

    // Conta recusada pela Google: responde já, sem guardar uma cópia que não vai subir. O rclone fica com o
    // ficheiro na cache dele e volta a tentar sozinho.
    if (b.kind === 'gdrive') { try { b.b.exigirSessao(); } catch (e) { await this._drain(req); throw e; } }
    let cancelado = false;
    try {
      await this._receberEEnviar(req, p, b, { largarSeClienteSair: true, aoCancelar: () => { cancelado = true; } });
    } catch (e) {
      if (cancelado) {
        // ✕ in the transfer box on a copy made in the Explorer: the file also leaves the disk, or rclone
        // (which keeps it in its cache) would just send it again.
        this.log(`Copy to the disk cancelled in the panel: ${p}`);
        if (!res.headersSent) { res.writeHead(409, { Connection: 'close' }); res.end(); }
        this._tirarDoDiscoMontado(req, p);
        return;
      }
      if (e && e.code === 'ECANCELED' && req.socket && req.socket.destroyed) {
        this.log(`Upload dropped (the disk gave up on it or was disconnected; it will send it again if needed): ${p}`);
        return;
      }
      throw e;
    }
    res.writeHead(existing && !existing.placeholder ? 204 : 201);
    res.end();
  }

  async _delete(req, res, p) {
    const b = this._backendDe(p);
    if (!b || this._ehRaizDeNuvem(p) || ehProtegido(baseOf(p), '')) { res.writeHead(403); return res.end(); }
    const node = this.index.get(p);
    if (ehLixoSO(p) || (node && node.placeholder)) { if (node) this.index.remove(p); res.writeHead(204); return res.end(); }
    // Apagar pelo disco montado (Explorador, Ficheiros, programas) vai para a Reciclagem
    // (do Google ou do Teldra), para que um engano se possa desfazer. Só os temporários vão de vez.
    const lixo = !(node && node.type !== 'dir' && ehTemporarioDePrograma(p));
    await b.b.apagar(p, { lixo, index: this.index });
    res.writeHead(204);
    res.end();
  }

  async _mkcol(req, res, p) {
    await this._readBody(req);
    const b = this._backendDe(p);
    if (!b || this._ehRaizDeNuvem(p) || ehProtegido(baseOf(p), '')) { res.writeHead(403); return res.end(); }
    if (this.index.get(p)) { res.writeHead(405); return res.end(); }
    await b.b.criarPasta(p, this.index);
    res.writeHead(201);
    res.end();
  }

  async _moveCopy(req, res, p, davMount = null) {
    if (req.method !== 'MOVE') { res.writeHead(403); return res.end(); }
    const destHeader = req.headers.destination;
    if (!destHeader) { res.writeHead(400); return res.end('Sem Destination'); }
    let dest;
    try { dest = norm(decodeURIComponent(new URL(destHeader, 'http://127.0.0.1').pathname)); } catch { res.writeHead(400); return res.end(); }
    if (davMount) {
      const resolvedDest = this._resolverDavMount(dest);
      if (resolvedDest && (resolvedDest.errorStatus || resolvedDest.raizVirtual)) { res.writeHead(403); return res.end(); }
      if (resolvedDest && resolvedDest.internalPath) dest = resolvedDest.internalPath;
      // Renomear um documento da Google no disco: «Novo.gsheet» → «Novo.xlsx» no índice.
      if (davMount.atalho) {
        const orig = davMount.atalho;
        let nomeDest = baseOf(dest);
        const gext = tiposGoogle.tipoGoogle(orig.gMime).ext;
        if (nomeDest.toLowerCase().endsWith(gext)) nomeDest = nomeDest.slice(0, -gext.length);
        const extOrig = path.extname(baseOf(orig.path));
        if (tiposGoogle.EXT_EXPORT.includes(extOrig.toLowerCase()) && !nomeDest.toLowerCase().endsWith(extOrig.toLowerCase())) nomeDest += extOrig;
        dest = norm(parentOf(dest) + '/' + nomeDest);
      }
    }
    const existed = !!this.index.get(dest);
    await this._moverMulti(p, dest);
    res.writeHead(existed ? 204 : 201);
    res.end();
  }

  async _lock(req, res, p) {
    await this._readBody(req);
    const b = this._backendDe(p);
    if (!b || ehProtegido(baseOf(p), '')) { res.writeHead(403); return res.end(); }
    const token = 'opaquelocktoken:' + crypto.randomUUID();
    if (!this.index.get(p) && !ehLixoSO(p)) {
      const parent = this.index.get(parentOf(p));
      if (parent && parent.type === 'dir') {
        this.index.putFile(p, { size: 0, parts: [] });
        const nd = this.index.get(p);
        if (nd) { nd.placeholder = true; nd.origem = b.kind; }
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Lock-Token': `<${token}>` });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`);
  }
}

module.exports = { DriveServer, ehLixoSO, categoriaItem, PASTA_MEU_DISCO };
