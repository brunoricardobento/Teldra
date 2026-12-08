// ==================== PAINEL LATERAL MODULAR E VISTAS ====================
// Estado da lateral (largura, escondida, secções recolhidas e alturas) e larguras
// das colunas da vista Detalhes ficam no localStorage. Usa-se `var` e leitura
// preguiçosa porque o arranque (07-editor.js) pode chamar estas funções antes de
// este ficheiro correr.
var LATERAL_PADRAO = { largura: 268, escondida: false, recolhidas: {}, alturas: {} };
var COLUNAS_PADRAO = { nome: 380, pasta: 220, mtime: 165, tipo: 170, tamanho: 110 };
var _lateral = null;
var _colunas = null;
var _ajusteRecente = false;

function lerJsonGuardado(chave, padrao) {
  try {
    const v = JSON.parse(localStorage.getItem(chave) || 'null');
    return v && typeof v === 'object' ? v : padrao;
  } catch { return padrao; }
}
function lateralEstado() {
  if (!_lateral) {
    const g = lerJsonGuardado('tdd_lateral', {});
    _lateral = {
      largura: Number(g.largura) || LATERAL_PADRAO.largura,
      escondida: !!g.escondida,
      recolhidas: Object.assign({}, g.recolhidas || {}),
      alturas: Object.assign({}, g.alturas || {}),
    };
  }
  return _lateral;
}
function guardarLateral() {
  try { localStorage.setItem('tdd_lateral', JSON.stringify(lateralEstado())); } catch {}
}
function colunas() {
  if (!_colunas) _colunas = Object.assign({}, COLUNAS_PADRAO, lerJsonGuardado('tdd_colunas', {}));
  return _colunas;
}
function guardarColunas() {
  try { localStorage.setItem('tdd_colunas', JSON.stringify(colunas())); } catch {}
}

// Arrastar genérico: chama mover(e) a cada movimento e fim(e) ao largar.
function arrastar(ev, cursor, mover, fim) {
  ev.preventDefault();
  ev.stopPropagation();
  document.body.classList.add('a-arrastar');
  document.body.style.cursor = cursor;
  const mv = function (e) { mover(e); };
  const up = function (e) {
    window.removeEventListener('mousemove', mv);
    window.removeEventListener('mouseup', up);
    document.body.classList.remove('a-arrastar');
    document.body.style.cursor = '';
    if (fim) fim(e);
  };
  window.addEventListener('mousemove', mv);
  window.addEventListener('mouseup', up);
}
function marcarAjusteRecente() {
  _ajusteRecente = true;
  setTimeout(function () { _ajusteRecente = false; }, 0);
}

// ---------- Lateral ----------
function aplicarLateral() {
  const l = lateralEstado();
  document.documentElement.style.setProperty('--lateral', Math.round(l.largura) + 'px');
  document.body.classList.toggle('lateral-escondida', !!l.escondida);
  document.querySelectorAll('.lat-sec').forEach(function (sec) {
    const id = sec.dataset.sec;
    const bd = sec.querySelector('.lat-sec-bd');
    sec.classList.toggle('recolhida', !!l.recolhidas[id]);
    const h = Number(l.alturas[id]) || 0;
    sec.classList.toggle('altura-fixa', h > 0);
    if (bd) bd.style.height = h > 0 ? h + 'px' : '';
  });
}
function alternarSeccao(id) {
  const l = lateralEstado();
  l.recolhidas[id] = !l.recolhidas[id];
  guardarLateral();
  aplicarLateral();
}
function iniciarAjusteSeccao(ev, id) {
  const sec = document.getElementById('latSec_' + id);
  const bd = sec && sec.querySelector('.lat-sec-bd');
  if (!bd) return;
  const pega = ev.currentTarget;
  const y0 = ev.clientY;
  const h0 = bd.getBoundingClientRect().height;
  pega.classList.add('ativo');
  arrastar(ev, 'row-resize', function (e) {
    const h = Math.max(28, Math.round(h0 + e.clientY - y0));
    sec.classList.add('altura-fixa');
    bd.style.height = h + 'px';
    lateralEstado().alturas[id] = h;
  }, function () {
    pega.classList.remove('ativo');
    guardarLateral();
  });
}
function reporAlturaSeccao(id) {
  delete lateralEstado().alturas[id];
  guardarLateral();
  aplicarLateral();
}
function iniciarAjusteLateral(ev) {
  const x0 = ev.clientX;
  const w0 = document.querySelector('.sidebar').getBoundingClientRect().width;
  document.body.classList.add('a-arrastar-lateral');
  arrastar(ev, 'col-resize', function (e) {
    const w = Math.max(200, Math.min(560, Math.round(w0 + e.clientX - x0)));
    lateralEstado().largura = w;
    document.documentElement.style.setProperty('--lateral', w + 'px');
  }, function () {
    document.body.classList.remove('a-arrastar-lateral');
    guardarLateral();
  });
}
function esconderLateral(sim) {
  lateralEstado().escondida = !!sim;
  guardarLateral();
  aplicarLateral();
}

