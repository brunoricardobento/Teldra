'use strict';
/**
 * Transmitir do painel para a TV: Chromecast (Google Cast) e DLNA/UPnP (Smart TVs, recetores).
 *
 *  - Descoberta: mDNS (_googlecast._tcp) para o Cast e SSDP (AVTransport) para o DLNA, em cada
 *    placa de rede ligada (Wi-Fi e cabo), sem módulos de fora.
 *  - Os aparelhos não podem pedir ficheiros ao painel (só ouve em 127.0.0.1 e pede token), por isso
 *    há um servidor pequeno na rede local que só dá os ficheiros que estão a ser transmitidos,
 *    cada um com um endereço aleatório («bilhete») que deixa de valer ao parar.
 *  - O Chromecast (o v2 incluído) só descodifica H.264 (8 bits) e VP8. Com ffmpeg, os outros vídeos
 *    são convertidos em tempo real (placa gráfica primeiro, depois o processador); se só o som não
 *    servir (AC3, DTS…), só o som é convertido. Sem ffmpeg (ex.: HP dm1) vai o ficheiro como está.
 *  - DLNA: o ficheiro vai como está (as TVs leem quase tudo); só as imagens que nenhuma TV lê
 *    (HEIC, TIFF) passam a JPEG.
 *  - Uma transmissão de cada vez por Teldra.
 */
const dgram = require('dgram');
const os = require('os');
const path = require('path');
const http = require('http');
const tls = require('tls');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { encontrarFerramentaMedia, sondarFormato, pontoDeImagem } = require('./media-subs');
const conversao = require('./conversao-video');
const { Tampao } = require('./tampao');

let log = () => {};
let pastaTampao = ''; // '' = pasta temporária do sistema; outra se o utilizador mudou a pasta da cache
function configurar(o = {}) {
  if (typeof o.log === 'function') { log = o.log; ditoAntes = { quando: 0, linhas: new Set() }; }
  if (Array.isArray(o.tvs)) tvs = o.tvs.filter((t) => t && t.id && t.nome && t.url && ipPrivado(t.ip)).map((t) => Object.assign({}, t, { id: 'dlna:' + idSeguro(String(t.id).replace(/^dlna:/, '')) }));
  if (typeof o.aoMudarTvs === 'function') aoMudarTvs = o.aoMudarTvs;
  if (typeof o.pastaTampao === 'string') pastaTampao = o.pastaTampao;
}

// ------------------------------------------------------------------ tipos de ficheiro

const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', asf: 'video/x-ms-asf', flv: 'video/x-flv', mpg: 'video/mpeg', mpeg: 'video/mpeg', vob: 'video/mpeg',
  ts: 'video/mp2t', m2ts: 'video/mp2t', mts: 'video/mp2t', '3gp': 'video/3gpp', ogv: 'video/ogg', divx: 'video/x-msvideo', xvid: 'video/x-msvideo',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  wav: 'audio/wav', wma: 'audio/x-ms-wma', alac: 'audio/mp4', aiff: 'audio/aiff', aif: 'audio/aiff', ape: 'audio/x-ape', mka: 'audio/x-matroska',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif',
};
// O mesmo formato com outro nome: cada TV só conhece alguns (a Samsung Q7 só aceita o .mkv como video/x-mkv)
const MIME_IGUAIS = [
  ['video/x-matroska', 'video/x-mkv', 'video/matroska', 'video/mkv'],
  ['video/x-msvideo', 'video/avi', 'video/x-avi', 'video/msvideo', 'video/x-divx'],
  ['video/mp2t', 'video/vnd.dlna.mpeg-tts', 'video/mpeg'],
  ['audio/flac', 'audio/x-flac'],
  ['audio/wav', 'audio/x-wav', 'audio/wave'],
  ['audio/mp4', 'audio/x-m4a', 'audio/m4a'],
  ['audio/aac', 'audio/x-aac', 'audio/vnd.dlna.adts'],
];
/** O nome do formato que esta TV diz aceitar; sem resposta dela, ou sem nenhum igual, fica o normal. */
function mimeParaTv(mime, formatos) {
  if (!formatos || !formatos.size || formatos.has(mime)) return mime;
  return (MIME_IGUAIS.find((g) => g.includes(mime)) || []).find((x) => formatos.has(x)) || mime;
}
const ext = (nome) => String(nome || '').split('.').pop().toLowerCase();
const mimeDe = (nome) => MIME[ext(nome)] || 'application/octet-stream';
// O que o recetor do Chromecast lê diretamente
const CAST_AUDIO_OK = new Set(['mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wav', 'webm', 'mp4']);
const CAST_IMAGEM_OK = new Set(['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'bmp']);
const DLNA_IMAGEM_OK = new Set(['jpg', 'jpeg', 'jfif', 'png', 'gif', 'bmp']);
const CAST_CONTENTOR_OK = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv']);
const CAST_AUDIO_CODEC_OK = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

// ------------------------------------------------------------------ rede

/** Endereços IPv4 das placas de rede ligadas (sem as internas). */
function interfacesIPv4() {
  const r = [];
  for (const [nome, lista] of Object.entries(os.networkInterfaces())) {
    for (const a of lista || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || /^169\.254\./.test(a.address)) continue;
      r.push({ nome, endereco: a.address, mascara: a.netmask });
    }
  }
  return r;
}
const ipNum = (ip) => String(ip).split('.').reduce((n, x) => ((n << 8) + (Number(x) & 255)) >>> 0, 0);
/** O endereço deste PC que está na mesma rede que o aparelho (o aparelho tem de o alcançar). */
function enderecoLocalPara(ipAparelho) {
  const lista = interfacesIPv4();
  const alvo = ipNum(ipAparelho);
  for (const i of lista) {
    const m = ipNum(i.mascara || '255.255.255.0');
    if (((ipNum(i.endereco) & m) >>> 0) === ((alvo & m) >>> 0)) return i.endereco;
  }
  return (lista[0] && lista[0].endereco) || '127.0.0.1';
}

// ------------------------------------------------------------------ mDNS (Chromecast)

function nomeDns(nome) {
  const partes = String(nome).split('.').filter(Boolean);
  const bufs = partes.map((p) => { const b = Buffer.from(p, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}
function perguntaMdns(nome, tipo = 12) {
  const cab = Buffer.alloc(12);
  cab.writeUInt16BE(1, 4); // 1 pergunta
  const fim = Buffer.alloc(4);
  fim.writeUInt16BE(tipo, 0);
  fim.writeUInt16BE(0x8001, 2); // IN, com pedido de resposta direta (QU)
  return Buffer.concat([cab, nomeDns(nome), fim]);
}
function lerNome(buf, pos) {
  const partes = [];
  let saltou = false, fimPos = pos, guarda = 0;
  while (pos < buf.length && guarda++ < 128) {
    const len = buf[pos];
    if (len === 0) { pos++; break; }
    if ((len & 0xc0) === 0xc0) {
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!saltou) fimPos = pos + 2;
      saltou = true;
      pos = ptr;
      continue;
    }
    partes.push(buf.toString('utf8', pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  return { nome: partes.join('.'), fim: saltou ? fimPos : pos };
}
/** Lê uma resposta DNS e devolve os registos (PTR, SRV, TXT, A). */
function lerRespostaDns(buf) {
  const regs = [];
  if (!Buffer.isBuffer(buf) || buf.length < 12) return regs;
  const qd = buf.readUInt16BE(4);
  const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let pos = 12;
  try {
    for (let i = 0; i < qd; i++) pos = lerNome(buf, pos).fim + 4;
    for (let i = 0; i < total && pos < buf.length; i++) {
      const n = lerNome(buf, pos);
      pos = n.fim;
      const tipo = buf.readUInt16BE(pos);
      const len = buf.readUInt16BE(pos + 8);
      const ini = pos + 10;
      const r = { nome: n.nome, tipo };
      if (tipo === 12) r.valor = lerNome(buf, ini).nome;
      else if (tipo === 33) r.valor = { porta: buf.readUInt16BE(ini + 4), alvo: lerNome(buf, ini + 6).nome };
      else if (tipo === 1 && len === 4) r.valor = [...buf.slice(ini, ini + 4)].join('.');
      else if (tipo === 16) {
        const txt = {};
        let p = ini;
        while (p < ini + len) {
          const l = buf[p];
          const s = buf.toString('utf8', p + 1, p + 1 + l);
          const k = s.indexOf('=');
          if (k > 0) txt[s.slice(0, k).toLowerCase()] = s.slice(k + 1);
          p += 1 + l;
        }
        r.valor = txt;
      }
      regs.push(r);
      pos = ini + len;
    }
  } catch {}
  return regs;
}
/**
 * O id vem da rede, sem prova de quem o mandou: qualquer aparelho pode fazer-se passar por uma TV e escolher o seu.
 * Só passa o que um id verdadeiro usa (letras, números, . _ : -); outro vira um resumo, sempre igual para a mesma TV.
 */
function idSeguro(s) {
  s = String(s == null ? '' : s);
  return /^[A-Za-z0-9._:-]{1,128}$/.test(s) ? s : crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
}
/** Junta os registos mDNS em aparelhos Cast. */
function aparelhosCastDe(regs, ipOrigem) {
  const out = [];
  const porNome = (n, t) => regs.find((r) => r.tipo === t && r.nome.toLowerCase() === String(n).toLowerCase());
  for (const ptr of regs.filter((r) => r.tipo === 12 && /_googlecast\._tcp\.local$/i.test(r.nome))) {
    const inst = ptr.valor;
    const srv = porNome(inst, 33);
    const txt = (porNome(inst, 16) || {}).valor || {};
    // Só o nome, sem porta nem dados: é outro aparelho da rede a repetir o que ouviu. Dava um segundo «DIGI-R2A-1046…» na lista.
    if (!srv || !txt.id) continue;
    const a = srv ? porNome(srv.valor.alvo, 1) : null;
    const ca = Number(txt.ca || 0);
    const modelo = txt.md || '';
    const grupo = /group/i.test(modelo);
    out.push({
      id: 'cast:' + idSeguro(txt.id),
      tipo: 'chromecast',
      nome: txt.fn || inst.split('._googlecast')[0],
      modelo,
      ip: (a && a.valor) || ipOrigem,
      porta: srv ? srv.valor.porta : 8009,
      // ca: 1 = imagem; 4 = som. Grupos de colunas e o Nest Mini só têm som.
      video: !grupo && (ca ? (ca & 1) === 1 : !/mini|home|nest audio|speaker/i.test(modelo)),
      audio: true,
      // Chromecast Ultra / Google TV leem também HEVC e VP9; o v2 e o 3.ª geração não.
      hevc: /ultra|google tv|streamer/i.test(modelo),
    });
  }
  return out;
}

// ------------------------------------------------------------------ SSDP (DLNA)

/** [tempo]: máximo sem receber nada; [limite]: máximo no total (0 = sem limite), para quem responde aos poucos. */
function httpTexto(url, { metodo = 'GET', corpo = null, cabecalhos = {}, tempo = 5000, limite = 0 } = {}) {
  return new Promise((resolver, rejeitar) => {
    let u, prazo = null;
    const resolve = (r) => { clearTimeout(prazo); resolver(r); };
    const reject = (e) => { clearTimeout(prazo); rejeitar(e); };
    try { u = new URL(url); } catch (e) { return reject(e); }
    const req = http.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: metodo, headers: Object.assign(corpo ? { 'Content-Length': Buffer.byteLength(corpo) } : {}, cabecalhos) }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (b.length < 2e6) b += d; });
      res.on('error', reject);
      res.on('end', () => resolve({ estado: res.statusCode, texto: b }));
    });
    const desistir = () => { const e = new Error('Sem resposta do aparelho'); req.destroy(e); reject(e); };
    if (limite) prazo = setTimeout(desistir, limite);
    req.setTimeout(tempo, desistir);
    req.on('error', reject);
    if (corpo) req.write(corpo);
    req.end();
  });
}
const tag = (xml, nome) => { const m = new RegExp('<(?:[\\w-]+:)?' + nome + '\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?' + nome + '>', 'i').exec(xml || ''); return m ? desescXml(m[1].trim()) : ''; };
function desescXml(s) { return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); }
function escXml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }

/** Lê a descrição UPnP de um aparelho e devolve o aparelho DLNA (ou null se não tiver AVTransport). */
function aparelhoDlnaDe(xml, local) {
  const servicos = [];
  const re = /<(?:\w+:)?service\b[^>]*>([\s\S]*?)<\/(?:\w+:)?service>/gi;
  let m;
  while ((m = re.exec(xml))) servicos.push({ tipo: tag(m[1], 'serviceType'), controlo: tag(m[1], 'controlURL') });
  const base = tag(xml, 'URLBase') || local;
  const abs = (c) => { try { return new URL(c, base).href; } catch { return ''; } };
  const av = servicos.find((s) => /:service:AVTransport:/i.test(s.tipo));
  if (!av || !av.controlo) return null;
  const rc = servicos.find((s) => /:service:RenderingControl:/i.test(s.tipo));
  const cm = servicos.find((s) => /:service:ConnectionManager:/i.test(s.tipo));
  const udnDito = tag(xml, 'UDN');
  const udn = udnDito || local;
  const tipoAparelho = tag(xml, 'deviceType');
  let ip = '';
  try { ip = new URL(local).hostname; } catch {}
  return {
    id: 'dlna:' + idSeguro(udn.replace(/^uuid:/i, '')),
    tipo: 'dlna',
    nome: tag(xml, 'friendlyName') || 'DLNA',
    modelo: [tag(xml, 'manufacturer'), tag(xml, 'modelName')].filter(Boolean).join(' '),
    ip,
    url: local,
    temUdn: !!udnDito,
    avTransport: abs(av.controlo),
    servicoAv: av.tipo,
    renderingControl: rc ? abs(rc.controlo) : '',
    servicoRc: rc ? rc.tipo : '',
    connectionManager: cm ? abs(cm.controlo) : '',
    servicoCm: cm ? cm.tipo : '',
    video: !/audio/i.test(tipoAparelho + ' ' + tag(xml, 'modelName')) || /tv|video/i.test(tipoAparelho),
    audio: true,
  };
}

