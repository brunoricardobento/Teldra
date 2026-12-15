'use strict';
/**
 * Leitura dos discos do Telegram ao abri-los (arranque, juntar ao painel, montar um disco extra).
 *
 * Caso real de 14/12: com o «NAS Drive» (canal grande) como disco do painel em vez de disco ativo, cada
 * arranque esperava pela releitura completa desse canal (1 s por página de 100 mensagens) antes de o
 * painel abrir. O disco ativo já fazia isto bem: lê só as novidades e relê o canal todo em segundo plano.
 * Agora todos os discos fazem o mesmo:
 *   - com índice guardado: lê só as mensagens novas (segundos) e, se a última releitura completa tiver
 *     mais de 12 h, põe-na na fila de segundo plano (cópia do índice, 3 s por página);
 *   - sem índice (disco nunca lido neste PC): leitura completa já, porque sem ela não há nada para mostrar.
 * A fila relê um disco de cada vez, para não juntar pedidos ao Telegram (FloodWait).
 */

class FilaReleitura {
  constructor({ log = () => {}, aoMudar = null } = {}) {
    this.log = log;
    this.aoMudar = aoMudar; // (emCurso: boolean) → para o painel mostrar «a reler o canal»
    this.fila = [];
    this.atual = null;
  }

  /** Ponte em releitura agora ou à espera na fila? */
  tem(p) { return this.atual === p || this.fila.some((x) => x.p === p); }
  get emCurso() { return !!this.atual; }

  /**
   * Põe a releitura completa de [p] na fila. [reaplicar] refaz a árvore do painel depois da troca.
   * [ativa] (opcional) diz se a ponte ainda está em uso quando chega a vez dela.
   */
  pedir(p, reaplicar, { nome = '', ativa = null } = {}) {
    if (!p || typeof p.varreduraTotalSombra !== 'function' || this.tem(p)) return false;
    this.fila.push({ p, reaplicar, nome, ativa });
    if (!this.atual) this._proximo();
    return true;
  }

  _proximo() {
    const item = this.fila.shift();
    if (!item) { this.atual = null; if (this.aoMudar) try { this.aoMudar(false); } catch {} return; }
    if (item.ativa && !item.ativa()) return this._proximo();
    this.atual = item.p;
    if (this.aoMudar) try { this.aoMudar(true); } catch {}
    const nome = item.nome ? ` «${item.nome}»` : '';
    (async () => {
      try {
        this.log(`[Telegram] A reler o canal${nome} todo em segundo plano...`);
        const r = await item.p.varreduraTotalSombra();
        if (item.ativa && !item.ativa()) return;
        if (r && r.ok) { if (item.reaplicar) item.reaplicar(); this.log(`[Telegram] Canal${nome} relido: ${r.lidas} mensagem(ns).`); }
        else if (r && r.motivo) this.log(`[Telegram] Releitura do canal${nome} adiada:`, r.motivo);
      } catch (e) {
        this.log(`[Telegram] Falha ao reler o canal${nome} em segundo plano:`, e.message);
      } finally {
        this.atual = null;
        this._proximo();
      }
    })();
  }
}

/**
 * Lê um disco ao abri-lo sem fazer esperar quem o abre pela releitura completa (ver o topo).
 * Devolve 'total' (leitura completa feita agora), 'novidades' ou 'novidades+fila'.
 */
async function lerAoAbrir(p, { fila, reaplicar, nome = '', ativa = null } = {}) {
  if (!p.estado || !p.estado.varridoTotalEm) {
    await p.varreduraTotal();
    return 'total';
  }
  await p.varreduraIncremental();
  if (fila && p.precisaVarreduraTotal()) { fila.pedir(p, reaplicar, { nome, ativa }); return 'novidades+fila'; }
  return 'novidades';
}

module.exports = { FilaReleitura, lerAoAbrir };
