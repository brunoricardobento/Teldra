'use strict';
/**
 * Tampão de leitura antecipada para a TV (Chromecast/DLNA).
 *
 * A TV pede o vídeo aos bocados e o Telegram nem sempre dá a velocidade de que o vídeo precisa.
 * O tampão lê o ficheiro à frente do ponto que a TV está a ver (até ~10 min) e guarda-o em disco,
 * em segmentos (um ficheiro por zona contínua: nada de ficheiros enormes cheios de zeros, que o
 * Windows encheria devagar quando a TV pede o fim do vídeo primeiro). A TV (ou o ffmpeg, nas
 * conversões) lê sempre daqui: o que já está guardado sai logo; o resto espera pela leitura.
 *
 * Com isto o Teldra sabe quantos segundos tem guardados à frente e pode pausar a TV antes de
 * engasgar (src/transmitir.js), retomando com ~60 s guardados.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const BLOCO_LEITURA = 256 * 1024;
const MAX_DISCO = 6 * 1024 * 1024 * 1024; // acima disto larga as zonas já vistas
const FRENTE_SEG = 600;                    // lê no máximo 10 min à frente do ponto da TV
const VEZ_MS = 1500; // dois pedidos à espera de zonas diferentes: a leitura serve cada um pelo menos este tempo
const FRENTE_SEM_DURACAO = 512 * 1024 * 1024;

class Tampao {
  constructor({ origem, pasta, rotulo = 'tv', log = () => {} }) {
    this.origem = origem;
    this.pasta = path.join(pasta || os.tmpdir(), 'tampao-' + crypto.randomBytes(5).toString('hex'));
    this.rotulo = rotulo;
    this.log = log;
    this.tamanho = 0;
    this.segs = [];          // { inicio, fim (exclusivo), ficheiro, fd }
    this.cursor = 0;         // onde a leitura deve estar (o último sítio pedido que faltava)
    this.posReproducao = 0;  // bytes: onde a TV vai (src/transmitir.js atualiza)
    this.bps = 0;            // bytes por segundo do vídeo (tamanho / duração), se se souber
    this.fechado = false;
    this.pedidoAtual = null; // { req, pos }
    this.esperas = new Set();        // pedidos da TV à espera de bytes
    this.esperasLeitura = new Set(); // a leitura, à espera de ter que fazer
    this.dono = null;                // o pedido que escolheu o cursor: { vivo() }
    this.donoEm = 0;
    this.amostras = [];      // { t, n }: velocidade da leitura
    this.velocidade = 0;     // MB/s das leituras recentes
  }

  async iniciar() {
    fs.mkdirSync(this.pasta, { recursive: true });
    this.tamanho = await this._tamanhoDaOrigem();
    if (!this.tamanho) throw new Error('Tamanho do ficheiro desconhecido');
    this._trabalhar();
    return this;
  }

  _tamanhoDaOrigem() {
    return new Promise((resolve) => {
      const u = new URL(this.origem);
      const pr = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: { Range: 'bytes=0-0', 'X-Teldra-Rotulo': this.rotulo } }, (r) => {
        const m = /\/(\d+)\s*$/.exec(r.headers['content-range'] || '');
        resolve(m ? Number(m[1]) : Number(r.headers['content-length'] || 0));
        r.resume();
      });
      pr.on('error', () => resolve(0));
      pr.setTimeout(30000, () => { pr.destroy(); resolve(0); });
      pr.end();
    });
  }

  // ---- zonas guardadas ----
  _segDe(pos) { return this.segs.find((s) => s.inicio <= pos && pos < s.fim) || null; }
  /** Primeiro byte em falta a partir de [pos] (as zonas podem encostar umas às outras). */
  fimContiguo(pos) {
    let p = pos;
    for (;;) { const s = this._segDe(p); if (!s) return p; p = s.fim; }
  }
  completo(pos) { return this.fimContiguo(pos) >= this.tamanho; }
  /** Segundos guardados à frente de [pos] (bytes). */
  segundosAFrente(pos) {
    if (!this.bps) return 0;
    return (this.fimContiguo(pos) - pos) / this.bps;
  }
  bytesEmDisco() { return this.segs.reduce((a, s) => a + (s.fim - s.inicio), 0); }

  // ---- leitura do Telegram (pela origem do painel) ----
  // Duas filas à parte: chegar bytes acorda os pedidos; mudar o cursor acorda só a leitura. Com uma fila só, dois
  // pedidos à espera de zonas diferentes acordavam-se um ao outro sem fim e o servidor inteiro ficava preso.
  _acordar(fila = this.esperas) { const l = [...fila]; fila.clear(); for (const f of l) f(); }
  _esperar(ms, fila = this.esperas) { return new Promise((r) => { const t = setTimeout(() => { fila.delete(fim); r(); }, ms); const fim = () => { clearTimeout(t); r(); }; fila.add(fim); }); }
  _limiteFrente() { return this.bps ? this.bps * FRENTE_SEG : FRENTE_SEM_DURACAO; }

  async _trabalhar() {
    while (!this.fechado) {
      const inicio = this.fimContiguo(this.cursor);
      if (inicio >= this.tamanho) { await this._esperar(1000, this.esperasLeitura); continue; }
      // Já há bastante guardado à frente da TV: espera que ela ande
      if (inicio - Math.max(this.posReproducao, this.cursor) > this._limiteFrente()) { await this._esperar(1000, this.esperasLeitura); continue; }
      await this._lerDesde(inicio).catch((e) => { if (!this.fechado) this.log(`[Transmitir] Leitura antecipada: ${e.message}`); });
      if (!this.fechado) await this._esperar(150, this.esperasLeitura);
    }
  }

  _lerDesde(inicio) {
    return new Promise((resolve, reject) => {
      const u = new URL(this.origem);
      let seg = this.segs.find((s) => s.fim === inicio);
      if (!seg) {
        this._largarSeCheio();
        const ficheiro = path.join(this.pasta, String(inicio) + '.bin');
        seg = { inicio, fim: inicio, ficheiro, fd: fs.openSync(ficheiro, 'w+') };
        this.segs.push(seg);
      }
      const pr = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: { Range: `bytes=${inicio}-`, 'X-Teldra-Rotulo': this.rotulo } }, (r) => {
        if (r.statusCode !== 206 && !(r.statusCode === 200 && inicio === 0)) { r.resume(); return reject(new Error('HTTP ' + r.statusCode)); }
        r.on('data', (d) => {
          if (this.fechado || seg.fd === null) { pr.destroy(); return; }
          try { fs.writeSync(seg.fd, d, 0, d.length, seg.fim - seg.inicio); } catch (e) { pr.destroy(); return reject(e); }
          seg.fim += d.length;
          this._amostra(d.length);
          this._acordar();
          // A TV saltou para longe (o que falta está noutro sítio) ou já há o suficiente: para aqui
          const longe = !(this.cursor >= seg.inicio && this.cursor <= seg.fim + 8 * 1024 * 1024) && this.fimContiguo(this.cursor) !== seg.fim;
          const cheio = seg.fim - Math.max(this.posReproducao, this.cursor) > this._limiteFrente();
          // Encostou a uma zona já guardada: junta e segue a partir do fim dela
          const encostou = this.segs.some((s) => s !== seg && s.inicio === seg.fim);
          if (longe || cheio || encostou) pr.destroy();
        });
        r.on('end', resolve);
        r.on('close', resolve);
        r.on('error', resolve);
      });
      this.pedidoAtual = pr;
      this.segAtual = seg;
      pr.on('error', (e) => (this.fechado ? resolve() : reject(e)));
      pr.setTimeout(60000, () => pr.destroy(new Error('sem resposta da origem')));
      pr.end();
    });
  }

  _amostra(n) {
    const agora = Date.now();
    this.amostras.push({ t: agora, n });
    while (this.amostras.length && agora - this.amostras[0].t > 10000) this.amostras.shift();
    const bytes = this.amostras.reduce((a, x) => a + x.n, 0);
    const span = (agora - this.amostras[0].t) / 1000;
    if (span >= 2) this.velocidade = bytes / 1048576 / span;
  }

  /** Disco a encher: larga as zonas que ficaram para trás da TV (mais de 2 min). */
  _largarSeCheio() {
    if (this.bytesEmDisco() < MAX_DISCO) return;
    const atras = this.posReproducao - (this.bps ? this.bps * 120 : 256 * 1024 * 1024);
    for (const s of [...this.segs]) {
      if (s.fim < atras) {
        try { fs.closeSync(s.fd); } catch {}
        s.fd = null;
        try { fs.rmSync(s.ficheiro, { force: true }); } catch {}
        this.segs.splice(this.segs.indexOf(s), 1);
      }
    }
  }

  // ---- entrega à TV / ao ffmpeg ----
  /** Lê [a, b] (inclusivo): o que está guardado sai logo, o resto espera pela leitura. Acaba quando vivo() der false. */
  async *ler(a, b, vivo = () => true) {
    const eu = { vivo };
    try { yield* this._ler(a, b, eu); } finally { if (this.dono === eu) this.dono = null; }
  }
  async *_ler(a, b, eu) {
    let pos = a;
    while (pos <= b && !this.fechado && eu.vivo()) {
      const s = this._segDe(pos);
      if (s && s.fd !== null) {
        const n = Math.min(BLOCO_LEITURA, s.fim - pos, b + 1 - pos);
        const buf = Buffer.allocUnsafe(n);
        const lidos = fs.readSync(s.fd, buf, 0, n, pos - s.inicio);
        if (lidos <= 0) { await this._esperar(50); continue; }
        pos += lidos;
        yield lidos === n ? buf : buf.subarray(0, lidos);
        continue;
      }
      // Em falta: a leitura vai para aqui (se ainda não estiver a caminho)
      const outro = this.dono && this.dono !== eu && this.dono.vivo() && Date.now() - this.donoEm < VEZ_MS;
      if (this.cursor !== pos && !outro) {
        if (this.dono !== eu) { this.dono = eu; this.donoEm = Date.now(); }
        const sa = this.segAtual;
        const aCaminho = !!(sa && this.pedidoAtual && sa.inicio <= pos && pos <= sa.fim + 8 * 1024 * 1024);
        this.cursor = pos;
        if (!aCaminho && this.pedidoAtual) { try { this.pedidoAtual.destroy(); } catch {} }
        this._acordar(this.esperasLeitura);
      }
      await this._esperar(200);
    }
  }

  /** Pedido HTTP com Range vindo da TV ou do ffmpeg. */
  async servir(req, res, cabecalhos = {}) {
    res.on('error', () => {});
    let a = 0, b = this.tamanho - 1, parcial = false;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      parcial = true;
      if (m[1] === '' && m[2] !== '') { a = Math.max(0, this.tamanho - Number(m[2])); }
      else { a = Number(m[1] || 0); if (m[2] !== '') b = Math.min(b, Number(m[2])); }
      if (a >= this.tamanho) { res.writeHead(416, Object.assign({ 'Content-Range': `bytes */${this.tamanho}` }, cabecalhos)); return res.end(); }
    }
    const h = Object.assign({}, cabecalhos, { 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
    if (parcial) h['Content-Range'] = `bytes ${a}-${b}/${this.tamanho}`;
    res.writeHead(parcial ? 206 : 200, h);
    if (req.method === 'HEAD') return res.end();
    let fechou = false;
    res.on('close', () => { fechou = true; });
    for await (const buf of this.ler(a, b, () => !fechou)) {
      if (fechou) return;
      if (!res.write(buf)) await new Promise((r) => { const f = () => { res.off('drain', f); res.off('close', f); r(); }; res.on('drain', f); res.on('close', f); });
    }
    if (!fechou) res.end();
  }

  fechar() {
    this.fechado = true;
    try { if (this.pedidoAtual) this.pedidoAtual.destroy(); } catch {}
    this._acordar();
    this._acordar(this.esperasLeitura);
    for (const s of this.segs) { try { if (s.fd !== null) fs.closeSync(s.fd); } catch {} s.fd = null; }
    this.segs = [];
    try { fs.rmSync(this.pasta, { recursive: true, force: true }); } catch {}
  }
}

module.exports = { Tampao, FRENTE_SEG };