// ------------------------------------------------------------------ procurar aparelhos

const aparelhos = new Map(); // id -> { ...aparelho, visto }
let procura = null;
const limpo = (s) => String(s == null ? '' : s).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 200); // o que vem da rede não parte o registo

// ---- TVs guardadas na configuração (adicionadas pelo IP ou já usadas) e verificadas em cada procura ----
const PORTA_SAMSUNG = 9197;
let tvs = [];                 // { id, nome, modelo, video, ip, url }
let aoMudarTvs = () => {};
const falhasTv = new Map();   // id -> erro da última verificação (porque não respondeu)

/** IPv4 escrito por inteiro e de uma rede privada (10/8, 172.16/12, 192.168/16). */
function ipPrivado(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m || m.slice(1).some((x) => Number(x) > 255 || (x.length > 1 && x[0] === '0'))) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
/** Endereço da descrição: o da Samsung por omissão, ou o que o utilizador escreveu (http e no mesmo IP). */
function enderecoDescricao(ip, url) {
  if (!ipPrivado(ip)) throw new Error('Escreve um endereço IPv4 da tua rede, por exemplo 192.168.1.50.');
  if (!url) return `http://${ip}:${PORTA_SAMSUNG}/dmr`;
  let u = null;
  try { u = new URL(url); } catch {}
  if (!u || u.protocol !== 'http:' || u.hostname !== ip || u.username || u.password) throw new Error('O endereço completo tem de começar por http:// e usar o mesmo IP da TV.');
  return u.href;
}
/** Lê a descrição e devolve o aparelho; o erro diz porque é que não serve. */
async function lerAparelhoEm(url, tempo = 3000) {
  let r;
  try { r = await httpTexto(url, { tempo, limite: tempo + 2000 }); } catch (e) {
    const c = e.code || '';
    if (c === 'ECONNREFUSED') throw new Error(`O aparelho recusou a ligação em ${url}. Se a TV não for Samsung, escreve o endereço completo da descrição.`);
    if (!c || /^(ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN)$/.test(c)) throw new Error(`Nenhum aparelho respondeu em ${url}. Confirma que a TV está ligada e na mesma rede que este PC.`);
    throw new Error(`A leitura de ${url} falhou: ${c}.`);
  }
  if (r.estado !== 200) throw new Error(`O aparelho em ${url} respondeu com o código ${r.estado}.`);
  const a = aparelhoDlnaDe(r.texto, url);
  if (!a) throw new Error(`O aparelho em ${url} respondeu, mas não recebe vídeos por DLNA (falta o AVTransport).`);
  return a;
}
/** O mesmo, mas os comandos têm de ir para o próprio aparelho ([ip]), nunca para outro endereço. */
async function lerTv(ip, url, tempo) {
  const a = await lerAparelhoEm(url, tempo);
  for (const c of [a.avTransport, a.renderingControl, a.connectionManager]) {
    if (c && new URL(c).hostname !== ip) throw new Error(`O aparelho em ${url} respondeu, mas manda os comandos para outro endereço.`);
  }
  return a;
}
/** A descrição anunciada na procura tem de estar em quem respondeu ([ip]). */
function anuncioDoProprio(url, ip) {
  try { const u = new URL(url); return u.protocol === 'http:' && u.hostname === ip && !u.username && !u.password; } catch { return false; }
}
function registar(a) { aparelhos.set(a.id, Object.assign(a, { visto: Date.now() })); falhasTv.delete(a.id); return a; }
const resumoTv = (a, url) => ({ id: a.id, nome: a.nome, modelo: a.modelo, video: a.video, ip: a.ip, url });
function guardarTvs(lista) { aoMudarTvs(lista); tvs = lista; }

const outroAparelhoEm = (ip) => Object.assign(new Error(`Agora está outro aparelho em ${ip}. Procura de novo ou adiciona a TV outra vez pelo IP.`), { outroAparelho: true });
async function verificarTv(tv, dizer = (t) => log('[Transmitir] ' + t)) {
  try {
    const a = await lerTv(tv.ip, tv.url);
    if (a.id !== tv.id) throw outroAparelhoEm(tv.ip);
    dizer(`TV guardada ${limpo(tv.nome)} (${tv.url}): respondeu.`);
    return registar(a);
  } catch (e) {
    falhasTv.set(tv.id, e);
    dizer(`TV guardada ${limpo(tv.nome)}: ${limpo(e.message)}`);
    throw e;
  }
}
/**
 * Antes de transmitir para uma TV DLNA: confirma que no endereço dela continua a mesma TV (o router pode ter dado esse
 * IP a outro aparelho). Se não estiver lá e houver uma procura a decorrer, espera por ela: pode ter mudado de IP.
 */
async function confirmarTv(id) {
  const tv = tvs.find((t) => t.id === id);
  const alvo = tv || aparelhos.get(id);
  try {
    if (tv) return await verificarTv(tv);
    const a = await lerTv(alvo.ip, alvo.url);
    if (a.id !== id) throw outroAparelhoEm(alvo.ip);
    return registar(a);
  } catch (e) {
    if (procura) {
      await procura;
      const a = aparelhos.get(id);
      if (a && a.url !== alvo.url) return a; // acabou de ser lida no endereço novo
    }
    if (!tv && !(sessao && sessao.aparelho.id === id)) aparelhos.delete(id);
    throw e;
  }
}
/** Uma TV DLNA que já aceitou um ficheiro fica guardada, como as adicionadas pelo IP. */
function lembrarTv(a) {
  if (a.tipo !== 'dlna' || !a.temUdn || !a.url || tvs.some((t) => t.id === a.id)) return;
  try {
    enderecoDescricao(a.ip, a.url); // só de redes privadas, por http e no próprio IP
    guardarTvs([...tvs, resumoTv(a, a.url)]);
    log(`[Transmitir] TV guardada depois de usada: ${limpo(a.nome)} (${limpo(a.url)}).`);
  } catch (e) { log(`[Transmitir] A TV ${limpo(a.nome)} não ficou guardada: ${limpo(e.message)}`); }
}
/** Junta uma TV pelo IP. A mesma TV (mesmo UDN) fica uma só vez, venha da procura ou do IP. */
async function adicionarTv(ip, url) {
  ip = String(ip || '').trim();
  const morada = enderecoDescricao(ip, String(url || '').trim());
  let a;
  try { a = await lerTv(ip, morada, 5000); } catch (e) { log(`[Transmitir] TV pelo IP recusada: ${limpo(e.message)}`); throw e; }
  guardarTvs([...tvs.filter((t) => t.id !== a.id), resumoTv(a, morada)]);
  log(`[Transmitir] TV adicionada pelo IP: ${limpo(a.nome)} (${morada}).`);
  registar(a);
  return listaAparelhos();
}
function removerTv(id) {
  guardarTvs(tvs.filter((t) => t.id !== id));
  falhasTv.delete(id);
  // Se estiver ligada, a próxima procura volta a encontrá-la; a que está a transmitir fica
  if (!(sessao && sessao.aparelho.id === id)) aparelhos.delete(id);
  return listaAparelhos();
}

let ditoAntes = { quando: 0, linhas: new Set() }; // com o menu aberto a procura repete-se: só vai para o registo o que mudou
/** Procura aparelhos durante [ms] (mDNS e SSDP em todas as placas de rede) e verifica as TVs guardadas. */
function procurar(ms = 3500) {
  if (procura) return procura;
  procura = new Promise((resolve) => {
    const sockets = [];
    const locaisVistos = new Set();
    const jaDito = new Set();
    const agora = Date.now();
    const placas = interfacesIPv4();
    const minhas = new Set(placas.map((p) => p.endereco));
    const antes = agora - ditoAntes.quando < 30000 ? ditoAntes.linhas : new Set();
    const dizer = (t) => { if (!jaDito.has(t)) { jaDito.add(t); if (!antes.has(t)) log('[Transmitir] ' + t); } }; // cada linha uma vez por procura
    dizer('A procurar em: ' + (placas.map((p) => `${p.nome} ${p.endereco}`).join(', ') || 'nenhuma placa de rede ligada') + '.');
    const verificacoes = new Map(tvs.map((tv) => [tv.id, verificarTv(tv, dizer).catch(() => null)]));
    const pedidosDesc = [...verificacoes.values()];
    const fechar = () => { for (const s of sockets) { try { s.close(); } catch {} } };
    const aoCast = (msg, rinfo) => {
      if (minhas.has(rinfo.address)) return; // a nossa própria pergunta
      const regs = lerRespostaDns(msg);
      const lista = aparelhosCastDe(regs, rinfo.address);
      for (const a of lista) { registar(a); dizer(`${rinfo.address} respondeu (Cast): ${limpo(a.nome)} em ${a.ip}:${a.porta}.`); }
      if (!lista.length && regs.some((r) => r.tipo === 12 && /_googlecast\._tcp\.local$/i.test(r.nome))) dizer(`${rinfo.address} respondeu (Cast), mas sem os dados do aparelho: ignorado.`);
    };
    const aoSsdp = (msg, rinfo) => {
      const loc = /^location:\s*(\S+)/im.exec(msg.toString('utf8'));
      if (!loc) { dizer(`${rinfo.address} respondeu (DLNA) sem o endereço da descrição: ignorado.`); return; }
      const url = loc[1];
      if (!anuncioDoProprio(url, rinfo.address)) { dizer(`${rinfo.address} respondeu (DLNA) com um endereço que não é o dele (${limpo(url)}): ignorado.`); return; }
      if (locaisVistos.has(url)) return;
      locaisVistos.add(url);
      pedidosDesc.push(lerTv(rinfo.address, url).then(async (a) => {
        // O UDN é público, qualquer aparelho o pode copiar: enquanto a TV guardada responder no endereço dela, é essa
        const guardada = await verificacoes.get(a.id);
        const ja = guardada || aparelhos.get(a.id);
        if (ja && ja.url !== a.url && (guardada || ja.visto >= agora)) { dizer(`${rinfo.address} respondeu (DLNA) com a identificação de ${limpo(ja.nome)}, que já respondeu em ${ja.ip}: ignorado.`); return; }
        registar(a);
        dizer(`${rinfo.address} respondeu (DLNA): ${limpo(a.nome)} em ${limpo(url)}.`);
        // A TV guardada mudou de IP (o router deu-lhe outro): fica com o novo
        const tv = tvs.find((t) => t.id === a.id);
        if (tv && tv.url !== a.url && ipPrivado(a.ip)) guardarTvs(tvs.map((t) => (t === tv ? resumoTv(a, url) : t)));
      }).catch((e) => dizer(`${rinfo.address} respondeu (DLNA), mas foi recusado: ${limpo(e.message)}`)));
    };
    const pergunta = perguntaMdns('_googlecast._tcp.local');
    const ssdp = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: urn:schemas-upnp-org:service:AVTransport:1\r\nUSER-AGENT: Teldra UPnP/1.0\r\n\r\n');
    /** Um socket numa placa, que repete a pergunta nos tempos dados. Os erros ficam no registo. */
    const perguntar = (inf, rotulo, aoReceber, dados, porta, destino, ttl, tempos) => {
      const falhou = (e) => dizer(`Erro (${rotulo}) na placa ${inf.nome} ${inf.endereco}: ${e.code || e.message}.`);
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(s);
      s.on('error', falhou);
      s.on('message', aoReceber);
      s.bind(0, inf.endereco, () => {
        try { s.setMulticastInterface(inf.endereco); s.setMulticastTTL(ttl); } catch (e) { falhou(e); }
        for (const t of tempos) setTimeout(() => { try { s.send(dados, porta, destino, (e) => { if (e) falhou(e); }); } catch (e) { if (e.code !== 'ERR_SOCKET_DGRAM_NOT_RUNNING') falhou(e); } }, t);
      });
    };
    for (const inf of placas) {
      // mDNS: pergunta com resposta direta a esta porta (os Chromecast respondem assim)
      perguntar(inf, 'Cast', aoCast, pergunta, 5353, '224.0.0.251', 255, [0, 700, 1800]);
      perguntar(inf, 'DLNA', aoSsdp, ssdp, 1900, '239.255.255.250', 4, [0, 900]);
    }
    // Também ouvir na porta 5353 (há aparelhos que respondem sempre por multicast)
    const m5353 = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sockets.push(m5353);
    m5353.on('error', (e) => dizer(`Erro (Cast) na porta 5353: ${e.code || e.message}.`));
    m5353.on('message', aoCast);
    m5353.bind(5353, () => {
      for (const inf of placas) { try { m5353.addMembership('224.0.0.251', inf.endereco); } catch (e) { dizer(`Erro (Cast) na porta 5353, placa ${inf.nome} ${inf.endereco}: ${e.code || e.message}.`); } }
    });
    setTimeout(async () => {
      fechar();
      await Promise.all(pedidosDesc);
      // Encontrada pela procura depois de falhar no IP guardado: está ligada
      for (const id of [...falhasTv.keys()]) { const a = aparelhos.get(id); if (a && a.visto >= agora) falhasTv.delete(id); }
      // Esquecer os que não respondem há 10 min (exceto o que está a transmitir)
      for (const [id, a] of aparelhos) if (a.visto < agora - 600000 && !(sessao && sessao.aparelho.id === id)) aparelhos.delete(id);
      procura = null;
      const lista = listaAparelhos();
      dizer(`Procura terminada: ${lista.filter((a) => !a.semResposta).length} aparelho(s).`);
      ditoAntes = { quando: Date.now(), linhas: jaDito };
      resolve(lista);
    }, ms);
  });
  return procura;
}
function listaAparelhos() {
  const todos = new Map(tvs.map((t) => [t.id, t]));
  for (const [id, a] of aparelhos) todos.set(id, a);
  return [...todos.values()]
    .map(({ id, tipo, nome, modelo, video, audio }) => Object.assign({ id, tipo: tipo || 'dlna', nome, modelo, video, audio: audio !== false },
      tvs.some((t) => t.id === id) ? { guardada: true, semResposta: (falhasTv.get(id) || {}).message || '', outroAparelho: !!(falhasTv.get(id) || {}).outroAparelho } : {}))
    .sort((a, b) => !!a.semResposta - !!b.semResposta || a.nome.localeCompare(b.nome, 'pt'));
}

