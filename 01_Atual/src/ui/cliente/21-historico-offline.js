// ==================== HISTÓRICO DE TRANSFERÊNCIAS E FICHEIROS OFF-LINE ====================
// Iguais aos da app Android (pedido do Bruno, 21/12):
// - Histórico de transferências: A decorrer, Concluídas e Falhadas, guardado até «Limpar concluídas».
// - Ficheiros off-line: cópia inteira no PC (dados/offline), fora da cache de leitura; volta a
//   descarregar sozinha quando o ficheiro muda no disco. Só discos Telegram.

const historicoEstado = { aba: 'ativas', itens: [], vigia: null };

function abrirHistorico(aba) {
  if (aba) historicoEstado.aba = aba;
  document.getElementById('historicoModal').classList.add('show');
  carregarHistorico();
  if (historicoEstado.vigia) clearInterval(historicoEstado.vigia);
  historicoEstado.vigia = setInterval(function () {
    if (!document.getElementById('historicoModal').classList.contains('show')) { clearInterval(historicoEstado.vigia); historicoEstado.vigia = null; return; }
    carregarHistorico();
  }, 2000);
}

async function carregarHistorico() {
  try {
    const r = await api('/_api/historico');
    historicoEstado.itens = r.itens || [];
  } catch (e) { /* sem servidor: mostra o que havia */ }
  renderHistorico();
}

function escolherAbaHistorico(aba) { historicoEstado.aba = aba; renderHistorico(); }

function linhaHistorico(it) {
  const seta = it.sentido === 'descarga' ? '↓' : '↑';
  const tipo = it.sentido === 'descarga' ? tx('Descarga') : tx('Envio');
  let det = tipo + ' · ' + bytesLegiveis(it.bytes) + ' · ' + dataLegivel(it.fim);
  if (it.estado === 'cancelada') det += ' · ' + tx('Cancelada');
  else if (it.estado === 'falhada') det += ' · ' + (it.feitos ? tx('parou em {} de {}', bytesLegiveis(it.feitos), bytesLegiveis(it.bytes)) : tx('Falhou'));
  const erro = it.erro ? '<div class="hist-erro">' + esc(tx(it.erro)) + '</div>' : '';
  return '<div class="hist-linha"><span class="hist-seta ' + (it.sentido === 'descarga' ? 'desce' : 'sobe') + '">' + seta + '</span>'
    + '<div class="hist-corpo"><div class="hist-nome" translate="no" title="' + esc(it.nome) + '">' + esc(it.nome) + '</div>'
    + '<div class="hist-det">' + esc(det) + '</div>' + erro + '</div></div>';
}

function linhasAtivas() {
  const out = [];
  const p = state.envios || null;
  const vistos = new Set();
  for (const t of (p && p.emCurso) || []) {
    vistos.add(t.id);
    const pct = t.total ? Math.min(100, Math.round((t.feito / t.total) * 100)) : 0;
    out.push(linhaAtiva('↑', t.nome, pct, tx('{} de {} · a enviar', bytesLegiveis(t.feito), bytesLegiveis(t.total))));
  }
  for (const t of (state.status && state.status.active) || []) {
    if (vistos.has(t.id) || /^(enviando|guardando)/.test(t.type || '')) continue;
    const pct = t.total ? Math.min(100, Math.round((t.done / t.total) * 100)) : 0;
    const desce = /descarregar|transmitir/.test(t.type || '');
    out.push(linhaAtiva(desce ? '↓' : '↑', t.name, pct, tx(t.type || '') + (t.total ? ' · ' + tx('{} de {}', bytesLegiveis(t.done), bytesLegiveis(t.total)) : '')));
  }
  const fila = ((p && p.fila) || []);
  if (fila.length) {
    out.push('<div class="tray-fila-hd">' + txH('Em fila ({})', fila.length + ((p && p.filaMais) || 0)) + '</div>');
    fila.slice(0, 100).forEach(function (f) {
      out.push('<div class="tray-fila"><span class="tray-nome" translate="no">' + esc(f.nome || '…') + '</span><span>' + (f.tamanho ? bytesLegiveis(f.tamanho) : '') + '</span></div>');
    });
  }
  return out;
}
function linhaAtiva(seta, nome, pct, det) {
  return '<div class="hist-linha"><span class="hist-seta ' + (seta === '↓' ? 'desce' : 'sobe') + '">' + seta + '</span><div class="hist-corpo">'
    + '<div class="hist-nome" translate="no" title="' + esc(nome) + '">' + esc(nome) + '</div>'
    + '<div class="hist-det">' + esc(det) + ' · ' + pct + '%</div><div class="bar"><div style="width:' + pct + '%"></div></div></div></div>';
}