// ---------- Vistas ----------
function normalizarVista(v) {
  if (v === 'grid') return 'miniaturas';
  if (v === 'list') return 'detalhes';
  return ['detalhes', 'miniaturas', 'icones'].indexOf(v) >= 0 ? v : 'miniaturas';
}
function setView(v) {
  state.view = normalizarVista(v);
  try { localStorage.setItem('tdd_view', state.view); } catch {}
  updateChrome();
  renderItems();
}
function atualizarBotoesVista() {
  document.querySelectorAll('#vistas .vista-btn').forEach(function (b) {
    b.classList.toggle('ativa', b.dataset.vista === state.view);
  });
}
function tipoLegivel(it) {
  if (it.type === 'dir') return i18n(it.merged ? 'Pasta fundida' : 'Pasta de ficheiros');
  const n = String(it.name || '');
  const i = n.lastIndexOf('.');
  const ext = i > 0 && i < n.length - 1 ? n.slice(i + 1).toUpperCase() : '';
  const base = i18n({ video: 'Vídeo', audio: 'Áudio', image: 'Imagem', doc: 'Documento' }[it.category] || 'Ficheiro');
  return ext ? base + ' ' + ext : base;
}
function fmtDataCompleta(ms) {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '');
  } catch { return ''; }
}
function ordenarItens(items, pastasPrimeiro) {
  const sentido = state.sortDir === 'desc' ? -1 : 1;
  items.sort(function (a, b) {
    if (pastasPrimeiro && a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    let r = 0;
    if (state.sort === 'size') r = (a.size || 0) - (b.size || 0);
    else if (state.sort === 'mtime') r = (a.mtime || 0) - (b.mtime || 0);
    else if (state.sort === 'type') r = tipoLegivel(a).localeCompare(tipoLegivel(b), 'pt');
    if (!r) r = String(a.name).localeCompare(String(b.name), 'pt');
    return r * sentido;
  });
  return items;
}
function ordenarPorColuna(ord) {
  if (_ajusteRecente) return;
  if (state.sort === ord) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
  else { state.sort = ord; state.sortDir = 'asc'; }
  try { localStorage.setItem('tdd_sort', state.sort); localStorage.setItem('tdd_sdir', state.sortDir); } catch {}
  ordenarItens(state.items, !state.isSpecial && !state.globalFilter);
  state.lastClickedIdx = -1;
  updateChrome();
  renderItems();
}
function iniciarAjusteColuna(ev, id) {
  const col = document.querySelector('#content col[data-col="' + id + '"]');
  if (!col) return;
  const x0 = ev.clientX;
  const w0 = colunas()[id] || COLUNAS_PADRAO[id] || 120;
  arrastar(ev, 'col-resize', function (e) {
    const w = Math.max(60, Math.round(w0 + e.clientX - x0));
    col.style.width = w + 'px';
    colunas()[id] = w;
    ajustarLarguraTabela();
  }, function () {
    guardarColunas();
    marcarAjusteRecente();
  });
}
function reporColuna(ev, id) {
  ev.preventDefault();
  ev.stopPropagation();
  colunas()[id] = COLUNAS_PADRAO[id];
  guardarColunas();
  marcarAjusteRecente();
  renderItems();
}

function atributoLargar(it) {
  if (it.type !== 'dir') return '';
  return it.merged ? (' data-drop-vpath="' + esc(it.vpath || it.path) + '"') : (' data-drop-path="' + esc(it.path) + '"');
}
function colunasDetalhes(mostrarPasta) {
  return [
    { id: 'nome', titulo: 'Nome', ord: 'name' },
    mostrarPasta ? { id: 'pasta', titulo: 'Pasta' } : null,
    { id: 'mtime', titulo: 'Data de modificação', ord: 'mtime' },
    { id: 'tipo', titulo: 'Tipo', ord: 'type' },
    { id: 'tamanho', titulo: 'Tamanho', ord: 'size', num: true },
  ].filter(Boolean);
}
// A tabela só ocupa a largura das colunas (até Tamanho). O que sobra à direita é o fundo da
// pasta, como no Explorador: clique direito dá o menu do espaço vazio e arrastar faz seleção
// por retângulo (ambos tratam o #content como espaço vazio).
const LARGURA_CAIXA_DETALHES = 34;
function larguraTabelaDetalhes(cols) {
  const lc = colunas();
  return cols.reduce(function (soma, c) { return soma + (lc[c.id] || COLUNAS_PADRAO[c.id] || 120); }, LARGURA_CAIXA_DETALHES);
}
function ajustarLarguraTabela() {
  const tab = document.querySelector('#content table.list.detalhes');
  if (!tab) return;
  let soma = LARGURA_CAIXA_DETALHES;
  tab.querySelectorAll('col[data-col]').forEach(function (c) { soma += parseInt(c.style.width, 10) || 0; });
  tab.style.width = soma + 'px';
}
function renderDetalhes(el, mostrarPasta) {
  const cols = colunasDetalhes(mostrarPasta);
  const lc = colunas();
  const todos = state.items.length > 0 && state.items.every(function (it) { return state.selected.has(it.path); });
  let h = '<table class="list detalhes" style="width:' + larguraTabelaDetalhes(cols) + 'px"><colgroup><col style="width:' + LARGURA_CAIXA_DETALHES + 'px">'
    + cols.map(function (c) { return '<col data-col="' + c.id + '" style="width:' + (lc[c.id] || COLUNAS_PADRAO[c.id]) + 'px">'; }).join('')
    + '</colgroup><thead><tr>'
    + '<th><input type="checkbox" class="chk" ' + (todos ? 'checked' : '') + ' onclick="toggleSelectAllChk(this.checked)"></th>'
    + cols.map(function (c) {
      const ativa = c.ord && state.sort === c.ord;
      return '<th class="' + (c.ord ? 'ordenavel' : '') + (c.num ? ' num' : '') + '"'
        + (c.ord ? ' onclick="ordenarPorColuna(\'' + c.ord + '\')" title="Ordenar por ' + esc(c.titulo) + '"' : '') + '>'
        + esc(c.titulo) + (ativa ? '<span class="seta-ord">' + (state.sortDir === 'asc' ? '▲' : '▼') + '</span>' : '')
        + '<span class="col-ajuste" onclick="event.stopPropagation()" onmousedown="iniciarAjusteColuna(event,\'' + c.id + '\')" ondblclick="reporColuna(event,\'' + c.id + '\')" title="Arraste para mudar a largura · duplo clique repõe"></span></th>';
    }).join('')
    + '</tr></thead><tbody>';
  h += state.items.map(function (it, idx) {
    const sel = state.selected.has(it.path);
    const locPath = it.vParentDir || it.parentDir || '/';
    return '<tr class="' + (sel ? 'selected' : '') + '" data-idx="' + idx + '" data-path="' + esc(it.path) + '"' + atributoLargar(it)
      + ' draggable="true" onclick="onItemClick(event,' + idx + ')" ondblclick="openItem(' + idx + ')" oncontextmenu="openCtx(event,' + idx + ')">'
      + '<td onclick="event.stopPropagation()"><input type="checkbox" class="chk" ' + (sel ? 'checked' : '') + ' onclick="toggleSelect(' + idx + ',event)"></td>'
      + '<td class="c-nome" title="' + esc(it.name) + '"><div class="row-name">'
      + '<button class="star-btn ' + (it.fav ? 'on' : '') + '" onclick="event.stopPropagation();toggleStar(' + idx + ')" title="Estrela">' + (it.fav ? '★' : '☆') + '</button>'
      + '<span>' + fileEmoji(it.category) + '</span><span class="nome-txt" translate="no">' + esc(it.name) + '</span>'
      + cloudBadgeHtml(it) + (it.partCount > 1 ? '<span class="badge td">' + it.partCount + 'p</span>' : '')
      + '</div></td>'
      + (mostrarPasta ? '<td onclick="event.stopPropagation()" title="' + esc(locPath) + '"><span class="crumb" data-path="' + esc(locPath) + '" onclick="go(this.dataset.path)">📁 ' + esc(locPath === '/' ? i18n('Meu Drive') : locPath) + '</span></td>' : '')
      + '<td>' + fmtDataCompleta(it.mtime) + '</td>'
      + '<td>' + esc(tipoLegivel(it)) + '</td>'
      + '<td class="num">' + (it.type === 'dir' ? '' : fmtBytes(it.size)) + '</td></tr>';
  }).join('');
  el.innerHTML = h + '</tbody></table>';
}
function renderIcones(el) {
  el.innerHTML = '<div class="icones' + (state.selected.size ? ' com-selecao' : '') + '">' + state.items.map(function (it, idx) {
    const sel = state.selected.has(it.path);
    const dica = it.name + '\n' + tipoLegivel(it) + (it.type === 'file' ? ' · ' + fmtBytes(it.size) : '') + (it.mtime ? '\n' + fmtDataCompleta(it.mtime) : '');
    return '<div class="icone-item' + (sel ? ' selected' : '') + '" data-idx="' + idx + '" data-path="' + esc(it.path) + '"' + atributoLargar(it)
      + ' draggable="true" onclick="onItemClick(event,' + idx + ')" ondblclick="openItem(' + idx + ')" oncontextmenu="openCtx(event,' + idx + ')" title="' + esc(dica) + '">'
      + '<input type="checkbox" class="chk" ' + (sel ? 'checked' : '') + ' onclick="event.stopPropagation();toggleSelect(' + idx + ',event)">'
      + (it.fav ? '<span class="icone-estrela">★</span>' : '')
      + '<div class="icone-img">' + (temMiniatura(it) && it.category === 'video'
        ? '<span>' + fileEmoji('video') + '</span><img class="icone-mini video sobre" alt="" data-mini="' + esc(urlMiniatura(it)) + '" onload="this.classList.add(\'ok\')" onerror="this.remove()">'
        : temMiniatura(it)
        ? '<img class="icone-mini ' + it.category + '" alt="" data-mini="' + esc(urlMiniatura(it)) + '" onerror="this.outerHTML=\'' + fileEmoji(it.category) + '\'">'
        : fileEmoji(it.category)) + '</div>'
      + '<div class="icone-nome" translate="no">' + esc(it.name) + '</div></div>';
  }).join('') + '</div>';
}

// Ctrl+B mostra/esconde a lateral, como nos editores e exploradores.
window.addEventListener('keydown', function (e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'b') return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) return;
  e.preventDefault();
  esconderLateral(!lateralEstado().escondida);
});

aplicarLateral();
atualizarBotoesVista();