// ------------------------------------------------------------------ Google Cast (castv2)

// CastMessage (protobuf), à mão: 1 versão, 2 origem, 3 destino, 4 namespace, 5 tipo (0 = texto), 6 texto.
function varint(n) { const b = []; while (n > 127) { b.push((n & 127) | 128); n >>>= 7; } b.push(n); return Buffer.from(b); }
function campoTexto(n, s) { const v = Buffer.from(String(s), 'utf8'); return Buffer.concat([Buffer.from([(n << 3) | 2]), varint(v.length), v]); }
function codificarMensagem(origem, destino, ns, dados) {
  const corpo = Buffer.concat([Buffer.from([0x08, 0x00]), campoTexto(2, origem), campoTexto(3, destino), campoTexto(4, ns), Buffer.from([0x28, 0x00]), campoTexto(6, JSON.stringify(dados))]);
  const cab = Buffer.alloc(4);
  cab.writeUInt32BE(corpo.length);
  return Buffer.concat([cab, corpo]);
}
function descodificarMensagem(buf) {
  const r = {};
  let p = 0;
  const lerVarint = () => { let n = 0, s = 0, b; do { b = buf[p++]; n += (b & 127) * 2 ** s; s += 7; } while (b & 128 && p < buf.length); return n; };
  while (p < buf.length) {
    const ch = lerVarint();
    const campo = ch >>> 3, tipo = ch & 7;
    if (tipo === 0) { const v = lerVarint(); if (campo === 5) r.tipo = v; }
    else if (tipo === 2) {
      const len = lerVarint();
      const v = buf.slice(p, p + len); p += len;
      if (campo === 2) r.origem = v.toString('utf8');
      else if (campo === 3) r.destino = v.toString('utf8');
      else if (campo === 4) r.ns = v.toString('utf8');
      else if (campo === 6) r.texto = v.toString('utf8');
    } else break;
  }
  try { r.dados = JSON.parse(r.texto || 'null'); } catch { r.dados = null; }
  return r;
}

const NS = {
  ligacao: 'urn:x-cast:com.google.cast.tp.connection',
  batimento: 'urn:x-cast:com.google.cast.tp.heartbeat',
  recetor: 'urn:x-cast:com.google.cast.receiver',
  media: 'urn:x-cast:com.google.cast.media',
};
const APP_MEDIA = 'CC1AD845'; // Default Media Receiver

// ---- Estilo das legendas na TV: as escolhas do menu CC do painel (tamanho, cor, fundo, posição) ----
/** Cor CSS (#rgb, #rrggbb, rgba(), transparent) → #RRGGBBAA do Cast. */
function corCast(c, omissao) {
  c = String(c || '').trim().toLowerCase();
  if (c === 'transparent') return '#00000000';
  let m = /^#([0-9a-f]{3})$/.exec(c);
  if (m) return ('#' + m[1].split('').map((x) => x + x).join('') + 'ff').toUpperCase();
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(c);
  if (m) return ('#' + m[1] + (m[2] || 'ff')).toUpperCase();
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(c);
  if (m) {
    const h = (n) => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0');
    const a = m[4] == null ? 1 : Math.max(0, Math.min(1, Number(m[4])));
    return ('#' + h(m[1]) + h(m[2]) + h(m[3]) + h(a * 255)).toUpperCase();
  }
  return omissao;
}
/** tamanho = rem do painel (Médio 2,75). Na TV o «Médio» fica em 0,8 (o 1,1 de antes era grande demais). */
function estiloCast(e) {
  e = e || {};
  const rem = Number(e.tamanho) || 2.75;
  const fundo = corCast(e.fundo, '#000000C7');
  return {
    fontScale: Math.round(Math.max(0.4, Math.min(2, (rem / 2.75) * 0.8)) * 100) / 100,
    foregroundColor: corCast(e.cor, '#FFFFFFFF'),
    backgroundColor: fundo,
    edgeType: fundo.endsWith('00') ? 'OUTLINE' : 'NONE',
    edgeColor: '#000000FF',
    windowType: 'NONE',
  };
}
/** Posições com faixa própria: as do ↑/↓ do painel (88 ± 5) e os extremos. Uma escrita à mão usa a mais próxima. */
const POSICOES_LEGENDA = [12, 13, 18, 23, 28, 33, 38, 43, 48, 53, 58, 63, 68, 73, 78, 83, 88, 93, 94];
function faixaDaPosicao(lista, linha) {
  const n = Number(linha); const alvo = isFinite(n) && n > 0 ? n : 88;
  let melhor = 0;
  lista.forEach((p, i) => { if (Math.abs(p - alvo) < Math.abs(lista[melhor] - alvo)) melhor = i; });
  return melhor + 1;
}
/** Posição (12 = topo … 94 = fundo, como no painel): «line:NN%» em cada deixa do WebVTT. */
function vttComPosicao(vtt, linha) {
  const n = Math.round(Number(linha));
  if (!isFinite(n) || n === 88 || n < 0 || n > 100) return vtt; // 88 = omissão: fica como o recetor quiser
  return String(vtt).replace(/^([^\n]*-->\s*[\d:.,]+)[^\n]*$/gm, (_, t) => t + ' line:' + n + '%,end position:50% align:center');
}

const APP_ESPERA = 'E8C28D3C'; // o ecrã de espera do Chromecast (fotografias de fundo)
/** A ligação caiu sem ninguém a terminar. */
function perdida(aparelho, causa) {
  return Object.assign(new Error(`A ligação a ${aparelho.nome} foi perdida.`), { rede: true, codigo: (causa && causa.code) || '' });
}
function erroTerminada(aparelho) {
  return Object.assign(new Error(`A transmissão foi terminada em ${aparelho.nome}.`), { terminada: true });
}

class SessaoCast {
  constructor(aparelho) {
    this.aparelho = aparelho;
    this.origem = 'sender-teldra-' + crypto.randomBytes(3).toString('hex');
    this.pedido = 1;
    this.espera = new Map();
    this.st = { estado: 'a-ligar', tempo: 0, duracao: 0, volume: 1, mudo: false, atualizado: Date.now() };
    this.aoTerminar = null;
    this.aoFechar = null;
  }
  ligar() {
    return new Promise((resolve, reject) => {
      this.falhaLigar = reject; // parar a meio da ligação não pode deixá-la pendurada
      const s = tls.connect({ host: this.aparelho.ip, port: this.aparelho.porta || 8009, rejectUnauthorized: false, timeout: 8000 }, () => {
        s.setTimeout(0);
        this.enviar('receiver-0', NS.ligacao, { type: 'CONNECT' });
        this.batida = setInterval(() => this.enviar('receiver-0', NS.batimento, { type: 'PING' }), 5000);
        resolve();
      });
      this.s = s;
      let resto = Buffer.alloc(0);
      s.on('data', (d) => {
        resto = Buffer.concat([resto, d]);
        while (resto.length >= 4) {
          const len = resto.readUInt32BE(0);
          if (resto.length < 4 + len) break;
          const m = descodificarMensagem(resto.slice(4, 4 + len));
          resto = resto.slice(4 + len);
          this.receber(m);
        }
      });
      s.on('timeout', () => { s.destroy(new Error('O aparelho não responde')); });
      s.on('error', (e) => { reject(e); this.fechou(e); });
      s.on('close', () => this.fechou());
    });
  }
  enviar(destino, ns, dados) { try { this.s.write(codificarMensagem(this.origem, destino, ns, dados)); } catch {} }
  pedir(destino, ns, dados, tempo = 15000) {
    if (this.fechado) return Promise.reject(perdida(this.aparelho));
    const requestId = this.pedido++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.espera.delete(requestId); reject(new Error('O aparelho não respondeu a tempo')); }, tempo);
      this.espera.set(requestId, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.enviar(destino, ns, Object.assign({ requestId }, dados));
    });
  }
  receber(m) {
    const d = m.dados || {};
    if (m.ns === NS.batimento && d.type === 'PING') return this.enviar(m.origem, NS.batimento, { type: 'PONG' });
    if (m.ns === NS.ligacao && d.type === 'CLOSE' && m.origem === this.transporte) return this.fechou(erroTerminada(this.aparelho));
    if (d.type === 'RECEIVER_STATUS' && d.status) {
      const v = d.status.volume;
      if (v) { this.st.volume = Number(v.level); this.st.mudo = !!v.muted; }
      const apps = d.status.applications || [];
      if (this.sessaoId && !apps.some((a) => a.sessionId === this.sessaoId)) {
        // Sem app nenhuma (ou só o ecrã de espera): alguém a terminou no próprio aparelho. Com outra app: outro tomou conta dele.
        const outra = apps.some((a) => !a.isIdleScreen && a.appId !== APP_ESPERA);
        this.fechou(outra ? new Error(`Outro aparelho começou a transmitir para ${this.aparelho.nome}`) : erroTerminada(this.aparelho));
      }
    }
    if (d.type === 'MEDIA_STATUS' && Array.isArray(d.status) && d.status[0]) this.estadoMedia(d.status[0]);
    if (d.type === 'MEDIA_STATUS' && Array.isArray(d.status) && !d.status[0] && this.carregado) this.st.estado = 'parado';
    const w = d.requestId && this.espera.get(d.requestId);
    if (w) {
      this.espera.delete(d.requestId);
      if (/FAILED|ERROR|INVALID/.test(String(d.type))) w.reject(new Error(textoErroCast(d)));
      else w.resolve(d);
    }
  }
  estadoMedia(s) {
    if (s.mediaSessionId) this.mediaId = s.mediaSessionId;
    if (s.media && s.media.duration) this.st.duracao = Number(s.media.duration) || this.st.duracao;
    if (typeof s.currentTime === 'number') { this.st.tempo = s.currentTime; this.st.atualizado = Date.now(); }
    const mapa = { PLAYING: 'a-tocar', PAUSED: 'pausa', BUFFERING: 'a-carregar', IDLE: 'parado' };
    const e = mapa[s.playerState] || this.st.estado;
    if (s.playerState === 'IDLE' && s.idleReason === 'FINISHED' && this.carregado) {
      this.carregado = false;
      this.st.estado = 'terminado';
      if (this.aoTerminar) this.aoTerminar();
      return;
    }
    if (s.playerState === 'IDLE' && s.idleReason === 'ERROR') this.st.erro = 'O aparelho não conseguiu ler este ficheiro.';
    this.st.estado = e;
  }
  async iniciarApp() {
    if (this.transporte) return;
    const r = await this.pedir('receiver-0', NS.recetor, { type: 'LAUNCH', appId: APP_MEDIA }, 25000);
    const app = (r.status && r.status.applications || []).find((a) => a.appId === APP_MEDIA);
    if (!app) throw new Error('O aparelho não abriu o recetor de multimédia.');
    this.transporte = app.transportId;
    this.sessaoId = app.sessionId;
    this.enviar(this.transporte, NS.ligacao, { type: 'CONNECT' });
  }
  async carregar(m) {
    await this.iniciarApp();
    const tipoMeta = m.tipo === 'audio' ? 3 : (m.tipo === 'imagem' ? 4 : 1);
    const media = {
      contentId: m.url,
      contentType: m.mime,
      streamType: 'BUFFERED',
      metadata: { metadataType: tipoMeta, title: m.titulo || '' },
    };
    if (m.artista) media.metadata.artist = m.artista;
    if (m.album) media.metadata.albumName = m.album;
    if (m.capa) media.metadata.images = [{ url: m.capa }];
    if (m.duracao) media.duration = m.duracao;
    let ativas = [];
    this.legendaLivre = null;
    this.vagas = [];
    if (m.legenda) {
      // Uma faixa por posição (mesmas legendas, «line:» diferente): mudar a posição no painel só troca a faixa
      // ativa (EDIT_TRACKS_INFO), sem recarregar o vídeo. O recetor só descarrega a faixa que se ativa.
      const pos = m.legendasPosicao && m.legendasPosicao.length ? m.legendasPosicao : [{ linha: 88, url: m.legenda }];
      media.tracks = pos.map((x, i) => ({ trackId: i + 1, type: 'TEXT', trackContentId: x.url, trackContentType: 'text/vtt', subtype: 'SUBTITLES', name: (m.legendaNome || 'Legendas') + (pos.length > 1 ? ' (' + x.linha + '%)' : ''), language: 'pt' }));
      this.posicoesLegenda = pos.map((x) => x.linha);
      ativas = [faixaDaPosicao(this.posicoesLegenda, m.estilo && m.estilo.linha)];
    } else this.posicoesLegenda = [];
    if (m.vagas && m.vagas.length) {
      // Faixas vazias, para trocar de legenda sem recarregar: o recetor não aceita faixas novas depois de carregar
      media.tracks = media.tracks || [];
      this.vagas = m.vagas.map((v, i) => ({ id: this.posicoesLegenda.length + i + 1, vaga: v, chave: '' }));
      for (const v of this.vagas) media.tracks.push({ trackId: v.id, type: 'TEXT', trackContentId: v.vaga.url, trackContentType: 'text/vtt', subtype: 'SUBTITLES', name: 'Legendas ' + v.id, language: 'pt' });
    }
    if (media.tracks) media.textTrackStyle = estiloCast(m.estilo);
    this.carregado = false;
    this.semLegendas = !ativas.length;
    this.st = Object.assign(this.st, { estado: 'a-carregar', tempo: 0, duracao: m.duracao || 0, erro: '' });
    const r = await this.pedir(this.transporte, NS.media, { type: 'LOAD', media, autoplay: true, currentTime: m.inicio || 0, activeTrackIds: ativas }, 40000);
    if (r && Array.isArray(r.status) && r.status[0]) this.estadoMedia(r.status[0]);
    this.carregado = true;
  }
  comandoMedia(type, extra = {}) {
    if (!this.mediaId) return Promise.resolve();
    return this.pedir(this.transporte, NS.media, Object.assign({ type, mediaSessionId: this.mediaId }, extra)).then((r) => { if (r && Array.isArray(r.status) && r.status[0]) this.estadoMedia(r.status[0]); });
  }
  /** Tamanho e cores das legendas na hora, sem recarregar (EDIT_TRACKS_INFO do Default Media Receiver). */
  estiloLegendas(estilo) {
    if (this.legendaLivre) return this.mostrarLegenda(this.legendaLivre, estilo);
    const extra = { textTrackStyle: estiloCast(estilo) };
    if (this.semLegendas) extra.activeTrackIds = [];
    else if (this.posicoesLegenda && this.posicoesLegenda.length) extra.activeTrackIds = [faixaDaPosicao(this.posicoesLegenda, estilo && estilo.linha)];
    return this.comandoMedia('EDIT_TRACKS_INFO', extra).then(() => true);
  }
  /** Mostra outra legenda (ou a mesma noutra posição) numa faixa livre, sem recarregar. false = é preciso recarregar. */
  async mostrarLegenda(vtt, estilo) {
    if (this.semTroca) return false; // já se viu que este aparelho não troca: tentar outra vez apagava a que está no ecrã
    if (!this.mediaId || !this.carregado) return false;
    const linha = POSICOES_LEGENDA[faixaDaPosicao(POSICOES_LEGENDA, estilo && estilo.linha) - 1];
    const chave = linha + ':' + crypto.createHash('sha1').update(vtt).digest('hex');
    let v = this.vagas.find((x) => x.chave === chave);
    const nova = !v;
    if (!v) {
      // Uma faixa que o aparelho já tenha lido vazia não volta a ser lida: não serve
      v = this.vagas.find((x) => !x.chave && !x.vaga.lida());
      if (!v) { this.semTroca = `sem faixas livres (o aparelho já leu ${this.vagas.filter((x) => x.vaga.lida()).length} de ${this.vagas.length})`; return false; }
      v.chave = chave;
      v.vaga.dar(vttComPosicao(vtt, linha));
    }
    try { await this.comandoMedia('EDIT_TRACKS_INFO', { textTrackStyle: estiloCast(estilo), activeTrackIds: [v.id] }); } catch (e) { this.semTroca = 'o aparelho recusou: ' + e.message; return false; }
    // Há aparelhos que dizem que sim e não vêm buscar a legenda: sem isto, ficava-se à espera dela para sempre
    for (let i = 0; nova && !v.vaga.lida(); i++) {
      if (i >= 30) { this.semTroca = 'o aparelho aceitou, mas não veio buscar a legenda'; return false; }
      await new Promise((r) => setTimeout(r, 100));
    }
    this.legendaLivre = vtt;
    this.semLegendas = false;
    return true;
  }
  async tirarLegenda() {
    if (!this.mediaId || !this.carregado) return false;
    try { await this.comandoMedia('EDIT_TRACKS_INFO', { activeTrackIds: [] }); } catch { return false; }
    this.legendaLivre = null;
    this.semLegendas = true;
    return true;
  }
  tocar() { return this.comandoMedia('PLAY'); }
  pausar() { return this.comandoMedia('PAUSE'); }
  saltar(t) { return this.comandoMedia('SEEK', { currentTime: Math.max(0, t) }); }
  volume(v) { this.st.volume = v; return this.pedir('receiver-0', NS.recetor, { type: 'SET_VOLUME', volume: { level: Math.max(0, Math.min(1, v)) } }).catch(() => {}); }
  mudo(sim) { this.st.mudo = !!sim; return this.pedir('receiver-0', NS.recetor, { type: 'SET_VOLUME', volume: { muted: !!sim } }).catch(() => {}); }
  async atualizar() { if (this.transporte) await this.pedir(this.transporte, NS.media, { type: 'GET_STATUS' }, 5000).then((r) => { if (r && Array.isArray(r.status) && r.status[0]) this.estadoMedia(r.status[0]); }).catch(() => {}); }
  estado() {
    const st = Object.assign({}, this.st);
    if (st.estado === 'a-tocar') st.tempo += (Date.now() - st.atualizado) / 1000;
    if (st.duracao) st.tempo = Math.min(st.tempo, st.duracao);
    return st;
  }
  async parar() {
    this.fechando = true;
    if (this.sessaoId) await this.pedir('receiver-0', NS.recetor, { type: 'STOP', sessionId: this.sessaoId }, 5000).catch(() => {});
    this.fechar();
  }
  fechar() {
    this.fechando = true;
    clearInterval(this.batida);
    try { this.s && this.s.destroy(); } catch {}
  }
  fechou(erro) {
    if (this.fechado) return;
    this.fechado = true;
    // Um erro da rede («write ECONNABORTED») não diz nada a quem está a ver: fica no registo
    if (!erro || erro.code) erro = perdida(this.aparelho, erro);
    clearInterval(this.batida);
    try { this.s && this.s.destroy(); } catch {}
    for (const w of this.espera.values()) w.reject(erro);
    this.espera.clear();
    if (this.falhaLigar) this.falhaLigar(erro);
    if (!this.fechando && this.aoFechar) this.aoFechar(erro);
  }
}
function textoErroCast(d) {
  if (d.type === 'LOAD_FAILED') return 'O aparelho não conseguiu abrir o ficheiro.';
  if (d.type === 'LAUNCH_ERROR') return 'O aparelho recusou abrir o recetor de multimédia.';
  return 'O aparelho respondeu com um erro (' + d.type + (d.reason ? ', ' + d.reason : '') + ').';
}

