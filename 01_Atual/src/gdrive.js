'use strict';
/**
 * Backend nativo Google Drive API v3 em Node.js puro (zero dependências externas).
 *
 * Resolve definitivamente as limitações do `rclone bisync` no Linux/Windows:
 *  - Sincronização incremental em tempo real via `changes.list` (`startPageToken`),
 *    detetando novas pastas, renomeações, movimentações e eliminações em segundos, sem conflitos nem duplicados.
 *  - Streaming nativo via HTTP `Range` (`?alt=media`) para reprodução instantânea de vídeos/áudio.
 *  - Upload resumível em blocos de 8 MiB (suporta ficheiros multi-GB com progresso real e sem duplicar).
 *  - Gestão completa: Subpastas, Mover/Renomear in-place, Favoritos (`starred`), Lixo nativo (`trashed`),
 *    e suporte a Google Docs/Sheets/Slides (abrir no browser via webViewLink + exportar para Office/PDF).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm, parentOf, baseOf } = require('./index-store');
const { mimePorNome, sanitizarNome } = require('./teledrive');
const velocimetro = require('./velocimetro');

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const API_BASE = 'https://www.googleapis.com/drive/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const OAUTH_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const FILE_FIELDS = 'id,name,mimeType,size,parents,modifiedTime,createdTime,starred,trashed,ownedByMe,webViewLink,shortcutDetails(targetId,targetMimeType)';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
/** Sobe quando a cache precisa de uma varredura total nova (2: atalhos do Drive e ficheiros de outros autores). */
const VERSAO_CACHE = 2;
const UPLOAD_CHUNK = 8 * 1024 * 1024; // 8 MiB (múltiplo obrigatório de 256 KiB no Google Drive Resumable Upload)

/** Chave fixa pública do rclone (MIT) usada para ofuscar tokens nos ficheiros de config dele. */
const RCLONE_CRYPT_KEY = Buffer.from([
  0x9c, 0x93, 0x5b, 0x48, 0x73, 0x0a, 0x55, 0x4d, 0x6b, 0xfd, 0x7c, 0x63, 0xc8, 0x86, 0xa9, 0x2b,
  0xd3, 0x90, 0x19, 0x8e, 0xb8, 0x12, 0x8a, 0xfb, 0xf4, 0xde, 0x16, 0x2b, 0x8b, 0x95, 0xf6, 0x38,
]);

/** Ofusca um valor exatamente como o rclone (AES-256-CTR + IV aleatório + base64 URL sem padding). */
function obscureToken(str) {
  const data = Buffer.from(String(str || ''), 'utf8');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-ctr', RCLONE_CRYPT_KEY, iv);
  const enc = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, enc]).toString('base64url');
}

/** Revela um valor ofuscado pelo rclone (operação simétrica do CTR). */
function revealToken(x) {
  const raw = Buffer.from(String(x || ''), 'base64url');
  if (raw.length < 16) throw new Error('Valor não ofuscado ou inválido.');
  const decipher = crypto.createDecipheriv('aes-256-ctr', RCLONE_CRYPT_KEY, raw.subarray(0, 16));
  const dec = Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]);
  return dec.toString('utf8');
}

