'use strict';
// Conexão com o Telegram (MTProto via GramJS, a mesma base do TeleDrive).
// Login com a conta do usuário, canal privado como "disco", envio/leitura por partes.
const fs = require('fs');
const path = require('path');
const bigInt = require('big-integer');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { CustomFile } = require('telegram/client/uploads');
const { computeCheck } = require('telegram/Password');
const { Previas } = require('./previas');
const cronometro = require('./cronometro');
const velocimetro = require('./velocimetro');
const proxyTg = require('./proxy');
const { PromisedNetSockets } = require('telegram/extensions');
const { ConnectionTCPFull } = require('telegram/network');
const { ConnectionTCPMTProxyAbridged } = require('telegram/network/connection/TCPMTProxy');

// O gramJS transforma FLOOD_WAIT_X e FLOOD_PREMIUM_WAIT_X no mesmo FloodWaitError e perde a diferença.
// FLOOD_PREMIUM_WAIT = limite de velocidade das contas sem Premium (depois de dezenas de GB enviados):
// não é abuso, não adianta abrandar; o Teldra só espera o que o Telegram pede. Marca-se aqui o erro.
try {
  const erros = require('telegram/errors');
  const orig = erros.RPCMessageToError;
  if (typeof orig === 'function' && !orig._teldra) {
    const marcado = function (rpcError, request) {
      const e = orig(rpcError, request);
      try { if (e && /FLOOD_PREMIUM_WAIT/.test(String(rpcError && rpcError.errorMessage))) e.premium = true; } catch {}
      return e;
    };
    marcado._teldra = true;
    erros.RPCMessageToError = marcado;
  }
} catch {}
const os = require('os');
const { TELDRA_NOME, TELDRA_VERSAO } = require('./app-info');

/** Nome, versão e sistema que o Telegram mostra na lista de dispositivos (ex.: «Teldra · PC-SALA», «3.7.0» (o Telegram junta-lhe o título da app do api_id), «Windows 10.0.26100»). */
function identificacaoDispositivo() {
  const sistemas = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };
  let pc = '';
  try { pc = String(os.hostname() || '').trim(); } catch {}
  return {
    deviceModel: pc ? `${TELDRA_NOME} · ${pc}` : TELDRA_NOME,
    appVersion: TELDRA_VERSAO,
    systemVersion: `${sistemas[process.platform] || process.platform} ${os.release()}`,
    langCode: 'pt',
    systemLangCode: 'pt',
  };
}

const CHANNEL_TITLE = 'Xerife TeleDisco';
const CHANNEL_MARK = '#teledisco-v1';
const INDEX_FILE_NAME = 'teledisco-indice.json';
const CHUNK = 1024 * 1024; // 1 MiB por requisição (máximo do upload.GetFile)
const PARALLEL = 4;
const RECENTES = 32; // pedaços de 1 MiB em memória
const PEDACOS_URGENTES = 8; // os primeiros MB de uma leitura são os que põem o vídeo a andar; o resto é avanço
const ESPERA_CALMA_MS = 6000;
// Depois de um FloodWait, os workers dobram a cada 2 minutos sem novo FloodWait (1 → 2 → 4 → 8).
const PASSO_RECUPERACAO_MS = 2 * 60 * 1000;
// Criar mensagens (cada ficheiro enviado é uma): em média 1 por segundo, com folga para 5 seguidas.
const LIMITE_MENSAGENS = { intervalMs: 1000, burst: 5 };
// Pedidos de envio: só um FloodWait num destes pausa e abranda os envios.
const TIPOS_ENVIO = /^(Save(Big)?FilePart|SendMedia|SendMultiMedia|SendMessage|ForwardMessages|EditMessage|UploadMedia|DeleteMessages)$/;
const TIPOS_MENSAGEM = /^(SendMedia|SendMultiMedia|SendMessage|ForwardMessages)$/;

/** Token bucket anti-FloodWait: limita o ritmo global de chamadas RPC (partes de 512 KB incluídas). */
class RateLimiter {
  constructor({ intervalMs = 50, burst = 10 } = {}) {
    this.intervalMs = Math.max(5, Number(intervalMs) || 50);
    this.burst = Math.max(1, Number(burst) || 10);
    this.tokens = this.burst;
    this.last = Date.now();
  }

  /**
   * `peso`: quantos tokens custa o pedido (1 por omissão). Os pedaços de envio pesam pelo tamanho
   * (512 KB = 1): o gramJS usa pedaços de 128 KB até 100 MB e de 256 KB até 750 MB, e a contar 1 token
   * por pedaço o limite de 20/s travava esses envios em 2,5 e 5 MB/s.
   */
  async acquire(peso = 1) {
    const custo = Math.min(1, Math.max(0.05, Number(peso) || 1));
    for (;;) {
      const now = Date.now();
      const elapsed = now - this.last;
      if (elapsed > 0) {
        this.tokens = Math.min(this.burst, this.tokens + elapsed / this.intervalMs);
        this.last = now;
      }
      if (this.tokens >= custo) {
        this.tokens -= custo;
        return;
      }
      const faltaMs = (custo - this.tokens) * this.intervalMs;
      await new Promise((r) => setTimeout(r, Math.max(1, Math.ceil(faltaMs))));
    }
  }
}

/** Peso de um pedaço de envio nos Limites de Taxa: o tamanho em relação a 512 KB (máximo 1). */
function pesoPedaco(req) {
  const n = req && req.bytes ? req.bytes.length : 0;
  return n > 0 ? Math.min(1, n / (512 * 1024)) : 1;
}

/** Valida e normaliza a configuração de rate limiting (padrão do projeto: 50 ms · burst 10 · 8 workers). */
function normalizarRate(r = {}) {
  const clamp = (v, min, max, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
  };
  return {
    intervalMs: clamp(r?.intervalMs, 5, 2000, 50),
    burst: clamp(r?.burst, 1, 50, 10),
    workers: clamp(r?.workers, 1, 16, 8),
  };
}

/** Onde ficam os recursos (ícones) de um .exe/.dll: lê o cabeçalho PE do 1º trecho. */
function regiaoIconesPE(buf) {
  try {
    if (!buf || buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) return null;
    const nSec = buf.readUInt16LE(pe + 6), optTam = buf.readUInt16LE(pe + 20), opt = pe + 24;
    const magic = buf.readUInt16LE(opt);
    const dirs = opt + (magic === 0x20b ? 112 : 96);
    if (dirs + 24 > buf.length) return null;
    const rva = buf.readUInt32LE(dirs + 16), tam = buf.readUInt32LE(dirs + 20);
    if (!rva || !tam) return null;
    for (let i = 0, s = opt + optTam; i < nSec && s + 40 <= buf.length; i++, s += 40) {
      const va = buf.readUInt32LE(s + 12), vtam = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16));
      if (rva >= va && rva < va + vtam) return { inicio: rva - va + buf.readUInt32LE(s + 20), tam };
    }
  } catch {}
  return null;
}

class TelegramStorage {
  constructor({ apiId, apiHash, session, log, cacheDir, previasMaxBytes, rate, proxy }) {
    this.apiId = Number(apiId);
    this.apiHash = String(apiHash);
    this.log = log || (() => {});
    this.client = new TelegramClient(new StringSession(session || ''), this.apiId, this.apiHash, {
      connectionRetries: 10,
      // O gramJS dormia em silêncio nos FloodWait até 60 s: assim chegam todos ao Teldra, que espera
      // na mesma, mas regista, reduz o ritmo e mostra o aviso discreto no painel.
      floodSleepThreshold: 0,
      autoReconnect: true,
      // Como o Teldra aparece em Telegram > Definições > Dispositivos.
      ...identificacaoDispositivo(),
      // Definições > Telegram > Proxy (src/proxy.js): só o Telegram passa por ele.
      ...proxyTg.opcoesGramjs(proxy || null),
    });
    this.proxy = proxy || null;
    this.client.setLogLevel('error');
    this.peer = null; // InputPeerChannel
    this._msgCache = new Map(); // msgId -> {msg, at}
    this._login = null;
    this.previas = cacheDir ? new Previas(cacheDir, previasMaxBytes) : null;
    this._filaPrev = [];
    this._naFila = new Set();
    this._trabalhando = 0;
    this._regioes = new Map(); // chave -> Set(offsets) de ícones de .exe

    // ---- Rate limiting anti-FloodWait (token bucket global por RPC + degradação adaptativa) ----
    const rt = normalizarRate(rate);
    this.rateIntervalMs = rt.intervalMs;
    this.rateBurst = rt.burst;
    this.uploadWorkers = rt.workers;
    this.rateLimiter = new RateLimiter(rt);
    // Criar mensagens é o pedido que o Telegram vigia mais: limite próprio, mais apertado (1/s, rajada 5).
    this.msgLimiter = new RateLimiter(LIMITE_MENSAGENS);
    // active/cooldownUntil = pausa (envios novos recusados); recuperacao = ritmo reduzido que sobe aos poucos.
    this.floodState = { active: false, lastAt: 0, lastSeconds: 0, count: 0, cooldownUntil: 0, recuperacao: null, historico: [] };
    this._floodRestoreTimer = null;
    this._wrapInvoke();
    this._wrapSender();
  }

