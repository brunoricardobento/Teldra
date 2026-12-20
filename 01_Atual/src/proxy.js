'use strict';
/* Proxy para chegar ao Telegram onde ele está bloqueado (ex.: China, redes de empresas).
 * Igual à app Android (Definições > Proxy): servidores guardados, colar um link partilhado
 * (tg://proxy, tg://socks, https://t.me/proxy, https://t.me/socks), escolher um e ligar
 * «Encaminhar por um proxy». Só o tráfego do Telegram passa pelo proxy; o Google Drive (rclone)
 * e o resto do Teldra continuam diretos.
 * Tipos: SOCKS5 e MTProto (o gramJS trata deles) e HTTP (túnel CONNECT feito aqui,
 * SocketsProxyHttp). MTProto «fake TLS» (segredo começado por ee) ainda não é suportado pelo gramJS. */

const net = require('net');
const crypto = require('crypto');
const { PromisedNetSockets } = require('telegram/extensions');

const TIPOS = ['socks5', 'mtproto', 'http'];
const PORTA_MIN = 1;
const PORTA_MAX = 65535;
// Servidor do Telegram usado nos testes sem chave (o mesmo da app Android).
const DC_TESTE = { host: '149.154.167.51', porta: 443 };

function erro(msg) {
  const e = new Error(msg);
  e.status = 400;
  return e;
}

function decodificarUrl(v) {
  let s = String(v).replace(/\+/g, ' ');
  try { s = decodeURIComponent(s); } catch {
    s = s.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return s;
}

/** Lê um link partilhado de proxy. Devolve { tipo, host, porta, segredo | utilizador, senha } ou null. */
function lerLinkProxy(link) {
  const t = String(link || '').trim();
  const fimEsquema = t.indexOf('://');
  if (fimEsquema <= 0) return null;
  const esquema = t.slice(0, fimEsquema).toLowerCase();
  const resto = t.slice(fimEsquema + 3);
  const q = resto.indexOf('?');
  const autoridadeCaminho = q >= 0 ? resto.slice(0, q) : resto;
  const consulta = q >= 0 ? resto.slice(q + 1).split('#')[0] : '';
  const barra = autoridadeCaminho.indexOf('/');
  const autoridade = (barra >= 0 ? autoridadeCaminho.slice(0, barra) : autoridadeCaminho).toLowerCase();
  const caminho = barra >= 0 ? autoridadeCaminho.slice(barra) : '';
  const par = {};
  for (const bocado of consulta.split('&')) {
    const i = bocado.indexOf('=');
    if (i > 0) par[bocado.slice(0, i).toLowerCase()] = decodificarUrl(bocado.slice(i + 1));
  }
  let tipo = null;
  if (esquema === 'tg') tipo = autoridade;
  else if ((esquema === 'https' || esquema === 'http') && ['t.me', 'www.t.me', 'telegram.me'].includes(autoridade)) {
    tipo = caminho.replace(/^\/+|\/+$/g, '').toLowerCase();
  }
  const host = String(par.server || '').trim();
  const porta = Number(String(par.port || '').trim());
  if (!host || !Number.isInteger(porta) || porta < PORTA_MIN || porta > PORTA_MAX) return null;
  if (tipo === 'proxy') {
    const segredo = String(par.secret || '').trim();
    return segredo ? { tipo: 'mtproto', host, porta, segredo } : null;
  }
  if (tipo === 'socks') {
    return { tipo: 'socks5', host, porta, utilizador: String(par.user || '').trim(), senha: String(par.pass || '') };
  }
  return null;
}

/** Segredo MTProto em hexadecimal (aceita hex, base64 e base64url, como vêm nos links). */
function segredoHex(segredo) {
  const s = String(segredo || '').trim();
  if (!s) throw erro('Falta o segredo do proxy MTProto.');
  let buf;
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) buf = Buffer.from(s, 'hex');
  else if (/^[A-Za-z0-9+/_-]+=*$/.test(s)) buf = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  else throw erro('O segredo do proxy MTProto não é válido.');
  if (buf.length >= 17 && buf[0] === 0xee) {
    throw erro('Este proxy MTProto usa o modo «fake TLS» (segredo começado por ee), que o Teldra no PC ainda não consegue usar. Pede um link SOCKS5 ou um MTProto sem ee.');
  }
  if (buf.length === 16 || (buf.length === 17 && buf[0] === 0xdd)) return buf.toString('hex');
  throw erro('O segredo do proxy MTProto não é válido.');
}

/** Valida um servidor vindo do painel ou de um link. id novo se não tiver. */
function normalizarServidor(s = {}) {
  const tipo = String(s.tipo || '').toLowerCase();
  if (!TIPOS.includes(tipo)) throw erro('Tipo de proxy desconhecido.');
  const host = String(s.host || '').trim();
  if (!host || /[\s/]/.test(host)) throw erro('Escreve o endereço do servidor do proxy.');
  const porta = Number(s.porta);
  if (!Number.isInteger(porta) || porta < PORTA_MIN || porta > PORTA_MAX) throw erro('A porta do proxy tem de ser um número de 1 a 65535.');
  const out = {
    id: typeof s.id === 'string' && /^[\w-]{1,64}$/.test(s.id) ? s.id : crypto.randomUUID(),
    nome: String(s.nome || '').trim().slice(0, 80),
    tipo, host, porta,
  };
  if (tipo === 'mtproto') out.segredo = segredoHex(s.segredo);
  else {
    out.utilizador = String(s.utilizador || '').trim().slice(0, 255);
    out.senha = String(s.senha || '').slice(0, 255);
  }
  return out;
}

