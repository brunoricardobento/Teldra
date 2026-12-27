'use strict';
/**
 * Fila das operações de discos e primeira leitura de um disco.
 *
 * As operações (abrir, montar, desmontar, painel, apagar) correm uma de cada vez, para o mesmo disco nunca
 * ficar em duas letras. Caso real de 26/12: numa instalação nova, pôr o «NAS Drive» (canal grande) no painel
 * lia o canal inteiro dentro desta fila; foram 2 min 46 s, quase tudo pausas pedidas pelo Telegram, e o
 * desmontar de outro disco esperou por isso. Agora a primeira leitura de um disco (sem índice guardado neste
 * PC) corre fora da fila; quando acaba, o índice está guardado e a operação entra na fila só para as novidades.
 */

class FilaDiscos {
  constructor() { this._fila = Promise.resolve(); }

  /** Corre fn na sua vez. `antes()` pode devolver uma promessa: enquanto ela corre, a fila serve os outros discos. */
  correr(fn, antes = null) {
    let espera = null;
    try { espera = antes ? antes() : null; } catch (e) { return Promise.reject(e); }
    if (espera && typeof espera.then === 'function') return espera.then(() => this._naVez(fn));
    return this._naVez(fn);
  }

  _naVez(fn) {
    const r = this._fila.then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }
}

class PrimeiraLeitura {
  /** criar(disco) → ponte nova desse disco, que carrega o índice guardado (se houver). */
  constructor({ criar, log = () => {} }) {
    this.criar = criar;
    this.log = log;
    this.emCurso = new Map(); // id -> { disco, ponte, promessa }
  }

  /**
   * Lê o canal todo se este PC nunca o leu. Devolve null se já houver índice guardado; senão uma promessa,
   * a mesma para todos os pedidos do mesmo disco. Discos diferentes não esperam uns pelos outros.
   */
  ler(disco) {
    const id = String(disco.id);
    const ja = this.emCurso.get(id);
    if (ja) return ja.promessa;
    const ponte = this.criar(disco);
    if (ponte.estado && ponte.estado.varridoTotalEm) return null;
    const x = { disco, ponte, promessa: null };
    this.emCurso.set(id, x);
    x.promessa = (async () => {
      try {
        const nome = disco.title || disco.nome || id;
        if (!(await ponte.preparar({ criarSeAusente: false }))) {
          throw Object.assign(new Error(`O canal "${nome}" já não existe no Telegram.`), { code: 'ENOENT' });
        }
        this.log(`[Telegram] Primeira leitura do disco "${nome}" neste PC: os outros discos continuam a funcionar.`);
        const r = await ponte.varreduraTotal();
        if (r && r.ok === false) throw new Error(`Não consegui ler o disco "${nome}".`);
        this.log(`[Telegram] Disco "${nome}" lido: ${(r && r.lidas) || 0} mensagem(ns).`);
      } finally { this.emCurso.delete(id); }
    })();
    return x.promessa;
  }

  /** Para o painel: os discos a serem lidos agora e quantas mensagens já leram. */
  resumo() {
    return [...this.emCurso.values()].map(({ disco, ponte }) => ({
      id: String(disco.id), nome: disco.nome || disco.title || '', lidas: Number(ponte.lidasAgora) || 0,
    }));
  }
}

module.exports = { FilaDiscos, PrimeiraLeitura };