  /** Envolve `client.invoke` com o rate limiter global e degradação automática em FloodWait. */
  _wrapInvoke() {
    const orig = this.client.invoke.bind(this.client);
    const self = this;
    const tentativas = new WeakMap();
    this.client.invoke = async function invocarLimitado(request, ...rest) {
      const t0 = Date.now();
      self._atualizarRecuperacao();
      const tipo0 = String((request && request.className) || '').split('.').pop();
      if (TIPOS_MENSAGEM.test(tipo0)) await self.msgLimiter.acquire();
      await self.rateLimiter.acquire();
      const t1 = Date.now();
      cronometro.estat.taxaMs += t1 - t0;
      cronometro.estat.rpcN++;
      const tipo = String((request && request.className) || 'pedido').split('.').pop();
      cronometro.estat.tipos[tipo] = (cronometro.estat.tipos[tipo] || 0) + 1;
      try {
        const r = await orig(request, ...rest);
        cronometro.estat.rpcMs += Date.now() - t1;
        return r;
      } catch (e) {
        const m = String(e?.errorMessage || '');
        const mw = /FLOOD_WAIT_(\d+)/.exec(m) || /FLOOD_PREMIUM_WAIT_(\d+)/.exec(m);
        const secs = mw ? Number(mw[1]) : (Number(e?.seconds) || 0);
        if (secs > 0) {
          self._degradarPorFlood(secs, { premium: !!e.premium || /PREMIUM/.test(m), tipo });
          // FloodWait curto: espera o tempo indicado (+2 s de margem) e tenta outra vez (até 3 vezes).
          const n = (tentativas.get(request) || 0) + 1;
          if (secs <= 120 && n <= 3) {
            cronometro.estat.floodMs += (secs + 2) * 1000;
            await new Promise((r) => setTimeout(r, (secs + 2) * 1000));
            tentativas.set(request, n);
            try { return await invocarLimitado(request, ...rest); } finally { tentativas.delete(request); }
          }
          // FloodWait longo: NÃO força retry imediato — o cooldown fica ativo e o erro sobe com mensagem clara.
          cronometro.estat.rpcMs += Date.now() - t1;
          throw Object.assign(new Error(`Telegram pediu espera de ${secs}s (anti-abuso). O upload fica em pausa segura; tenta novamente dentro de ${secs}s.`), { code: 'EBUSY', seconds: secs });
        }
        throw e;
      }
    };
  }

  /**
   * Os pedaços dos ficheiros (upload.SaveFilePart/SaveBigFilePart) não passam por client.invoke: o
   * gramJS manda-os direto pelo sender e, num FloodWait, espera em silêncio. Aqui também passam pelos
   * Limites de Taxa e um FloodWait num pedaço aciona a pausa, o ritmo reduzido e o aviso do painel.
   * Só os pedaços: o resto que usa getSender já veio de client.invoke (ou são descargas).
   */
  _wrapSender() {
    const orig = this.client.getSender.bind(this.client);
    const self = this;
    const feitos = new WeakMap();
    this.client.getSender = async function senderLimitado(...a) {
      const s = await orig(...a);
      if (!s || typeof s.send !== 'function') return s;
      if (feitos.has(s)) return feitos.get(s);
      const p = Object.create(s);
      p.send = async function enviarPedaco(req, ...rest) {
        const tipo = String((req && req.className) || '').split('.').pop();
        if (!/^Save(Big)?FilePart$/.test(tipo)) return s.send(req, ...rest);
        const t0 = Date.now();
        self._atualizarRecuperacao();
        await self.rateLimiter.acquire(pesoPedaco(req));
        cronometro.estat.taxaMs += Date.now() - t0;
        cronometro.estat.rpcN++;
        cronometro.estat.tipos[tipo] = (cronometro.estat.tipos[tipo] || 0) + 1;
        try {
          const r = await s.send(req, ...rest);
          velocimetro.enviado(req.bytes ? req.bytes.length : 0); // bandeja: velocidade de envio
          return r;
        } catch (e) {
          const m = String((e && (e.errorMessage || e.message)) || '');
          const mw = /FLOOD_(?:PREMIUM_)?WAIT_(\d+)/.exec(m);
          const secs = mw ? Number(mw[1]) : (e && e.seconds && /flood/i.test(String(e.constructor && e.constructor.name) + m) ? Number(e.seconds) : 0);
          if (secs > 0) { self._degradarPorFlood(secs, { premium: !!(e && e.premium) || /PREMIUM/.test(m), tipo }); cronometro.estat.floodMs += secs * 1000; }
          throw e; // o gramJS espera os segundos pedidos e repete o pedaço
        }
      };
      feitos.set(s, p);
      return p;
    };
  }

  /**
   * FloodWait: pausa os envios novos durante o tempo pedido (+2 s) e, depois, retoma com ritmo reduzido
   * (1 worker e o dobro do intervalo entre pedidos), que sobe aos poucos: os workers dobram a cada
   * PASSO_RECUPERACAO_MS sem novo FloodWait até voltarem aos configurados. Tudo fica no histórico,
   * que o painel mostra de forma discreta na caixa de transferências e nos Limites de Taxa.
   */
  _degradarPorFlood(secs, { premium = false, tipo = '' } = {}) {
    const agora = Date.now();
    if (premium) return this._limitePremium(secs, agora);
    // O FloodWait é por tipo de pedido: um em leituras (ex.: GetHistory na releitura do canal no
    // arranque) não trava os envios. Espera-se e repete-se (no invoke), sem pausa nem aviso.
    if (tipo && !TIPOS_ENVIO.test(tipo)) return this._floodLeitura(secs, tipo, agora);
    // Vários pedaços do mesmo ficheiro recebem o mesmo FloodWait quase ao mesmo tempo: conta como um só.
    if (this.floodState.active && agora - this.floodState.lastAt < 5000) {
      const ate = agora + (secs + 2) * 1000;
      if (ate > this.floodState.cooldownUntil) {
        this.floodState.cooldownUntil = ate;
        this.floodState.recuperacao = { desde: ate };
        if (this.floodState.historico[0]) { this.floodState.historico[0].segundos = Math.max(this.floodState.historico[0].segundos, secs); this.floodState.historico[0].pausaSeg = Math.max(this.floodState.historico[0].pausaSeg, secs + 2); }
        clearTimeout(this._floodRestoreTimer);
        this._floodRestoreTimer = setTimeout(() => { this.floodState.active = false; }, ate - agora);
        if (this._floodRestoreTimer.unref) this._floodRestoreTimer.unref();
      }
      return;
    }
    const pausaMs = (secs + 2) * 1000;
    const workersAntes = this.uploadWorkersEfetivos();
    this.floodState.count++;
    this.floodState.active = true;
    this.floodState.lastAt = agora;
    this.floodState.lastSeconds = secs;
    this.floodState.cooldownUntil = agora + pausaMs;
    this.floodState.recuperacao = { desde: agora + pausaMs };
    this.rateLimiter.intervalMs = this.rateIntervalMs * 2;
    this.msgLimiter.intervalMs = LIMITE_MENSAGENS.intervalMs * 2;
    this.floodState.historico.unshift({
      em: agora, segundos: secs, pausaSeg: secs + 2, longo: secs > 120,
      workersAntes, workersDepois: 1, workersMax: this.uploadWorkers,
      intervaloMs: this.rateIntervalMs, intervaloDepoisMs: this.rateIntervalMs * 2, recuperadoEm: 0,
    });
    this.floodState.historico.length = Math.min(this.floodState.historico.length, 10);
    clearTimeout(this._floodRestoreTimer);
    this._floodRestoreTimer = setTimeout(() => { this.floodState.active = false; }, pausaMs);
    if (this._floodRestoreTimer.unref) this._floodRestoreTimer.unref();
    this.log(`[Anti-Flood] O Telegram pediu ${secs}s de espera (FloodWait${tipo ? ' em ' + tipo : ''}). Envios em pausa ${secs + 2}s; depois retomam com 1 worker e ${this.rateIntervalMs * 2} ms entre pedidos, a subir até ${this.uploadWorkers} workers se não vier outro FloodWait.`);
  }

  /** FloodWait numa leitura: só regista (no máximo uma linha por minuto); os envios seguem normais. */
  _floodLeitura(secs, tipo, agora = Date.now()) {
    const fl = this.floodState.leituras || (this.floodState.leituras = { vezes: 0, logEm: 0 });
    fl.vezes++;
    if (agora - fl.logEm >= 60000) {
      fl.logEm = agora;
      this.log(`[Anti-Flood] Leitura (${tipo}): o Telegram pediu ${secs}s de espera. O Teldra espera e repete; os envios não são afetados.`);
    }
  }

