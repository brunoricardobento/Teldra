// ==================== SELEÇÃO MÚLTIPLA ====================
function onItemClick(ev, idx) {
  const it = state.items[idx];
  if (!it) return;
  if (ev.ctrlKey || ev.metaKey || ev.shiftKey || state.selected.size > 0) {
    toggleSelect(idx, ev);
    if (state.detailsOpen) loadDetails(it.path);
    return;
  }
  if (state.detailsOpen) loadDetails(it.path);
  openItem(idx);
}
function onContentBgClick(ev) {
  if (selArea.ignorarClique) { selArea.ignorarClique = false; return; }
  if (ev.target.id === 'content' && state.selected.size) clearSelection();
}

// ==================== SELEÇÃO POR ÁREA (arrastar com o botão esquerdo) ====================
// Começa só num espaço vazio da lista (nunca em cima de um ficheiro, para não chocar com o
// arrastar para pastas). Marca os itens que o retângulo toca; Ctrl/Shift junta à seleção que já havia.
const selArea = { ativo: false, x0: 0, y0: 0, base: null, caixa: null, ignorarClique: false, rolar: 0, ultimo: null };
function selAreaPonto(content, ev) {
  const r = content.getBoundingClientRect();
  return { x: ev.clientX - r.left + content.scrollLeft, y: ev.clientY - r.top + content.scrollTop };
}
function selAreaPodeComecar(ev) {
  if (ev.button !== 0 || state.isTrash) return false;
  const t = ev.target;
  if (!t || !t.closest || !t.closest('#content')) return false;
  if (t.closest('[data-idx], button, input, select, textarea, a, label, th, .col-ajuste, .empty')) return false;
  if (document.querySelector('.modal-bg.show')) return false;
  return true;
}
function selAreaAtualizar(ev) {
  const content = document.getElementById('content');
  if (!content || !selArea.ativo) return;
  const p = selAreaPonto(content, ev);
  const x = Math.min(selArea.x0, p.x), y = Math.min(selArea.y0, p.y);
  const w = Math.abs(p.x - selArea.x0), h = Math.abs(p.y - selArea.y0);
  if (!selArea.caixa) {
    if (w < 4 && h < 4) return; // ainda é um clique
    selArea.caixa = document.createElement('div');
    selArea.caixa.className = 'sel-area';
    content.appendChild(selArea.caixa);
    document.body.classList.add('a-selecionar');
  }
  Object.assign(selArea.caixa.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  const cr = content.getBoundingClientRect();
  const ax = cr.left - content.scrollLeft + x, ay = cr.top - content.scrollTop + y;
  const novo = new Set(selArea.base);
  content.querySelectorAll('[data-idx]').forEach(el => {
    const r = el.getBoundingClientRect();
    const toca = r.right > ax && r.left < ax + w && r.bottom > ay && r.top < ay + h;
    const it = state.items[+el.dataset.idx];
    if (!it) return;
    if (toca) novo.add(it.path);
    const sel = novo.has(it.path);
    el.classList.toggle('selected', sel);
    const chk = el.querySelector('input.chk');
    if (chk) chk.checked = sel;
  });
  state.selected = novo;
  // Rolar sozinho quando o rato chega perto da borda de cima ou de baixo.
  const margem = 36;
  selArea.rolar = ev.clientY < cr.top + margem ? -14 : (ev.clientY > cr.bottom - margem ? 14 : 0);
}
function selAreaRolar() {
  if (!selArea.ativo) return;
  const content = document.getElementById('content');
  if (selArea.rolar && content && selArea.ultimo) {
    const antes = content.scrollTop;
    content.scrollTop += selArea.rolar;
    if (content.scrollTop !== antes) selAreaAtualizar(selArea.ultimo);
  }
  requestAnimationFrame(selAreaRolar);
}
document.addEventListener('mousedown', function (ev) {
  if (!selAreaPodeComecar(ev)) return;
  const content = document.getElementById('content');
  const p = selAreaPonto(content, ev);
  // Não começar por cima da barra de rolagem.
  if (ev.clientX >= content.getBoundingClientRect().left + content.clientWidth) return;
  Object.assign(selArea, { ativo: true, x0: p.x, y0: p.y, caixa: null, rolar: 0, ultimo: ev,
    base: (ev.ctrlKey || ev.metaKey || ev.shiftKey) ? new Set(state.selected) : new Set() });
  ev.preventDefault();
  requestAnimationFrame(selAreaRolar);
});
document.addEventListener('mousemove', function (ev) {
  if (!selArea.ativo) return;
  selArea.ultimo = ev;
  selAreaAtualizar(ev);
});
document.addEventListener('mouseup', function () {
  if (!selArea.ativo) return;
  selArea.ativo = false;
  const houveCaixa = !!selArea.caixa;
  if (selArea.caixa) { selArea.caixa.remove(); selArea.caixa = null; }
  document.body.classList.remove('a-selecionar');
  if (!houveCaixa) return; // foi só um clique: o clique normal trata disso
  selArea.ignorarClique = true;
  setTimeout(() => { selArea.ignorarClique = false; }, 0);
  updateBulkBar();
  renderItems();
});
function toggleSelect(idx, ev) {
  const it = state.items[idx];
  if (!it) return;
  let added = false;
  if (ev && ev.shiftKey && state.lastClickedIdx >= 0) {
    const a = Math.min(state.lastClickedIdx, idx), b = Math.max(state.lastClickedIdx, idx);
    for (let i = a; i <= b; i++) if (state.items[i]) { state.selected.add(state.items[i].path); added = true; }
  } else {
    if (state.selected.has(it.path)) state.selected.delete(it.path);
    else { state.selected.add(it.path); added = true; }
    state.lastClickedIdx = idx;
  }
  updateBulkBar();
  renderItems();
  if (state.detailsOpen && added) loadDetails(it.path);
}
function selectAll() { state.items.forEach(it => state.selected.add(it.path)); updateBulkBar(); renderItems(); }
function toggleSelectAllChk(checked) { if (checked) selectAll(); else clearSelection(); }
function clearSelection() { state.selected.clear(); updateBulkBar(); renderItems(); }

// ==================== COPIAR / COLAR ====================
// Copiar guarda os caminhos no Teldra e põe-nos como texto na área de transferência.
// Colar decide pelo que está na área de transferência do sistema: ficheiros copiados no
// Explorador/Nemo (o servidor lê-os e envia-os), os itens copiados no Teldra, ou uma imagem.
function pastaDeDestinoAtual() {
  if (state.isSpecial || state.isTrash || !state.writable) return null;
  const tgt = resolveWriteTarget();
  return tgt ? (tgt.basePath || '/') : (state.path || '/');
}
function textoNormal(t) { return String(t || '').replace(/\r\n/g, '\n').trim(); }
async function copiarItens(paths, cortar) {
  paths = (paths || []).filter(Boolean);
  if (!paths.length) return;
  const texto = paths.join('\n');
  state.copiados = { paths: paths.slice(), texto: texto, cortar: !!cortar };
  try { await navigator.clipboard.writeText(texto); } catch (e) {}
  const nome = paths.length === 1 ? '«' + paths[0].split('/').pop() + '»' : tx('{} itens', paths.length);
  toast((cortar ? tx('Cortado: {}. Abre a pasta de destino e cola (Ctrl+V) para o mover.', nome) : tx('Copiado: {}. Abre a pasta de destino e cola (Ctrl+V).', nome)), 4200);
  if (typeof renderItems === 'function') renderItems();
}
function cortarItens(paths) { return copiarItens(paths, true); }
function copiarSelecao() { return copiarItens([...state.selected]); }
function cortarSelecao() { return copiarItens([...state.selected], true); }
function imagemDoEvento(dados) {
  if (!dados || !dados.items) return null;
  for (const it of dados.items) {
    if (it.kind === 'file' && /^image\//.test(it.type)) {
      const f = it.getAsFile();
      if (f) {
        const d = new Date(), z = n => String(n).padStart(2, '0');
        const ext = (it.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const nome = tx('Imagem colada {}', d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + '-' + z(d.getMinutes()) + '-' + z(d.getSeconds()) + '.' + ext);
        return new File([f], nome, { type: it.type });
      }
    }
  }
  return null;
}
async function colarCopiados(destDir) {
  const paths = state.copiados.paths;
  if (state.copiados.cortar) {
    // Cortar + Colar = mover (com a mesma pergunta de conflitos). Depois de colado, deixa de estar cortado.
    const fora = paths.filter(p => parentPath(p) !== destDir);
    if (!fora.length) { toast(tx('Os itens cortados já estão nesta pasta.')); return; }
    state.copiados = null;
    await executeBatchMove(fora, destDir);
    return;
  }
  // Copiar para a pasta onde o item já está: pergunta antes de fazer a «(cópia)».
  const mesmos = paths.filter(p => parentPath(p) === destDir);
  if (mesmos.length) {
    const nomes = mesmos.length === 1 ? tx('«{}» já está', mesmos[0].split('/').pop()) : tx('{} dos itens já estão', mesmos.length);
    const v = await escolher(tx('Já existe nesta pasta'), tx('{} nesta pasta. Queres criar uma cópia com outro nome («… (cópia)»)?', nomes), [
      { valor: 'cancelar', texto: tx('Cancelar') },
      ...(mesmos.length < paths.length ? [{ valor: 'outros', texto: tx('Copiar só os outros') }] : []),
      { valor: 'copia', texto: tx('Criar cópia'), principal: true },
    ]);
    if (!v || v === 'cancelar') return;
    if (v === 'outros') return colarCaminhos(paths.filter(p => parentPath(p) !== destDir), destDir);
  }
  return colarCaminhos(paths, destDir);
}
async function colarCaminhos(paths, destDir) {
  let conflito = null;
  try {
    const v = await api('/_api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'copy', verificar: true, paths: paths, destDir: destDir }) });
    if (v.conflitos && v.conflitos.length) {
      conflito = await perguntarConflitos(v.conflitos, v.total, '«' + destDir + '»');
      if (!conflito) return;
    }
  } catch (e) {}
  try {
    const r = await comOperacao(tx('A copiar {}', (paths.length === 1 ? '«' + paths[0].split('/').pop() + '»' : tx('{} itens', paths.length))), (opId, signal) => api('/_api/batch', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'copy', paths: paths, destDir: destDir, conflito: conflito, opId: opId }) }));
    if (!r) return;
    if (r.cancelado) { toast(tx('Cancelado: {} item(ns) já tinham sido copiados.', r.done), 5000); await loadList(); return; }
    const salt = r.saltados ? (r.saltados === 1 ? tx('{} ficheiro saltado (já existia igual).', r.saltados) : tx('{} ficheiros saltados (já existiam iguais).', r.saltados)) : '';
    if (r.errors && r.errors.length) toast(tx('Copiados {}; erro: {}', r.done, tx(r.errors[0].error)), 6000);
    else if (salt && r.saltados >= r.done) toast(salt, 5000);
    else toast(tx('Copiado(s) {} item(ns).{}', r.done, (salt ? ' ' + salt : '')), salt ? 5000 : undefined);
  } catch (e) { toast(tx('Erro ao copiar: {}', tx(e.message)), 6000); }
  await loadList();
}
async function colarDoSistema(destDir) {
  let conflito = null;
  try {
    const v = await api('/_api/colar-sistema', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destDir: destDir, verificar: true }) });
    if (v.conflitos && v.conflitos.length) {
      conflito = await perguntarConflitos(v.conflitos, v.total, '«' + destDir + '»');
      if (!conflito) return;
    }
  } catch (e) {}
  await emCurso(tx('A colar do PC…'), async function () {
    let msg = '', ms = 3400;
    try {
      const r = await api('/_api/colar-sistema', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destDir: destDir, conflito: conflito }) });
      if (r.tipo === 'nada') msg = tx('Não há nada para colar.');
      else if (r.errors && r.errors.length) { msg = tx('Colado(s) {}; erro em {}: {}', r.done, r.errors[0].path, tx(r.errors[0].error)); ms = 6000; }
      else msg = r.tipo === 'imagem' ? tx('Imagem colada: {}', r.nome) : tx('Colado(s) {} ficheiro(s).', r.done);
    } catch (e) { msg = tx('Erro ao colar: {}', tx(e.message)); ms = 6000; }
    try { await loadList(); } catch (e) {}
    toast(msg, ms);
  }, 'colar-pc');
}
async function colar(dadosEvento, destinoForcado) {
  const destDir = destinoForcado || pastaDeDestinoAtual();
  if (!destDir) { toast(tx('Abre uma pasta de um disco para colar.')); return; }
  let sis = null;
  try { sis = await api('/_api/area-transferencia'); } catch (e) { sis = null; }
  const temFicheiros = !!(sis && sis.ficheiros && sis.ficheiros.length);
  const img = imagemDoEvento(dadosEvento);
  const nossos = !!(state.copiados && state.copiados.paths.length);
  const nossosNaArea = nossos && sis && textoNormal(sis.texto) === textoNormal(state.copiados.texto);
  if (temFicheiros) return colarDoSistema(destDir);
  if (nossos && (nossosNaArea || !(img || (sis && sis.imagem)))) return colarCopiados(destDir);
  if (img && !destinoForcado) { await uploadQueue([img]); return; }
  if (sis && sis.imagem) return colarDoSistema(destDir);
  if ((!sis || !sis.ok) && dadosEvento && dadosEvento.files && dadosEvento.files.length && !destinoForcado) { await uploadQueue([...dadosEvento.files]); return; }
  if (sis && !sis.ok && sis.error) { toast(sis.error, 7000); return; }
  toast(tx('Não há nada para colar.'));
}
document.addEventListener('paste', function (e) {
  const t = e.target, tag = (t && t.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
  if (document.querySelector('.modal-bg.show')) return;
  e.preventDefault();
  colar(e.clipboardData);
});

// ==================== DRAG & DROP INTERNO (MOVER) ====================
function bindDragItems(root) {
  root.querySelectorAll('[draggable="true"]').forEach(el => {
    el.addEventListener('dragstart', (e) => {
      const p = el.dataset.path;
      const paths = state.selected.has(p) ? [...state.selected] : [p];
      state.dragPaths = paths;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-tdd-paths', JSON.stringify(paths));
    });
    el.addEventListener('dragend', () => {
      state.dragPaths = null;
      document.querySelectorAll('.drop-hover').forEach(x => x.classList.remove('drop-hover'));
    });
  });
}

function resolveDropDestFor(el, sampleSrcPath) {
  if (el.dataset.dropPath) return el.dataset.dropPath;
  const vp = el.dataset.dropVpath;
  if (!vp) return null;
  const s = state.status || {};
  if (!s.dualCloud) return vp;
  const isGd = String(sampleSrcPath || '').toLowerCase().startsWith('/googledrive');
  const pref = isGd ? '/GoogleDrive' : '/Telegram';
  return vp === '/' ? pref : (pref + vp);
}

function bindDropTargets(root) {
  root.querySelectorAll('[data-drop-path],[data-drop-vpath]').forEach(el => {
    if (el._dropBound) return;
    el._dropBound = true;
    el.addEventListener('dragover', (e) => {
      if (!state.dragPaths || !state.dragPaths.length) return;
      const dest = resolveDropDestFor(el, state.dragPaths[0]);
      if (!dest) return;
      if (state.dragPaths.some(p => p === dest || dest.startsWith(p + '/'))) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drop-hover');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-hover'));
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop-hover');
      if (!state.dragPaths || !state.dragPaths.length) return;
      e.preventDefault();
      e.stopPropagation();
      const paths = state.dragPaths.slice();
      state.dragPaths = null;
      if (el.dataset.dropPath) {
        await executeBatchMove(paths, el.dataset.dropPath);
      } else {
        const groups = new Map();
        for (const sp of paths) {
          const d = resolveDropDestFor(el, sp);
          if (!d) continue;
          if (!groups.has(d)) groups.set(d, []);
          groups.get(d).push(sp);
        }
        for (const [d, grp] of groups.entries()) {
          await executeBatchMove(grp, d);
        }
      }
    });
  });
}