/** Configuração guardada em config.json (cfg.proxy), sempre coerente. */
function normalizarConfigProxy(c) {
  const servidores = [];
  for (const s of (c && Array.isArray(c.servidores) ? c.servidores : [])) {
    try { servidores.push(normalizarServidor(s)); } catch {}
  }
  let ativo = c && typeof c.ativo === 'string' ? c.ativo : '';
  if (!servidores.some((s) => s.id === ativo)) ativo = servidores[0] ? servidores[0].id : '';
  return { ligado: !!(c && c.ligado) && !!ativo, ativo, servidores };
}

/** O servidor por onde o Telegram deve passar agora (ou null = ligação direta). */
function proxyAtivo(c) {
  const n = normalizarConfigProxy(c);
  return n.ligado ? n.servidores.find((s) => s.id === n.ativo) || null : null;
}

function nomeServidor(s) {
  return (s && (s.nome || (s.host + ':' + s.porta))) || '';
}

/** Túnel HTTP CONNECT até ip:porta, através do proxy. Resolve com o socket já ligado. */
function abrirTunelHttp(px, ip, porta, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(px.port), px.ip);
    let buf = Buffer.alloc(0);
    let feito = false;
    const fim = (e, r) => {
      if (feito) return;
      feito = true;
      clearTimeout(t);
      sock.removeListener('data', aoDados);
      sock.removeListener('error', aoErro);
      sock.removeListener('close', aoFechar);
      if (e) { sock.destroy(); reject(e); } else resolve(r);
    };
    const t = setTimeout(() => fim(new Error('O proxy HTTP não respondeu a tempo.')), timeoutMs);
    const aoErro = (e) => fim(e);
    const aoFechar = () => fim(new Error('O proxy HTTP fechou a ligação.'));
    const aoDados = (d) => {
      buf = Buffer.concat([buf, d]);
      const i = buf.indexOf('\r\n\r\n');
      if (i < 0) { if (buf.length > 16384) fim(new Error('Resposta inválida do proxy HTTP.')); return; }
      const linha = buf.slice(0, buf.indexOf('\r\n')).toString('latin1');
      if (!/^HTTP\/\d(\.\d)?\s+200\b/.test(linha)) return fim(new Error(`O proxy HTTP recusou a ligação: ${linha}`));
      fim(null, { sock, sobra: buf.slice(i + 4) });
    };
    sock.on('data', aoDados);
    sock.on('error', aoErro);
    sock.on('close', aoFechar);
    sock.once('connect', () => {
      const alvo = ip.includes(':') ? `[${ip}]:${porta}` : `${ip}:${porta}`;
      let pedido = `CONNECT ${alvo} HTTP/1.1\r\nHost: ${alvo}\r\n`;
      if (px.username || px.password) {
        pedido += 'Proxy-Authorization: Basic ' + Buffer.from(`${px.username || ''}:${px.password || ''}`).toString('base64') + '\r\n';
      }
      sock.write(pedido + '\r\n');
    });
  });
}

/** Sockets do gramJS que sabem passar por um proxy HTTP (os SOCKS e o MTProto ficam com o gramJS). */
class SocketsProxyHttp extends PromisedNetSockets {
  async connect(port, ip) {
    if (!this.proxy || !this.proxy.http) return super.connect(port, ip);
    const { sock, sobra } = await abrirTunelHttp(this.proxy, ip, port, (this.proxy.timeout || 10) * 1000);
    this.stream = Buffer.alloc(0);
    this.client = sock;
    this.canRead = new Promise((resolve) => { this.resolveRead = resolve; });
    this.closed = false;
    this.receive();
    if (sobra && sobra.length) sock.emit('data', sobra);
    sock.on('error', () => {});
    sock.on('close', () => {
      if (this.client && this.client.destroyed) {
        if (this.resolveRead) this.resolveRead(false);
        this.closed = true;
      }
    });
    return this;
  }
}

/** Opções do TelegramClient (gramJS) para um servidor; {} = ligação direta. */
function opcoesGramjs(s) {
  if (!s) return {};
  const base = { ip: s.host, port: Number(s.porta), timeout: 10 };
  if (s.tipo === 'mtproto') return { proxy: { ...base, MTProxy: true, secret: segredoHex(s.segredo) } };
  const auth = { username: s.utilizador || undefined, password: s.senha || undefined };
  if (s.tipo === 'http') return { proxy: { ...base, socksType: 5, http: true, ...auth }, networkSocket: SocketsProxyHttp };
  return { proxy: { ...base, socksType: 5, ...auth } };
}

// ---------- Testar um servidor ----------