  /**
   * Limite de velocidade das contas sem Premium (FLOOD_PREMIUM_WAIT): pausa só o tempo pedido, sem
   * reduzir workers nem intervalo (abrandar só baixava mais a velocidade). Fica fora do histórico de
   * FloodWaits; o painel mostra uma linha discreta «Velocidade limitada pelo Telegram». No log, uma linha
   * a cada 10 minutos no máximo, com o número de pausas.
   */
  _limitePremium(secs, agora = Date.now()) {
    const lp = this.floodState.premium || (this.floodState.premium = { desde: agora, ultimo: 0, vezes: 0, segundos: 0, logEm: 0, logVezes: 0 });
    if (agora - lp.ultimo > 10 * 60 * 1000) { lp.desde = agora; lp.vezes = 0; lp.segundos = 0; }
    lp.ultimo = agora; lp.vezes++; lp.segundos += secs; lp.logVezes++;
    const ate = agora + (secs + 1) * 1000;
    if (!this.floodState.active || ate > this.floodState.cooldownUntil) {
      this.floodState.active = true;
      this.floodState.cooldownUntil = Math.max(ate, this.floodState.cooldownUntil || 0);
      clearTimeout(this._floodRestoreTimer);
      this._floodRestoreTimer = setTimeout(() => { this.floodState.active = false; }, this.floodState.cooldownUntil - agora);
      if (this._floodRestoreTimer.unref) this._floodRestoreTimer.unref();
    }
    if (agora - lp.logEm >= 10 * 60 * 1000) {
      this.log(`[Anti-Flood] Velocidade limitada pelo Telegram (conta sem Premium): pediu ${secs}s de espera${lp.logVezes > 1 ? ` (${lp.logVezes} pausas desde a última linha)` : ''}. O Teldra espera e continua, sem reduzir o ritmo.`);
      lp.logEm = agora; lp.logVezes = 0;
    }
  }

  /** Avança a recuperação depois de um FloodWait (chamado antes de cada pedido e ao ler o estado). */
  _atualizarRecuperacao(agora = Date.now()) {
    const fs0 = this.floodState;
    if (fs0.active && agora >= fs0.cooldownUntil) fs0.active = false;
    const rec = fs0.recuperacao;
    if (!rec) return null;
    const passos = Math.max(0, Math.floor((agora - rec.desde) / PASSO_RECUPERACAO_MS));
    const workers = Math.min(this.uploadWorkers, 2 ** passos);
    if (agora >= rec.desde && workers >= this.uploadWorkers && passos > 0) {
      fs0.recuperacao = null;
      this.rateLimiter.intervalMs = this.rateIntervalMs;
      this.msgLimiter.intervalMs = LIMITE_MENSAGENS.intervalMs;
      if (fs0.historico[0] && !fs0.historico[0].recuperadoEm) fs0.historico[0].recuperadoEm = agora;
      this.log(`[Anti-Flood] Ritmo normal reposto: ${this.uploadWorkers} workers e ${this.rateIntervalMs} ms entre pedidos.`);
      return null;
    }
    return { workers, max: this.uploadWorkers };
  }

  uploadWorkersEfetivos() {
    const rec = this._atualizarRecuperacao();
    return rec ? Math.max(1, rec.workers) : this.uploadWorkers;
  }

  /** Segundos que faltam da pausa pedida pelo Telegram (0 = sem pausa). */
  pausaFloodSeg() {
    this._atualizarRecuperacao();
    return this.floodState.active ? Math.max(0, Math.ceil((this.floodState.cooldownUntil - Date.now()) / 1000)) : 0;
  }

  /** Espera que acabe a pausa de FloodWait (para as partes seguintes de um ficheiro grande não o deitarem fora). */
  async esperarPausaFlood(maxMs = 20 * 60 * 1000) {
    const limite = Date.now() + maxMs;
    while (this.pausaFloodSeg() > 0 && Date.now() < limite) await new Promise((r) => setTimeout(r, 500));
  }

  /**
   * Resumo para a caixa de transferências: null quando não há nada a mostrar (sem pausa, sem
   * recuperação e sem FloodWait nos últimos 10 minutos).
   */
  floodResumo() {
    const rec = this._atualizarRecuperacao();
    const ult = this.floodState.historico[0] || null;
    const pausaSeg = this.pausaFloodSeg();
    const recente = ult && Date.now() - ult.em < 10 * 60 * 1000;
    const lp = this.floodState.premium;
    const limitado = lp && Date.now() - lp.ultimo < 10 * 60 * 1000 ? { desde: lp.desde, vezes: lp.vezes, segundos: lp.segundos } : null;
    if (!pausaSeg && !rec && !recente && !limitado) return null;
    // Pausa só do limite Premium (curta e repetida): sem contagem ⏳, fica a linha calma do limite.
    const pausaPremium = !!limitado && !(ult && Date.now() - ult.em < (ult.pausaSeg + 5) * 1000);
    return { pausaSeg: pausaPremium ? 0 : pausaSeg, recuperando: pausaSeg ? null : rec, ultimo: recente ? ult : null, limitadoPremium: limitado };
  }

  applyRate(cfgRate) {
    const rt = normalizarRate(cfgRate);
    this.rateIntervalMs = rt.intervalMs;
    this.rateBurst = rt.burst;
    this.uploadWorkers = rt.workers;
    this.rateLimiter = new RateLimiter(rt);
    if (this.floodState.recuperacao) this.rateLimiter.intervalMs = rt.intervalMs * 2;
  }

  rateInfo() {
    const rec = this._atualizarRecuperacao();
    return {
      intervalMs: this.rateIntervalMs,
      burst: this.rateBurst,
      workers: this.uploadWorkers,
      workersEffective: this.uploadWorkersEfetivos(),
      flood: {
        active: this.floodState.active,
        lastSeconds: this.floodState.lastSeconds || 0,
        count: this.floodState.count || 0,
        cooldownRemainingSec: this.pausaFloodSeg(),
        recuperando: rec,
        intervaloEfetivoMs: this.rateLimiter.intervalMs,
        historico: this.floodState.historico.slice(0, 5),
        limitadoPremium: this.floodState.premium && Date.now() - this.floodState.premium.ultimo < 10 * 60 * 1000
          ? { vezes: this.floodState.premium.vezes, segundos: this.floodState.premium.segundos } : null,
      },
    };
  }

  sessionString() { return this.client.session.save(); }

  async connect() { await this.client.connect(); }

  /** Troca o proxy (ou volta à ligação direta) sem reiniciar o Teldra: religa o cliente pelo caminho novo.
   *  As ligações às outras DCs (descargas) fecham-se e reabrem-se sozinhas pelo proxy novo. */
  async aplicarProxy(servidor) {
    const op = proxyTg.opcoesGramjs(servidor || null);
    const c = this.client;
    c._proxy = op.proxy;
    c.networkSocket = op.networkSocket || PromisedNetSockets;
    const mt = !!(op.proxy && op.proxy.MTProxy);
    c._connection = mt ? ConnectionTCPMTProxyAbridged : ConnectionTCPFull;
    if (c._initRequest) c._initRequest.proxy = mt ? new Api.InputClientProxy({ address: op.proxy.ip, port: op.proxy.port }) : undefined;
    this.proxy = servidor || null;
    try { await c.disconnect(); } catch {}
    return await c.connect();
  }

  /** true = logado; false = sessão encerrada pelo Telegram; lança erro se for problema de rede. */
  async sessaoValida() {
    try { await this.client.invoke(new Api.updates.GetState()); return true; }
    catch (e) {
      if (/AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/.test(e.errorMessage || '')) return false;
      throw e;
    }
  }

  async isAuthorized() {
    try { return await this.client.checkAuthorization(); } catch { return false; }
  }

  async me() {
    const u = await this.client.getMe();
    return { id: String(u.id), name: [u.firstName, u.lastName].filter(Boolean).join(' '), username: u.username || '', phone: u.phone || '' };
  }

  // ---------- Login em etapas (a interface pede telefone, código, senha 2FA) ----------
  async sendCode(phone) {
    const r = await this.client.sendCode({ apiId: this.apiId, apiHash: this.apiHash }, phone);
    this._login = { phone, hash: r.phoneCodeHash };
    return { viaApp: r.isCodeViaApp };
  }