// ==================== MENU DE CONTEXTO & DETALHES ====================
function openCtx(ev, idx) {
  ev.preventDefault(); ev.stopPropagation();
  const it = state.items[idx];
  if (!it) return;
  const m = document.getElementById('ctxMenu');
  const moveTargets = state.selected.has(it.path) ? [...state.selected] : [it.path];
  const delIdxs = state.selected.has(it.path) ? state.items.map((x,i) => state.selected.has(x.path) ? i : -1).filter(i => i >= 0) : [idx];
  const browserLbl = it.webViewLink ? tx('Abrir no browser (Google)') : tx('Abrir no browser');
  const isMedia = it.category === 'video' || it.category === 'audio';
  const antigos = state.items.filter(x => x.chaveAntiga && moveTargets.indexOf(x.path) >= 0).map(x => x.path);
  const acao = acaoAbrirPredefinida(it);
  const neg = (a, t) => (acao === a ? '<b>' + t + '</b>' : t);
  const optBrowser = '<button class="dd-item" onclick="closeCtx();openInBrowser(' + idx + ')"><span>🌐</span><span>' + neg('browser', browserLbl) + '</span></button>';
  const optSistema = '<button class="dd-item" onclick="closeCtx();abrirNoSistema(state.items[' + idx + '].path,{media:' + (isMedia ? 'true' : 'false') + '})" title="' + (isMedia ? tx('No VLC, se houver; senão pelo disco montado') : tx('Pelo disco montado, com o programa associado')) + '"><span>↗</span><span>' + neg('sistema', tx('Abrir no programa do sistema')) + '</span></button>';
  const optInternal = '<button class="dd-item" onclick="closeCtx();openInternalWindow(' + idx + ')"><span>' + (it.type === 'dir' ? '📂' : (isMedia ? '▶' : '🪟')) + '</span><span>' + (it.type === 'dir' ? tx('Abrir pasta') : neg('interna', isMedia ? tx('Abrir no leitor do painel') : tx('Abrir com janela interna'))) + '</span></button>';
  const optsAbrir = { sistema: optSistema, browser: optBrowser, interna: optInternal };
  const ordemAbrir = [acao, ...['sistema', 'browser', 'interna'].filter((a) => a !== acao)];
  const optPref = `<button class="dd-item" onclick="closeCtx();escolherPrefAbrir('${origemAbrir(it)}')" title="${txH('Escolher o que faz o duplo clique nos ficheiros {}', (origemAbrir(it) === 'gd' ? tx('do Google Drive') : tx('do Telegram')))}"><span>⚙</span><span>${txH('Predefinição de abertura{}', (origemAbrir(it) === 'gd' ? ' (Drive)…' : ' (Telegram)…'))}</span></button>`;
  m.innerHTML = `${(it.type === 'file' ? ordemAbrir.map((a) => optsAbrir[a]).join('') + optPref : optInternal)}${(isMedia && !videoSoNoSistema(it) && transmissaoEmCurso() ? `<button class="dd-item" onclick="closeCtx();reproduzirNestePc(${idx})" title="${txH('A TV continua com o que está a transmitir')}"><span>💻</span><span>${txH('Reproduzir neste PC')}</span></button>` : '')}${(it.type === 'file' ? `<a class="dd-item" href="${encPath(it.path)}?download=1" download onclick="closeCtx()"><span>↓</span><span>${txH('Descarregar')}</span></a>` : '')}<button class="dd-item" onclick="closeCtx();toggleStar(${idx})"><span>${(it.fav ? '☆' : '⭐')}</span><span>${(it.fav ? tx('Remover dos favoritos') : tx('Adicionar aos favoritos'))}</span></button>${(it.inTeleDrive || it.origem === 'teledrive' ? `<button class="dd-item" onclick="closeCtx();toggleOffline(${idx})" title="${txH('Guarda uma cópia inteira neste PC, para abrir sem internet')}"><span>${(it.offline ? '✕' : '⤓')}</span><span>${(it.offline ? txH('Remover do off-line') : txH('Disponibilizar off-line'))}</span></button>` : '')}<button class="dd-item" onclick="closeCtx();toggleDetails(true);loadDetails(state.items[${idx}].path)"><span>ⓘ</span><span>${txH('Detalhes')}</span></button><button class="dd-item" onclick="closeCtx();copiarCaminho(state.items[${idx}].path)"><span>📋</span><span>${txH('Copiar caminho')}</span></button>${((state.isSpecial || state.search || state.typeFilter !== 'all') ? `<button class="dd-item" onclick="closeCtx();go(parentPath(state.items[${idx}].path))"><span>📂</span><span>${txH('Abrir a pasta onde está')}</span></button>` : '')}${(antigos.length && typeof window.atualizarCifra === 'function' ? `<button class="dd-item" onclick="closeCtx();atualizarCifra(${esc(JSON.stringify(antigos))})" title="${txH('Volta a cifrar com a chave atual, para o TeleDrive o abrir')}"><span>🔑</span><span>${txH('Atualizar cifra{}', (antigos.length > 1 ? ' (' + antigos.length + ')' : ''))}</span></button>` : '')}${(it.category === 'video' && state.status && state.status.ffmpegAvailable && !it.merged ? `<button class="dd-item" onclick="closeCtx();converterParaMp4(${esc(JSON.stringify(state.items.filter(x => x.category === 'video' && moveTargets.indexOf(x.path) >= 0).map(x => x.path)))})" title="${txH('Para a TV, o Chromecast e os telemóveis conseguirem mostrar a imagem (H.264). O original vai para a Reciclagem.')}"><span>🎞</span><span>${txH('Converter para MP4{}', (moveTargets.length > 1 ? ' (' + state.items.filter(x => x.category === 'video' && moveTargets.indexOf(x.path) >= 0).length + ')' : ''))}</span></button>` : '')}${(it.category === 'video' && state.status && state.status.ffmpegAvailable && !it.merged && moveTargets.length === 1 ? `<button class="dd-item" onclick="closeCtx();criarVersaoLeve(state.items[${idx}].path)" title="${txH('Uma cópia mais leve (cerca de 5 Mbps, até 1080p) para ver por streaming numa ligação lenta. O original fica.')}"><span>🐢</span><span>${txH('Criar versão leve')}</span></button>` : '')}${(moveTargets.length > 1 ? `<button class="dd-item" onclick="closeCtx();bulkDownload()"><span>⇩</span><span>${txH('Descarregar seleção ({})', moveTargets.length)}</span></button>` : '')}<div class="ctx-sep"></div>${(!it.merged ? '<button class="dd-item" onclick="closeCtx();cortarItens(' + esc(JSON.stringify(moveTargets)) + ')"><span>✂️</span><span>' + tx('Cortar') + (moveTargets.length > 1 ? ' (' + moveTargets.length + ')' : '') + '</span><span class="dd-atalho">Ctrl+X</span></button>' : '')}${(!it.merged ? '<button class="dd-item" onclick="closeCtx();copiarItens(' + esc(JSON.stringify(moveTargets)) + ')"><span>⧉</span><span>' + tx('Copiar') + (moveTargets.length > 1 ? ' (' + moveTargets.length + ')' : '') + '</span><span class="dd-atalho">Ctrl+C</span></button>' : '')}${(it.type === 'dir' && !it.merged
      ? `<button class="dd-item" onclick="closeCtx();colar(null, state.items[${idx}].path)"><span>📥</span><span>${txH('Colar nesta pasta')}</span></button>`
      : (pastaDeDestinoAtual() ? `<button class="dd-item" onclick="closeCtx();colar(null)"><span>📥</span><span>${txH('Colar')}</span><span class="dd-atalho">Ctrl+V</span></button>` : ''))}${(!it.merged ? `<button class="dd-item" onclick="closeCtx();openRename(${idx})"><span>✎</span><span>${txH('Renomear')}</span></button>` : '')}${(!it.merged ? `<button class="dd-item" onclick="closeCtx();openMoveModal(${esc(JSON.stringify(moveTargets))})"><span>📦</span><span>${txH('Mover para...')}</span></button>` : '')}<button class="dd-item" style="color:#fca5a5" onclick="closeCtx();openDelete(${JSON.stringify(delIdxs)})"><span>🗑</span><span>${txH('Apagar')}</span></button>`;
  m.classList.add('show');
  m.style.left = Math.max(8, Math.min(ev.clientX, window.innerWidth - 220)) + 'px';
  m.style.top = Math.max(8, Math.min(ev.clientY, window.innerHeight - m.offsetHeight - 12)) + 'px';
}
function closeCtx() { document.getElementById('ctxMenu').classList.remove('show'); }