function ligarTcp(host, porta, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(porta, host);
    const t = setTimeout(() => { sock.destroy(); reject(new Error('tempo')); }, timeoutMs);
    sock.once('connect', () => { clearTimeout(t); resolve(sock); });
    sock.once('error', (e) => { clearTimeout(t); reject(e); });
  });
}

function lerBytes(sock, n, timeoutMs) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const fim = (r) => { clearTimeout(t); sock.removeListener('data', aoDados); sock.removeListener('close', aoFim); sock.removeListener('error', aoFim); resolve(r); };
    const t = setTimeout(() => fim(buf.length ? buf : null), timeoutMs);
    const aoDados = (d) => { buf = Buffer.concat([buf, d]); if (buf.length >= n) fim(buf); };
    const aoFim = () => fim(buf.length ? buf : null);
    sock.on('data', aoDados);
    sock.once('close', aoFim);
    sock.once('error', aoFim);
  });
}

/** Teste sem chave da API (como o ProxyProbe do Android): 'respondeu' | 'acessivel' | 'sem-resposta'. */
async function sondarProxy(s, timeoutMs = 8000) {
  let sock;
  try { sock = await ligarTcp(s.host, Number(s.porta), timeoutMs); } catch { return 'sem-resposta'; }
  try {
    if (s.tipo === 'socks5') {
      const login = !!(s.utilizador || s.senha);
      sock.write(Buffer.from(login ? [5, 2, 0, 2] : [5, 1, 0]));
      const g = await lerBytes(sock, 2, timeoutMs);
      if (!g || g[0] !== 5) return 'acessivel';
      if (g[1] === 2) {
        if (!login) return 'acessivel';
        const u = Buffer.from(s.utilizador || ''), p = Buffer.from(s.senha || '');
        sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
        const a = await lerBytes(sock, 2, timeoutMs);
        if (!a || a[1] !== 0) return 'acessivel';
      } else if (g[1] !== 0) return 'acessivel';
      const ip = DC_TESTE.host.split('.').map(Number);
      sock.write(Buffer.from([5, 1, 0, 1, ...ip, DC_TESTE.porta >> 8, DC_TESTE.porta & 0xff]));
      const r = await lerBytes(sock, 4, timeoutMs);
      return r && r[1] === 0 ? 'respondeu' : 'acessivel';
    }
    if (s.tipo === 'http') {
      const alvo = `${DC_TESTE.host}:${DC_TESTE.porta}`;
      let pedido = `CONNECT ${alvo} HTTP/1.1\r\nHost: ${alvo}\r\n`;
      if (s.utilizador || s.senha) pedido += 'Proxy-Authorization: Basic ' + Buffer.from(`${s.utilizador || ''}:${s.senha || ''}`).toString('base64') + '\r\n';
      sock.write(pedido + '\r\n');
      const r = await lerBytes(sock, 12, timeoutMs);
      return r && /^HTTP\/\d(\.\d)?\s+200\b/.test(r.toString('latin1')) ? 'respondeu' : 'acessivel';
    }
    // MTProto: o aperto de mão real usa o segredo; aqui só se vê se alguém segura a ligação.
    sock.write(crypto.randomBytes(64));
    const r = await new Promise((resolve) => {
      const t = setTimeout(() => resolve('acessivel'), Math.min(timeoutMs, 3000));
      sock.once('close', () => { clearTimeout(t); resolve('sem-resposta'); });
      sock.once('data', () => { clearTimeout(t); resolve('acessivel'); });
    });
    return r;
  } finally {
    sock.destroy();
  }
}

/** Teste completo: liga mesmo ao Telegram por este servidor (precisa da chave da API).
 *  Sem chave, faz só a sondagem. Devolve 'respondeu' | 'acessivel' | 'acessivel-sem-chave' | 'sem-resposta'. */
async function testarProxy(s, { apiId, apiHash, timeoutMs = 15000 } = {}) {
  const srv = normalizarServidor(s);
  if (!apiId || !apiHash) {
    const r = await sondarProxy(srv);
    return r === 'acessivel' ? 'acessivel-sem-chave' : r;
  }
  const { TelegramClient } = require('telegram');
  const { StringSession } = require('telegram/sessions');
  const cli = new TelegramClient(new StringSession(''), Number(apiId), String(apiHash), {
    connectionRetries: 1, autoReconnect: false, timeout: 10, ...opcoesGramjs(srv),
  });
  cli.setLogLevel('none');
  let ok = false;
  try {
    ok = await Promise.race([
      cli.connect().then((r) => r !== false).catch(() => false),
      new Promise((r) => setTimeout(() => r(false), timeoutMs)),
    ]);
  } finally {
    cli.destroy().catch(() => {});
  }
  if (ok) return 'respondeu';
  const r = await sondarProxy(srv);
  return r === 'sem-resposta' ? 'sem-resposta' : 'acessivel';
}

module.exports = {
  TIPOS, lerLinkProxy, segredoHex, normalizarServidor, normalizarConfigProxy, proxyAtivo, nomeServidor,
  opcoesGramjs, abrirTunelHttp, SocketsProxyHttp, sondarProxy, testarProxy,
};