  async signIn(code) {
    if (!this._login) throw new Error('Peça o código primeiro');
    try {
      const r = await this.client.invoke(new Api.auth.SignIn({
        phoneNumber: this._login.phone, phoneCodeHash: this._login.hash, phoneCode: String(code).trim(),
      }));
      if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('Esse número não tem conta no Telegram. Crie a conta no app do Telegram primeiro.');
      return { needPassword: false };
    } catch (e) {
      if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true };
      throw e;
    }
  }

  /**
   * Login por QR Code (igual ao Telegram Desktop/TeleDrive). Chama onQr(url, expiraEm) a cada token novo.
   * Resolve {needPassword} quando o usuário escaneia; rejeita se cancelado.
   */
  async qrLogin(onQr, cancel) {
    const creds = { apiId: this.apiId, apiHash: this.apiHash };
    let scanned = false;
    let wake = null;
    const handler = (u) => { if (u instanceof Api.UpdateLoginToken) { scanned = true; if (wake) wake(); } };
    this.client.addEventHandler(handler);
    const exportar = () => this.client.invoke(new Api.auth.ExportLoginToken({ apiId: creds.apiId, apiHash: creds.apiHash, exceptIds: [] }));
    const tratar = async (r) => {
      if (r instanceof Api.auth.LoginTokenMigrateTo) {
        await this.client._switchDC(r.dcId);
        r = await this.client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
      }
      if (r instanceof Api.auth.LoginTokenSuccess) return { done: true };
      return { done: false, token: r };
    };
    try {
      while (!cancel.cancelled) {
        let r;
        try { r = await exportar(); }
        catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        const t = await tratar(r);
        if (t.done) return { needPassword: false };
        const tok = t.token;
        const url = 'tg://login?token=' + Buffer.from(tok.token).toString('base64url');
        onQr(url, tok.expires * 1000);
        // espera escanear, expirar (renova) ou cancelar
        const ms = Math.max(5000, Math.min(tok.expires * 1000 - Date.now() - 2000, 30000));
        await new Promise((res) => { wake = res; cancel.wake = res; setTimeout(res, ms); });
        wake = null;
        if (scanned) {
          scanned = false;
          try {
            const t2 = await tratar(await exportar());
            if (t2.done) return { needPassword: false };
          } catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        }
      }
      throw Object.assign(new Error('Login por QR cancelado'), { cancelled: true });
    } finally {
      this.client.removeEventHandler(handler);
    }
  }

  async checkPassword(password) {
    const pwd = await this.client.invoke(new Api.account.GetPassword());
    const srp = await computeCheck(pwd, password);
    await this.client.invoke(new Api.auth.CheckPassword({ password: srp }));
    return true;
  }

  async logout() {
    try { await this.client.invoke(new Api.auth.LogOut()); } catch {}
  }

  // ---------- Canal privado ----------
  /** Usa o canal salvo, procura um existente (marcado) ou cria um novo. */
  async ensureChannel(saved) {
    if (saved && saved.id && saved.hash) {
      this.peer = new Api.InputPeerChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) });
      try {
        await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) })] }));
        return { ...saved, created: false };
      } catch (e) { this.log('Canal salvo inválido, procurando...', e.message); this.peer = null; }
    }
    // procura nos diálogos um canal criado pelo app
    for await (const d of this.client.iterDialogs({ limit: 500 })) {
      const ent = d.entity;
      if (ent instanceof Api.Channel && ent.creator && ent.title === CHANNEL_TITLE) {
        try {
          const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: ent }));
          if ((full.fullChat.about || '').includes(CHANNEL_MARK)) {
            this.peer = new Api.InputPeerChannel({ channelId: ent.id, accessHash: ent.accessHash });
            return { id: ent.id.toString(), hash: ent.accessHash.toString(), title: ent.title, created: false };
          }
        } catch {}
      }
    }
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: CHANNEL_TITLE,
      about: `Armazenamento da unidade Xerife TeleDisco. Não apague as mensagens daqui. ${CHANNEL_MARK}`,
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    this.peer = new Api.InputPeerChannel({ channelId: ch.id, accessHash: ch.accessHash });
    return { id: ch.id.toString(), hash: ch.accessHash.toString(), title: ch.title, created: true };
  }

  // ---------- Envio ----------
  /** Envia um arquivo local como documento. Retorna {msgId, size}. */
  async uploadFile(localPath, displayName, caption, onProgress, ref) {
    // Pausa curta (até 60 s, ex.: limite Premium): espera por ela em vez de recusar o ficheiro.
    if (this.floodState.active && (this.floodState.cooldownUntil || 0) - Date.now() <= 60000) await this.esperarPausaFlood(65000);
    if (this.floodState.active && Date.now() < (this.floodState.cooldownUntil || 0)) {
      const resta = Math.ceil(((this.floodState.cooldownUntil || 0) - Date.now()) / 1000);
      throw Object.assign(new Error(`Telegram em cooldown anti-FloodWait: tenta de novo dentro de ${resta}s.`), { code: 'EBUSY' });
    }
    const size = fs.statSync(localPath).size;
    const file = new CustomFile(displayName || path.basename(localPath), size, localPath);
    // Vigia: o gramJS pode ficar à espera para sempre numa ligação morta (caso real 15/12: um MP4 parado a 44 MB e
    // a sincronização encravada, nem «Cancelar já» a soltava). Sem progresso durante ENVIO_PARADO_MS (fora das
    // pausas do Telegram), desiste com ETIMEDOUT; se o envio abandonado ainda acabar, a mensagem é apagada.
    const peer = ref ? this._peerDe(ref) : this.peer;
    let ultimo = Date.now(), abandonado = false, vigia = null;
    // onProgress may throw to cancel (✕ in the panel). Never let that escape inside gramJS's workers
    // (it crashed the whole Teldra, 18/12): mark the callback cancelled, gramJS then stops with
    // USER_CANCELED at the next piece, and the upload fails with the caller's own error.
    let erroDoProgresso = null;
    const progresso = (p) => {
      ultimo = Date.now();
      if (progresso.isCanceled || !onProgress) return;
      try { onProgress(Number(p)); } catch (e) { erroDoProgresso = e; progresso.isCanceled = true; }
    };
    const envio = this.client.sendFile(peer, {
      file,
      caption: (caption || '').slice(0, 1024),
      forceDocument: true,
      workers: this.uploadWorkersEfetivos(),
      progressCallback: progresso,
    });
    const parado = new Promise((_, reject) => {
      vigia = setInterval(() => {
        if (this.floodState.active && Date.now() < (this.floodState.cooldownUntil || 0)) { ultimo = Date.now(); return; }
        if (Date.now() - ultimo < (this.envioParadoMs || 120000)) return;
        abandonado = true;
        reject(Object.assign(new Error(`o envio parou (sem progresso há ${Math.round((Date.now() - ultimo) / 1000)} s): ligação ao Telegram presa`), { code: 'ETIMEDOUT' }));
      }, 5000);
    });
    envio.then((m) => {
      if (!abandonado || !m) return;
      this.client.deleteMessages(peer, [m.id], { revoke: true }).then(() => { if (typeof this.log === 'function') this.log(`[Envio] "${displayName}": o envio abandonado acabou por chegar; apaguei a mensagem duplicada.`); }, () => {});
    }, () => {});
    let msg;
    try { msg = await Promise.race([envio, parado]); }
    catch (e) { if (erroDoProgresso) throw erroDoProgresso; throw e; }
    finally { clearInterval(vigia); }
    if (erroDoProgresso) {
      // Cancelled while the last piece was going: the message arrived anyway; take it back.
      this.client.deleteMessages(peer, [msg.id], { revoke: true }).catch(() => {});
      throw erroDoProgresso;
    }
    this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msg.id, { msg, at: Date.now() });
    return { msgId: msg.id, size };
  }

  /**
   * Like uploadFile, but the bytes come from `ler(n)` in order (e.g. straight from the upload the panel
   * is sending), so nothing is written to disk. Same pieces, workers, Limites de Taxa and stall watchdog
   * as gramJS's own uploader; `size` must be exact. Pieces already read are kept in memory until sent,
   * so a lost connection or a FloodWait repeats them without reading again.
   */
  async uploadSequencial(ler, size, displayName, caption, onProgress, ref) {
    if (this.floodState.active && (this.floodState.cooldownUntil || 0) - Date.now() <= 60000) await this.esperarPausaFlood(65000);
    if (this.floodState.active && Date.now() < (this.floodState.cooldownUntil || 0)) {
      const resta = Math.ceil(((this.floodState.cooldownUntil || 0) - Date.now()) / 1000);
      throw Object.assign(new Error(`Telegram em cooldown anti-FloodWait: tenta de novo dentro de ${resta}s.`), { code: 'EBUSY' });
    }
    const { generateRandomBytes, readBigIntFromBuffer, sleep } = require('telegram/Helpers');
    const { getAppropriatedPartSize } = require('telegram/Utils');
    const erros = require('telegram/errors');
    const peer = ref ? this._peerDe(ref) : this.peer;
    const nome = displayName || 'file';
    const fileId = readBigIntFromBuffer(generateRandomBytes(8), true, true);
    const isLarge = size > 10 * 1024 * 1024;
    const partSize = getAppropriatedPartSize(bigInt(size)) * 1024;
    const partCount = Math.max(1, Math.ceil(size / partSize));
    let ultimo = Date.now(), abandonado = false, vigia = null;
    const enviarPedacos = async () => {
      await this.client.getSender(this.client.session.dcId);
      let feitos = 0;
      for (let i = 0; i < partCount;) {
        if (abandonado) throw new Error('upload abandoned');
        const workers = Math.max(1, Math.min(this.uploadWorkersEfetivos(), partCount - i));
        const lote = [];
        for (let j = i; j < i + workers; j++) {
          const quer = Math.min(partSize, size - j * partSize);
          const bytes = await ler(quer);
          if (bytes.length !== quer) throw new Error('O ficheiro acabou antes do tamanho indicado');
          ultimo = Date.now();
          lote.push((async () => {
            for (;;) {
              let sender;
              try {
                sender = await this.client.getSender(this.client.session.dcId);
                await sender.send(isLarge
                  ? new Api.upload.SaveBigFilePart({ fileId, filePart: j, fileTotalParts: partCount, bytes })
                  : new Api.upload.SaveFilePart({ fileId, filePart: j, bytes }));
              } catch (err) {
                if (abandonado) throw err;
                if (sender && !sender.isConnected()) { await sleep(1000); continue; }
                if (err instanceof erros.FloodWaitError) { await sleep(err.seconds * 1000); continue; }
                throw err;
              }
              feitos++;
              ultimo = Date.now();
              if (onProgress) onProgress(feitos / partCount);
              return;
            }
          })());
        }
        await Promise.all(lote);
        i += lote.length;
      }
      const file = isLarge
        ? new Api.InputFileBig({ id: fileId, parts: partCount, name: nome })
        : new Api.InputFile({ id: fileId, parts: partCount, name: nome, md5Checksum: '' });
      return this.client.sendFile(peer, { file, caption: (caption || '').slice(0, 1024), forceDocument: true });
    };
    const envio = enviarPedacos();
    const parado = new Promise((_, reject) => {
      vigia = setInterval(() => {
        if (this.floodState.active && Date.now() < (this.floodState.cooldownUntil || 0)) { ultimo = Date.now(); return; }
        if (Date.now() - ultimo < (this.envioParadoMs || 120000)) return;
        abandonado = true;
        reject(Object.assign(new Error(`o envio parou (sem progresso há ${Math.round((Date.now() - ultimo) / 1000)} s): ligação ao Telegram presa`), { code: 'ETIMEDOUT' }));
      }, 5000);
    });
    envio.then((m) => {
      if (!abandonado || !m) return;
      this.client.deleteMessages(peer, [m.id], { revoke: true }).then(() => { if (typeof this.log === 'function') this.log(`[Envio] "${nome}": o envio abandonado acabou por chegar; apaguei a mensagem duplicada.`); }, () => {});
    }, () => {});
    let msg;
    try { msg = await Promise.race([envio, parado]); } catch (e) { abandonado = true; throw e; } finally { clearInterval(vigia); }
    this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msg.id, { msg, at: Date.now() });
    return { msgId: msg.id, size };
  }

  /** Envia um Buffer em memória como documento (usado para teledrive.folders.json). */
  async uploadBuffer(buffer, displayName, caption, ref) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const file = new CustomFile(displayName, buf.length, '', buf);
    const msg = await this.client.sendFile(ref ? this._peerDe(ref) : this.peer, {
      file,
      caption: (caption || '').slice(0, 1024),
      forceDocument: true,
    });
    this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msg.id, { msg, at: Date.now() });
    return { msgId: msg.id, size: buf.length };
  }

  /** Edita apenas a legenda de uma mensagem existente (renomear/mover/lixo td1: sem reenviar bytes). */
  async editCaption(msgId, caption, ref) {
    const peer = ref ? this._peerDe(ref) : this.peer;
    await this.client.editMessage(peer, {
      message: Number(msgId),
      text: String(caption || '').slice(0, 1024),
    });
    const pre = ref ? `${ref.type}${ref.id || ''}` : 'tdc';
    this._msgCache.delete(pre + ':' + msgId);
  }

  /** Mensagens com a cópia da chave do TeleDrive (teledrive.keybackup / #teledrive-keybackup), mais recente primeiro. */
  /**
   * Cópias da chave (teledrive.keybackup) no canal, a mais recente primeiro. A pesquisa do Telegram
   * demora a indexar canais novos (a cópia acabada de enviar não aparece), por isso junta também as
   * mensagens já conhecidas (`ids`: vistas na varredura ou enviadas agora) e, se ainda não houver
   * nenhuma, percorre o histórico do canal (até `historico` mensagens).
   */
  async procurarCopiasChave(ref, { ids = [], historico = 3000, teldra = false } = {}) {
    const peer = this._peerDe(ref);
    // teldra: cópias da Chave Teldra (chave própria de um disco), que têm outro nome e outra legenda.
    const nome = teldra ? 'teldra.keybackup' : 'teledrive.keybackup';
    const marca = teldra ? '#teldra-keybackup' : '#teledrive-keybackup';
    // Cópia da chave própria do disco feita pelo TeleDrive 1.8+: documento teledrive.keybackup com
    // "#teledrive-keybackup #drivekey" na legenda. Conta como Chave Teldra, nunca como Chave TeleDrive.
    const ehDoDisco = (m) => !!(m && m.media && m.media.document && String(m.message || '').startsWith('#teledrive-keybackup') && String(m.message || '').includes('#drivekey'));
    const eCopia = (m) => {
      if (!m) return false;
      // A cópia da Chave Teldra é uma mensagem de texto (o TeleDrive só lista documentos e média).
      if (teldra) return (!m.media && String(m.message || '').startsWith(marca)) || ehDoDisco(m);
      if (!m.media || !m.media.document || ehDoDisco(m)) return false;
      const info = infoMidia(m);
      return (info && String(info.name || '').toLowerCase() === nome) || String(m.message || '').startsWith(marca);
    };
    const achadas = new Map();
    const juntar = (lista) => { for (const m of lista || []) if (eCopia(m)) achadas.set(m.id, m); };
    juntar(await this.client.getMessages(peer, { limit: 50, search: marca }));
    if (teldra) { try { juntar(await this.client.getMessages(peer, { limit: 50, search: '#drivekey' })); } catch {} }
    const conhecidos = [...new Set(ids)].filter((x) => Number.isInteger(x) && x > 0 && !achadas.has(x));
    if (conhecidos.length) { try { juntar(await this.client.getMessages(peer, { ids: conhecidos })); } catch {} }
    if (!achadas.size && historico > 0) {
      let vistos = 0;
      for await (const m of this.client.iterMessages(peer, { limit: historico })) {
        vistos++;
        if (eCopia(m)) achadas.set(m.id, m);
      }
      if (achadas.size && typeof this.log === 'function') this.log(`[Telegram] Cópia da chave encontrada no histórico (${vistos} mensagens); a pesquisa do Telegram ainda não a tinha.`);
    }
    return [...achadas.values()].sort((a, b) => b.id - a.id);
  }

  /**
   * Guarda a cópia de uma chave (bytes TDKB) como mensagem de texto: a marca na primeira linha e o Base64
   * na segunda. O TeleDrive não mostra mensagens de texto na lista de ficheiros, por isso não a apaga.
   * Confirma que a mensagem ficou no canal com o mesmo texto. Devolve { msgId }.
   */
  async enviarCopiaChaveTexto(ref, blob, marca = '#teldra-keybackup') {
    const peer = this._peerDe(ref);
    const texto = `${marca}\n${Buffer.from(blob).toString('base64')}`;
    const msg = await this.client.sendMessage(peer, { message: texto, silent: true });
    const [lida] = await this.client.getMessages(peer, { ids: [msg.id] });
    if (!lida || String(lida.message || '') !== texto) throw new Error('O Telegram não confirmou a cópia da chave.');
    return { msgId: msg.id };
  }

  /**
   * Text messages of the channel that start with `marca` (recovery codes, device-to-device transfers),
   * newest first. Telegram search is slow to index new messages, so it also reads the newest
   * `recentes` messages and the ids already known (`ids`).
   */
  async procurarTextosChave(ref, marca, { ids = [], recentes = 300 } = {}) {
    const peer = this._peerDe(ref);
    const ok = (m) => m && !m.media && String(m.message || '').startsWith(marca);
    const achadas = new Map();
    const juntar = (lista) => { for (const m of lista || []) if (ok(m)) achadas.set(m.id, m); };
    try { juntar(await this.client.getMessages(peer, { limit: 50, search: marca })); } catch {}
    const conhecidos = [...new Set(ids)].filter((x) => Number.isInteger(x) && x > 0 && !achadas.has(x));
    if (conhecidos.length) { try { juntar(await this.client.getMessages(peer, { ids: conhecidos })); } catch {} }
    if (recentes > 0) {
      try { for await (const m of this.client.iterMessages(peer, { limit: recentes })) if (ok(m)) achadas.set(m.id, m); } catch {}
    }
    return [...achadas.values()].sort((a, b) => b.id - a.id);
  }

  /** Plain text message to a disk's channel (key request / reply). Returns { msgId }. */
  async enviarTexto(ref, texto) {
    const msg = await this.client.sendMessage(this._peerDe(ref), { message: String(texto), silent: true });
    return { msgId: msg.id };
  }

  /** The newest `n` messages of the channel that are text starting with `marca` (one request), newest first. */
  async textosRecentes(ref, marca, n = 20) {
    const msgs = await this.client.getMessages(this._peerDe(ref), { limit: n });
    return (msgs || []).filter((m) => m && !m.media && String(m.message || '').startsWith(marca)).sort((a, b) => b.id - a.id);
  }

  /** Bytes de uma cópia da chave: de um documento (teledrive.keybackup) ou de uma mensagem de texto. */
  async lerCopiaChave(m) {
    if (m && m.media && m.media.document) return this.downloadMessage(m);
    const linhas = String((m && m.message) || '').split(/\r?\n/);
    return Buffer.from(linhas.slice(1).join('').replace(/\s+/g, ''), 'base64');
  }

  /** Baixa o conteúdo completo de uma mensagem pequena (ex.: teledrive.folders.json). */
  async downloadMessage(msg) {
    const data = await this.client.downloadMedia(msg, {});
    return Buffer.from(data || []);
  }

  async deleteMessages(ids, ref) {
    const list = [...new Set(ids)].filter((x) => Number.isInteger(x));
    if (ref && ref.type !== 'channel') return; // só apaga nos canais do TeleDisco
    const canal = ref ? new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }) : this.peer;
    const pre = ref ? `channel${ref.id}` : 'tdc';
    for (let i = 0; i < list.length; i += 100) {
      const slice = list.slice(i, i + 100);
      await this.client.invoke(new Api.channels.DeleteMessages({ channel: canal, id: slice }));
      slice.forEach((id) => this._msgCache.delete(pre + ':' + id));
    }
  }

  // ---------- Pastas = canais privados ----------
  async criarCanal(titulo) {
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: String(titulo).slice(0, 128),
      about: 'Pasta da unidade Xerife TeleDisco. O que você enviar aqui aparece na pasta do computador. #teledisco-pasta',
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    return { type: 'channel', id: ch.id.toString(), hash: ch.accessHash.toString() };
  }

  async renomearCanal(ref, titulo) {
    await this.client.invoke(new Api.channels.EditTitle({ channel: new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }), title: String(titulo).slice(0, 128) }));
  }

  /** Encaminha mensagens (sem reenviar o arquivo). Retorna os novos ids na mesma ordem. */
  async encaminhar(deRef, ids, paraRef) {
    const r = await this.client.forwardMessages(this._peerDe(paraRef), { messages: ids, fromPeer: deRef ? this._peerDe(deRef) : this.peer, dropAuthor: true, silent: true });
    return ids.map((_, i) => (r[i] && r[i].id) || null);
  }

  /** Para cada id, true se a mensagem ainda existe com arquivo. */
  async mensagensExistem(ref, ids) {
    const msgs = await this.client.getMessages(this._peerDe(ref), { ids });
    return ids.map((_, i) => !!(msgs[i] && msgs[i].media && !(msgs[i] instanceof Api.MessageEmpty)));
  }

  async canalExiste(ref) {
    try {
      const r = await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) })] }));
      const c = r.chats && r.chats[0];
      return !!c && !(c instanceof Api.ChannelForbidden) && !c.left;
    } catch (e) {
      const m = e.errorMessage || '';
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA/.test(m)) return false;
      return true; // erro de rede: na dúvida, não mexe
    }
  }

  // ---------- Gestão de canais (discos) ao estilo do TeleDrive ----------
  /** Canais de transmissão da conta (com criador/publico) e a descrição dos que são seus e privados. Usado por src/canais.js. */
  async canaisProprios() {
    const lista = [];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || e.left) continue;
      lista.push({
        id: e.id.toString(), hash: (e.accessHash || 0).toString(), title: e.title || '',
        criador: !!e.creator, publico: !!e.username,
      });
    }
    for (const c of lista) {
      if (!c.criador || c.publico) { c.about = null; continue; }
      try {
        const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: this._inputCanal(c) }));
        c.about = (full.fullChat && full.fullChat.about) || '';
      } catch { c.about = null; }
    }
    return lista;
  }

  _inputCanal(ref) {
    return new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
  }

  /** Cria um canal de transmissão privado com título e descrição dados (como createNewSupergroupChat isChannel=true). */
  async criarCanalComDescricao(titulo, descricao) {
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: String(titulo).slice(0, 128), about: String(descricao || ''), broadcast: true, megagroup: false,
    }));
    const ch = (res && Array.isArray(res.chats) ? res.chats : []).find((c) => c instanceof Api.Channel);
    if (!ch) throw new Error('O Telegram não devolveu o canal recém-criado.');
    return { type: 'channel', id: ch.id.toString(), hash: (ch.accessHash || 0).toString(), title: ch.title || titulo };
  }

  async descricaoCanal(ref) {
    const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: this._inputCanal(ref) }));
    return (full.fullChat && full.fullChat.about) || '';
  }

  async definirDescricaoCanal(ref, descricao) {
    await this.client.invoke(new Api.messages.EditChatAbout({ peer: this._peerDe(ref), about: String(descricao || '') }));
  }

  /**
   * Fixa no canal uma mensagem de texto a explicar que é um disco. Não repete: se a mensagem
   * fixada já tiver `marcaTexto`, não faz nada. Mensagens de texto não são ficheiros do disco.
   */
  async fixarAviso(ref, texto, marcaTexto) {
    const peer = this._peerDe(ref);
    try {
      const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: this._inputCanal(ref) }));
      const pid = full.fullChat && full.fullChat.pinnedMsgId;
      if (pid) {
        const [m] = await this.client.getMessages(peer, { ids: [pid] });
        if (m && String(m.message || '').includes(marcaTexto)) {
          // Já é o nosso aviso: se estiver noutra língua, edita-o no sítio (não cria outra mensagem)
          if (String(m.message) === String(texto)) return false;
          if (m.out !== false) { await this.client.invoke(new Api.messages.EditMessage({ peer, id: pid, message: String(texto) })); return true; }
          return false;
        }
      }
    } catch {}
    const msg = await this.client.sendMessage(peer, { message: String(texto), silent: true });
    await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer, id: msg.id, silent: true }));
    return true;
  }

  /** Apaga o canal no Telegram, para todos. IRREVERSÍVEL. */
  async apagarCanal(ref) {
    await this.client.invoke(new Api.channels.DeleteChannel({ channel: this._inputCanal(ref) }));
  }

  /** Canais privados (não grupos) criados por você, menos o canal principal do TeleDisco. */
  async meusCanais() {
    const principal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || !e.creator || e.username || e.left) continue;
      if (e.id.toString() === principal) continue;
      lista.push({ id: e.id.toString(), hash: e.accessHash.toString(), title: e.title || 'Canal' });
    }
    return lista;
  }

  /** Todas as mensagens com arquivo de um canal, com id > minId. Gera {msg, info}. */
  /** Mensagens com ficheiro pelos números (um só pedido), no mesmo formato de varrerCanal. */
  async mensagensPorIds(ids, ref) {
    const lista = [...new Set(ids || [])].filter((x) => Number.isInteger(x));
    if (!lista.length) return [];
    const msgs = await this.client.getMessages(this._peerDe(ref), { ids: lista });
    return (msgs || []).filter((m) => m && m.media).map((msg) => ({ msg, info: infoMidia(msg) }));
  }

  /**
   * Avisos em tempo real do Telegram sobre os canais (apagar, editar legenda, mensagem nova), para os
   * apagamentos e mudanças feitos noutro aparelho chegarem ao PC sem reler o canal. Um só vigia por ligação.
   * aoEvento({ tipo: 'apagadas', canalId, ids } | { tipo: 'editada'|'nova', canalId, id, legenda, info })
   */
  vigiarCanais(aoEvento) {
    this._aoEventoCanal = aoEvento;
    if (this._vigiaCanais) return;
    this._vigiaCanais = (u) => {
      try {
        const f = this._aoEventoCanal;
        if (!f || !u) return;
        if (u instanceof Api.UpdateDeleteChannelMessages) {
          f({ tipo: 'apagadas', canalId: String(u.channelId), ids: (u.messages || []).map(Number) });
          return;
        }
        const nova = u instanceof Api.UpdateNewChannelMessage;
        if (!nova && !(u instanceof Api.UpdateEditChannelMessage)) return;
        const msg = u.message;
        const canalId = msg && msg.peerId && msg.peerId.channelId;
        if (!msg || canalId === undefined || canalId === null || !msg.id) return;
        f({ tipo: nova ? 'nova' : 'editada', canalId: String(canalId), id: Number(msg.id), legenda: msg.message || '', info: msg.media ? infoMidia(msg) : null });
      } catch {}
    };
    this.client.addEventHandler(this._vigiaCanais);
  }

  /** Mensagens com ficheiro cujo texto ou nome tem `texto` (pesquisa do Telegram, 1 pedido), no formato de varrerCanal. */
  async procurarNoCanal(ref, texto, limite = 20) {
    const msgs = await this.client.getMessages(this._peerDe(ref), { search: String(texto), limit: limite });
    return (msgs || []).filter((m) => m && m.media).map((msg) => ({ msg, info: infoMidia(msg) }));
  }

  /** `esperaSeg` = pausa entre páginas de 100 mensagens (1 s; a releitura em segundo plano usa mais). */
  async *varrerCanal(ref, minId, esperaSeg = 1) {
    for await (const msg of this.client.iterMessages(this._peerDe(ref), { minId: minId || 0, waitTime: esperaSeg })) {
      if (!msg) continue;
      if (!msg.media) {
        // A cópia da Chave Teldra é texto: passa à ponte só para ela saber que o canal a tem.
        if (String(msg.message || '').startsWith('#teldra-keybackup')) yield { msg, info: null };
        continue;
      }
      yield { msg, info: infoMidia(msg) };
    }
  }

  // ---------- Leitura ----------
  /** InputPeer de uma conversa (ref salvo no índice) ou o canal do TeleDisco. */
  _peerDe(ref) {
    if (!ref) return this.peer;
    if (ref.type === 'self') return new Api.InputPeerSelf();
    if (ref.type === 'channel') return new Api.InputPeerChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    if (ref.type === 'chat') return new Api.InputPeerChat({ chatId: bigInt(ref.id) });
    if (ref.type === 'user') return new Api.InputPeerUser({ userId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    throw new Error('Conversa desconhecida');
  }

  /** Aceita o número da mensagem (canal do TeleDisco) ou a parte do índice {msgId, chat, thumb}. */
  async _message(part, fresh) {
    const ref = typeof part === 'object' ? part.chat : null;
    const msgId = typeof part === 'object' ? part.msgId : part;
    const ck = (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msgId;
    const c = this._msgCache.get(ck);
    if (!fresh && c && Date.now() - c.at < 30 * 60 * 1000) return c.msg;
    const [msg] = await this.client.getMessages(this._peerDe(ref), { ids: [msgId] });
    if (!msg || !msg.media || !(msg.media.document || msg.media.photo)) {
      // Apagada noutro aparelho: avisa quem gere o índice para o ficheiro deixar de aparecer.
      if ((!msg || msg.className === 'MessageEmpty') && typeof this.aoSumirMensagem === 'function') { try { this.aoSumirMensagem(ref, msgId); } catch {} }
      throw Object.assign(new Error(`Mensagem ${msgId} não encontrada (foi apagada no Telegram?)`), { code: 'ENOENT', msgId });
    }
    this._msgCache.set(ck, { msg, at: Date.now() });
    return msg;
  }

  _localizacao(msg, part) {
    if (msg.media.document) {
      const doc = msg.media.document;
      return { dcId: doc.dcId, loc: new Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: '' }) };
    }
    const ph = msg.media.photo;
    const thumb = (typeof part === 'object' && part.thumb) || maiorFoto(ph).type;
    return { dcId: ph.dcId, loc: new Api.InputPhotoFileLocation({ id: ph.id, accessHash: ph.accessHash, fileReference: ph.fileReference, thumbSize: thumb }) };
  }

  async _getChunk(part, offset, state) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const msg = await this._message(part, attempt > 0 && state.refRefresh);
        const { dcId: dcDoc, loc } = this._localizacao(msg, part);
        const dcId = state.dcId || dcDoc;
        const sender = await this.client.getSender(dcId);
        const r = await this.client.invokeWithSender(new Api.upload.GetFile({
          location: loc,
          offset: bigInt(offset),
          limit: CHUNK,
          precise: false,
          cdnSupported: false,
        }), sender);
        this._registarDescarga(r.bytes.length);
        velocimetro.recebido(r.bytes.length); // bandeja: velocidade de receção
        return Buffer.from(r.bytes);
      } catch (e) {
        const m = e.errorMessage || '';
        if (e.code === 'ENOENT') throw e;
        if (m.startsWith('FILE_REFERENCE')) { state.refRefresh = true; continue; }
        if (e.newDc || m.startsWith('FILE_MIGRATE')) { state.dcId = e.newDc; continue; }
        if (e.seconds && this.floodState) this._floodLeitura(e.seconds, 'GetFile'); // esperava em silêncio: um vídeo parado não tinha explicação no registo
        if (e.seconds) { await new Promise((r) => setTimeout(r, Math.min(e.seconds, 30) * 1000)); continue; }
        if (attempt < 4) { await new Promise((r) => setTimeout(r, 500 * (attempt + 1))); continue; }
        throw e;
      }
    }
    throw new Error('Falha ao baixar trecho');
  }

  // ---------- Velocidade de descarga (aviso dos vídeos pesados e medição nas Definições) ----------
  _registarDescarga(n) {
    const agora = Date.now();
    const j = this._janelaDesc || (this._janelaDesc = []);
    j.push({ t: agora, n });
    while (j.length && agora - j[0].t > 15000) j.shift();
    const bytes = j.reduce((a, x) => a + x.n, 0);
    const span = (agora - j[0].t) / 1000;
    // Só conta como medição com uns MB a correr (um pedaço solto não diz nada)
    if (bytes >= 4 * CHUNK && span >= 2) this._ultimaVel = { mbs: bytes / CHUNK / span, em: agora };
  }
  /** MB/s: a medida nas Definições (se houver) e a última vista em leituras contínuas. */
  velocidadeDescarga() {
    return { ultima: this._ultimaVel || null };
  }
  /**
   * Medição: lê o mesmo ficheiro com 1, 2, 4 e 8 pedidos de 1 MB em paralelo (cada nível numa zona diferente,
   * fora da cache), com uma pausa entre níveis. Diz se pedir mais pedaços ao mesmo tempo dá mais velocidade.
   */
  // ---------- Cache de carregamento (prévias) ----------
  _chavePrev(part) {
    const ref = typeof part === 'object' ? part.chat : null;
    const id = typeof part === 'object' ? part.msgId : part;
    return (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + id + (part && part.thumb ? ':' + part.thumb : '');
  }

  /** O 1º trecho de todo arquivo e o último (se o tamanho é conhecido) ficam guardados em disco. */
  _cacheavel(part, offset) {
    if (!this.previas) return false;
    if (offset === 0) return true;
    const size = typeof part === 'object' ? part.size : 0;
    if (size && offset === Math.floor((size - 1) / CHUNK) * CHUNK) return true;
    const r = this._regioes.get(this._chavePrev(part));
    return !!r && r.has(offset);
  }

  /** Trechos com os ícones de um .exe (até 6 MB), a partir do 1º trecho. */
  _anotarRegiao(part, buf0) {
    const r = regiaoIconesPE(buf0);
    if (!r) return [];
    const size = typeof part === 'object' ? part.size : 0;
    const offs = [];
    for (let o = Math.floor(r.inicio / CHUNK) * CHUNK; o < r.inicio + r.tam && offs.length < 6; o += CHUNK) {
      if (o > 0 && (!size || o < size)) offs.push(o);
    }
    if (offs.length) this._regioes.set(this._chavePrev(part), new Set(offs));
    return offs;
  }

  async _trecho(part, offset, state) {
    if (this.previas) { const b = await this.previas.ler(this._chavePrev(part), offset); if (b) { if (offset === 0) this._anotarRegiao(part, b); return b; } }
    const buf = await this._getChunk(part, offset, state);
    if (offset === 0 && this.previas) this._anotarRegiao(part, buf);
    if (this._cacheavel(part, offset)) this.previas.gravar(this._chavePrev(part), offset, buf).catch(() => {});
    return buf;
  }

  /**
   * Os últimos pedaços lidos ficam uns instantes em memória. Depois de um salto, a imagem, o som e as legendas são lidos
   * por programas diferentes no mesmo sítio do filme: sem isto, cada um pedia ao Telegram os mesmos pedaços.
   */
  _pedaco(part, offset, state) {
    const rec = this._recentes || (this._recentes = new Map());
    const k = this._chavePrev(part) + '@' + offset;
    let p = rec.get(k);
    if (p) rec.delete(k); // volta a entrar como o mais recente
    else {
      p = this._trecho(part, offset, state);
      p.catch(() => { if (rec.get(k) === p) rec.delete(k); }); // um que falhou pede-se de novo
    }
    rec.set(k, p);
    while (rec.size > RECENTES) rec.delete(rec.keys().next().value);
    clearTimeout(this._recentesFim);
    this._recentesFim = setTimeout(() => rec.clear(), 60000); // parado há um minuto: liberta a memória
    this._recentesFim.unref?.();
    return p;
  }

  /**
   * Ao abrir uma pasta: busca de uma vez os dados das mensagens e baixa em segundo plano o começo
   * dos arquivos que o Windows lê para miniaturas/propriedades (fotos, vídeos, músicas, PDF, Office, .exe).
   */
  preaquecer(arquivos) {
    if (!this.previas) return;
    const RE = /\.(jpe?g|png|gif|webp|bmp|heic|tiff?|mp4|mkv|mov|avi|wmv|webm|m4v|3gp|mp3|m4a|flac|wav|ogg|opus|pdf|docx?|xlsx?|pptx?|exe|dll|epub|psd|zip|apk)$/i;
    const FIM = /\.(mp4|mov|m4v|3gp|mkv|webm|avi|pdf|docx|xlsx|pptx|epub|zip|apk)$/i; // índice/sumário no fim do arquivo
    const novos = [];
    for (const f of arquivos.slice(0, 300)) {
      if (!RE.test(f.path) || !f.parts || !f.parts.length) continue;
      // Partes cifradas: aquece os bytes guardados (ficam cifrados na cache; decifram-se só ao ler).
      const bruta = (p) => (p.enc ? { ...p, enc: false, size: p.guardado || p.size } : p);
      const pts = [{ part: bruta(f.parts[0]), o: 0 }];
      const ult = bruta(f.parts[f.parts.length - 1]);
      if (FIM.test(f.path) && ult.size > CHUNK) pts.push({ part: ult, o: Math.floor((ult.size - 1) / CHUNK) * CHUNK });
      for (const x of pts) {
        const k = this._chavePrev(x.part) + '@' + x.o;
        if (this._naFila.has(k)) continue;
        this._naFila.add(k);
        novos.push({ ...x, k });
      }
    }
    if (!novos.length) return;
    this._filaPrev = novos.concat(this._filaPrev).slice(0, 600); // pasta aberta agora tem prioridade
    this._aquecerMensagens(novos.map((x) => x.part)).catch(() => {}).finally(() => this._rodarFila());
  }

  async _aquecerMensagens(partes) {
    const grupos = new Map();
    for (const pt of partes) {
      const ref = pt.chat || null;
      const ck = (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + pt.msgId;
      const c = this._msgCache.get(ck);
      if (c && Date.now() - c.at < 30 * 60 * 1000) continue;
      const g = JSON.stringify(ref);
      if (!grupos.has(g)) grupos.set(g, { ref, ids: [] });
      grupos.get(g).ids.push(pt.msgId);
    }
    for (const { ref, ids } of grupos.values()) {
      for (let i = 0; i < ids.length; i += 100) {
        const lote = ids.slice(i, i + 100);
        const msgs = await this.client.getMessages(this._peerDe(ref), { ids: lote });
        msgs.forEach((m) => {
          if (m && m.media && (m.media.document || m.media.photo)) this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + m.id, { msg: m, at: Date.now() });
        });
      }
    }
  }

  _rodarFila() {
    while (this._trabalhando < 3 && this._filaPrev.length) {
      const x = this._filaPrev.shift();
      this._trabalhando++;
      (async () => {
        const buf = await this._trecho(x.part, x.o, {});
        if (x.o === 0) { // .exe: já busca também o pedaço onde ficam os ícones
          const extra = this._anotarRegiao(x.part, buf).map((o) => ({ part: x.part, o, k: this._chavePrev(x.part) + '@' + o }))
            .filter((y) => !this._naFila.has(y.k));
          extra.forEach((y) => this._naFila.add(y.k));
          this._filaPrev = extra.concat(this._filaPrev);
        }
      })().catch(() => {}).finally(() => { this._trabalhando--; this._naFila.delete(x.k); this._rodarFila(); });
    }
  }

  /** Lê bytes [start, end] (inclusivo) de uma parte. Gerador assíncrono de Buffers, com downloads em paralelo. */
  // calma: leitura que não pode atrasar as outras (legendas internas de um vídeo que está a dar). Pede menos
  // de cada vez e espera que as outras arranquem, no máximo ESPERA_CALMA_MS por pedaço para não parar de todo.
  async *readRange(part, start, end, vivo = null, calma = false) {
    if (end < start) return;
    const first = Math.floor(start / CHUNK) * CHUNK;
    const offsets = [];
    for (let o = first; o <= end; o += CHUNK) offsets.push(o);
    const state = {};
    const pending = [];
    let next = 0;
    // O Windows lê só o começo de dezenas de arquivos para montar ícones/miniaturas: 1 pedaço por vez
    // até ficar claro que é uma leitura contínua (cópia/vídeo), aí baixa 4 em paralelo.
    let paralelo = 1, lidos = 0;
    const pedir = async (o) => {
      for (const t = Date.now(); this._urgentes > 0 && Date.now() - t < ESPERA_CALMA_MS && (!vivo || vivo());) await new Promise((r) => setTimeout(r, 50));
      return vivo && !vivo() ? Buffer.alloc(0) : this._pedaco(part, o, state);
    };
    const launch = () => { while (pending.length < paralelo && next < offsets.length) {
      const o = offsets[next++];
      const p = calma ? pedir(o) : this._pedaco(part, o, state);
      if (!calma && next <= PEDACOS_URGENTES) {
        this._urgentes = (this._urgentes || 0) + 1;
        const chegou = () => { this._urgentes--; };
        p.then(chegou, chegou);
      }
      // Um pedaço adiantado pode falhar antes de chegar a sua vez (ou depois de o leitor fechar): sem isto o Node
      // dava o erro por não tratado e o servidor terminava. O `await p` abaixo continua a entregá-lo a quem lê.
      p.catch(() => {});
      pending.push({ o, p });
    } };
    launch();
    while (pending.length) {
      const { o, p } = pending.shift();
      let buf = await p;
      if (vivo && !vivo()) return; // quem pediu já se foi embora: não pede os pedaços seguintes
      if (++lidos >= 2) paralelo = calma ? PARALLEL / 2 : PARALLEL;
      launch();
      const s = Math.max(start - o, 0);
      const e = Math.min(end - o + 1, buf.length);
      if (s < e) yield buf.subarray(s, e);
      if (buf.length < CHUNK) break; // fim do arquivo
    }
  }

  // ---------- Sincronização: conversas e mídia ----------
  /** Mensagens Salvas + canais e grupos da conta (menos o canal do próprio TeleDisco). */
  async listarConversas() {
    const meuCanal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [{ key: 'self', title: 'Mensagens Salvas', kind: 'salvas', ref: { type: 'self' }, criador: true }];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (e instanceof Api.Channel) {
        if (e.left || e.id.toString() === meuCanal) continue;
        lista.push({ key: 'c' + e.id, title: e.title || 'Sem nome', kind: e.megagroup ? 'grupo' : 'canal', ref: { type: 'channel', id: e.id.toString(), hash: e.accessHash.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: !e.username });
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left || e.migratedTo) continue;
        lista.push({ key: 'g' + e.id, title: e.title || 'Sem nome', kind: 'grupo', ref: { type: 'chat', id: e.id.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: true });
      }
    }
    return lista;
  }

  /** Percorre fotos, vídeos, arquivos e músicas de uma conversa com id > minId. Gera {msg, info}. */
  async *varrerMidia(ref, minId) {
    const peer = ref.type === 'self' ? 'me' : this._peerDe(ref);
    const vistos = new Set();
    const filtros = [new Api.InputMessagesFilterPhotoVideo(), new Api.InputMessagesFilterDocument(), new Api.InputMessagesFilterMusic()];
    for (const filter of filtros) {
      for await (const msg of this.client.iterMessages(peer, { filter, minId: minId || 0, waitTime: 1 })) {
        if (!msg || vistos.has(msg.id)) continue;
        vistos.add(msg.id);
        yield { msg, info: infoMidia(msg) };
      }
    }
  }

  // ---------- Backup do índice dentro do próprio canal ----------
  async backupIndex(json, tmpDir) {
    const p = path.join(tmpDir, INDEX_FILE_NAME);
    fs.writeFileSync(p, JSON.stringify(json));
    const { msgId } = await this.uploadFile(p, INDEX_FILE_NAME, `${CHANNEL_MARK} índice rev ${json.rev}`);
    try { await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: this.peer, id: msgId, silent: true })); } catch {}
    try { fs.unlinkSync(p); } catch {}
    return msgId;
  }

  /** Procura o backup de índice mais recente no canal. Se for o mesmo de 'conhecido', não baixa. */
  async findLatestIndex(conhecido) {
    const msgs = await this.client.getMessages(this.peer, { limit: 30, search: INDEX_FILE_NAME });
    let best = null;
    for (const m of msgs) {
      const name = m.media?.document?.attributes?.find((a) => a.fileName)?.fileName;
      if (name !== INDEX_FILE_NAME) continue;
      if (!best || m.id > best.id) best = m;
    }
    if (!best) {
      const recent = await this.client.getMessages(this.peer, { limit: 30 });
      for (const m of recent) {
        const name = m.media?.document?.attributes?.find((a) => a.fileName)?.fileName;
        if (name !== INDEX_FILE_NAME) continue;
        if (!best || m.id > best.id) best = m;
      }
    }
    if (!best) return null;
    if (conhecido && best.id === conhecido) return { msgId: best.id, igual: true };
    const buf = await this.client.downloadMedia(best, {});
    const data = JSON.parse(Buffer.from(buf).toString('utf8'));
    return { msgId: best.id, data };
  }

  async disconnect() { try { await this.client.disconnect(); } catch {} }
}