const GDOC_EXPORT = {
  'application/vnd.google-apps.document': { ext: '.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  'application/vnd.google-apps.spreadsheet': { ext: '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  'application/vnd.google-apps.presentation': { ext: '.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  'application/vnd.google-apps.drawing': { ext: '.png', mime: 'image/png' },
};

// Um só Collator: localeCompare(…, 'pt') cria um por comparação (30 000 itens → segundos num PC fraco).
const ORDEM_NOMES = new Intl.Collator('pt');
const ORDEM_IDS = new Intl.Collator();

function ehGoogleDoc(mime) {
  return String(mime || '').startsWith('application/vnd.google-apps.') && mime !== FOLDER_MIME;
}

function mascaraId(s) {
  s = String(s || '');
  if (s.length <= 8) return s ? '****' : '';
  return s.slice(0, 6) + '…' + s.slice(-6);
}

/**
 * Respostas da Google ao renovar a sessão que não se resolvem a tentar outra vez: 'chave' = o Client ID ou o
 * Client Secret guardado já não serve (trocado, apagado); 'sessao' = a autorização da conta terminou ou foi revogada.
 */
const RECUSAS_GOOGLE = {
  invalid_client: 'chave', unauthorized_client: 'chave', deleted_client: 'chave', disabled_client: 'chave',
  invalid_grant: 'sessao', admin_policy_enforced: 'sessao', access_denied: 'sessao',
};
const TEXTO_RECUSA = {
  chave: 'Google Drive sem ligação: a Google recusou a chave (Client ID ou Client Secret) guardada no Teldra. Ligue a conta outra vez.',
  sessao: 'Google Drive sem ligação: a sessão da conta terminou ou foi revogada. Ligue a conta outra vez.',
};
/** Com a sessão recusada, só se volta a perguntar à Google de minuto a minuto; entretanto os pedidos falham logo. */
const ESPERA_RECUSA_MS = 60 * 1000;

class PonteGoogleDrive {
  constructor({ dadosDir, log, fetchImpl }) {
    this.dadosDir = dadosDir;
    this.log = log || (() => {});
    this.fetch = fetchImpl || globalThis.fetch.bind(globalThis);
    this.arqAuth = path.join(dadosDir, 'gdrive.json');
    this.arqCache = path.join(dadosDir, 'gdrive-cache.json');
    this.auth = {
      clientId: '',
      clientSecret: '',
      accessToken: '',
      refreshToken: '',
      expiryDate: 0,
      email: '',
      userName: '',
      quota: null,
    };
    this.cache = {
      rootId: 'root',
      startPageToken: '',
      syncedAt: 0,
      versao: VERSAO_CACHE,
      items: {}, // id -> { id, name, mimeType, size, parents, mtime, ctime, starred, trashed, webViewLink }
    };
    this.subRaiz = '/';
    this._oauthState = null;
    this._refreshLock = null;
    this.lastError = '';
    /** Função injetável para renovar tokens emitidos pelo cliente rclone (sem client_secret local). */
    this.tokenRefresher = null;
    this._pathToId = new Map(); // normalized internal path (lowercase) -> gdId
    this._atalhoPorCaminho = new Map(); // caminho de um atalho de pasta (lowercase) -> id do atalho
    this._idToPath = new Map(); // gdId -> normalized internal path
    this._carregar();
  }

  _carregar() {
    try {
      const a = JSON.parse(fs.readFileSync(this.arqAuth, 'utf8'));
      if (a && typeof a === 'object') Object.assign(this.auth, a);
    } catch {}
    try {
      const c = JSON.parse(fs.readFileSync(this.arqCache, 'utf8'));
      if (c && typeof c === 'object' && c.items && typeof c.items === 'object') {
        Object.assign(this.cache, c);
        // Cache de uma versão antiga: mostra-a já, mas a próxima sincronização é total (campos novos).
        if (c.versao !== VERSAO_CACHE) { this.cache.startPageToken = ''; this.cache.versao = VERSAO_CACHE; }
      }
    } catch {}
  }

  _guardarAuth() {
    fs.mkdirSync(this.dadosDir, { recursive: true });
    const tmp = this.arqAuth + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.auth, null, 2));
    fs.renameSync(tmp, this.arqAuth);
    try { fs.chmodSync(this.arqAuth, 0o600); } catch {}
  }

  _guardarCache() {
    try {
      fs.mkdirSync(this.dadosDir, { recursive: true });
      const tmp = this.arqCache + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.cache));
      fs.renameSync(tmp, this.arqCache);
    } catch (e) { this.log('Aviso ao guardar cache Google Drive:', e.message); }
  }

  temCredenciais() { return !!(this.auth.clientId && this.auth.clientSecret); }
  /** Há uma conta guardada (não quer dizer que a Google ainda a aceite: ver estado()). */
  temConta() { return !!(this.auth.refreshToken || (this.auth.accessToken && this.auth.expiryDate > Date.now())); }
  /** Conta em uso no painel e no disco: guardada e não desativada temporariamente. */
  estaConectado() { return this.temConta() && !this.auth.pausado; }

  /**
   * Situação real da ligação, para o painel:
   * estado: 'desligado' (sem conta) | 'pausado' (desativada pelo utilizador) | 'recusado' (a Google não aceita) | 'ligado'.
   */
  estado() {
    const r = this.auth.recusa || null;
    const estado = !this.temConta() ? 'desligado' : this.auth.pausado ? 'pausado' : r ? 'recusado' : 'ligado';
    return {
      estado,
      motivo: r ? r.motivo : '',
      detalhe: r ? r.detalhe : '',
      desde: r ? r.desde : 0,
      email: this.auth.email || '',
      clientSource: this.auth.clientSource || '',
    };
  }

  _erroRecusa() {
    const r = this.auth.recusa;
    return Object.assign(new Error(TEXTO_RECUSA[r.motivo] || TEXTO_RECUSA.sessao), { code: 'EGDLOGIN' });
  }

  /** Falha já, com uma mensagem clara, se a Google recusou a sessão (para não receber um ficheiro que não vai subir). */
  exigirSessao() { if (this.auth.recusa) throw this._erroRecusa(); }

  _marcarRecusa(motivo, detalhe) {
    this._recusaVistaEm = Date.now();
    const antes = this.auth.recusa;
    this.auth.accessToken = '';
    this.auth.expiryDate = 0;
    this.auth.recusa = { motivo, detalhe: String(detalhe || '').slice(0, 300), desde: antes ? antes.desde : Date.now() };
    this.lastError = TEXTO_RECUSA[motivo];
    this._guardarAuth();
    if (!antes) this.log(`Sem ligação à conta: a Google recusou ${motivo === 'chave' ? 'a chave' : 'a sessão'} (${detalhe}).`);
    return this._erroRecusa();
  }

  _limparRecusa() {
    if (!this.auth.recusa) return;
    this.auth.recusa = null;
    this.lastError = '';
    this._guardarAuth();
    this.log('A Google voltou a aceitar a conta.');
    if (typeof this.aoRecuperar === 'function') { try { this.aoRecuperar(); } catch {} }
  }

  /** Pergunta já à Google se a conta guardada serve. 'ligado' | 'recusado' | 'desconhecido' (sem rede…) | 'desligado'. */
  async verificarSessao() {
    if (!this.temConta()) return 'desligado';
    this._recusaVistaEm = 0;
    if (this.auth.refreshToken) this.auth.expiryDate = 0;
    try {
      await this._apiJson(`${API_BASE}/about?fields=user(emailAddress)`, { maxRetries: 0 });
      return 'ligado';
    } catch (e) {
      if (this.auth.recusa) return 'recusado';
      this.lastError = e.message || String(e);
      return 'desconhecido';
    }
  }

  definirPausa(pausado) {
    this.auth.pausado = !!pausado;
    this._guardarAuth();
  }

  infoSegura() {
    return {
      configured: this.temCredenciais(),
      connected: this.temConta(),
      ligacao: this.estado(),
      loginEm: this.auth.loginEm || 0,
      clientIdMasked: mascaraId(this.auth.clientId),
      email: this.auth.email || '',
      userName: this.auth.userName || '',
      quota: this.auth.quota || null,
      subRaiz: this.subRaiz,
      clientSource: this.auth.clientSource || '',
      lastError: this.lastError || '',
    };
  }

  // ==================== OAUTH 2.0 ====================
  guardarCredenciais({ clientId, clientSecret }) {
    const cid = String(clientId || '').trim();
    const csec = String(clientSecret || '').trim();
    if (!cid || !csec) throw Object.assign(new Error('Preencha o Client ID e o Client Secret da Google Cloud Console.'), { code: 'EINVAL' });
    this.auth.clientId = cid;
    this.auth.clientSecret = csec;
    this._guardarAuth();
    return this.infoSegura();
  }

  urlAutorizacao(redirectUri) {
    if (!this.temCredenciais()) throw Object.assign(new Error('Configure primeiro o Client ID e o Client Secret do Google Drive.'), { code: 'EINVAL' });
    this._oauthState = crypto.randomBytes(16).toString('hex');
    const qs = new URLSearchParams({
      client_id: this.auth.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email',
      access_type: 'offline',
      prompt: 'consent',
      state: this._oauthState,
    });
    return `${OAUTH_AUTH}?${qs.toString()}`;
  }

  async trocarCodigoPorTokens(code, state, redirectUri) {
    if (!this._oauthState || state !== this._oauthState) {
      throw Object.assign(new Error('Estado OAuth inválido ou expirado. Tente iniciar sessão novamente.'), { code: 'EINVAL' });
    }
    this._oauthState = null;
    const body = new URLSearchParams({
      code: String(code || ''),
      client_id: this.auth.clientId,
      client_secret: this.auth.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    const resp = await this.fetch(OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
      throw new Error('Falha OAuth Google: ' + (data.error_description || data.error || resp.status));
    }
    this.auth.accessToken = data.access_token;
    if (data.refresh_token) this.auth.refreshToken = data.refresh_token;
    this.auth.expiryDate = Date.now() + Math.max(60, Number(data.expires_in || 3600) - 60) * 1000;
    this.auth.clientSource = 'custom';
    await this._loginFeito();
    return this.infoSegura();
  }

  /** Conta autorizada agora mesmo: esquece a recusa e a pausa anteriores e, se a conta for outra, os ficheiros da antiga. */
  async _loginFeito() {
    const emailAntes = this.auth.email;
    this.auth.recusa = null;
    this.auth.pausado = false;
    this.lastError = '';
    await this._carregarSobre();
    if (emailAntes && this.auth.email && emailAntes !== this.auth.email) this._esquecerFicheiros();
    this.auth.loginEm = Date.now();
    this._guardarAuth();
  }

  async _getAccessToken() {
    if (this.auth.accessToken && this.auth.expiryDate > Date.now() + 90 * 1000) {
      return this.auth.accessToken;
    }
    if (this.auth.recusa && Date.now() - (this._recusaVistaEm || 0) < ESPERA_RECUSA_MS) throw this._erroRecusa();
    // Tokens emitidos pelo cliente rclone: renovação delegada ao binário rclone (sem secret local).
    if (this.auth.clientSource === 'rclone') {
      if (typeof this.tokenRefresher !== 'function') {
        throw Object.assign(new Error('Renovação do token Google via rclone não configurada.'), { code: 'EPERM' });
      }
      if (this._refreshLock) return this._refreshLock;
      this._refreshLock = (async () => {
        try {
          return await this.tokenRefresher();
        } finally {
          this._refreshLock = null;
        }
      })();
      return this._refreshLock;
    }
    if (!this.auth.refreshToken) {
      throw Object.assign(new Error('Sessão Google Drive expirada. Volte a ligar a conta em Definições.'), { code: 'EPERM' });
    }
    if (this._refreshLock) return this._refreshLock;
    this._refreshLock = (async () => {
      try {
        const body = new URLSearchParams({
          client_id: this.auth.clientId,
          client_secret: this.auth.clientSecret,
          refresh_token: this.auth.refreshToken,
          grant_type: 'refresh_token',
        });
        const resp = await this.fetch(OAUTH_TOKEN, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        const data = await resp.json();
        if (!resp.ok || !data.access_token) {
          const motivo = RECUSAS_GOOGLE[String(data.error || '')];
          if (motivo) throw this._marcarRecusa(motivo, data.error_description || data.error);
          throw new Error(`Falha ao renovar token Google: ${data.error_description || data.error || resp.status}`);
        }
        this.auth.accessToken = data.access_token;
        this.auth.expiryDate = Date.now() + Math.max(60, Number(data.expires_in || 3600) - 60) * 1000;
        this._guardarAuth();
        return this.auth.accessToken;
      } finally {
        this._refreshLock = null;
      }
    })();
    return this._refreshLock;
  }

  _sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  _ehErroQuotaOuTransitorio(status, json, text) {
    if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) return true;
    if (status === 403) {
      const reasons = (json?.error?.errors || []).map((e) => String(e?.reason || '').toLowerCase());
      if (reasons.some((r) => ['ratelimitexceeded', 'userratelimitexceeded', 'quotaexceeded', 'backenderror', 'internalerror'].includes(r))) {
        return true;
      }
      const msg = String(json?.error?.message || text || '').toLowerCase();
      if (/quota exceeded|rate limit|too many requests|requests per minute|backend error/.test(msg)) {
        return true;
      }
    }
    return false;
  }

  _erroApi(status, json, text) {
    const rawMsg = json?.error?.message || text || `HTTP ${status}`;
    const ehQuotaPartilhada = (status === 429 || status === 403) &&
      (/202264815644/.test(rawMsg) || (this.auth.clientSource === 'rclone' && /quota exceeded|rate limit|requests per minute/i.test(rawMsg)));
    if (ehQuotaPartilhada) {
      return Object.assign(
        new Error('Google Drive: o cliente público partilhado (rclone) atingiu o limite temporário de pedidos por minuto da Google. Aguarde ~1 minuto e tente novamente, ou configure credenciais OAuth próprias (gratuitas) em "Avançado" abaixo para ter quota exclusiva.'),
        { code: 'EQUOTA', status, rawMessage: rawMsg }
      );
    }
    const code = status === 404 ? 'ENOENT' : (status === 403 ? 'EPERM' : (status === 429 ? 'EQUOTA' : undefined));
    return Object.assign(new Error('Google Drive: ' + rawMsg), { status, ...(code ? { code } : {}) });
  }

  async _fetchComRetry(url, opts = {}, { maxRetries = 5, auth = true } = {}) {
    let retriedAuth = false;
    // Só a API diz se a conta serve (as imagens das miniaturas vêm de outro endereço, com regras próprias).
    const daApi = auth && String(url).startsWith('https://www.googleapis.com/');
    for (let attempt = 0; ; attempt++) {
      const headers = Object.assign({}, opts.headers || {});
      if (auth) {
        const tok = await this._getAccessToken();
        headers.Authorization = `Bearer ${tok}`;
      }
      const resp = await this.fetch(url, { ...opts, headers });
      if (resp.status === 401 && auth && !retriedAuth && (this.auth.refreshToken || this.auth.clientSource === 'rclone')) {
        retriedAuth = true;
        this.auth.expiryDate = 0;
        try { await resp.text(); } catch {}
        continue;
      }
      if (resp.ok || resp.status === 204 || resp.status === 206 || resp.status === 308) {
        if (daApi) this._limparRecusa();
        return { resp, text: null, json: null };
      }
      const text = await resp.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      if (resp.status === 401 && daApi) throw this._marcarRecusa('sessao', json?.error?.message || 'HTTP 401');
      if (attempt < maxRetries && this._ehErroQuotaOuTransitorio(resp.status, json, text)) {
        const ra = Number(resp.headers?.get?.('retry-after') || 0);
        const baseDelay = ra > 0 && ra <= 60 ? ra * 1000 : Math.min(30000, 1500 * Math.pow(2, attempt));
        const delayMs = baseDelay + Math.floor(Math.random() * 1000);
        this.log(`Limite temporário Google Drive (HTTP ${resp.status}) — nova tentativa ${attempt + 1}/${maxRetries} em ${(delayMs / 1000).toFixed(1)}s...`);
        await this._sleep(delayMs);
        continue;
      }
      return { resp, text, json };
    }
  }

  async _apiJson(url, opts = {}) {
    const maxRetries = opts.maxRetries !== undefined
      ? opts.maxRetries
      : (this.auth.clientSource === 'rclone' ? 2 : 5);
    const { resp, text, json } = await this._fetchComRetry(url, opts, { maxRetries, auth: true });
    if (resp.status === 204) return null;
    if (!resp.ok) {
      throw this._erroApi(resp.status, json, text);
    }
    const okText = text !== null ? text : await resp.text();
    let okJson = json;
    if (okJson === null) {
      try { okJson = JSON.parse(okText); } catch {}
    }
    return okJson;
  }

  async _carregarSobre() {
    try {
      const about = await this._apiJson(`${API_BASE}/about?fields=user(displayName,emailAddress),storageQuota`);
      if (about?.user) {
        this.auth.email = about.user.emailAddress || '';
        this.auth.userName = about.user.displayName || '';
      }
      if (about?.storageQuota) {
        this.auth.quota = {
          limit: Number(about.storageQuota.limit || 0),
          usage: Number(about.storageQuota.usage || 0),
        };
      }
    } catch {}
  }

  desligar() {
    this.auth.accessToken = '';
    this.auth.refreshToken = '';
    this.auth.expiryDate = 0;
    this.auth.email = '';
    this.auth.userName = '';
    this.auth.quota = null;
    this.auth.clientSource = '';
    this.auth.recusa = null;
    this.auth.pausado = false;
    this.lastError = '';
    this._guardarAuth();
    this._esquecerFicheiros();
  }

  _esquecerFicheiros() {
    this.cache = { rootId: 'root', startPageToken: '', syncedAt: 0, items: {} };
    this._pathToId.clear();
    this._atalhoPorCaminho.clear();
    this._idToPath.clear();
    try { fs.rmSync(this.arqCache, { force: true }); } catch {}
  }

  /**
   * Liga a conta usando um token JSON emitido pelo fluxo `rclone authorize drive`
   * (browser-only para o utilizador). O refresh posterior é delegado ao rclone via tokenRefresher.
   */
  connectFromRcloneToken(tok) {
    this.auth.clientId = '';
    this.auth.clientSecret = '';
    this.auth.accessToken = tok.access_token || '';
    this.auth.refreshToken = tok.refresh_token || this.auth.refreshToken || '';
    this.auth.expiryDate = tok.expiry ? Date.parse(tok.expiry) : Date.now() + 55 * 60 * 1000;
    this.auth.clientSource = 'rclone';
    this.auth.recusa = null;
    this.auth.pausado = false;
    this.auth.loginEm = Date.now();
    this.lastError = '';
    this._guardarAuth();
    return this.infoSegura();
  }

  // ==================== SINCRONIZAÇÃO (FULL + DELTA `changes.list`) ====================
  _normalizarItemRemoto(f) {
    return {
      id: String(f.id),
      name: String(f.name || f.id),
      mimeType: String(f.mimeType || 'application/octet-stream'),
      size: Number(f.size || 0),
      parents: Array.isArray(f.parents) ? f.parents.map(String) : [],
      mtime: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now(),
      ctime: f.createdTime ? Date.parse(f.createdTime) : Date.now(),
      starred: !!f.starred,
      trashed: !!f.trashed,
      ...(f.ownedByMe === false ? { deOutro: true } : {}),
      webViewLink: f.webViewLink || '',
      ...(f.shortcutDetails?.targetId ? { alvoId: String(f.shortcutDetails.targetId), alvoMime: String(f.shortcutDetails.targetMimeType || '') } : {}),
    };
  }

  async varreduraTotal() {
    if (!this.estaConectado()) return { ok: false, motivo: 'não conectado' };
    // 1. Captura o startPageToken ANTES de varrer para não perder nenhuma alteração concorrente
    const tokRes = await this._apiJson(`${API_BASE}/changes/startPageToken`);
    const startToken = tokRes?.startPageToken || '';

    // 2. Descobre o ID real de 'root' (para ligar pais dos itens de topo corretamente)
    try {
      const rootMeta = await this._apiJson(`${API_BASE}/files/root?fields=id`);
      if (rootMeta?.id) this.cache.rootId = String(rootMeta.id);
    } catch {}
    await this._carregarSobre();

    // 3. Lista tudo o que a conta vê (ativos + lixo). Sem filtrar por dono: numa pasta partilhada há ficheiros
    //    de outros autores, e o site mostra-os. O que não está pendurado no Meu Drive cai fora na árvore.
    const novos = {};
    let pageToken = '';
    for (let page = 0; page < 50; page++) {
      if (page > 0 && this.auth.clientSource === 'rclone') await this._sleep(300);
      const qs = new URLSearchParams({
        spaces: 'drive',
        pageSize: '1000',
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      });
      if (pageToken) qs.set('pageToken', pageToken);
      const data = await this._apiJson(`${API_BASE}/files?${qs.toString()}`);
      for (const f of data?.files || []) {
        novos[f.id] = this._normalizarItemRemoto(f);
      }
      pageToken = data?.nextPageToken || '';
      if (!pageToken) break;
    }

    this.cache.items = novos;
    this.cache.startPageToken = startToken;
    this.cache.syncedAt = Date.now();
    this.lastError = '';
    this._guardarCache();
    this._guardarAuth();
    return { ok: true, total: Object.keys(novos).length };
  }

  /** Sincronização incremental em tempo real via `changes.list` (segundos de latência, zero conflitos!). */
  async varreduraIncremental() {
    if (!this.estaConectado()) return { ok: false, mudancas: 0 };
    if (!this.cache.startPageToken) {
      const r = await this.varreduraTotal();
      return { ok: r.ok, mudancas: r.total || 0 };
    }
    let token = this.cache.startPageToken;
    let mudancas = 0;
    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({
        pageToken: token,
        spaces: 'drive',
        includeRemoved: 'true',
        pageSize: '500',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      });
      const data = await this._apiJson(`${API_BASE}/changes?${qs.toString()}`);
      for (const ch of data?.changes || []) {
        mudancas++;
        if (ch.removed || !ch.file) {
          delete this.cache.items[ch.fileId];
        } else {
          this.cache.items[ch.file.id] = this._normalizarItemRemoto(ch.file);
        }
      }
      if (data?.newStartPageToken) {
        this.cache.startPageToken = data.newStartPageToken;
        break;
      }
      token = data?.nextPageToken || '';
      if (!token) break;
    }
    if (mudancas > 0) {
      this.cache.syncedAt = Date.now();
      this._guardarCache();
    }
    this.lastError = '';
    return { ok: true, mudancas };
  }

  // ==================== RECONSTRUÇÃO DE ÁRVORE & INJEÇÃO NO INDEX ====================
  _construirArvore() {
    const items = this.cache.items || {};
    const rootId = this.cache.rootId || 'root';
    const pathToId = new Map();
    const idToPath = new Map();
    const pastas = [];
    const ficheiros = [];

    /** Nome no disco (com a extensão de exportação dos Docs) e sem colidir com outro item da mesma pasta. */
    const caminhoUnico = (base, item, idReal) => {
      let nome = sanitizarNome(item.name);
      if (ehGoogleDoc(item.mimeType)) {
        const exp = GDOC_EXPORT[item.mimeType];
        if (exp && !nome.toLowerCase().endsWith(exp.ext)) nome += exp.ext;
      }
      let candidate = base + '/' + nome;
      // Desambigua nomes duplicados na mesma pasta do Google Drive
      if (pathToId.has(candidate.toLowerCase()) && pathToId.get(candidate.toLowerCase()) !== idReal) {
        const ext = path.extname(nome);
        const stem = ext ? nome.slice(0, -ext.length) : nome;
        let n = 2;
        while (pathToId.has((base + '/' + stem + ` (${n})` + ext).toLowerCase())) n++;
        candidate = base + '/' + stem + ` (${n})` + ext;
      }
      return candidate;
    };

    const resolverCaminho = (item, seen = new Set()) => {
      if (!item || item.trashed) return null;
      if (idToPath.has(item.id)) return idToPath.get(item.id);
      if (seen.has(item.id)) return null;
      seen.add(item.id);
      const pid = item.parents?.[0];
      let base = '';
      if (!pid || pid === rootId || pid === 'root') {
        // Sem pai visível e de outra pessoa = está só em «Partilhados comigo», não no Meu Drive.
        if (!pid && item.deOutro) return null;
        base = '';
      } else {
        const pai = items[pid];
        if (!pai || pai.trashed) return null; // órfão, pai no lixo ou fora do Meu Drive
        const pPath = resolverCaminho(pai, seen);
        if (pPath === null) return null;
        base = pPath;
      }
      const candidate = caminhoUnico(base, item, item.id);
      idToPath.set(item.id, candidate);
      pathToId.set(candidate.toLowerCase(), item.id);
      return candidate;
    };

    const ehAtalhoPasta = (it) => it.mimeType === SHORTCUT_MIME && it.alvoMime === FOLDER_MIME && !!it.alvoId;

    // Pastas primeiro (ordem estável por id)
    const all = Object.values(items).sort((a, b) => ORDEM_NOMES.compare(a.name, b.name) || ORDEM_IDS.compare(a.id, b.id));
    for (const it of all) {
      if (it.trashed || it.mimeType !== FOLDER_MIME) continue;
      const p = resolverCaminho(it);
      if (p) pastas.push({ ...it, path: p });
    }
    for (const it of all) {
      if (it.trashed || it.mimeType === FOLDER_MIME || ehAtalhoPasta(it)) continue;
      const p = resolverCaminho(it);
      if (p) ficheiros.push({ ...it, path: p });
    }

    // Atalhos do Drive para pastas (ex.: uma pasta partilhada posta dentro de outra): no disco são a própria
    // pasta, com o conteúdo do alvo, como na app oficial. Escrever lá dentro vai para a pasta alvo; apagar ou
    // mover o atalho só mexe no atalho.
    const atalhoPorCaminho = new Map();
    const filhos = new Map();
    for (const it of all) {
      if (it.trashed) continue;
      for (const pid of it.parents || []) {
        if (!filhos.has(pid)) filhos.set(pid, []);
        filhos.get(pid).push(it);
      }
    }
    const espelhar = (alvoId, base, cadeia) => {
      if (cadeia.size > 20) return;
      for (const ch of filhos.get(alvoId) || []) {
        const atalho = ehAtalhoPasta(ch);
        const idReal = atalho ? ch.alvoId : ch.id;
        if ((ch.mimeType === FOLDER_MIME || atalho) && cadeia.has(idReal)) continue; // ciclo
        const p = caminhoUnico(base, ch, idReal);
        pathToId.set(p.toLowerCase(), idReal);
        if (atalho) atalhoPorCaminho.set(p.toLowerCase(), ch.id);
        if (ch.mimeType === FOLDER_MIME || atalho) {
          pastas.push({ ...ch, id: idReal, path: p });
          espelhar(idReal, p, new Set([...cadeia, idReal]));
        } else {
          ficheiros.push({ ...ch, path: p });
        }
      }
    };
    // Primeiro os atalhos pendurados no Meu Drive (antes de espelhar, para não contar os de dentro dos alvos).
    const atalhosTopo = [];
    for (const it of all) {
      if (it.trashed || !ehAtalhoPasta(it)) continue;
      const p = resolverCaminho(it);
      if (p) atalhosTopo.push([it, p]);
    }
    for (const [it, p] of atalhosTopo) {
      pathToId.set(p.toLowerCase(), it.alvoId);
      atalhoPorCaminho.set(p.toLowerCase(), it.id);
      pastas.push({ ...it, id: it.alvoId, path: p });
      espelhar(it.alvoId, p, new Set([it.alvoId]));
    }
    pastas.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
    this._atalhoPorCaminho = atalhoPorCaminho;
    this._pathToId = pathToId;
    this._idToPath = idToPath;
    return { pastas, ficheiros };
  }

  aplicar(index, subRaiz = this.subRaiz || '/') {
    const sr = norm(subRaiz || '/');
    this.subRaiz = sr;
    // Desativado: um envio que acabe depois da pausa não volta a pôr os ficheiros no painel.
    if (this.auth.pausado) return { subRaiz: sr, ficheiros: 0, pastas: 0 };
    const prefix = sr === '/' ? '' : sr;
    if (sr === '/') {
      index._reset();
      const rootNode = index.get('/');
      if (rootNode) rootNode.origem = 'gdrive';
    } else {
      if (index.get(sr)) index.remove(sr);
      const r = index.mkdirp(sr, true);
      if (r) r.origem = 'gdrive';
    }

    const { pastas, ficheiros } = this._construirArvore();
    for (const d of pastas) {
      const full = prefix + d.path;
      try {
        const nd = index.mkdirp(full, true);
        if (nd) {
          nd.origem = 'gdrive';
          nd.gdId = d.id;
          nd.fav = !!d.starred;
          nd.mtime = d.mtime;
          nd.ctime = d.ctime;
        }
      } catch {}
    }
    for (const f of ficheiros) {
      const full = prefix + f.path;
      const isGdoc = ehGoogleDoc(f.mimeType);
      const exp = isGdoc ? (GDOC_EXPORT[f.mimeType] || { ext: '.pdf', mime: 'application/pdf' }) : null;
      const parent = parentOf(full);
      if (!index.get(parent)) index.mkdirp(parent, true);
      try {
        index.putFile(full, {
          size: f.size || 0,
          parts: [{ backend: 'gdrive', gdId: f.id, size: f.size || 0, isGoogleDoc: isGdoc, exportMime: exp?.mime || '' }],
          mtime: f.mtime,
        });
        const nd = index.get(full);
        if (nd) {
          nd.origem = 'gdrive';
          nd.gdId = f.id;
          nd.fav = !!f.starred;
          nd.mime = isGdoc ? exp.mime : (f.mimeType || mimePorNome(full));
          nd.isGoogleDoc = isGdoc;
          // Atalho do Drive para um ficheiro: abre o alvo (com o tipo dele, ex. .gsheet), não a página do atalho.
          const alvo = f.mimeType === SHORTCUT_MIME && f.alvoId ? f.alvoId : '';
          nd.gMime = isGdoc ? (alvo && ehGoogleDoc(f.alvoMime) && f.alvoMime !== SHORTCUT_MIME ? f.alvoMime : f.mimeType) : '';
          nd.webViewLink = alvo
            ? (this.cache.items[alvo]?.webViewLink || `https://drive.google.com/open?id=${encodeURIComponent(alvo)}`)
            : (f.webViewLink || '');
          nd.partCount = 1;
        }
      } catch {}
    }
    return { subRaiz: sr, ficheiros: ficheiros.length, pastas: pastas.length };
  }

  ehCaminhoGoogleDrive(p) {
    if (!this.estaConectado()) return false;
    const n = norm(p).toLowerCase();
    const r = this.subRaiz.toLowerCase();
    if (r === '/') return true;
    return n === r || n.startsWith(r + '/');
  }

  caminhoInterno(p) {
    const n = norm(p || '/');
    if (this.subRaiz === '/') return n;
    if (n.toLowerCase() === this.subRaiz.toLowerCase()) return '/';
    if (n.toLowerCase().startsWith(this.subRaiz.toLowerCase() + '/')) return norm(n.slice(this.subRaiz.length));
    return '/';
  }

  // ==================== STREAMING READ (`readRange`) ====================
  async *readRange(part, start, end) {
    // Poucas leituras ao mesmo tempo: um explorador que abre centenas de ficheiros de uma vez (miniaturas,
    // tipo de ficheiro) não dispara centenas de pedidos à Google, que respondem com limites (403/429).
    const soltar = await this._vezDeLer();
    let reader = null;
    let acabou = false;
    try {
      const url = part.isGoogleDoc
        ? `${API_BASE}/files/${encodeURIComponent(part.gdId)}/export?mimeType=${encodeURIComponent(part.exportMime || 'application/pdf')}`
        : `${API_BASE}/files/${encodeURIComponent(part.gdId)}?alt=media`;
      const headers = {};
      if (!part.isGoogleDoc && end >= start) {
        headers.Range = `bytes=${start}-${end}`;
      }
      const { resp, text, json } = await this._fetchComRetry(url, { headers }, { maxRetries: 3, auth: true });
      if (!resp.ok && resp.status !== 206) {
        throw this._erroApi(resp.status, json, text);
      }
      if (resp.body && typeof resp.body.getReader === 'function') {
        reader = resp.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) { acabou = true; break; }
          velocimetro.recebido(value.length); // bandeja: velocidade de receção
          yield Buffer.from(value);
        }
      } else {
        const ab = await resp.arrayBuffer();
        velocimetro.recebido(ab.byteLength);
        acabou = true;
        yield Buffer.from(ab);
      }
    } finally {
      // Quem lia desistiu a meio (o explorador só queria o início do ficheiro): fecha a ligação à Google
      // em vez de a deixar pendurada a descarregar o resto.
      if (reader) {
        if (!acabou) { try { await reader.cancel(); } catch {} }
        try { reader.releaseLock(); } catch {}
      }
      soltar();
    }
  }

  /**
   * Miniatura feita pela própria Google (imagens, vídeos, PDF, Office…): { mime, dados } ou null se não houver.
   * Um pedido à API (thumbnailLink) e a imagem pequena, sem descarregar o ficheiro e sem novas tentativas:
   * com limite de pedidos lança code EQUOTA (quem chama faz pausa). `signal` cancela.
   */
  async miniatura(gdId, { signal, tamanho = 320 } = {}) {
    const { resp, text, json } = await this._fetchComRetry(
      `${API_BASE}/files/${encodeURIComponent(gdId)}?fields=hasThumbnail,thumbnailLink&supportsAllDrives=true`,
      { signal }, { maxRetries: 0, auth: true });
    if (!resp.ok) {
      const e = this._erroApi(resp.status, json, text);
      if (this._ehErroQuotaOuTransitorio(resp.status, json, text) && (resp.status === 429 || resp.status === 403)) e.code = 'EQUOTA';
      throw e;
    }
    const meta = await resp.json();
    if (!meta || !meta.thumbnailLink) return null;
    const link = /=s\d+$/.test(meta.thumbnailLink) ? meta.thumbnailLink.replace(/=s\d+$/, `=s${tamanho}`) : meta.thumbnailLink;
    // Ficheiros privados: a imagem pede o token; se a Google a recusar com ele, tenta sem.
    for (const auth of [true, false]) {
      const r = await this._fetchComRetry(link, { signal }, { maxRetries: 0, auth });
      if (r.resp.ok) {
        const dados = Buffer.from(await r.resp.arrayBuffer());
        if (dados.length < 64) return null;
        return { mime: (r.resp.headers.get('content-type') || 'image/jpeg').split(';')[0], dados };
      }
      if (r.resp.status === 429) throw Object.assign(new Error('Google Drive: limite de pedidos nas miniaturas'), { code: 'EQUOTA' });
    }
    return null;
  }

  /** Semáforo das leituras: espera por vez e devolve a função que a liberta. */
  _vezDeLer() {
    const LIMITE = 8;
    if (!this._leituras) this._leituras = { ativas: 0, fila: [] };
    const L = this._leituras;
    let solto = false;
    const soltar = () => {
      if (solto) return;
      solto = true;
      L.ativas--;
      const prox = L.fila.shift();
      if (prox) prox();
    };
    if (L.ativas < LIMITE) { L.ativas++; return Promise.resolve(soltar); }
    return new Promise((resolve) => L.fila.push(() => { L.ativas++; resolve(soltar); }));
  }

  // ==================== OPERAÇÕES DE ESCRITA ====================
  /** Item que se apaga/move/marca neste caminho: num atalho de pasta é o atalho, não a pasta alvo. */
  _idDoItem(interno) {
    const k = norm(interno || '/').toLowerCase();
    return this._atalhoPorCaminho.get(k) || this._pathToId.get(k);
  }

  async _garantirPastaInterna(caminhoInt) {
    const n = norm(caminhoInt || '/');
    if (n === '/') return this.cache.rootId || 'root';
    const ja = this._pathToId.get(n.toLowerCase());
    if (ja) return ja;
    const segs = n.slice(1).split('/').filter(Boolean);
    let parentId = this.cache.rootId || 'root';
    let acc = '';
    for (const seg of segs) {
      acc += '/' + seg;
      const hit = this._pathToId.get(acc.toLowerCase());
      if (hit) { parentId = hit; continue; }
      const created = await this._apiJson(`${API_BASE}/files?fields=${encodeURIComponent(FILE_FIELDS)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: seg, mimeType: FOLDER_MIME, parents: [parentId] }),
      });
      const rec = this._normalizarItemRemoto(created);
      this.cache.items[rec.id] = rec;
      this._pathToId.set(acc.toLowerCase(), rec.id);
      this._idToPath.set(rec.id, acc);
      parentId = rec.id;
    }
    this._guardarCache();
    return parentId;
  }

  async criarPasta(caminhoDrive, index) {
    const interno = this.caminhoInterno(caminhoDrive);
    if (interno === '/') throw Object.assign(new Error('Pasta raiz já existe'), { code: 'EEXIST' });
    const id = await this._garantirPastaInterna(interno);
    if (index) this.aplicar(index, this.subRaiz);
    return { id, path: caminhoDrive };
  }

  /** Upload resumível em blocos de 8 MiB (atualiza in-place se já existir o mesmo nome na pasta). */
  async uploadArquivo({ caminhoLocal, caminhoDrive, onProgress, index, desistir = null }) {
    if (desistir && desistir()) throw Object.assign(new Error('Upload dropped: the client gave up before it started.'), { code: 'ECANCELED' });
    const interno = this.caminhoInterno(caminhoDrive);
    const nome = baseOf(interno);
    const pastaInt = parentOf(interno);
    const parentId = await this._garantirPastaInterna(pastaInt);
    const existingId = this._pathToId.get(interno.toLowerCase()) || null;
    const tamanho = fs.statSync(caminhoLocal).size;
    const mime = mimePorNome(nome);

    // 1. Inicia sessão de upload resumível
    const initUrl = existingId
      ? `${UPLOAD_BASE}/files/${encodeURIComponent(existingId)}?uploadType=resumable&fields=${encodeURIComponent(FILE_FIELDS)}`
      : `${UPLOAD_BASE}/files?uploadType=resumable&fields=${encodeURIComponent(FILE_FIELDS)}`;
    const { resp: initResp, text: initText, json: initJson } = await this._fetchComRetry(initUrl, {
      method: existingId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(tamanho),
      },
      body: JSON.stringify(existingId ? { name: nome } : { name: nome, parents: [parentId] }),
    }, { maxRetries: 5, auth: true });
    if (!initResp.ok) throw this._erroApi(initResp.status, initJson, initText);
    const sessionUri = initResp.headers.get('location');
    if (!sessionUri) throw new Error('Google Drive não devolveu URL de sessão resumível.');

    // 2. Envia o ficheiro em blocos de 8 MiB (ou bloco único se <= 8 MiB / 0 B)
    let resultMeta = null;
    if (tamanho === 0) {
      const { resp: r0, text: r0Text, json: r0Json } = await this._fetchComRetry(sessionUri, {
        method: 'PUT',
        headers: { 'Content-Length': '0', 'Content-Type': mime },
        body: Buffer.alloc(0),
      }, { maxRetries: 5, auth: false });
      if (!r0.ok) throw this._erroApi(r0.status, r0Json, r0Text);
      resultMeta = await r0.json();
    } else {
      const fd = fs.openSync(caminhoLocal, 'r');
      try {
        let offset = 0;
        while (offset < tamanho) {
          const len = Math.min(UPLOAD_CHUNK, tamanho - offset);
          const buf = Buffer.allocUnsafe(len);
          fs.readSync(fd, buf, 0, len, offset);
          const end = offset + len - 1;
          const { resp: putResp, text: putText, json: putJson } = await this._fetchComRetry(sessionUri, {
            method: 'PUT',
            headers: {
              'Content-Length': String(len),
              'Content-Type': mime,
              'Content-Range': `bytes ${offset}-${end}/${tamanho}`,
            },
            body: buf,
          }, { maxRetries: 5, auth: false });
          if (putResp.status === 308 || putResp.ok) velocimetro.enviado(len); // bandeja: velocidade de envio
          if (putResp.status === 308) {
            offset += len;
            if (onProgress) onProgress(offset, tamanho);
            continue;
          }
          if (!putResp.ok) throw this._erroApi(putResp.status, putJson, putText);
          resultMeta = await putResp.json();
          offset += len;
          if (onProgress) onProgress(offset, tamanho);
        }
      } finally {
        fs.closeSync(fd);
      }
    }

    if (resultMeta && resultMeta.id) {
      this.cache.items[resultMeta.id] = this._normalizarItemRemoto(resultMeta);
      this._guardarCache();
      if (index) this.aplicar(index, this.subRaiz);
    }
    this.log(`Enviado (Google Drive): ${interno} (${tamanho} B).`);
    return { id: resultMeta?.id, name: nome, size: tamanho };
  }

  async mover(deDrive, paraDrive, { index = null } = {}) {
    const deInt = this.caminhoInterno(deDrive);
    const paraInt = this.caminhoInterno(paraDrive);
    if (deInt === '/' || paraInt === '/') throw Object.assign(new Error('Operação inválida na raiz'), { code: 'EPERM' });
    const id = this._idDoItem(deInt);
    if (!id || !this.cache.items[id]) throw Object.assign(new Error('Item não encontrado no Google Drive'), { code: 'ENOENT' });

    const item = this.cache.items[id];
    const novoNome = baseOf(paraInt);
    const novoPaiInt = parentOf(paraInt);
    const novoPaiId = await this._garantirPastaInterna(novoPaiInt);
    const paisAtuais = item.parents || [];
    const qs = new URLSearchParams({ fields: FILE_FIELDS });
    if (!paisAtuais.includes(novoPaiId)) {
      qs.set('addParents', novoPaiId);
      if (paisAtuais.length) qs.set('removeParents', paisAtuais.join(','));
    }
    const updated = await this._apiJson(`${API_BASE}/files/${encodeURIComponent(id)}?${qs.toString()}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: novoNome }),
    });
    this.cache.items[id] = this._normalizarItemRemoto(updated);
    this._guardarCache();
    if (index) this.aplicar(index, this.subRaiz);
    this.log(`Movido (Google Drive): ${deInt} → ${paraInt}`);
    return { ok: true };
  }

  async apagar(caminhoDrive, { lixo = false, index = null } = {}) {
    const interno = this.caminhoInterno(caminhoDrive);
    if (interno === '/') throw Object.assign(new Error('Não é possível apagar a raiz'), { code: 'EPERM' });
    const id = this._idDoItem(interno);
    if (!id) throw Object.assign(new Error('Item não encontrado no Google Drive'), { code: 'ENOENT' });
    if (lixo) {
      const updated = await this._apiJson(`${API_BASE}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(FILE_FIELDS)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
      this.cache.items[id] = this._normalizarItemRemoto(updated);
    } else {
      await this._apiJson(`${API_BASE}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
      delete this.cache.items[id];
    }
    this._guardarCache();
    if (index) this.aplicar(index, this.subRaiz);
    return { ok: true, trashed: !!lixo };
  }

  async alternarFavorito(caminhoDrive, fav, index) {
    const interno = this.caminhoInterno(caminhoDrive);
    const id = this._idDoItem(interno);
    if (!id) throw Object.assign(new Error('Item não encontrado no Google Drive'), { code: 'ENOENT' });
    const updated = await this._apiJson(`${API_BASE}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ starred: !!fav }),
    });
    this.cache.items[id] = this._normalizarItemRemoto(updated);
    this._guardarCache();
    if (index) this.aplicar(index, this.subRaiz);
    return { ok: true, fav: !!fav };
  }

  listarLixo() {
    const prefix = this.subRaiz === '/' ? '' : this.subRaiz;
    const out = [];
    for (const it of Object.values(this.cache.items || {})) {
      if (!it || !it.trashed) continue;
      out.push({
        id: it.id,
        backend: 'gdrive',
        tipo: it.mimeType === FOLDER_MIME ? 'dir' : 'file',
        name: it.name,
        size: it.size || 0,
        partCount: 1,
        trashedAt: it.mtime || Date.now(),
        daysLeft: 30,
        originalPath: prefix + '/' + it.name,
      });
    }
    out.sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
    return out;
  }

  async restaurarDoLixo(id, index) {
    const updated = await this._apiJson(`${API_BASE}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: false }),
    });
    this.cache.items[id] = this._normalizarItemRemoto(updated);
    this._guardarCache();
    if (index) this.aplicar(index, this.subRaiz);
    return { ok: true };
  }

  async apagarDoLixo(id, index) {
    await this._apiJson(`${API_BASE}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
    delete this.cache.items[id];
    this._guardarCache();
    if (index) this.aplicar(index, this.subRaiz);
    return { ok: true };
  }

  async esvaziarLixo(index) {
    await this._apiJson(`${API_BASE}/files/trash`, { method: 'DELETE' });
    for (const [id, it] of Object.entries(this.cache.items || {})) {
      if (it && it.trashed) delete this.cache.items[id];
    }
    this._guardarCache();
    if (index) this.aplicar(index, this.subRaiz);
    return { ok: true };
  }

  resumo() {
    let ficheiros = 0, pastas = 0, lixo = 0, bytes = 0;
    for (const it of Object.values(this.cache.items || {})) {
      if (!it) continue;
      if (it.trashed) { lixo++; continue; }
      if (it.mimeType === FOLDER_MIME) pastas++;
      else { ficheiros++; bytes += it.size || 0; }
    }
    return {
      connected: this.estaConectado(),
      email: this.auth.email || '',
      subRaiz: this.subRaiz,
      ficheiros,
      pastas,
      lixo,
      bytes,
      quota: this.auth.quota || null,
      syncedAt: this.cache.syncedAt || 0,
      clientSource: this.auth.clientSource || '',
      lastError: this.lastError || '',
    };
  }
}

module.exports = { PonteGoogleDrive, FOLDER_MIME, GDOC_EXPORT, ehGoogleDoc, obscureToken, revealToken };
