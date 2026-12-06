'use strict';
/**
 * Contadores para perceber de onde vem a demora de um pedido do painel:
 * pedidos ao Telegram (quantos e quanto tempo), espera dos Limites de Taxa, espera por
 * FloodWait e espera pela vez (operações do mesmo disco correm uma de cada vez).
 * Os pedidos lentos ficam no registo (dados/servidor.log) com este resumo.
 */
const estat = { rpcN: 0, rpcMs: 0, taxaMs: 0, floodMs: 0, vezMs: 0, tipos: {} };

function foto() { return { ...estat, tipos: { ...estat.tipos } }; }

function seg(ms) { return (ms / 1000).toFixed(1).replace('.', ',') + ' s'; }

/** Texto curto com o que mudou entre duas fotos. */
function resumo(antes, depois) {
  const d = (k) => Math.max(0, depois[k] - antes[k]);
  const tipos = Object.keys(depois.tipos)
    .map((k) => [k, depois.tipos[k] - (antes.tipos[k] || 0)])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k, n]) => `${k}×${n}`);
  const partes = [`Telegram: ${d('rpcN')} pedido(s), ${seg(d('rpcMs'))}`];
  if (tipos.length) partes[0] += ` (${tipos.join(', ')})`;
  if (d('taxaMs') >= 100) partes.push(`Limites de Taxa ${seg(d('taxaMs'))}`);
  if (d('floodMs') >= 100) partes.push(`FloodWait ${seg(d('floodMs'))}`);
  if (d('vezMs') >= 100) partes.push(`à espera da vez ${seg(d('vezMs'))}`);
  return partes.join(' · ');
}

module.exports = { estat, foto, resumo, seg };