function maiorFoto(ph) {
  let melhor = { type: 'x', size: 0 };
  for (const sz of ph.sizes || []) {
    if (sz instanceof Api.PhotoStrippedSize || sz instanceof Api.PhotoPathSize || sz instanceof Api.PhotoCachedSize) continue;
    const tam = sz.sizes ? Math.max(...sz.sizes) : sz.size || 0;
    if (sz.type && tam >= melhor.size) melhor = { type: sz.type, size: tam };
  }
  return melhor;
}

const EXT_MIME = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-flac': '.flac', 'audio/flac': '.flac', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf', 'application/zip': '.zip', 'application/vnd.android.package-archive': '.apk' };

function dataNome(msg) {
  const d = new Date((msg.date || 0) * 1000);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Nome, tamanho e tipo do arquivo de uma mensagem; null se não for arquivo (figurinha, GIF, voz, vídeo redondo). */
function infoMidia(msg) {
  const m = msg.media;
  if (!m) return null;
  if (m.photo && m.photo.sizes) {
    const f = maiorFoto(m.photo);
    if (!f.size) return null;
    return { name: `foto_${dataNome(msg)}_${msg.id}.jpg`, size: f.size, mime: 'image/jpeg', thumb: f.type };
  }
  const doc = m.document;
  if (!doc || !doc.attributes) return null;
  const at = (cls) => doc.attributes.find((a) => a instanceof cls);
  if (at(Api.DocumentAttributeSticker) || at(Api.DocumentAttributeAnimated)) return null;
  const audio = at(Api.DocumentAttributeAudio);
  if (audio && audio.voice) return null;
  const video = at(Api.DocumentAttributeVideo);
  if (video && video.roundMessage) return null;
  const mime = doc.mimeType || '';
  let name = at(Api.DocumentAttributeFilename)?.fileName;
  if (!name && audio && (audio.performer || audio.title)) name = [audio.performer, audio.title].filter(Boolean).join(' - ') + (EXT_MIME[mime] || '.mp3');
  if (!name) name = `${video ? 'video' : audio ? 'audio' : 'arquivo'}_${dataNome(msg)}_${msg.id}${EXT_MIME[mime] || ''}`;
  return { name, size: Number(doc.size), mime };
}

module.exports = {
  identificacaoDispositivo, regiaoIconesPE, infoMidia, TelegramStorage, RateLimiter, normalizarRate, CHANNEL_TITLE, INDEX_FILE_NAME };