function renderHistorico() {
  const el = document.getElementById('historicoCorpo');
  const abas = document.getElementById('historicoAbas');
  if (!el || !abas) return;
  const itens = historicoEstado.itens;
  const concluidas = itens.filter(function (x) { return x.estado === 'concluida'; });
  const falhadas = itens.filter(function (x) { return x.estado !== 'concluida'; });
  const ativas = linhasAtivas();
  const nAtivas = ativas.filter(function (h) { return h.indexOf('hist-linha') >= 0 || h.indexOf('tray-fila"') >= 0; }).length;
  const defs = [['ativas', tx('A decorrer'), nAtivas], ['concluidas', tx('Concluídas'), concluidas.length], ['falhadas', tx('Falhadas'), falhadas.length]];
  abas.innerHTML = defs.map(function (d) {
    return '<button class="hist-aba' + (historicoEstado.aba === d[0] ? ' on' : '') + '" onclick="escolherAbaHistorico(\'' + d[0] + '\')">' + esc(d[1]) + ' <span class="pill">' + d[2] + '</span></button>';
  }).join('');
  let html;
  if (historicoEstado.aba === 'ativas') html = ativas.join('');
  else html = (historicoEstado.aba === 'concluidas' ? concluidas : falhadas).slice(0, 400).map(linhaHistorico).join('');
  el.innerHTML = html || '<div class="hist-vazio">' + txH('Nenhuma transferência') + '<br><small>' + txH('Os envios e as descargas aparecem aqui.') + '</small></div>';
  const bLimpar = document.getElementById('btnHistLimpar');
  if (bLimpar) {
    bLimpar.style.display = historicoEstado.aba === 'ativas' ? 'none' : '';
    bLimpar.textContent = historicoEstado.aba === 'concluidas' ? tx('Limpar concluídas') : tx('Limpar falhadas');
  }
}

async function limparHistorico() {
  const concl = historicoEstado.aba === 'concluidas';
  const pergunta = concl ? tx('Limpar as transferências concluídas? Os ficheiros não são afetados.') : tx('Limpar as transferências falhadas e canceladas? Os ficheiros não são afetados.');
  if (!confirm(pergunta)) return;
  try {
    await api('/_api/historico/limpar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ estados: concl ? ['concluida'] : ['falhada', 'cancelada'] }) });
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
  carregarHistorico();
}

// ---------- Ficheiros off-line ----------

function iconeOffline(it) {
  if (!it || !it.offline) return '';
  const t = { ok: tx('Disponível off-line'), falta: tx('Off-line: ainda não descarregado'), 'a-descarregar': tx('Off-line: a descarregar'), erro: tx('Off-line: falhou a descarga, tenta de novo sozinho') }[it.offline] || '';
  return '<span class="icone-offline ' + esc(it.offline) + '" title="' + esc(t) + '">' + (it.offline === 'ok' ? '⤓' : '⇣') + '</span>';
}

async function marcarOffline(paths, sim) {
  if (!paths.length) return;
  try {
    const r = await api('/_api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'offline', paths: paths, offline: sim }) });
    if (r && r.errors && r.errors.length) toast(tx(r.errors[0].error), 5000);
    else toast(sim ? (paths.length === 1 ? tx('Disponível off-line: a cópia vai ser descarregada para este PC.') : tx('{} itens disponíveis off-line: as cópias vão ser descarregadas para este PC.', paths.length))
      : tx('Removido do off-line: a cópia neste PC é apagada.'));
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
  await loadList();
}
function toggleOffline(idx) {
  const it = state.items[idx]; if (!it) return;
  marcarOffline(it.merged && Array.isArray(it.paths) ? it.paths : [it.path], !it.offline);
}
function bulkToggleOffline() {
  const sel = state.items.filter(function (x) { return state.selected.has(x.path); });
  if (!sel.length) return;
  marcarOffline(sel.map(function (x) { return x.path; }), !sel.every(function (x) { return !!x.offline; }));
}

/** Banner of the /_offline view: how many files are on the PC and a button for what is missing. */
async function bannerOffline(badge, modeLabel) {
  badge.className = 'banner-mode rw';
  badge.textContent = tx('⤓ Ficheiros off-line · {}', modeLabel);
  try {
    const r = await api('/_api/offline');
    if (state.path !== '/_offline' || !r.resumo) return;
    const s = r.resumo;
    let txt = tx('⤓ Ficheiros off-line: {} de {} neste PC ({})', s.ok, s.ficheiros, bytesLegiveis(r.espaco.bytes));
    if (s.aDescarregar) txt += ' · ' + tx('a descarregar…');
    badge.innerHTML = esc(txt) + (s.falta && !s.aDescarregar ? ' <button class="btn sm" style="margin-left:8px" onclick="descarregarOfflineEmFalta()">' + txH('Descarregar o que falta ({})', s.falta) + '</button>' : '');
  } catch (e) {}
}
async function descarregarOfflineEmFalta() {
  try { await api('/_api/offline/verificar', { method: 'POST' }); toast(tx('A descarregar os ficheiros off-line em falta…')); } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
  setTimeout(function () { if (state.path === '/_offline') loadList(); }, 1500);
}

/** Settings › Cache: space used by the offline copies and the button to delete them. */
async function atualizarEspacoOffline() {
  const el = document.getElementById('offlineEspaco');
  if (!el) return;
  try {
    const r = await api('/_api/offline');
    el.textContent = r.espaco && r.espaco.ficheiros ? tx('{} ficheiros · {}', r.espaco.ficheiros, bytesLegiveis(r.espaco.bytes)) : tx('Nenhum ficheiro off-line');
  } catch (e) { el.textContent = '—'; }
}
async function apagarCopiasOffline() {
  if (!confirm(tx('Apagar todas as cópias off-line deste PC? Os ficheiros continuam no Telegram; deixam de abrir sem internet e as marcas off-line saem.'))) return;
  try {
    const r = await api('/_api/offline/apagar-tudo', { method: 'POST' });
    toast(tx('Cópias off-line apagadas: {} libertados.', bytesLegiveis(r.bytes || 0)));
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
  atualizarEspacoOffline();
  if (state.path === '/_offline') loadList();
}
