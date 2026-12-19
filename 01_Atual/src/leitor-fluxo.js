'use strict';
/**
 * Sequential reading of a stream (e.g. the body of an upload from the panel) in exact-size pieces,
 * with backpressure: the stream is paused while more than `limite` bytes wait to be read. Lets an
 * upload go straight to the cloud as the bytes arrive, without a temporary copy on disk.
 */

class FilaBytes {
  constructor() { this.bufs = []; this.length = 0; }
  push(b) { if (b && b.length) { this.bufs.push(b); this.length += b.length; } }
  /** Takes up to `n` bytes from the front. */
  take(n) {
    const quer = Math.min(n, this.length);
    if (quer <= 0) return Buffer.alloc(0);
    if (this.bufs[0].length === quer) { this.length -= quer; return this.bufs.shift(); }
    const out = Buffer.allocUnsafe(quer);
    let feito = 0;
    while (feito < quer) {
      const b = this.bufs[0];
      const k = Math.min(b.length, quer - feito);
      b.copy(out, feito, 0, k);
      feito += k;
      if (k === b.length) this.bufs.shift(); else this.bufs[0] = b.subarray(k);
    }
    this.length -= quer;
    return out;
  }
}

class LeitorFluxo {
  /**
   * @param {import('stream').Readable} fluxo
   * @param {object} [opts]
   * @param {number} [opts.limite] bytes kept in memory before pausing the stream (default 16 MiB)
   * @param {(n:number)=>void} [opts.aoReceber] called with the total received so far
   */
  constructor(fluxo, { limite = 16 * 1024 * 1024, aoReceber = null } = {}) {
    this.fluxo = fluxo;
    this.limite = limite;
    this.fila = new FilaBytes();
    this.recebidos = 0;
    this.lidos = 0;
    this.fim = false;
    this.erro = null;
    this._acordar = null;
    const acordar = () => { const f = this._acordar; this._acordar = null; if (f) f(); };
    fluxo.on('data', (c) => {
      this.fila.push(c);
      this.recebidos += c.length;
      if (aoReceber) aoReceber(this.recebidos);
      if (this.fila.length >= this.limite) fluxo.pause();
      acordar();
    });
    fluxo.on('end', () => { this.fim = true; acordar(); });
    const cortar = (e) => {
      if (this.fim) return;
      if (!this.erro) this.erro = e || Object.assign(new Error('Envio cancelado'), { code: 'ECONNRESET' });
      acordar();
    };
    fluxo.on('error', cortar);
    fluxo.on('aborted', () => cortar(null));
    fluxo.on('close', () => cortar(null));
  }

  /** Stops reading: the next read() throws (the upload is cancelled). */
  cancelar() {
    if (!this.erro) this.erro = Object.assign(new Error('Envio cancelado'), { code: 'ECANCELED' });
    const f = this._acordar; this._acordar = null; if (f) f();
  }

  /** Exactly `n` bytes (fewer only if the stream ended); throws if the stream was cut. */
  async read(n) {
    for (;;) {
      if (this.fila.length >= n || this.fim) break;
      if (this.erro) throw this.erro;
      if (this.fluxo.isPaused && this.fluxo.isPaused()) this.fluxo.resume();
      await new Promise((r) => { this._acordar = r; });
    }
    const b = this.fila.take(n);
    this.lidos += b.length;
    if (this.fila.length < this.limite && !this.fim && this.fluxo.isPaused && this.fluxo.isPaused()) this.fluxo.resume();
    return b;
  }

  /** The reading function, for whoever only needs read(n). */
  get ler() { return (n) => this.read(n); }
}

module.exports = { LeitorFluxo, FilaBytes };