// ------------------------------------------------------------------ DLNA (UPnP AVTransport)

function tempoUpnp(seg) {
  const s = Math.max(0, Math.floor(seg || 0));
  return String(Math.floor(s / 3600)).padStart(2, '0') + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function lerTempoUpnp(t) {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.\d+)?/.exec(String(t || ''));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}
function didl(m) {
  const classe = m.tipo === 'audio' ? 'object.item.audioItem.musicTrack' : (m.tipo === 'imagem' ? 'object.item.imageItem.photo' : 'object.item.videoItem');
  const op = m.vivo ? 'DLNA.ORG_OP=00;DLNA.ORG_CI=1' : 'DLNA.ORG_OP=01;DLNA.ORG_CI=0';
  const flags = m.tipo === 'imagem' ? '00900000000000000000000000000000' : '01700000000000000000000000000000';
  const pn = m.mime === 'image/jpeg' ? 'DLNA.ORG_PN=JPEG_LRG;' : '';
  const dur = m.duracao ? ' duration="' + tempoUpnp(m.duracao) + '.000"' : '';
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/" xmlns:sec="http://www.sec.co.kr/">'
    + '<item id="teldra" parentID="0" restricted="1">'
    + '<dc:title>' + escXml(m.titulo || 'Teldra') + '</dc:title>'
    + (m.artista ? '<upnp:artist>' + escXml(m.artista) + '</upnp:artist>' : '')
    + (m.album ? '<upnp:album>' + escXml(m.album) + '</upnp:album>' : '')
    + (m.capa ? '<upnp:albumArtURI>' + escXml(m.capa) + '</upnp:albumArtURI>' : '')
    + '<upnp:class>' + classe + '</upnp:class>'
    + '<res protocolInfo="http-get:*:' + m.mime + ':' + pn + op + ';DLNA.ORG_FLAGS=' + flags + '"' + dur + '>' + escXml(m.url) + '</res>'
    + (m.legendaSrt ? '<sec:CaptionInfoEx sec:type="srt">' + escXml(m.legendaSrt) + '</sec:CaptionInfoEx><res protocolInfo="http-get:*:text/srt:*">' + escXml(m.legendaSrt) + '</res>' : '')
    + '</item></DIDL-Lite>';
}

// A Samsung (e outras) só reproduz depois de se aceitar este PC no ecrã dela. Até lá responde 705 ao Play, ou fica
// parada ou «em transição», mesmo tendo lido o ficheiro. Por isso repete-se o Play, avisa-se e só se desiste ao fim de 2 min.
const AVISO_AUTORIZAR_MS = 8000;
const REPETIR_PLAY_MS = 4000;
const SEM_ARRANCAR_MS = 120000;
const AVISO_AUTORIZAR = 'A TV ainda não começou. Confirma no ecrã dela se permitiste a reprodução deste dispositivo DLNA.';

class SessaoDlna {
  constructor(aparelho) {
    this.aparelho = aparelho;
    this.st = { estado: 'a-ligar', tempo: 0, duracao: 0, volume: 1, mudo: false, atualizado: Date.now() };
    this.aoTerminar = null;
    this.aoFechar = null;
  }
  async soap(servico, url, acao, args) {
    const corpo = '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
      + '<u:' + acao + ' xmlns:u="' + servico + '">'
      + Object.entries(args).map(([k, v]) => '<' + k + '>' + escXml(v) + '</' + k + '>').join('')
      + '</u:' + acao + '></s:Body></s:Envelope>';
    const r = await httpTexto(url, { metodo: 'POST', corpo, tempo: 10000, cabecalhos: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: '"' + servico + '#' + acao + '"' } });
    if (r.estado >= 400) {
      const desc = tag(r.texto, 'errorDescription') || tag(r.texto, 'faultstring') || ('HTTP ' + r.estado);
      throw Object.assign(new Error('O aparelho recusou (' + acao + '): ' + desc), { codigo: Number(tag(r.texto, 'errorCode')) || 0 });
    }
    return r.texto;
  }
  av(acao, args = {}) { return this.soap(this.aparelho.servicoAv || 'urn:schemas-upnp-org:service:AVTransport:1', this.aparelho.avTransport, acao, Object.assign({ InstanceID: 0 }, args)); }
  rc(acao, args = {}) {
    if (!this.aparelho.renderingControl) return Promise.resolve('');
    return this.soap(this.aparelho.servicoRc || 'urn:schemas-upnp-org:service:RenderingControl:1', this.aparelho.renderingControl, acao, Object.assign({ InstanceID: 0, Channel: 'Master' }, args));
  }
  async ligar() {
    try { const x = await this.rc('GetVolume'); const v = Number(tag(x, 'CurrentVolume')); if (!isNaN(v) && x) this.st.volume = v / 100; } catch {}
    // Os formatos que a TV aceita, com os nomes que ela usa
    const ap = this.aparelho;
    if (!ap.connectionManager || ap.formatos) return;
    try {
      const x = await this.soap(ap.servicoCm, ap.connectionManager, 'GetProtocolInfo', {});
      ap.formatos = new Set(tag(x, 'Sink').split(',').map((p) => (p.split(':')[2] || '').trim().toLowerCase()).filter(Boolean));
    } catch (e) { log(`[Transmitir] ${limpo(ap.nome)} não disse que formatos aceita: ${limpo(e.message)}`); }
  }
  async carregar(m) {
    const vez = this.vez = (this.vez || 0) + 1;
    // Parar (ou outro vídeo) a meio: não mandar à TV o que já não interessa
    const seguir = () => { if (this.fechando || this.vez !== vez) throw new Error('Cancelado'); };
    this.carregado = false;
    this.jaTocou = false;
    this.playRecusado = false;
    this.m = m;
    this.irPara = m.inicio > 1 && !m.vivo && m.tipo !== 'imagem' ? m.inicio : 0;
    this.saltos = 0;
    this.st = Object.assign(this.st, { estado: m.tipo === 'imagem' ? 'a-tocar' : 'a-carregar', tempo: this.irPara, duracao: m.duracao || 0, erro: '', aviso: '', atualizado: Date.now() });
    await this.av('Stop').catch(() => {});
    seguir();
    await this.av('SetAVTransportURI', { CurrentURI: m.url, CurrentURIMetaData: didl(m) });
    seguir();
    this.enviadoEm = Date.now();
    await this.pedirPlay();
    seguir();
    this.carregado = true;
    this.seguirArranque(vez, Date.now() + 20000);
  }
  /** Play; 701 e 705 («Transport is locked») = ainda não pode, à espera de autorização: tenta-se outra vez depois. */
  async pedirPlay() {
    this.playEm = Date.now();
    try { await this.av('Play', { Speed: 1 }); this.playRecusado = false; } catch (e) {
      if (e.codigo === 701 || e.codigo === 705) this.playRecusado = true;
      else if (this.m.tipo !== 'imagem') throw e;
    }
  }
  /** Até arrancar e chegar ao ponto pedido, pergunta à TV mais vezes: o salto só pega com ela já a tocar. */
  seguirArranque(vez, ate) {
    if (this.m.tipo === 'imagem' || this.vez !== vez || this.fechando || Date.now() > ate || (this.jaTocou && !this.irPara)) return;
    const t = setTimeout(() => this.atualizar().catch(() => {}).then(() => this.seguirArranque(vez, ate)), 700);
    if (t.unref) t.unref();
  }
  tocar() { return this.av('Play', { Speed: 1 }).then(() => { this.st.estado = 'a-tocar'; }); }
  pausar() { return this.av('Pause').then(() => { this.st.estado = 'pausa'; }); }
  saltar(t) { this.irPara = 0; return this.av('Seek', { Unit: 'REL_TIME', Target: tempoUpnp(t) }); }
  volume(v) { this.st.volume = v; return this.rc('SetVolume', { DesiredVolume: Math.round(Math.max(0, Math.min(1, v)) * 100) }).catch(() => {}); }
  mudo(sim) { this.st.mudo = !!sim; return this.rc('SetMute', { DesiredMute: sim ? 1 : 0 }).catch(() => {}); }
  atualizar() {
    if (!this.aLer) this.aLer = this.lerEstado().finally(() => { this.aLer = null; });
    return this.aLer;
  }
  async lerEstado() {
    if (!this.carregado || !this.m) return;
    const vez = this.vez;
    const desde = Date.now() - this.enviadoEm;
    if (this.m.tipo === 'imagem') {
      if (!this.playRecusado || desde >= SEM_ARRANCAR_MS) return;
      if (Date.now() - this.playEm >= REPETIR_PLAY_MS) await this.pedirPlay();
      this.st.aviso = this.playRecusado ? AVISO_AUTORIZAR : '';
      return;
    }
    try {
      const e = tag(await this.av('GetTransportInfo'), 'CurrentTransportState');
      const p = await this.av('GetPositionInfo');
      if (this.vez !== vez || !this.carregado || this.fechando) return; // entretanto mudou de vídeo ou parou
      const tempo = lerTempoUpnp(tag(p, 'RelTime'));
      const dur = lerTempoUpnp(tag(p, 'TrackDuration'));
      if (dur && !this.m.vivo) this.st.duracao = dur; // em direto a TV só sabe o que já recebeu
      const parada = e === 'STOPPED' || e === 'NO_MEDIA_PRESENT';
      if (e === 'PLAYING') {
        this.st.estado = 'a-tocar'; this.jaTocou = true; this.st.aviso = '';
        // Retomar no ponto: só com a TV já a tocar, e outra vez se ela não ligou ao primeiro pedido
        if (this.irPara && (Math.abs(tempo - this.irPara) <= 15 || this.saltos >= 6)) this.irPara = 0;
        else if (this.irPara) { this.saltos++; await this.av('Seek', { Unit: 'REL_TIME', Target: tempoUpnp(this.irPara) }).catch(() => {}); }
      } else if (e === 'PAUSED_PLAYBACK') this.st.estado = 'pausa';
      else if (e === 'TRANSITIONING') this.st.estado = 'a-carregar';
      else if (parada && this.jaTocou && !this.irPara) {
        // Parou sozinho depois de tocar: chegou ao fim (as TVs não distinguem fim de Stop no comando da TV)
        this.carregado = false;
        this.st.estado = 'terminado';
        if (this.aoTerminar) this.aoTerminar();
      }
      this.st.tempo = this.irPara || tempo;
      this.st.atualizado = Date.now();
      if (!this.jaTocou) await this.esperarArranque(parada, desde);
    } catch (e) {
      this.falhas = (this.falhas || 0) + 1;
      if (this.falhas >= 5 && this.aoFechar) this.aoFechar(new Error(this.aparelho.nome + ' deixou de responder.'));
      return;
    }
    this.falhas = 0;
  }
  /** Recebeu o endereço e ainda não tocou nada: parada, ou «em transição» para sempre. */
  async esperarArranque(parada, desde) {
    if (desde >= AVISO_AUTORIZAR_MS) this.st.aviso = AVISO_AUTORIZAR;
    if (desde >= SEM_ARRANCAR_MS && !this.st.erro) {
      this.st.erro = this.m.foiPedido && !this.m.foiPedido()
        ? 'A TV não veio buscar o ficheiro a este PC. Confirma se a Firewall e o router a deixam ligar-se ao Teldra.'
        : 'A TV não começou a reproduzir. Confirma no ecrã dela se permitiste a reprodução deste dispositivo DLNA e tenta outra vez.';
      log(`[Transmitir] ${limpo(this.aparelho.nome)} não arrancou (${this.m.mime}): ${this.st.erro}`);
    } else if (parada && Date.now() - this.playEm >= REPETIR_PLAY_MS) await this.pedirPlay();
  }
  estado() {
    const st = Object.assign({}, this.st);
    if (st.estado === 'a-tocar') st.tempo += (Date.now() - st.atualizado) / 1000;
    if (st.duracao) st.tempo = Math.min(st.tempo, st.duracao);
    return st;
  }
  async parar() { this.fechando = true; await this.av('Stop').catch(() => {}); }
  fechar() { this.fechando = true; }
}