function toggleModalMaximize(bgId) {
  const bg = document.getElementById(bgId);
  if (!bg) return;
  const mod = bg.querySelector('.modal');
  if (!mod) return;
  const next = !mod.classList.contains('maximized');
  mod.classList.toggle('maximized', next);
  bg.classList.toggle('nopad', next);
}

function toggleWindowMaximize() {
  try {
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
      return;
    }
    const sw = screen.availWidth || 1280, sh = screen.availHeight || 800;
    if (window.outerWidth < sw - 40 || window.outerHeight < sh - 40) {
      window.moveTo(0, 0);
      window.resizeTo(sw, sh);
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  } catch {
    document.documentElement.requestFullscreen?.().catch(() => {});
  }
}

function toggleDocOrWindowMaximize() {
  if (document.body.classList.contains('standalone-win')) toggleWindowMaximize();
  else toggleModalMaximize('docEditorModal');
}

function openStandaloneDocWindow(it, mode = 'doc') {
  if (!it || !it.path) return false;
  const url = '/?popup=' + encodeURIComponent(mode) + '&path=' + encodeURIComponent(it.path);
  const w = Math.min(1260, Math.max(920, Math.floor((screen.availWidth || 1280) * 0.8)));
  const h = Math.min(860, Math.max(660, Math.floor((screen.availHeight || 800) * 0.84)));
  const left = Math.max(24, Math.floor(((screen.availWidth || 1280) - w) / 2));
  const top = Math.max(24, Math.floor(((screen.availHeight || 800) - h) / 2));
  const winName = 'tdd_win_' + String(it.path).replace(/[^a-z0-9]/gi, '_').slice(-48);
  const win = window.open(url, winName, 'popup=yes,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top + ',resizable=yes,scrollbars=yes');
  if (win) { try { win.focus(); } catch {} return true; }
  return false;
}

// Documentos do Google Drive: no navegador do utilizador, com a sessão Google dele. A janela do painel
// tem um perfil próprio sem login, por isso só a usa se o servidor não conseguir (ex.: Teldra Live).
async function abrirNoGoogle(url) {
  try {
    const r = await api('/_api/abrir-google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: url }) });
    if (r && r.ok) { toast(tx('A abrir no navegador…')); return; }
  } catch (e) {}
  window.open(url, '_blank', 'noopener');
}

// Links para fora do Teldra (tutoriais, GitHub, Ko-fi…): sempre no navegador do sistema, no perfil principal do
// utilizador, onde ele já tem os logins feitos. A janela do painel só os abre se o servidor não conseguir.
async function abrirFora(url) {
  try {
    const r = await api('/_api/abrir-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: url }) });
    if (r && r.ok) { toast(tx('A abrir no navegador…')); return; }
  } catch (e) {}
  window.open(url, '_blank', 'noopener');
}

// Apanha todos os <a> para outro endereço, também os que o painel desenhar no futuro (clique e botão do meio).
function apanharLinkExterno(ev) {
  if (ev.defaultPrevented || (ev.type === 'auxclick' && ev.button !== 1)) return;
  const a = ev.target && ev.target.closest && ev.target.closest('a[href]');
  if (!a || a.protocol !== 'https:' || a.origin === location.origin) return;
  ev.preventDefault();
  abrirFora(a.href);
}
document.addEventListener('click', apanharLinkExterno, true); // captura: há caixas que travam a propagação do clique
document.addEventListener('auxclick', apanharLinkExterno, true); // captura: há caixas que travam a propagação do clique

function openInBrowser(idx) {
  const it = state.items[idx];
  if (!it || it.type !== 'file') return;
  if (videoSoNoSistema(it)) return abrirNoSistema(it.path, { media: true });
  if (it.webViewLink) return abrirNoGoogle(it.webViewLink);
  const mode = isEditableDocName(it.name) ? 'doc' : 'viewer';
  if (it.category === 'image') prepararFilaImagens(it.path);
  const url = '/?popup=' + encodeURIComponent(mode) + '&path=' + encodeURIComponent(it.path);
  const win = window.open(url, '_blank');
  if (win) { try { win.focus(); } catch {} return; }
  openInternalModalFallback(it);
}

function openInternalWindow(idx) {
  const it = state.items[idx];
  if (!it) return;
  if (it.type === 'dir') return go(it.vpath || it.path);
  if (it.category === 'audio' || it.category === 'video') return startMediaPlayer(it);
  const mode = isEditableDocName(it.name) ? 'doc' : 'viewer';
  if (it.category === 'image') prepararFilaImagens(it.path); // ◀/▶ andam pela lista onde se abriu
  if (openStandaloneDocWindow(it, mode)) return;
  openInternalModalFallback(it);
}

function openInternalModalFallback(it) {
  if (!it) return;
  const url = encPath(it.path);
  document.getElementById('pvTitle').textContent = it.name + ' (' + fmtBytes(it.size) + ')';
  document.getElementById('pvMinBtn').style.display = 'none';
  document.getElementById('pvMaxBtn').style.display = 'none';
  document.getElementById('pvSistema').style.display = 'none';
  document.getElementById('pvCast').style.display = it.category === 'image' ? '' : 'none';
  cast.imgAtual = it.category === 'image' ? it.path : '';
  const dl = document.getElementById('pvDownload');
  dl.href = url + '?download=1';
  dl.setAttribute('download', it.name);
  const body = document.getElementById('pvBody');
  const ext = (it.name.split('.').pop() || '').toLowerCase();
  if (isEditableDocName(it.name)) {
    return openDocEditor(it);
  } else if (it.category === 'image') {
    if (!visorImg.lista.includes(it.path)) prepararFilaImagens(it.path);
    body.innerHTML = htmlVisorImagem(it.path, 'preview-media');
    setTimeout(() => { atualizarContadorImagens(); preCarregarVizinhas(); }, 0);
  } else if (ext === 'pdf' || ext === 'html' || ext === 'htm') {
    body.innerHTML = '<iframe class="preview-iframe"' + (ext === 'pdf' ? '' : ' sandbox=""') + ' src="' + url + '"></iframe>';
  } else if (it.isGoogleDoc) {
    body.innerHTML = `<div class="empty"><div style="font-size:44px">📝</div><h3 translate="no">${esc(it.name)}</h3><p>${txH('Documento nativo do Google Drive.')}</p><div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">${(it.webViewLink ? `<button class="btn primary" data-url="${esc(it.webViewLink)}" onclick="abrirNoGoogle(this.dataset.url)">${txH('🌐 Abrir no Google Docs')}</button>` : '')}<a class="btn" href="${url}?download=1" download>${txH('↓ Exportar para o PC')}</a></div></div>`;
  } else {
    body.innerHTML = `<div class="empty"><div style="font-size:44px">${fileEmoji(it.category)}</div><h3 translate="no">${esc(it.name)}</h3><p>${txH('Tamanho: {}{}', fmtBytes(it.size), (it.partCount > 1 ? (tx(' · {} partes de 512 MiB remontadas', it.partCount)) : ''))}</p><a class="btn primary" href="${url}?download=1" download>${txH('↓ Descarregar para o PC')}</a></div>`;
  }
  document.getElementById('previewModal').classList.add('show');
}

function toggleDetails(force) {
  state.detailsOpen = typeof force === 'boolean' ? force : !state.detailsOpen;
  document.getElementById('detailsPane').classList.toggle('show', state.detailsOpen);
  document.getElementById('btnDetails').classList.toggle('active', state.detailsOpen);
  if (state.detailsOpen && state.selected.size > 0 && !state.isTrash) {
    const arr = [...state.selected];
    loadDetails(arr[arr.length - 1]);
  }
}
async function loadDetails(p) {
  try {
    const info = await api('/_api/info?path=' + encodeURIComponent(p));
    const cloudLbl = info.origem === 'gdrive'
      ? tx('☁️ Google Drive (API v3 · Tempo real)')
      : tx('✈️ Telegram (compatível com o formato TeleDrive)');
    document.getElementById('detailsBody').innerHTML = `<div style="display:flex;align-items:center;gap:10px"><div class="ico ${info.category}">${fileEmoji(info.category)}</div><b translate="no" style="word-break:break-word">${esc(info.name)}</b></div><div class="kv"><label>${txH('Nuvem')}</label><div class="val">${cloudLbl}</div></div><div class="kv"><label>${txH('Tamanho')}</label><div class="val">${(info.type === 'dir' ? tx('Pasta') : fmtBytes(info.size) + (info.partCount > 1 ? (tx(' ({} partes de 512 MiB)', info.partCount)) : '') + (info.incompleto ? ' ' + partesBadgeHtml(info, true) : ''))}</div></div><div class="kv"><label>${txH('Caminho no Drive')}</label><div class="val" translate="no">${esc(info.path)}</div></div>${(info.mountPath ? `<div class="kv"><label>${txH('Caminho no Disco Virtual (VLC / Explorador)')}</label><div class="val">${esc(info.mountPath)}</div><button class="btn sm" data-cp="${esc(info.mountPath)}" onclick="copyText(this.dataset.cp)">${txH('📋 Copiar caminho')}</button></div>` : '')}<div class="kv"><label>${txH('Modificado')}</label><div class="val">${fmtDate(info.mtime)}</div></div><div class="kv"><label>MIME</label><div class="val">${esc(info.mime)}</div></div>`;
  } catch (e) { console.error(e); }
}
function copyText(t) { navigator.clipboard?.writeText(t).then(() => toast(tx('Caminho copiado!'))).catch(() => toast(t)); }