// ------------------------------------------------------------------ servidor na rede local

const bilhetes = new Map(); // token -> { modo, origem, mime, ... }
let servidorLan = null;
let portaLan = 0;

function cabecalhosComuns(mime, extra = {}) {
  return Object.assign({
    'Content-Type': mime,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    'Cache-Control': 'no-store',
  }, extra);
}
function cabecalhosDlna(b) {
  const imagem = /^image\//.test(b.mime);
  const op = b.modo === 'direto' ? 'DLNA.ORG_OP=01;DLNA.ORG_CI=0' : 'DLNA.ORG_OP=00;DLNA.ORG_CI=1';
  const flags = imagem ? '00900000000000000000000000000000' : '01700000000000000000000000000000';
  const h = { 'transferMode.dlna.org': imagem ? 'Interactive' : 'Streaming', 'contentFeatures.dlna.org': op + ';DLNA.ORG_FLAGS=' + flags };
  if (b.legendaSrt) h['CaptionInfo.sec'] = b.legendaSrt;
  return h;
}

async function iniciarServidorLan() {
  if (servidorLan) return portaLan;
  servidorLan = http.createServer((req, res) => tratarPedidoLan(req, res).catch((e) => {
    try { if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(e.message || e)); } catch {}
  }));
  servidorLan.keepAliveTimeout = 30000;
  // 8390 de preferência (fácil de reconhecer na Firewall); se estiver ocupada, outra qualquer
  for (const porta of [8390, 0]) {
    try {
      await new Promise((resolve, reject) => {
        const erro = (e) => { servidorLan.off('listening', ok); reject(e); };
        const ok = () => { servidorLan.off('error', erro); resolve(); };
        servidorLan.once('error', erro);
        servidorLan.once('listening', ok);
        servidorLan.listen(porta, '0.0.0.0');
      });
      portaLan = servidorLan.address().port;
      log(`[Transmitir] Servidor para a TV na porta ${portaLan} (só os ficheiros em transmissão).`);
      return portaLan;
    } catch (e) {
      if (porta === 0) { servidorLan = null; throw e; }
    }
  }
  return portaLan;
}

function novoBilhete(dados) {
  const t = crypto.randomBytes(16).toString('hex');
  bilhetes.set(t, Object.assign({ criado: Date.now() }, dados));
  return t;
}
function limparBilhetes() {
  for (const b of bilhetes.values()) if (b.processo) { try { b.processo.kill('SIGKILL'); } catch {} }
  bilhetes.clear();
}

async function tratarPedidoLan(req, res) {
  // /c/<id>: o tampão de leitura antecipada, só para este PC (a TV recebe-o pelo bilhete; o ffmpeg lê-o direto)
  const mc = /^\/c\/([0-9a-f]{20})(?:\/|$)/.exec(req.url || '');
  if (mc) {
    const ra = String(req.socket.remoteAddress || '');
    if (!tampaoAtivo || tampaoAtivo.id !== mc[1] || !/^(::ffff:)?127\.|^::1$/.test(ra)) { res.writeHead(404); return res.end(); }
    return tampaoAtivo.tampao.servir(req, res, { 'Content-Type': 'application/octet-stream' });
  }
  const m = /^\/t\/([0-9a-f]{32})(?:\/|$)/.exec(req.url || '');
  const b = m && bilhetes.get(m[1]);
  if (req.method === 'OPTIONS') { res.writeHead(204, cabecalhosComuns('text/plain')); return res.end(); }
  if (!b || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Não existe.'); }
  if (!b.pedido) { b.pedido = true; if (b.dlna) log(`[Transmitir] A TV (${String(req.socket.remoteAddress || '').replace('::ffff:', '')}) veio buscar o ficheiro: ${req.method}, ${b.mime}.`); }
  const dlna = b.dlna ? cabecalhosDlna(b) : {};
  if (b.modo === 'texto') {
    const dados = Buffer.from(b.texto || '', 'utf8');
    res.writeHead(200, cabecalhosComuns(b.mime, Object.assign({ 'Content-Length': dados.length }, dlna)));
    return res.end(req.method === 'HEAD' ? undefined : dados);
  }
  if (b.modo === 'dados') {
    res.writeHead(200, cabecalhosComuns(b.mime, Object.assign({ 'Content-Length': b.dados.length }, dlna)));
    return res.end(req.method === 'HEAD' ? undefined : b.dados);
  }
  if (b.modo === 'direto') return encaminhar(b, req, res, dlna);
  if (b.modo === 'imagem') {
    if (!b.dados) b.dados = await converterImagem(b.origem);
    res.writeHead(200, cabecalhosComuns('image/jpeg', Object.assign({ 'Content-Length': b.dados.length }, dlna)));
    return res.end(req.method === 'HEAD' ? undefined : b.dados);
  }
  // Conversão em tempo real (vídeo ou som): sem tamanho nem saltos; para saltar, carrega-se de novo com outro início.
  // O aparelho pode abrir o endereço mais de uma vez (o Chromecast espreita primeiro): o pedido novo fica com o
  // ffmpeg e o anterior é fechado. Nunca escrever depois do fim (fazia cair o Teldra: ERR_STREAM_WRITE_AFTER_END).
  res.on('error', () => {});
  res.writeHead(200, cabecalhosComuns(b.mime, Object.assign({ 'Accept-Ranges': 'none' }, dlna)));
  if (req.method === 'HEAD') return res.end();
  if (b.processo) { try { b.processo.kill('SIGKILL'); } catch {} }
  if (b.resposta && b.resposta !== res) { try { b.resposta.destroy(); } catch {} }
  b.resposta = res;
  const cp = await arrancarConversao(b);
  if (!cp || res.destroyed) { if (cp) { try { cp.kill('SIGKILL'); } catch {} } return res.end(); }
  b.processo = cp;
  const fim = () => { try { cp.kill('SIGKILL'); } catch {} if (b.processo === cp) b.processo = null; };
  res.on('close', fim);
  cp.stdout.on('error', () => {});
  cp.stdout.pipe(res); // o pipe termina a resposta quando o ffmpeg acaba
}

/** Passa o ficheiro tal como está, com Range (o aparelho salta à vontade). */
function encaminhar(b, req, res, dlna) {
  const u = new URL(b.origem);
  res.on('error', () => {});
  const cab = { 'X-Teldra-Rotulo': 'tv' };
  if (req.headers.range) cab.Range = req.headers.range;
  const pr = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers: cab }, (r) => {
    const h = cabecalhosComuns(b.mime, Object.assign({ 'Accept-Ranges': 'bytes' }, dlna));
    for (const k of ['content-length', 'content-range', 'last-modified']) if (r.headers[k]) h[k.replace(/(^|-)(\w)/g, (_, a, c) => a + c.toUpperCase())] = r.headers[k];
    res.writeHead(r.statusCode, h);
    r.pipe(res);
  });
  pr.on('error', () => { try { if (!res.headersSent) res.writeHead(502); res.end(); } catch {} });
  res.on('close', () => pr.destroy());
  pr.end();
}

function correrAteSaida(args) {
  return new Promise((resolve, reject) => {
    const cp = spawn(encontrarFerramentaMedia('ffmpeg'), args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const partes = [];
    let erro = '';
    cp.stdout.on('data', (d) => partes.push(d));
    cp.stderr.on('data', (d) => { erro = (erro + d).slice(-600); });
    cp.on('error', reject);
    cp.on('exit', (c) => (c === 0 && partes.length ? resolve(Buffer.concat(partes)) : reject(new Error('ffmpeg: ' + erro.trim().split('\n').pop()))));
  });
}
function converterImagem(origem) {
  return correrAteSaida(['-v', 'error', '-nostdin', '-headers', 'X-Teldra-Rotulo: tv\r\n', '-i', origem, '-frames:v', '1',
    '-vf', "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease", '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1']);
}

/** Codificadores H.264 para converter em tempo real (os de placa gráfica primeiro). */
const codificadoresFalhados = new Set(); // placa gráfica que falhou uma vez: não se volta a tentar até reiniciar
function codificadoresDiretos() {
  return conversao.codificadores().filter((c) => c !== 'h264_vaapi' && c !== 'h264_videotoolbox' && !codificadoresFalhados.has(c));
}

/**
 * Arranca o ffmpeg para um bilhete de conversão. Se o codificador da placa gráfica falhar logo
 * (sem dar nada), tenta o seguinte e, no fim, o processador (libx264).
 */
async function arrancarConversao(b) {
  const ffmpeg = encontrarFerramentaMedia('ffmpeg');
  if (!ffmpeg) return null;
  const entrada = ['-v', 'error', '-nostdin'];
  // Com a imagem copiada, o vídeo começa na imagem completa anterior; sem -noaccurate_seek o som começava noutro ponto.
  // O 0,2 compensa a folga que o ffmpeg desconta ao procurar (como em criarStreamCompat).
  if (b.inicio > 0.5) entrada.push(...(b.copiarImagem ? ['-noaccurate_seek', '-ss', (Number(b.inicio) + 0.2).toFixed(3)] : ['-ss', Number(b.inicio).toFixed(2)]));
  entrada.push('-headers', 'X-Teldra-Rotulo: tv\r\n', '-i', b.origem);
  if (b.modo === 'audio') {
    return spawn(ffmpeg, [...entrada, '-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '256k', '-ac', '2', '-f', 'mp3', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  }
  const som = b.copiarSom ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'];
  const mapa = ['-map', '0:v:0', '-map', '0:a:' + (Number(b.faixaAudio) || 0) + '?', '-sn', '-dn', '-map_metadata', '-1'];
  const saida = b.ts ? ['-f', 'mpegts', 'pipe:1'] : ['-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'];
  if (b.copiarImagem) return spawn(ffmpeg, [...entrada, ...mapa, '-c:v', 'copy', ...som, ...saida], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const escala = ['-vf', "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"];
  const lista = codificadoresDiretos();
  for (let i = 0; i < lista.length; i++) {
    const cod = lista[i];
    const args = [...entrada, ...mapa, ...escala, ...conversao.argsVideo(cod), '-g', '60', ...(cod === 'libx264' ? ['-tune', 'zerolatency'] : []), ...som, ...saida];
    const cp = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    cp.stderr.resume();
    if (cod === 'libx264' || i === lista.length - 1) return cp;
    // Espera pelos primeiros dados (funciona) ou pela saída (este codificador não serve aqui)
    const funciona = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(true), 20000);
      // «readable» também chega no fim do fluxo (sem dados): só conta se houver mesmo dados
      const aoLer = () => { if (cp.stdout.readableLength > 0) { cp.stdout.off('readable', aoLer); clearTimeout(t); resolve(true); } };
      cp.stdout.on('readable', aoLer);
      cp.once('exit', () => { cp.stdout.off('readable', aoLer); clearTimeout(t); resolve(false); });
    });
    if (funciona && cp.exitCode === null) return cp;
    codificadoresFalhados.add(cod);
    log(`[Transmitir] O codificador ${cod} não funcionou; a tentar o seguinte.`);
  }
  return null;
}

// ------------------------------------------------------------------ legendas

function vttParaSrt(vtt) {
  const blocos = String(vtt || '').replace(/\r/g, '').split(/\n\n+/).filter((b) => /-->/.test(b));
  return blocos.map((b, i) => {
    const linhas = b.split('\n');
    const k = linhas.findIndex((l) => /-->/.test(l));
    const tempo = linhas[k].replace(/(\d+:)?(\d{2}):(\d{2})\.(\d{3})/g, (_, h, m, s, ms) => (h ? h.padStart(3, '0') : '00:') + m + ':' + s + ',' + ms).replace(/ (align|line|position|size|vertical):\S+/g, '');
    return (i + 1) + '\n' + tempo + '\n' + linhas.slice(k + 1).join('\n').replace(/<[^>]+>/g, '');
  }).join('\n\n') + '\n';
}
function deslocar(vtt, seg) {
  if (!seg) return vtt;
  const fmt = (t) => { t = Math.max(0, t); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60; return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + s.toFixed(3).padStart(6, '0'); };
  return String(vtt).replace(/(?:(\d+):)?(\d{2}):(\d{2}\.\d{3})/g, (_, h, m, s) => fmt(Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + seg));
}

const segVtt = (t) => String(t).split(':').reduce((a, x) => a * 60 + Number(x), 0);
/** Junta dois WebVTT do mesmo filme: falas por ordem e sem repetir as que apanham a fronteira entre janelas. */
function juntarVtt(a, b) {
  const falas = new Map();
  for (const bloco of (String(a || '') + '\n\n' + String(b || '')).replace(/\r/g, '').split(/\n\n+/)) {
    const linhas = bloco.split('\n');
    const k = linhas.findIndex((l) => /-->/.test(l));
    if (k < 0) continue;
    const de = segVtt(linhas[k].split('-->')[0].trim());
    const texto = linhas.slice(k + 1).join('\n').trim();
    const chave = Math.round(de * 10) + ':' + texto;
    if (texto && !falas.has(chave)) falas.set(chave, { de, bloco: linhas[k] + '\n' + texto });
  }
  return 'WEBVTT\n\n' + [...falas.values()].sort((x, y) => x.de - y.de).map((f) => f.bloco).join('\n\n') + '\n';
}

// ------------------------------------------------------------------ a transmissão

let sessao = null;  // { aparelho, cliente, item, ... }
let vigia = null;

// ---- Tampão e pausa automática: pausa a TV antes de engasgar e retoma com ~60 s guardados ----
let tampaoAtivo = null; // { origem, id, tampao }
let vigiaCarga = null;
const ALVO_CARGA_SEG = 60;
const ENGASGO_MS = 3000;
async function prepararTampao(s, duracao) {
  if (s.tipo !== 'video' && s.tipo !== 'audio') return null;
  if (tampaoAtivo && tampaoAtivo.origem === s.fonte.origem) return tampaoAtivo;
  fecharTampao();
  try {
    const fonte = s.fonte;
    const tp = await new Tampao({ origem: fonte.origem, pasta: pastaTampao || path.join(os.tmpdir(), 'teldra-tv'), log }).iniciar();
    if (sessao !== s || s.fonte !== fonte) { tp.fechar(); return null; } // parou ou mudou de vídeo entretanto
    tampaoAtivo = { origem: fonte.origem, id: crypto.randomBytes(10).toString('hex'), tampao: tp };
  } catch (e) { log(`[Transmitir] Sem leitura antecipada: ${e.message}`); return null; }
  if (duracao > 0) tampaoAtivo.tampao.bps = tampaoAtivo.tampao.tamanho / duracao;
  return tampaoAtivo;
}
function fecharTampao() {
  if (tampaoAtivo) { try { tampaoAtivo.tampao.fechar(); } catch {} tampaoAtivo = null; }
}
function vigiarCarga() {
  const s = sessao;
  if (!s || s.preparar || !tampaoAtivo || tampaoAtivo.origem !== (s.fonte && s.fonte.origem)) return;
  if (s.cliente.jaTocou === false) return; // DLNA: pode estar só à espera de autorização na TV
  const tp = tampaoAtivo.tampao;
  if (!tp.bps) return;
  const st = s.cliente.estado();
  const t = (s.desvio || 0) + (st.tempo || 0);
  const pos = Math.floor(t * tp.bps);
  tp.posReproducao = pos;
  const frente = tp.segundosAFrente(pos);
  const completo = tp.completo(pos);
  const restante = (s.duracaoTotal || 0) - t;
  const alvo = Math.max(10, Math.min(ALVO_CARGA_SEG, restante - 2));
  s.frente = frente;
  if (s.autoPausa) {
    // Alguém carregou em Play (na TV ou no telemóvel): deixa tocar
    if (st.estado === 'a-tocar' && !s.aRetomar && Date.now() - s.pausadoEm > 5000) { s.autoPausa = false; s.carga = null; s.continuarAte = Date.now() + 90000; return; }
    s.carga = Math.min(99, Math.round((frente / alvo) * 100));
    if (completo || frente >= alvo) {
      s.autoPausa = false; s.carga = null; s.aRetomar = true;
      log(`[Transmitir] Carregado (${Math.round(frente)} s à frente): a continuar.`);
      Promise.resolve(s.cliente.tocar()).catch(() => {}).finally(() => { s.aRetomar = false; });
    }
    return;
  }
  // Só pausa se a TV ENGASGAR mesmo (decisão do Bruno, 11/12): a carregar (BUFFERING/TRANSITIONING) ou a tocar sem o
  // tempo andar, durante ENGASGO_MS seguidos. Nada de pausas preventivas por estimativa.
  const parada = st.estado === 'a-carregar' || (st.estado === 'a-tocar' && s.engasgoTempo === t);
  if (!parada || (st.estado !== 'a-tocar' && st.estado !== 'a-carregar')) { s.engasgoDesde = 0; s.engasgoTempo = t; return; }
  if (!s.engasgoDesde) s.engasgoDesde = Date.now();
  const folga = Date.now() - (s.carregadoEm || 0) < 8000 ? ENGASGO_MS + 3000 : ENGASGO_MS; // depois de carregar ou saltar
  if (completo || Date.now() < (s.continuarAte || 0) || Date.now() - s.engasgoDesde < folga) return;
  {
    s.engasgoDesde = 0;
    s.autoPausa = true; s.pausadoEm = Date.now(); s.quedas = (s.quedas || 0) + 1;
    s.carga = Math.round((frente / alvo) * 100);
    log(`[Transmitir] A TV parou a carregar; só ${Math.round(frente)} s guardados (${tp.velocidade.toFixed(1)} MB/s, o vídeo pede ${(tp.bps / 1048576).toFixed(1)}): pausa para carregar.`);
    Promise.resolve(s.cliente.pausar()).catch(() => {});
  }
}

function estado() {
  if (!sessao) return { ativo: false };
  const st = sessao.cliente.estado();
  return {
    ativo: true,
    aparelho: { id: sessao.aparelho.id, nome: sessao.aparelho.nome, tipo: sessao.aparelho.tipo },
    caminho: sessao.caminhoPainel || sessao.caminho || '',
    legenda: sessao.legendaPainel,
    tipo: sessao.tipo,
    nome: sessao.titulo,
    estado: sessao.preparar ? 'a-preparar' : st.estado,
    tempo: (sessao.desvio || 0) + (st.tempo || 0),
    duracao: sessao.duracaoTotal || st.duracao || 0,
    volume: st.volume,
    mudo: st.mudo,
    convertido: sessao.convertido || '',
    erro: sessao.erro || st.erro || '',
    aviso: sessao.aviso || st.aviso || '',
    terminadaNaTv: !!sessao.terminadaNaTv,
    seq: sessao.seq,
    // Pausa automática para carregar (null = não está) e números para o aviso dos vídeos pesados (MB/s)
    carga: sessao.autoPausa ? (sessao.carga || 0) : null,
    frente: Math.round(sessao.frente || 0),
    quedas: sessao.quedas || 0,
    pedeMBs: tampaoAtivo && tampaoAtivo.origem === (sessao.fonte && sessao.fonte.origem) && tampaoAtivo.tampao.bps ? Math.round((tampaoAtivo.tampao.bps / 1048576) * 100) / 100 : 0,
    velMBs: Math.round(Math.max(Number(sessao.fonte && sessao.fonte.velocidade) || 0, tampaoAtivo ? tampaoAtivo.tampao.velocidade : 0) * 100) / 100,
    // A faixa chegou ao fim sozinha (o painel passa à seguinte)
    terminou: sessao.terminouSeq === sessao.seq,
  };
}

/** Escolhe como mandar o ficheiro a este aparelho. Devolve o que entra no bilhete e o que se diz ao aparelho. */
async function decidir(aparelho, { tipo, nome, origem, inicio, faixaAudio }) {
  const e = ext(nome);
  const temFfmpeg = !!encontrarFerramentaMedia('ffmpeg');
  const cast = aparelho.tipo === 'chromecast';
  const mimeTv = cast ? mimeDe(nome) : mimeParaTv(mimeDe(nome), aparelho.formatos);
  if (tipo === 'imagem') {
    const ok = cast ? CAST_IMAGEM_OK.has(e) : DLNA_IMAGEM_OK.has(e) || e === 'webp';
    if (ok || !temFfmpeg) {
      if (!ok && cast) throw new Error(`O Chromecast não mostra imagens .${e} e este PC não tem o ffmpeg para as converter.`);
      return { bilhete: { modo: 'direto', mime: mimeDe(nome) }, mime: mimeDe(nome) };
    }
    return { bilhete: { modo: 'imagem', mime: 'image/jpeg' }, mime: 'image/jpeg', convertido: 'JPEG' };
  }
  if (tipo === 'audio') {
    if (!cast || CAST_AUDIO_OK.has(e) || !temFfmpeg) return { bilhete: { modo: 'direto', mime: mimeTv }, mime: mimeTv };
    return { bilhete: { modo: 'audio', mime: 'audio/mpeg', inicio }, mime: 'audio/mpeg', vivo: true, convertido: 'MP3' };
  }
  // Vídeo
  // O recetor do Chromecast não conhece «video/x-matroska»; com H.264 lê o .mkv anunciado como MP4.
  const mimeCast = (x) => (x === 'webm' ? 'video/webm' : (CAST_CONTENTOR_OK.has(x) ? 'video/mp4' : mimeDe(nome)));
  if (!cast && temFfmpeg && Number(faixaAudio) > 0) {
    // A DLNA não tem comando para escolher a faixa de som e a TV toca sempre a principal: manda-se só a escolhida,
    // em MPEG-TS, que as TVs leem em direto. A imagem vai copiada, se couber nesse formato.
    const info = await sondarFormato(origem, '', 'transmitir:' + origem.replace(/\/_abrir\/[^/]+/, '') + ':' + nome).catch(() => null);
    const som = info && info.ok && info.video && (info.audio || [])[Number(faixaAudio)];
    if (som) {
      const copiarImagem = ['h264', 'hevc', 'mpeg2video'].includes(info.video.codec.toLowerCase());
      const copiarSom = ['aac', 'ac3', 'eac3', 'mp3', 'mp2'].includes(som.codec.toLowerCase());
      return { bilhete: { modo: 'video', ts: true, mime: 'video/mpeg', inicio, faixaAudio, copiarImagem, copiarSom }, mime: 'video/mpeg', vivo: true, duracao: info.duration, convertido: copiarImagem ? 'MPEG-TS' : 'H.264' };
    }
    log(`[Transmitir] Não consegui separar a faixa de som ${Number(faixaAudio) + 1}; a TV toca a principal.`);
  }
  if (!cast || !temFfmpeg) return { bilhete: { modo: 'direto', mime: cast ? mimeCast(e) : mimeTv }, mime: cast ? mimeCast(e) : mimeTv };
  const info = await sondarFormato(origem, '', 'transmitir:' + origem.replace(/\/_abrir\/[^/]+/, '') + ':' + nome).catch(() => null);
  if (!info || !info.ok || !info.video) return { bilhete: { modo: 'direto', mime: mimeDe(nome) }, mime: mimeDe(nome), duracao: info && info.duration };
  const vc = info.video.codec.toLowerCase();
  const dezBits = /10le|12le|10be/.test(info.video.pixFmt) || /high 10|4:2:2|4:4:4/i.test(info.video.profile);
  const okImagem = (vc === 'h264' && !dezBits) || vc === 'vp8' || (aparelho.hevc && (vc === 'hevc' || vc === 'vp9'));
  const a = (info.audio || [])[Number(faixaAudio) || 0] || (info.audio || [])[0];
  const ac = a ? a.codec.toLowerCase() : '';
  const okSom = !a || CAST_AUDIO_CODEC_OK.has(ac);
  const okContentor = CAST_CONTENTOR_OK.has(e);
  const outraFaixa = Number(faixaAudio) > 0;
  if (okImagem && okSom && okContentor && !outraFaixa) {
    return { bilhete: { modo: 'direto', mime: mimeCast(e) }, mime: mimeCast(e), duracao: info.duration };
  }
  const copiarSom = !!a && (ac === 'aac' || ac === 'mp3') && (a.channels || 2) <= 2;
  const motivo = okImagem ? (okSom ? 'contentor' : 'som') : 'imagem';
  return {
    bilhete: { modo: 'video', mime: 'video/mp4', inicio, faixaAudio, copiarImagem: !!okImagem, copiarSom },
    mime: 'video/mp4',
    vivo: true,
    duracao: info.duration,
    convertido: motivo === 'imagem' ? 'H.264' : (motivo === 'som' ? 'AAC' : 'MP4'),
  };
}

/** Abre a ligação ao aparelho desta transmissão. Se cair sozinha a meio (rede, PC ocupado), liga de novo uma vez. */
function ligarCliente(s) {
  const cliente = s.aparelho.tipo === 'chromecast' ? new SessaoCast(s.aparelho) : new SessaoDlna(s.aparelho);
  s.cliente = cliente;
  cliente.aoFechar = (erro) => {
    if (sessao !== s || s.cliente !== cliente) return;
    log(`[Transmitir] ${erro.message}${erro.codigo ? ` (${erro.codigo})` : ''}`);
    if (!podeReligar(s, erro)) return darPorPerdida(s, erro);
    if (s.preparar) return; // quem está a carregar o vídeo volta a ligar (carregarNoAparelho)
    const parado = cliente.st.estado === 'pausa' && !s.autoPausa;
    recarregarNoPonto(s, cliente)
      .then(() => (parado && sessao === s ? s.cliente.pausar() : null))
      .catch((e) => { if (sessao === s && !s.preparar) darPorPerdida(s, e); });
  };
  s.ligacao = cliente.ligar();
  s.ligacao.catch(() => {});
}
const RELIGAR_ESPERA_MS = 20000; // se cair outra vez logo a seguir, não insiste
const podeReligar = (s, erro) => !!erro && !!erro.rede && s.aparelho.tipo === 'chromecast' && !!s.decisao && Date.now() - (s.religouEm || 0) > RELIGAR_ESPERA_MS;
function darPorPerdida(s, erro) {
  s.erro = erro.message;
  s.terminadaNaTv = !!erro.terminada;
  s.fechadoEm = Date.now();
  s.cliente.st.estado = 'desligado';
}

/**
 * Começa (ou troca) a transmissão.
 *  fonte: { origem: URL local sem token (bilhete do painel), nome, caminho, legendaVtt?: async () => texto, capa?: URL local }
 */
async function iniciar({ aparelhoId, tipo, fonte, inicio = 0, faixaAudio = 0, titulo, artista, album, estilo }) {
  let aparelho = aparelhos.get(aparelhoId) || tvs.find((t) => t.id === aparelhoId);
  // Confirma que é mesmo esta TV, menos quando a transmissão para ela já está ligada
  const ligada = sessao && sessao.aparelho.id === aparelhoId && !sessao.cliente.fechado && !sessao.fechadoEm;
  if (aparelho && aparelho.url && !ligada) aparelho = await confirmarTv(aparelhoId);
  if (!aparelho) throw new Error('Aparelho não encontrado. Procura de novo.');
  if (!['video', 'audio', 'imagem'].includes(tipo)) throw new Error('Tipo de ficheiro que não se transmite.');
  await iniciarServidorLan();
  const local = enderecoLocalPara(aparelho.ip);
  const base = `http://${local}:${portaLan}/t/`;

  // Mesmo aparelho: reaproveita a ligação; outro aparelho: fecha a anterior
  // (ou a ligação anterior caiu: liga de novo)
  if (sessao && (sessao.aparelho.id !== aparelho.id || sessao.cliente.fechado || sessao.fechadoEm)) await parar();
  if (!sessao) {
    sessao = { aparelho, cliente: null, seq: 0 };
    ligarCliente(sessao);
    clearInterval(vigia);
    vigia = setInterval(() => { if (sessao && !sessao.preparar) { sessao.cliente.atualizar().catch(() => {}); vigiarLegenda(sessao); } }, 2000);
  }
  const s = sessao;
  if (s.cancelar) s.cancelar(); // outro vídeo a meio de preparar: dá lugar a este
  const vez = ++s.seq;
  const atual = () => sessao === s && s.seq === vez;
  s.preparar = true;
  s.erro = '';
  s.aviso = '';
  if (s.caminho !== fonte.caminho) { s.quedas = 0; s.continuarAte = 0; }
  s.autoPausa = false; s.carga = null;
  s.caminho = fonte.caminho;
  s.caminhoPainel = fonte.caminhoPainel || '';
  s.legendaPainel = fonte.legendaPainel;
  s.tipo = tipo;
  s.titulo = titulo || fonte.nome;
  s.fonte = fonte;
  s.faixaAudio = faixaAudio;
  s.extra = { artista, album };
  s.estilo = estilo || null;
  const passos = async () => {
    try { await s.ligacao; } catch (e) { if (sessao === s) sessao = null; throw new Error(`Não consegui ligar a ${aparelho.nome}: ${e.message || e}`); }
    if (!atual()) return;
    if (!fonte.legendaEmbutida || (extracao && extracao.chave !== fonte.legendaEmbutida.chave)) pararExtracao();
    limparBilhetes();
    const d = await decidir(s.aparelho, { tipo, nome: fonte.nome, origem: fonte.origem, inicio, faixaAudio });
    if (!atual()) return;
    s.decisao = d;
    s.convertido = d.convertido || '';
    s.duracaoTotal = d.duracao || 0;
    const tp = d.bilhete && d.bilhete.modo !== 'imagem' ? await prepararTampao(s, s.duracaoTotal) : null;
    if (!atual()) return;
    s.origemTv = tp ? `http://127.0.0.1:${portaLan}/c/${tp.id}` : null;
    clearInterval(vigiaCarga);
    vigiaCarga = setInterval(vigiarCarga, 1000);
    await carregarNoAparelho(s, inicio, base);
    if (atual()) lembrarTv(s.aparelho);
    if (atual()) log(`[Transmitir] ${s.titulo} → ${aparelho.nome} (${aparelho.tipo}${d.convertido ? ', convertido para ' + d.convertido : ''}).`);
  };
  try {
    // Parar (ou outro vídeo) responde logo, mesmo com o Telegram ou o aparelho presos a meio
    await Promise.race([passos(), new Promise((resolve) => { s.cancelar = resolve; })]);
  } catch (e) {
    if (!atual() && sessao) return estado();
    if (!sessao && s.parado) return estado();
    s.erro = e.message || String(e);
    throw e;
  } finally {
    if (atual()) { s.preparar = false; s.cancelar = null; }
  }
  return estado();
}

/** Põe o vídeo no aparelho. Se a ligação cair (ou já tiver caído), liga de novo e tenta mais uma vez. */
async function carregarNoAparelho(s, inicio, base) {
  const seq = s.seq;
  try { return await carregarUmaVez(s, inicio, base); } catch (e) {
    if (sessao !== s || s.seq !== seq || !s.cliente.fechado) throw e;
    if (!podeReligar(s, e)) { darPorPerdida(s, e); throw e; }
    s.religouEm = Date.now();
    s.aviso = 'A ligação à TV caiu. A ligar de novo…';
    log(`[Transmitir] A ligar de novo a ${s.aparelho.nome}.`);
    try {
      ligarCliente(s);
      await s.ligacao;
      if (sessao !== s || s.seq !== seq) return undefined;
      limparBilhetes();
      await carregarUmaVez(s, inicio, base);
    } catch (e2) {
      if (sessao !== s || s.seq !== seq) return undefined;
      const erro = perdida(s.aparelho);
      log(`[Transmitir] Não voltou a ligar: ${e2.message}`);
      darPorPerdida(s, erro);
      throw erro;
    }
    if (s.aviso === 'A ligação à TV caiu. A ligar de novo…') s.aviso = '';
    log(`[Transmitir] Ligação a ${s.aparelho.nome} recuperada.`);
    return undefined;
  }
}
async function carregarUmaVez(s, inicio, base) {
  const d = s.decisao;
  const vivo = !!d.vivo;
  if (vivo && d.bilhete.copiarImagem && inicio > 0.5) {
    // O fluxo não começa no ponto pedido mas na imagem completa anterior (até vários segundos antes): é a partir daí
    // que se contam o tempo e as legendas, senão ficavam adiantadas depois de cada recomeço
    const real = await pontoDeImagem(s.origemTv || s.fonte.origem, null, inicio).catch(() => null);
    if (sessao !== s) return;
    if (real != null && real <= inicio) inicio = real;
  }
  const tok = novoBilhete(Object.assign({}, d.bilhete, { origem: s.origemTv || s.fonte.origem, inicio: vivo ? inicio : 0, dlna: s.aparelho.tipo === 'dlna' }));
  const ficheiro = encodeURIComponent((s.fonte.nome || 'media').replace(/\.[^.]+$/, '') + (d.bilhete.modo === 'video' ? (d.bilhete.ts ? '.ts' : '.mp4') : d.bilhete.modo === 'audio' ? '.mp3' : d.bilhete.modo === 'imagem' ? '.jpg' : '.' + ext(s.fonte.nome)));
  const m = {
    url: base + tok + '/' + ficheiro,
    mime: d.mime,
    tipo: s.tipo,
    titulo: s.titulo,
    artista: s.extra.artista,
    album: s.extra.album,
    vivo,
    // Na conversão o fluxo começa em [inicio]: o aparelho conta a partir de 0
    inicio: vivo ? 0 : inicio,
    duracao: vivo ? Math.max(0, (d.duracao || 0) - inicio) : (d.duracao || 0),
  };
  s.desvio = vivo ? inicio : 0;
  s.pontoInicio = inicio || 0;
  if (s.fonte.capaDados) m.capa = base + novoBilhete({ modo: 'dados', mime: s.fonte.capaDados.mime || 'image/jpeg', dados: s.fonte.capaDados.dados }) + '/capa.jpg';
  else if (s.fonte.capa) m.capa = base + novoBilhete({ modo: 'direto', origem: s.fonte.capa, mime: mimeDe(s.fonte.capaNome || 'capa.jpg') }) + '/capa.jpg';
  const legVez = s.legVez || 0;
  if (s.tipo === 'video') {
    const vtt = await vttAtual(s);
    if (sessao !== s) return;
    s.legendaNaTv = vtt ? s.legendaLida : null;
    s.legendaEspera = false;
    if (vtt) {
      m.legenda = base + novoBilhete({ modo: 'texto', mime: 'text/vtt; charset=utf-8', texto: vtt }) + '/legendas.vtt';
      if (s.aparelho.tipo === 'chromecast') {
        m.legendasPosicao = POSICOES_LEGENDA.map((linha) => ({
          linha,
          url: linha === 88 ? m.legenda : base + novoBilhete({ modo: 'texto', mime: 'text/vtt; charset=utf-8', texto: vttComPosicao(vtt, linha) }) + '/legendas-' + linha + '.vtt',
        }));
      }
      m.legendaNome = s.fonte.legendaNome || 'Legendas';
      if (s.aparelho.tipo === 'dlna') {
        m.legendaSrt = base + novoBilhete({ modo: 'texto', mime: 'text/srt; charset=utf-8', texto: vttParaSrt(vtt) }) + '/legendas.srt';
        const b = bilhetes.get(tok); if (b) b.legendaSrt = m.legendaSrt;
      }
    }
    if (s.aparelho.tipo === 'chromecast') m.vagas = Array.from({ length: VAGAS_LEGENDA }, () => vagaLegenda(base));
  }
  m.estilo = s.estilo;
  s.cliente.aoTerminar = () => { s.terminouSeq = s.seq; };
  s.autoPausa = false; s.carga = null;
  const bilheteTv = bilhetes.get(tok);
  m.foiPedido = () => !!(bilheteTv && bilheteTv.pedido);
  await s.cliente.carregar(m);
  s.carregadoEm = Date.now();
  // Escolheram outra legenda enquanto carregava: vai agora
  if (sessao === s && (s.legVez || 0) !== legVez) await aplicarLegenda(s);
}

// ---- Trocar de legenda a meio: no Chromecast muda só a faixa; na DLNA recarrega e volta ao mesmo ponto ----
const VAGAS_LEGENDA = 24;
function vagaLegenda(base) {
  const t = novoBilhete({ modo: 'texto', mime: 'text/vtt; charset=utf-8', texto: 'WEBVTT\n\n' });
  const b = bilhetes.get(t);
  return { url: base + t + '/legendas.vtt', dar: (texto) => { b.texto = texto; }, lida: () => !!b.pedido };
}
/** A legenda escolhida, em WebVTT e já com o desvio do fluxo. null = nenhuma (ou uma embutida ainda por ler, que fica a ser lida). */
async function vttAtual(s) {
  const f = s.fonte;
  const emb = f.legendaEmbutida;
  let vtt = null;
  try {
    if (emb && legendasProntas.has(emb.chave)) vtt = deslocar(legendasProntas.get(emb.chave), emb.atraso || 0);
    else if (emb && extracao && extracao.chave === emb.chave && extracao.parcial) vtt = deslocar(extracao.parcial, emb.atraso || 0);
    else if (emb) {
      s.aviso = 'A preparar as legendas embutidas (o Teldra lê o vídeo uma vez); aparecem na TV quando estiverem prontas.';
      extrairLegendasEmSegundoPlano(s, emb);
      if (extracao && extracao.parcial) { vtt = deslocar(extracao.parcial, emb.atraso || 0); s.aviso = ''; }
    } else if (f.legendaVtt) vtt = await f.legendaVtt();
  } catch (e) { log(`[Transmitir] Legendas não foram: ${e.message}`); }
  s.legendaLida = legendaEmbutidaLida(s); // as partes a que este texto corresponde
  if (!vtt || !/-->/.test(vtt)) return null;
  return s.desvio ? deslocar(vtt, -s.desvio) : vtt;
}
async function recarregarNoPonto(s, cliente = s.cliente) {
  const t = (s.desvio || 0) + (cliente.estado().tempo || 0);
  const vez = ++s.seq;
  s.preparar = true;
  try {
    limparBilhetes();
    await carregarNoAparelho(s, t, `http://${enderecoLocalPara(s.aparelho.ip)}:${portaLan}/t/`);
  } finally { if (s.seq === vez) s.preparar = false; }
}
async function aplicarLegenda(s) {
  const vez = s.legVez, seq = s.seq;
  const vtt = await vttAtual(s);
  if (sessao !== s || s.seq !== seq) return;
  if (s.legVez !== vez) return aplicarLegenda(s); // entretanto mudou: vale a última
  if (!vtt && s.fonte.legendaEmbutida) return; // ainda a ser lida: entra quando estiver pronta
  const c = s.cliente;
  const lida = s.legendaLida;
  if (c.mostrarLegenda && await (vtt ? c.mostrarLegenda(vtt, s.estilo) : c.tirarLegenda())) {
    s.legendaNaTv = lida; s.legendaEspera = false;
    // Chegou outra (ou mais falas) enquanto o aparelho respondia: sem isto perdia-se
    if (sessao === s && s.seq === seq && s.legVez !== vez) return aplicarLegenda(s);
    return;
  }
  if (sessao !== s || s.seq !== seq) return;
  if (c.semTroca && !c.semTrocaDito) {
    c.semTrocaDito = true;
    s.legendaNaTv = null; // a tentativa pode ter apagado a que lá estava
    log(`[Transmitir] A TV não troca a legenda sem recarregar o vídeo: ${c.semTroca}.`);
  }
  // Embutida que chega aos poucos a um aparelho que só a aceita recarregando: recarrega já com o que há e volta a
  // fazê-lo só quando o vídeo se aproxima do fim das falas que a TV tem (ver vigiarLegenda), e não a cada bocado.
  if (c.mostrarLegenda && lida && !faltaLegendaNaTv(s)) { s.legendaEspera = true; return; }
  await recarregarNoPonto(s);
}
/** O que já se leu da legenda embutida escolhida: { chave, partes: [[de, até]…] } em segundos do filme. */
function legendaEmbutidaLida(s) {
  const emb = s.fonte.legendaEmbutida;
  if (!emb) return null;
  const chave = emb.chave + '|' + (emb.atraso || 0);
  if (legendasProntas.has(emb.chave)) return { chave, partes: [[0, Infinity]] };
  return { chave, partes: extracao && extracao.chave === emb.chave && extracao.parcial ? (extracao.lidos || []).map((x) => x.slice()) : [] };
}
/** A TV está a ficar sem falas neste ponto, e já há mais para lhe dar? */
function faltaLegendaNaTv(s) {
  const ate = (partes, t) => { for (let mudou = true; mudou;) { mudou = false; for (const [a, b] of partes) if (t >= a && t < b) { t = b; mudou = true; } } return t; };
  const lida = legendaEmbutidaLida(s);
  if (!lida) return false;
  const t = (s.desvio || 0) + (s.cliente.estado().tempo || 0);
  const tem = s.legendaNaTv && s.legendaNaTv.chave === lida.chave ? ate(s.legendaNaTv.partes, t) : t;
  return tem < t + 6 && ate(lida.partes, t) > tem + 6;
}
/** De 2 em 2 s: recarrega a legenda embutida antes de se acabarem as falas que a TV tem. */
function vigiarLegenda(s) {
  if (!s.legendaEspera || s.preparar || !s.fonte || !s.cliente.carregado || !faltaLegendaNaTv(s)) return;
  s.legendaEspera = false;
  recarregarNoPonto(s).catch((e) => log(`[Transmitir] A legenda não foi: ${e.message}`));
}
/** nova: { legendaNome, legendaVtt, legendaEmbutida } (vazio = sem legendas). */
async function trocarLegenda(caminho, nova, estilo, legendaPainel) {
  const s = sessao;
  if (!s || !s.fonte) throw new Error('Não há nenhuma transmissão.');
  if (s.tipo !== 'video' || s.caminho !== caminho) return estado();
  s.fonte.legendaNome = nova.legendaNome;
  s.fonte.legendaVtt = nova.legendaVtt;
  s.fonte.legendaEmbutida = nova.legendaEmbutida;
  s.legendaPainel = legendaPainel;
  if (estilo) s.estilo = estilo;
  s.legVez = (s.legVez || 0) + 1;
  s.aviso = '';
  if (extracao && (!nova.legendaEmbutida || extracao.chave !== nova.legendaEmbutida.chave)) pararExtracao();
  if (!s.preparar) await aplicarLegenda(s);
  return estado();
}

// ---- Legendas embutidas: o ffmpeg lê o filme em segundo plano; na DLNA recarrega na TV com elas no fim ----
// No Chromecast entram aos poucos: ler um filme de 2,5 GB do Telegram demora muitos minutos e, até ao fim, não
// aparecia nenhuma. Lê a partir do ponto onde se está, em bocados cada vez maiores (cada um gasta uma faixa livre
// das VAGAS_LEGENDA), e no fim o que ficou para trás. Um salto para uma parte por ler passa logo para lá.
const BOCADOS_LEGENDA = [90, 300, 600, 1200];
async function extrairAosPoucos(s, emb, esta, aoParcial) {
  const total = Math.ceil(s.duracaoTotal);
  const lidos = esta.lidos = esta.lidos || []; // [de, até] já lidos, em segundos do filme
  const porLer = (t) => { for (let mudou = true; mudou;) { mudou = false; for (const [a, b] of lidos) if (t >= a && t < b) { t = b; mudou = true; } } return t; };
  const posicao = () => {
    const st = s.preparar || !s.carregadoEm ? null : s.cliente.estado();
    return Math.max(0, Math.floor(st ? (s.desvio || 0) + (st.tempo || 0) : s.pontoInicio || 0) - 2);
  };
  let vtt = esta.parcial || '', passo = 0, falhas = 0, alvo = null, atual = null;
  esta.saltar = (t) => {
    t = Math.max(0, Math.floor(t) - 2);
    if (porLer(t) !== t || t >= total) return; // já lá estão
    if (atual && t >= atual.de && t < atual.de + BOCADOS_LEGENDA[0]) return; // é o que está a ser lido
    alvo = t; passo = 0;
    if (atual) atual.ac.abort();
  };
  for (;;) {
    let de = porLer(alvo != null ? alvo : posicao());
    alvo = null;
    if (de >= total) de = porLer(0);
    if (de >= total) return vtt;
    const seguinte = Math.min(total, ...lidos.map((x) => x[0]).filter((a) => a > de));
    const ate = Math.min(seguinte, de + BOCADOS_LEGENDA[Math.min(passo, BOCADOS_LEGENDA.length - 1)]);
    const ac = new AbortController(), parar = () => ac.abort();
    esta.ac.signal.addEventListener('abort', parar, { once: true });
    atual = { de, ac };
    try {
      const inicio = Math.max(0, de - 2); // a fala que já ia a meio
      vtt = juntarVtt(vtt, await emb.janela(ac.signal, inicio, ate - inicio + (ate >= total ? 5 : 0)));
      if (ac.signal.aborted) throw new Error('Cancelado');
    } catch (e) {
      if (esta.ac.signal.aborted) throw e;
      if (ac.signal.aborted) continue; // saltou para outra parte
      if (++falhas > 2) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    } finally { esta.ac.signal.removeEventListener('abort', parar); atual = null; }
    falhas = 0; passo++;
    lidos.push([de, ate]);
    legendasParciais.delete(emb.chave);
    legendasParciais.set(emb.chave, { vtt, lidos: lidos.slice() });
    while (legendasParciais.size > 4) legendasParciais.delete(legendasParciais.keys().next().value);
    if (porLer(0) < total) await aoParcial(vtt);
  }
}
const legendasProntas = new Map(); // chave -> vtt (sem atraso); guarda as últimas 10
const legendasParciais = new Map(); // chave -> { vtt, lidos }: o que já se leu de uma legenda entretanto desligada
let extracao = null; // { chave, ac }
function pararExtracao() {
  if (extracao) { try { extracao.ac.abort(); } catch {} extracao = null; }
}
function extrairLegendasEmSegundoPlano(s, emb) {
  if (extracao && extracao.chave === emb.chave) return;
  pararExtracao();
  const ac = new AbortController();
  const esta = { chave: emb.chave, ac };
  extracao = esta;
  log('[Transmitir] A extrair as legendas embutidas em segundo plano.');
  const daSessao = () => sessao === s && s.fonte.legendaEmbutida && s.fonte.legendaEmbutida.chave === emb.chave;
  const aosPoucos = s.aparelho.tipo === 'chromecast' && emb.janela && s.duracaoTotal > 0;
  // Desligada e ligada outra vez: o que já estava lido serve logo, e a leitura continua daí
  const antes = aosPoucos && legendasParciais.get(emb.chave);
  if (antes) { esta.parcial = antes.vtt; esta.lidos = antes.lidos.slice(); }
  Promise.resolve().then(async () => {
    if (!aosPoucos) return emb.extrair(ac.signal);
    return extrairAosPoucos(s, emb, esta, async (parcial) => {
      if (extracao !== esta || !/-->/.test(parcial)) return;
      if (!esta.parcial) log('[Transmitir] Primeiras legendas embutidas prontas; as restantes seguem.');
      esta.parcial = parcial;
      if (!daSessao()) return;
      s.aviso = '';
      s.legVez = (s.legVez || 0) + 1;
      if (!s.preparar) await aplicarLegenda(s);
    });
  }).then(async (vtt) => {
    if (extracao !== esta) return;
    extracao = null;
    if (!vtt || !/-->/.test(vtt)) throw new Error('faixa vazia');
    legendasProntas.set(emb.chave, vtt);
    legendasParciais.delete(emb.chave);
    while (legendasProntas.size > 10) legendasProntas.delete(legendasProntas.keys().next().value);
    // Ainda a transmitir o mesmo vídeo, com esta legenda? Mostra-a (a meio de carregar, vai no fim)
    if (!daSessao()) return;
    log('[Transmitir] Legendas embutidas prontas.');
    s.aviso = '';
    s.legVez = (s.legVez || 0) + 1;
    if (!s.preparar) await aplicarLegenda(s);
  }).catch((e) => {
    if (extracao === esta) extracao = null;
    if (ac.signal.aborted) return;
    log(`[Transmitir] Legendas embutidas não foram: ${e.message}`);
    if (sessao === s) s.aviso = 'Não foi possível tirar as legendas embutidas deste vídeo (ex.: legendas em imagem, PGS/VobSub).';
  });
}

async function comando(acao, valor) {
  if (!sessao) throw new Error('Não há nenhuma transmissão.');
  const s = sessao;
  const c = s.cliente;
  if (acao === 'parar') return parar();
  if (acao === 'tocar' || acao === 'continuarJa') {
    // «Continuar já» (ou Play) durante a pausa automática: toca e não volta a pausar nos 90 s seguintes
    if (s.autoPausa || acao === 'continuarJa') { s.autoPausa = false; s.carga = null; s.continuarAte = Date.now() + 90000; }
    await c.tocar();
  } else if (acao === 'pausa') { s.autoPausa = false; s.carga = null; await c.pausar(); }
  else if (acao === 'volume') await c.volume(Number(valor));
  else if (acao === 'mudo') await c.mudo(!!valor);
  else if (acao === 'estiloLegendas') {
    // Tamanho, cor, fundo e posição mudam na hora no Chromecast
    s.estilo = Object.assign({}, s.estilo || {}, valor || {});
    if (typeof c.estiloLegendas === 'function') { const ok = await c.estiloLegendas(s.estilo).catch(() => true); if (ok === false && sessao === s) await recarregarNoPonto(s); }
  }
  else if (acao === 'saltar') {
    const t = Math.max(0, Number(valor) || 0);
    if (extracao && extracao.saltar) extracao.saltar(t);
    if (s.decisao && s.decisao.vivo) {
      // Conversão em tempo real: recomeça o fluxo nesse ponto
      s.preparar = true;
      try {
        for (const b of bilhetes.values()) if (b.processo) { try { b.processo.kill('SIGKILL'); } catch {} }
        bilhetes.clear();
        const base = `http://${enderecoLocalPara(s.aparelho.ip)}:${portaLan}/t/`;
        await carregarNoAparelho(s, t, base);
      } finally { s.preparar = false; }
    } else await c.saltar(t);
    s.carregadoEm = Date.now(); s.autoPausa = false; s.carga = null;
  } else throw new Error('Comando desconhecido.');
  return estado();
}

async function parar() {
  const s = sessao;
  sessao = null;
  if (s) { s.parado = true; if (s.cancelar) s.cancelar(); }
  clearInterval(vigia);
  clearInterval(vigiaCarga);
  fecharTampao();
  pararExtracao();
  limparBilhetes();
  if (s) { try { await s.cliente.parar(); } catch {} try { s.cliente.fechar(); } catch {} log(`[Transmitir] Parado (${s.aparelho.nome}).`); }
  return { ativo: false };
}

function desligar() {
  parar().catch(() => {});
  if (servidorLan) { try { servidorLan.close(); } catch {} servidorLan = null; }
}

// Ao sair do Teldra, nenhum ffmpeg fica a correr
process.on('exit', () => { fecharTampao(); for (const b of bilhetes.values()) if (b.processo) { try { b.processo.kill('SIGKILL'); } catch {} } });

module.exports = {
  configurar, procurar, listaAparelhos, adicionarTv, removerTv, iniciar, comando, trocarLegenda, parar, estado, desligar,
  // para os testes
  _interno: { httpTexto, mimeParaTv, SessaoDlna, SEM_ARRANCAR_MS, AVISO_AUTORIZAR_MS, ipPrivado, enderecoDescricao, lerTv, falhasTv, vigiarCarga, vigiarLegenda, sessaoAtual: () => sessao, tampaoAtual: () => tampaoAtivo, faixaDaPosicao, POSICOES_LEGENDA, estiloCast, corCast, vttComPosicao, perguntaMdns, lerRespostaDns, aparelhosCastDe, aparelhoDlnaDe, codificarMensagem, descodificarMensagem, didl, vttParaSrt, deslocar, juntarVtt, tempoUpnp, lerTempoUpnp, enderecoLocalPara, decidir, aparelhos, tratarPedidoLan, novoBilhete, iniciarServidorLan, bilhetes },
};
