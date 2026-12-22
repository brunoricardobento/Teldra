// ==================== NAVEGAÇÃO & HISTÓRICO ====================
function updateNavArrows() {
  document.getElementById('btnBack').disabled = state.histIdx <= 0;
  document.getElementById('btnFwd').disabled = state.histIdx < 0 || state.histIdx >= state.history.length - 1;
  document.getElementById('btnUp').disabled = state.path === '/' || state.isSpecial || state.isTrash;
}
async function go(p, pushHist = true) {
  const target = p || '/';
  // Ao navegar explicitamente para uma pasta, limpa filtro global de categoria para mostrar a pasta
  if (state.typeFilter !== 'all' && !target.startsWith('/_')) {
    state.typeFilter = 'all';
    document.querySelectorAll('#filterBar .chip').forEach(c => c.classList.toggle('active', c.dataset.type === 'all'));
  }
  if (pushHist && state.history[state.histIdx] !== target) {
    state.history = state.history.slice(0, state.histIdx + 1);
    state.history.push(target);
    state.histIdx = state.history.length - 1;
  }
  state.path = target;
  state.search = '';
  state.selected.clear();
  state.lastClickedIdx = -1;
  document.getElementById('searchInput').value = '';
  updateNavArrows();
  await loadList();
}
async function goBack() {
  if (state.histIdx <= 0) return;
  state.histIdx--;
  await go(state.history[state.histIdx], false);
}
async function goForward() {
  if (state.histIdx >= state.history.length - 1) return;
  state.histIdx++;
  await go(state.history[state.histIdx], false);
}
async function goUp() {
  if (state.path === '/' || state.isSpecial || state.isTrash) return;
  await go(parentPath(state.path));
}

// ==================== STATUS & LISTAGEM ====================
async function loadStatus() {
  try {
    const s = await api('/_api/status');
    state.status = s;
    state.loggedIn = !!s.loggedIn;
    const accts = [];
    if (s.telegramLoggedIn) accts.push('✈️ ' + (s.accountTelegram || 'Telegram'));
    if (s.gdriveLoggedIn) accts.push((googleRecusado() ? '⚠️ ' : '☁️ ') + (s.accountGdrive || 'Google Drive'));
    document.getElementById('acctLabel').textContent = accts.length ? accts.join(' · ') : tx('Não autenticado');

    // 2 Discos Virtuais independentes na sidebar
    const mounts = s.mounts || { telegram: '', gdrive: '' };
    const dotTg = document.getElementById('mountDotTg');
    const infoTg = document.getElementById('mountInfoTg');
    const btnTg = document.getElementById('quickMountTgBtn');
    state.discos = Array.isArray(s.discos) ? s.discos : [];
    const discoAtivo = state.discos.find(function (d) { return d.ativo; });
    const nomeAtivo = discoAtivo ? discoAtivo.nome : 'Telegram';
    const rowTg = document.getElementById('mountRowTg');
    const seloTg = document.getElementById('seloPainelTg');
    const noPainel = !!discoAtivo && !!s.telegramLoggedIn;
    rowTg.classList.toggle('no-painel', noPainel);
    seloTg.style.display = noPainel ? '' : 'none';
    rowTg.title = noPainel ? tx('No painel: {}{}', nomeAtivo, (mounts.telegram ? ' (' + mounts.telegram + ')' : tx(' (não montado)'))) : '';
    if (mounts.telegram) {
      dotTg.classList.remove('off');
      infoTg.textContent = '✈️ ' + mounts.telegram + ' ' + nomeAtivo;
      btnTg.textContent = tx('Desligar');
    } else {
      dotTg.classList.add('off');
      infoTg.textContent = '✈️ ' + nomeAtivo + ': OFF';
      btnTg.textContent = tx('Ligar');
    }
    desenharDiscosLaterais();
    btnTg.disabled = !s.telegramLoggedIn;

    const dotGd = document.getElementById('mountDotGd');
    const infoGd = document.getElementById('mountInfoGd');
    const btnGd = document.getElementById('quickMountGdBtn');
    if (mounts.gdrive) {
      dotGd.classList.remove('off');
      infoGd.textContent = '☁️ ' + mounts.gdrive;
      btnGd.textContent = tx('Desligar');
    } else {
      dotGd.classList.add('off');
      infoGd.textContent = '☁️ Google Drive: OFF';
      btnGd.textContent = tx('Ligar');
    }
    btnGd.disabled = !s.gdriveLoggedIn;
    dotGd.classList.toggle('erro', googleRecusado());
    dotGd.title = googleRecusado() ? tx('Google Drive sem ligação') : '';
    desenharAvisoGoogle();
    const gdNoPainel = !!s.gdriveLoggedIn && effectiveSources().indexOf('gdrive') >= 0;
    document.getElementById('mountRowGd').classList.toggle('no-painel-gd', gdNoPainel);
    document.getElementById('seloPainelGd').style.display = gdNoPainel ? '' : 'none';
    {
      const tgNoPainel = !!s.telegramLoggedIn && effectiveSources().indexOf('telegram') >= 0 && !!discoAtivo;
      document.getElementById('mountRowTg').classList.toggle('no-painel', tgNoPainel);
      document.getElementById('seloPainelTg').style.display = tgNoPainel ? '' : 'none';
      document.getElementById('mountLblTg').title = discoAtivo ? (tgNoPainel ? tx('Clica no nome para o tirar do painel') : tx('Clica no nome para o mostrar no painel')) : '';
      const varios = tgNoPainel && discosSecundariosNoPainel().length > 0;
      document.getElementById('seloPainelTg').textContent = varios ? tx('Painel · Destino') : tx('Painel');
      document.getElementById('seloPainelTg').title = varios
        ? tx('No painel. É o disco de destino: Novo e Carregar vão para aqui. Muda-se no clique direito com "Usar como destino".')
        : tx('Este é o disco Telegram mostrado no painel');
    }

    renderCloudToggles();

    const eff = new Set(effectiveSources());
    const rootPill = document.getElementById('rootCloudPill');
    if (eff.has('telegram') && eff.has('gdrive')) rootPill.textContent = tx('Fundido');
    else if (eff.has('gdrive')) rootPill.textContent = 'Google Drive';
    else if (eff.has('telegram')) {
      // Com vários discos no painel, o selo diz o disco de destino (para onde vão os ficheiros novos).
      const dDest = discoAtivoAtual();
      rootPill.textContent = (dDest && discosSecundariosNoPainel().length) ? tx('Destino: {}', dDest.nome) : (tituloDiscoAtivo() || 'Telegram');
    }
    else rootPill.textContent = '—';

    const partsStats = [];
    if (s.teledrive?.canal) partsStats.push(tx('✈️ {} fich. · {}', (s.teledrive.ficheiros + s.teledrive.avulsos), fmtBytes(s.teledrive.bytes)));
    if (s.gdrive?.connected) partsStats.push(tx('☁️ {} fich. · {}', s.gdrive.ficheiros, fmtBytes(s.gdrive.bytes)));
    document.getElementById('tdStats').innerHTML = partsStats.length ? partsStats.join('<br>') : tx('Configure Telegram ou Google Drive');

    // Barra de quota Google Drive
    const qBox = document.getElementById('gdQuotaBox');
    if (s.gdrive?.connected && s.gdrive.quota && s.gdrive.quota.limit > 0) {
      const pct = Math.min(100, Math.round((s.gdrive.quota.usage / s.gdrive.quota.limit) * 100));
      qBox.style.display = 'flex';
      document.getElementById('gdQuotaTxt').textContent = fmtBytes(s.gdrive.quota.usage) + ' / ' + fmtBytes(s.gdrive.quota.limit);
      document.getElementById('gdQuotaFill').style.width = Math.max(2, pct) + '%';
    } else {
      qBox.style.display = 'none';
    }

    const tb = document.getElementById('trashBadge');
    const lcnt = (eff.has('telegram') ? (s.lixoTelegram || 0) : 0) + (eff.has('gdrive') ? (s.lixoGdrive || 0) : 0);
    tb.textContent = lcnt;
    tb.style.display = lcnt > 0 ? '' : 'none';
    const bPause = document.getElementById('btnPauseSync');
    if (bPause) {
      const paused = !!s.syncPaused;
      bPause.textContent = paused ? tx('⏸ Sync desligado') : tx('⇅ Sync ligado');
      bPause.title = paused
        ? tx('Sincronização automática desligada. Clique para ligar (sincroniza logo).')
        : tx('Sincronização automática ligada. Clique para desligar.');
      bPause.classList.toggle('active', paused);
    }
    renderFolderTree(s.folders || []);
    if ('envios' in s) state.envios = s.envios || null;
    renderTray(s.active || []);
  } catch (e) { console.error(e); }
}

async function togglePauseSync() {
  const paused = !state.status?.syncPaused;
  try {
    await api('/_api/sync/pause', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused }) });
    toast(paused ? tx('Sincronização automática desligada.') : tx('Sincronização automática ligada.'));
    await loadStatus();
    if (!paused) await syncNow(); // ao ligar, sincroniza já
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

async function quickToggleMount(target) {
  const s = state.status;
  if (target === 'telegram' && !s?.telegramLoggedIn) return openSettings('account');
  if (target === 'gdrive' && googlePausado()) return pausarGoogle(false);
  if (target === 'gdrive' && !s?.gdriveLoggedIn) return openSettings('gdrive');
  const active = target === 'gdrive' ? !!s?.mounts?.gdrive : !!s?.mounts?.telegram;
  await mountAction(target, !active);
}

function toggleTreeFolder(ev, vpath) {
  if (ev) ev.stopPropagation();
  const key = String(vpath || '').toLowerCase();
  if (!key) return;
  if (state.treeExpanded.has(key)) state.treeExpanded.delete(key);
  else state.treeExpanded.add(key);
  renderFolderTree(state.lastFolders);
}

function renderFolderTree(folders) {
  state.lastFolders = folders || [];
  const el = document.getElementById('folderTree');
  const eff = new Set(effectiveSources());
  const merged = eff.has('telegram') && eff.has('gdrive');
  const filtered = state.lastFolders.filter(f => (f.origem === 'gdrive' ? eff.has('gdrive') : eff.has('telegram')));
  const map = new Map();
  for (const f of filtered) {
    const vp = f.vpath || f.path;
    const key = vp.toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...f, vpath: vp, merged: false });
    } else {
      prev.merged = true;
      prev.origem = 'both';
    }
  }
  const list = [...map.values()].sort((a, b) => a.vpath.localeCompare(b.vpath, 'pt'));
  if (!list.length) {
    el.innerHTML = `<div style="font-size:12px;color:var(--muted);padding:4px 8px">${txH('Sem subpastas')}</div>`;
    return;
  }
  const hasChildrenSet = new Set();
  for (const f of list) {
    const parts = f.vpath.split('/').filter(Boolean);
    if (parts.length > 1) {
      hasChildrenSet.add(('/' + parts.slice(0, -1).join('/')).toLowerCase());
    }
  }
  const visible = list.filter(f => {
    const parts = f.vpath.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const anc = ('/' + parts.slice(0, i).join('/')).toLowerCase();
      if (map.has(anc) && !state.treeExpanded.has(anc)) return false;
    }
    return true;
  });
  el.innerHTML = visible.map(f => {
    const depth = f.vpath.split('/').filter(Boolean).length - 1;
    const key = f.vpath.toLowerCase();
    const hasKids = hasChildrenSet.has(key);
    const expanded = state.treeExpanded.has(key);
    const expBtn = hasKids
      ? '<span class="tree-exp" onclick="toggleTreeFolder(event,this.parentElement.dataset.path)" title="' + (expanded ? tx('Colapsar subpastas') : tx('Expandir subpastas')) + '">' + (expanded ? '−' : '+') + '</span>'
      : '<span class="tree-exp leaf"></span>';
    const active = state.typeFilter === 'all' && state.path.toLowerCase() === key;
    const tag = merged ? ('<span style="margin-left:auto;font-size:10px;opacity:.75">' + (f.origem === 'both' ? '🔀' : (f.origem === 'gdrive' ? '☁️' : '✈️')) + '</span>') : '';
    const dropAttr = f.origem === 'both'
      ? (' data-drop-vpath="' + esc(f.vpath) + '"')
      : (' data-drop-path="' + esc(f.path) + '"');
    return '<div class="tree-item ' + (active ? 'active' : '') + '" style="padding-left:' + (6 + depth * 12) + 'px" data-path="' + esc(f.vpath) + '"' + dropAttr + ' onclick="go(this.dataset.path)">' + expBtn + '<span>📁</span><span translate="no" style="overflow:hidden;text-overflow:ellipsis">' + esc(f.name) + '</span>' + tag + '</div>';
  }).join('');
  bindDropTargets(el);
}

let searchTimer = null;
function onSearch() {
  state.search = document.getElementById('searchInput').value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadList, 180);
}
function setTypeFilter(t) {
  state.typeFilter = t;
  if (state.isTrash || state.isSpecial) state.path = '/';
  document.querySelectorAll('#filterBar .chip').forEach(c => c.classList.toggle('active', c.dataset.type === t));
  loadList();
}
function onSortChange() {
  state.sort = document.getElementById('sortSelect').value;
  localStorage.setItem('tdd_sort', state.sort);
  loadList();
}
function toggleSortDir() {
  state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
  localStorage.setItem('tdd_sdir', state.sortDir);
  document.getElementById('btnSortDir').textContent = state.sortDir === 'asc' ? '↑' : '↓';
  loadList();
}

async function loadList() {
  miniaturasLargar(); // mudou de pasta, página ou filtro: as miniaturas que faltavam deixam de interessar
  try {
    const eff = effectiveSources();
    const qs = new URLSearchParams({
      path: state.path,
      type: state.typeFilter,
      sort: state.sort,
      dir: state.sortDir,
      sources: eff.join(',') || 'telegram,gdrive',
    });
    if (state.search) qs.set('q', state.search);
    if (discosSecundariosNoPainel().length && eff.indexOf('telegram') >= 0) qs.set('manter', '1');
    const data = await api('/_api/list?' + qs.toString());
    await juntarDiscosSecundarios(data, qs);
    state.path = data.path;
    state.writable = !!data.writable;
    state.isTrash = !!data.isTrash;
    state.isSpecial = !!data.isSpecial;
    state.globalFilter = !!data.globalFilter;
    state.mergedMode = !!data.mergedMode;
    state.activeSources = data.activeSources || eff;
    state.writeTargets = data.writeTargets || [];
    state.items = data.items || [];
    if (state.sort === 'type') ordenarItens(state.items, !state.isSpecial && !state.globalFilter);
    const valid = new Set(state.items.map(i => i.path));
    for (const sp of [...state.selected]) if (!valid.has(sp)) state.selected.delete(sp);
    renderDestPickers();
    updateChrome();
    renderItems();
    loadStatus().then(function () { if (state.status && state.status.telegramACarregar) vigiarCarregamentoTelegram(); });
  } catch (e) {
    if (e.data?.needLogin) {
      state.items = [];
      state.writable = false;
      updateChrome();
      if (e.data.telegramACarregar) {
        // Login feito, o canal do Telegram ainda está a ser lido pela primeira vez
        document.getElementById('content').innerHTML = `<div class="empty"><div style="font-size:44px">⏳</div><h3>${txH('A carregar o disco do Telegram...')}</h3><p>${txH('Login efetuado. Na primeira vez o Teldra lê o canal todo; os ficheiros aparecem aqui sozinhos dentro de momentos.')}</p></div>`;
        vigiarCarregamentoTelegram();
        return;
      }
      if (googlePausado()) {
        document.getElementById('content').innerHTML = `<div class="empty"><div style="font-size:44px">⏸</div><h3>${txH('Google Drive desativado temporariamente')}</h3><button class="btn primary" onclick="pausarGoogle(false)">${txH('Reativar')}</button></div>`;
        return;
      }
      document.getElementById('content').innerHTML = `<div class="empty"><div style="font-size:44px">🔑</div><h3>${txH('Ligue o Telegram ou o Google Drive para começar')}</h3><p>${txH('Pode usar Telegram, Google Drive, ou ambos fundidos numa só interface com 2 discos virtuais independentes.')}</p><div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap"><button class="btn primary" onclick="openSettings('account')">${txH('✈️ Ligar Telegram')}</button><button class="btn ok" onclick="openSettings('gdrive')">${txH('🟢 Ligar Google Drive')}</button></div></div>`;
      return;
    }
    toast(tx('Erro: {}', tx(e.message)));
  }
}

/** Ao voltar à janela do painel: se uma nuvem ficou ligada ou desligada entretanto, o painel atualiza-se sozinho. */
window.addEventListener('focus', async function () {
  if (state.focoOcupado || !state.status) return;
  state.focoOcupado = true;
  try {
    const antes = !!state.status.telegramLoggedIn + ',' + !!state.status.gdriveLoggedIn;
    const s = await api('/_api/status');
    if ((!!s.telegramLoggedIn + ',' + !!s.gdriveLoggedIn) !== antes) {
      await loadStatus();
      if (document.getElementById('settingsModal').classList.contains('show')) { try { await refreshSettings(); } catch (e) {} }
      await go('/');
    }
  } catch (e) {} finally { state.focoOcupado = false; }
});

/** Enquanto o servidor lê o canal do Telegram pela 1.ª vez (depois do login), pergunta a cada 1,5 s e
 *  volta a listar quando acabar: o Meu Drive abre com o Telegram sem ser preciso clicar. */
function vigiarCarregamentoTelegram() {
  if (state.vigiaTg) return;
  state.vigiaTg = setInterval(async function () {
    try {
      const s = await api('/_api/status');
      if (s.telegramACarregar) return;
      clearInterval(state.vigiaTg); state.vigiaTg = null;
      await loadList();
    } catch {}
  }, 1500);
}

function updateChrome() {
  document.getElementById('navRoot').classList.toggle('active', !state.isTrash && !state.isSpecial);
  document.getElementById('navRecent').classList.toggle('active', state.path === '/_recent');
  document.getElementById('navStarred').classList.toggle('active', state.path === '/_starred');
  document.getElementById('navOffline').classList.toggle('active', state.path === '/_offline');
  document.getElementById('navTrash').classList.toggle('active', state.isTrash);
  document.getElementById('btnNewMenu').disabled = !state.writable || !state.loggedIn;
  atualizarBotoesVista();
  document.getElementById('sortSelect').value = state.sort;
  document.getElementById('btnSortDir').textContent = state.sortDir === 'asc' ? '↑' : '↓';
  document.getElementById('filterBar').style.display = state.isTrash ? 'none' : 'flex';

  const fltNames = { video:tx('🎬 Todos os Vídeos'), audio:tx('🎵 Todos os Áudios'), image:tx('🖼️ Todas as Imagens'), doc:tx('📄 Todos os Documentos') };
  const badge = document.getElementById('modeBadge');
  const eff = new Set(state.activeSources.length ? state.activeSources : effectiveSources());
  const modeLabel = (eff.has('telegram') && eff.has('gdrive'))
    ? tx('🔀 Vista Fundida · Telegram + Google Drive')
    : (eff.has('gdrive') ? tx('☁️ Google Drive · Tempo real (API v3)') : (tx('✈️ {} (compatível com o formato TeleDrive)', (tituloVariosDiscos() || tituloDiscoAtivo() || 'Telegram'))));

  if (state.isTrash) {
    badge.className = 'banner-mode';
    badge.innerHTML = `${txH('♻️ Reciclagem (30 dias)')} <button class="btn sm danger" style="margin-left:8px" onclick="confirmEmptyTrash()">${txH('Esvaziar Reciclagem')}</button>`;
  } else if (state.globalFilter) {
    badge.className = 'banner-mode flt';
    badge.textContent = tx('{} — {} resultado(s)', (fltNames[state.typeFilter] || state.typeFilter), state.items.length);
  } else if (state.path === '/_recent') {
    badge.className = 'banner-mode flt';
    badge.textContent = tx('🕐 Ficheiros recentes · {}', modeLabel);
  } else if (state.path === '/_starred') {
    badge.className = 'banner-mode rw';
    badge.textContent = tx('⭐ Favoritos · {}', modeLabel);
  } else if (state.path === '/_offline') {
    bannerOffline(badge, modeLabel);
  } else if (eff.has('gdrive') && !eff.has('telegram') && googleRecusado()) {
    badge.className = 'banner-mode';
    badge.textContent = tx('⚠️ Google Drive sem ligação');
  } else {
    badge.className = 'banner-mode rw';
    badge.textContent = modeLabel;
  }

  const crumbsEl = document.getElementById('crumbs');
  if (crumbsEl.classList.contains('a-editar')) {
    // A caixa do caminho está aberta (editarCaminho): não a apagar a meio da escrita.
  } else if (state.isTrash) {
    crumbsEl.innerHTML = `<span class="crumb current">${txH('♻️ Reciclagem')}</span>`;
  } else if (state.path === '/_recent') {
    crumbsEl.innerHTML = `<span class="crumb current">${txH('🕐 Recentes')}</span>`;
  } else if (state.path === '/_starred') {
    crumbsEl.innerHTML = `<span class="crumb current">${txH('⭐ Favoritos')}</span>`;
  } else if (state.path === '/_offline') {
    crumbsEl.innerHTML = `<span class="crumb current">${txH('⤓ Ficheiros off-line')}</span>`;
  } else if (state.globalFilter) {
    crumbsEl.innerHTML = '<span class="crumb" data-path="/" onclick="go(this.dataset.path)">' + esc(nomeRaizDrive()) + '</span><span class="sep">/</span><span class="crumb current">' + esc(fltNames[state.typeFilter] || state.typeFilter) + '</span>';
  } else {
    const segs = state.path === '/' ? [] : state.path.slice(1).split('/');
    let html = '<span class="crumb ' + (!segs.length ? 'current' : '') + '" data-path="/" data-drop-vpath="/" onclick="go(this.dataset.path)">' + esc(nomeRaizDrive()) + '</span>';
    let acc = '';
    segs.forEach((s, i) => {
      acc += '/' + s;
      const isLast = i === segs.length - 1;
      html += '<span class="sep">/</span><span class="crumb ' + (isLast ? 'current' : '') + '" data-path="' + esc(acc) + '" data-drop-vpath="' + esc(acc) + '" onclick="go(this.dataset.path)" translate="no">' + esc(s) + '</span>';
    });
    crumbsEl.innerHTML = html;
    bindDropTargets(crumbsEl);
  }
  updateBulkBar();
}

function updateBulkBar() {
  const n = state.selected.size;
  const bar = document.getElementById('bulkBar');
  const tBar = document.getElementById('trashBulkBar');
  if (bar) {
    bar.style.display = state.isTrash ? 'none' : 'flex';
    bar.classList.toggle('empty-sel', n === 0);
    document.getElementById('bulkCount').textContent = tx('{} selecionado(s)', n);
  }
  const bStar = document.getElementById('btnBulkStar');
  if (bStar && n > 0) {
    const selItems = state.items.filter(x => state.selected.has(x.path));
    const allStarred = selItems.length > 0 && selItems.every(x => !!x.fav);
    bStar.textContent = allStarred ? tx('☆ Remover dos favoritos') : tx('⭐ Adicionar aos favoritos');
  }
  const bOff = document.getElementById('btnBulkOffline');
  if (bOff && n > 0) {
    const selItems = state.items.filter(x => state.selected.has(x.path));
    const todosOff = selItems.length > 0 && selItems.every(x => !!x.offline);
    bOff.textContent = todosOff ? tx('✕ Remover do off-line') : tx('⤓ Disponibilizar off-line');
  }
  const tn = state.trashSelected.size;
  if (tBar) {
    tBar.style.display = state.isTrash ? 'flex' : 'none';
    tBar.classList.toggle('empty-sel', state.items.length === 0);
    document.getElementById('trashBulkCount').textContent = tx('{} selecionado(s)', tn);
    document.getElementById('btnTrashRestoreSel').disabled = tn === 0;
    document.getElementById('btnTrashDeleteSel').disabled = tn === 0;
  }
}

/**
 * Selo da chave de um ficheiro cifrado: Chave TeleDrive (abre também no telemóvel), Chave Teldra (chave
 * própria do disco, só no Teldra) ou Chave retirada (chave trocada, só neste PC: pede «Atualizar cifra»).
 */
function dataChaveCurta(ms) {
  if (!ms) return '';
  const d = new Date(ms), z = (n) => (n < 10 ? '0' : '') + n;
  return z(d.getDate()) + '-' + z(d.getMonth() + 1) + '-' + d.getFullYear() + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
}
function seloChaveAntigaHtml(it, curto) {
  const t = it && it.chaveTipo;
  // Nas Miniaturas o cartão é estreito: só o ícone e o nome curto; a data fica na dica (tooltip)
  if (curto && t) {
    const d = it.chaveData ? dataChaveCurta(it.chaveData) : '';
    const dica = (x) => esc(tx(d ? x + ' (' + d + ')' : x));
    if (t === 'teledrive') return '<span class="badge chave-td" title="' + dica(tx('Cifrado com a Chave TeleDrive: abre no Teldra e na app TeleDrive original')) + '">🔑 TeleDrive</span>';
    if (t === 'teldra') return '<span class="badge propria" title="' + dica(tx('Cifrado com a Chave Teldra deste disco: abre no Teldra, não na app TeleDrive original')) + '">🔐 Teldra</span>';
    if (t === 'retirada') return `<span class="badge antiga" title="${dica(tx('Cifrado com uma chave retirada: só abre neste PC. Clique direito → Atualizar cifra'))}">${txH('⚠ Chave retirada')}</span>`;
  }
  const dt = it && it.chaveData ? tx(' de {}', dataChaveCurta(it.chaveData)) : '';
  if (t === 'teledrive') return `<span class="badge chave-td" title="${txH('Cifrado com a Chave TeleDrive: abre no Teldra e na app TeleDrive original')}">🔑 Chave TeleDrive${dt}</span>`;
  if (t === 'teldra') return `<span class="badge propria" title="${txH('Cifrado com a Chave Teldra deste disco: abre no Teldra, não na app TeleDrive original')}">🔐 Chave Teldra${dt}</span>`;
  if (t === 'retirada') return `<span class="badge antiga" title="${txH('Cifrado com uma chave retirada: só abre neste PC. Clique direito → Atualizar cifra')}">${txH('⚠ Chave retirada{}', dt)}</span>`;
  return '';
}
/** Selo das partes no Telegram. Envio cortado a meio: «6/12p» a vermelho (o ficheiro não abre até voltar a subir). */
function partesBadgeHtml(it, longo) {
  if (!(it.partCount > 1)) return '';
  if (it.incompleto) {
    return '<span class="badge incompleto" title="' + esc(tx('Envio incompleto: faltam partes no Telegram. Volta a enviar o ficheiro (a sincronização fá-lo sozinha).')) + '">⚠ '
      + (it.partesVisiveis || 0) + '/' + it.partCount + (longo ? ' ' + tx('partes') : 'p') + '</span>';
  }
  return '<span class="badge td">' + it.partCount + (longo ? ' ' + tx('partes') : 'p') + '</span>';
}

function cloudBadgeHtml(it, curto) {
  return seloChaveAntigaHtml(it, curto) + origemBadgeHtml(it);
}
function origemBadgeHtml(it) {
  if (state.multiDisco && it.disco) return `<span class="badge tg" title="${txH('Disco Telegram de onde vem')}">✈️ ${esc(it.disco)}</span>`;
  if (!state.mergedMode) return '';
  if (it.origem === 'both' || it.merged) return `<span class="badge both" title="${txH('Pasta fundida (Telegram + Google Drive)')}">🔀 Telegram + Google Drive</span>`;
  if (it.origem === 'gdrive' || it.backend === 'gdrive') return '<span class="badge gd" title="Google Drive">☁️ Google Drive</span>';
  return '<span class="badge tg" title="Telegram">✈️ Telegram</span>';
}

/** Miniaturas (servidor: /_api/miniatura). Imagens, documentos e capas de música; só as visíveis, em baixa prioridade (14-miniaturas.js). */
function temMiniatura(it) {
  if (!it || it.type !== 'file' || !(it.size > 0)) return false;
  if (it.category === 'video') {
    if (/\.(rmvb|rm)$/i.test(it.name || '')) return false;
    if (it.inGoogleDrive) return true; // a Google já tem a miniatura (não precisa de ffmpeg)
    return !!(state.status && state.status.miniVideo); // Telegram: só com ffmpeg e a opção ligada
  }
  return it.category === 'image' || it.category === 'doc' || it.category === 'audio';
}
/** Pré-visualização do cartão. Vídeo: o ícone fica até o fotograma chegar (pode demorar, é feito em segundo plano). */
function htmlPreviaCartao(it) {
  if (!temMiniatura(it)) return '';
  if (it.category === 'video') return '<div class="card-prev video"><span class="prev-ico">' + fileEmoji('video') + '</span><img class="sobre" alt="" data-mini="' + esc(urlMiniatura(it)) + '" onload="this.classList.add(\'ok\')" onerror="this.remove()"></div>';
  return '<div class="card-prev ' + it.category + '"><img alt="" data-mini="' + esc(urlMiniatura(it)) + '" onerror="this.parentNode.remove()"></div>';
}
function urlMiniatura(it) { return '/_api/miniatura?path=' + encodeURIComponent(it.path) + '&v=' + (it.size || 0) + '-' + (it.mtime || ''); }

function renderItems() {
  const el = document.getElementById('content');
  if (state.isTrash) return renderTrash(el);

  if (!state.items.length) {
    const eff = new Set(state.activeSources.length ? state.activeSources : effectiveSources());
    const gdErr = eff.has('gdrive') && !googleRecusado() && state.status?.gdrive?.lastError ? state.status.gdrive.lastError : '';
    if (gdErr && !state.search && !state.globalFilter && state.path === '/') {
      el.innerHTML = `<div class="empty"><div style="font-size:42px">⚠️</div><h3>${txH('Não foi possível carregar os ficheiros do Google Drive')}</h3><p style="max-width:560px;margin:8px auto 16px;color:#fde68a">${esc(gdErr)}</p><div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap"><button class="btn primary" onclick="openSettings('gdrive')">${txH('🟢 Configurar Credenciais OAuth próprias (grátis)')}</button><button class="btn" onclick="syncNow()">${txH('↻ Tentar sincronizar novamente')}</button></div></div>`;
      return;
    }
    el.innerHTML = '<div class="empty"><div style="font-size:40px">📂</div><h3>'
      + (state.search ? tx('Nenhum resultado para "{}"', esc(state.search)) : (state.globalFilter ? tx('Nenhum ficheiro deste tipo encontrado no Drive') : tx('Pasta vazia')))
      + '</h3><p>' + (state.writable && !state.globalFilter ? tx('Arraste ficheiros do PC para aqui ou clique em "＋ Novo".') : tx('Experimente outro filtro ou volte a "Todos (Pasta)".')) + '</p></div>';
    return;
  }

  const showFolderLoc = state.globalFilter || state.isSpecial || !!state.search;

  if (state.view === 'miniaturas') {
    el.innerHTML = '<div class="grid">' + state.items.map((it, idx) => {
      const sel = state.selected.has(it.path);
      const cBadge = cloudBadgeHtml(it, true);
      const badge = partesBadgeHtml(it, true);
      const dropAttr = it.type === 'dir'
        ? (it.merged ? (' data-drop-vpath="' + esc(it.vpath || it.path) + '"') : (' data-drop-path="' + esc(it.path) + '"'))
        : '';
      const locPath = it.vParentDir || it.parentDir || '/';
      return `<div class="card ${(sel ? 'selected' : '')}" data-idx="${idx}" data-path="${esc(it.path)}"${dropAttr} draggable="true" onclick="onItemClick(event,${idx})" ondblclick="openItem(${idx})" oncontextmenu="openCtx(event,${idx})"><div class="card-top"><div style="display:flex;align-items:center;gap:8px"><input type="checkbox" class="chk" ${(sel ? 'checked' : '')} onclick="event.stopPropagation();toggleSelect(${idx},event)"><div class="ico ${it.category}">${fileEmoji(it.category)}</div></div><div class="card-selos">${cBadge}${badge}<button class="star-btn ${(it.fav ? 'on' : '')}" onclick="event.stopPropagation();toggleStar(${idx})" title="${(it.fav ? txH('Remover dos favoritos') : txH('Adicionar aos favoritos'))}">${(it.fav ? '★' : '☆')}</button>${iconeOffline(it)}</div></div>${htmlPreviaCartao(it)}<div class="card-name" translate="no" title="${esc(it.path)}">${esc(it.name)}</div>${(showFolderLoc ? `<div class="card-sub" data-path="${esc(locPath)}" onclick="event.stopPropagation();go(this.dataset.path)" title="${txH('Abrir pasta')}">📁 ${esc(locPath === '/' ? tx('Meu Drive') : locPath)}</div>` : '')}<div class="card-meta"><span>${(it.type === 'dir' ? (it.merged ? tx('Pasta fundida') : tx('Pasta')) : fmtBytes(it.size))}</span><span>${(it.mtime ? new Date(it.mtime).toLocaleDateString(LOCALE) : '')}</span></div><div class="card-acts" onclick="event.stopPropagation()">${(it.type === 'file' ? `<button class="btn sm" onclick="openItem(${idx})">${txH('▶ Abrir')}</button><a class="btn sm" href="${encPath(it.path)}?download=1" download>↓</a>` : `<button class="btn sm" onclick="openItem(${idx})">${txH('Abrir')}</button>`)}${(!it.merged ? `<button class="btn sm" onclick="openMoveModal([state.items[${idx}].path])" title="${txH('Mover para...')}">📦</button>` : '')}${(!it.merged ? `<button class="btn sm" onclick="openRename(${idx})" title="${txH('Renomear (F2)')}">✎</button>` : '')}<button class="btn sm danger" onclick="openDelete([${idx}])" title="${txH('Apagar')}">🗑</button></div></div>`;
    }).join('') + '</div>';
  } else if (state.view === 'icones') {
    renderIcones(el);
  } else {
    renderDetalhes(el, showFolderLoc);
  }
  bindDragItems(el);
  bindDropTargets(el);
}

function trashKey(it) {
  return (it.backend || 'teledrive') + ':' + String(it.id);
}
function toggleTrashSelect(key) {
  if (state.trashSelected.has(key)) state.trashSelected.delete(key);
  else state.trashSelected.add(key);
  updateBulkBar();
  renderItems();
}
function toggleAllTrashChk(checked) {
  if (checked) selectAllTrash(); else clearTrashSelection();
}
function selectAllTrash() {
  state.items.forEach(it => state.trashSelected.add(trashKey(it)));
  updateBulkBar();
  renderItems();
}
function clearTrashSelection() {
  state.trashSelected.clear();
  updateBulkBar();
  renderItems();
}
async function restoreSelectedTrash() {
  const targets = state.items.filter(it => state.trashSelected.has(trashKey(it)));
  if (!targets.length) return;
  await emCurso(tx('A restaurar {} item(ns)…', targets.length), async () => {
    let ok = 0;
    for (const it of targets) {
      try {
        await api('/_api/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id, tipo: it.tipo, backend: it.backend || 'teledrive' }) });
        ok++;
      } catch {}
    }
    state.trashSelected.clear();
    await loadList();
    toast(tx('Restaurado(s) {} item(ns)!', ok));
  }, 'lixo-restaurar');
}
async function deleteSelectedTrash() {
  const targets = state.items.filter(it => state.trashSelected.has(trashKey(it)));
  if (!targets.length) return;
  if (!confirm(tx('Eliminar definitivamente {} item(ns) selecionado(s)?', targets.length))) return;
  await emCurso(tx('A eliminar {} item(ns)…', targets.length), async () => {
    let ok = 0;
    for (const it of targets) {
      try {
        await api('/_api/trash-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id, tipo: it.tipo, backend: it.backend || 'teledrive' }) });
        ok++;
      } catch {}
    }
    state.trashSelected.clear();
    await loadList();
    toast(tx('Eliminado(s) definitivamente {} item(ns).', ok));
  }, 'lixo-eliminar');
}

function renderTrash(el) {
  const validKeys = new Set(state.items.map(trashKey));
  for (const k of [...state.trashSelected]) if (!validKeys.has(k)) state.trashSelected.delete(k);
  updateBulkBar();

  if (!state.items.length) {
    el.innerHTML = `<div class="empty"><div style="font-size:40px">♻️</div><h3>${txH('A Reciclagem está vazia')}</h3><p>${txH('Itens movidos para a Reciclagem ficam recuperáveis durante 30 dias.')}</p></div>`;
    return;
  }
  if (state.view !== 'detalhes') {
    el.innerHTML = '<div class="grid">' + state.items.map((it) => {
      const k = trashKey(it);
      const sel = state.trashSelected.has(k);
      return `<div class="card ${(sel ? 'selected' : '')}" data-tkey="${esc(k)}" onclick="toggleTrashSelect(this.dataset.tkey)"><div class="card-top"><div style="display:flex;align-items:center;gap:8px"><input type="checkbox" class="chk" ${(sel ? 'checked' : '')} data-tkey="${esc(k)}" onclick="event.stopPropagation();toggleTrashSelect(this.dataset.tkey)"><div class="ico ${(it.tipo === 'dir' ? 'dir' : 'doc')}">${(it.tipo === 'dir' ? '📁' : '📄')}</div></div><div style="display:flex;align-items:center;gap:4px">${cloudBadgeHtml(it)}</div></div><div class="card-name" translate="no" title="${esc(it.originalPath || it.name)}">${esc(it.name)}</div><div class="card-sub">${esc(it.originalPath || '')}</div><div class="card-meta"><span>${(it.tipo === 'dir' ? tx('Pasta') : fmtBytes(it.size))}</span><span>${txH('{} dia(s)', it.daysLeft)}</span></div><div class="card-acts" onclick="event.stopPropagation()"><button class="btn sm primary" data-id="${esc(it.id)}" data-tipo="${esc(it.tipo)}" data-bk="${esc(it.backend || 'teledrive')}" onclick="restoreTrashItem(this.dataset.id,this.dataset.tipo,this.dataset.bk)">↩ Restaurar</button><button class="btn sm danger" data-id="${esc(it.id)}" data-tipo="${esc(it.tipo)}" data-bk="${esc(it.backend || 'teledrive')}" data-name="${esc(it.name)}" onclick="deleteTrashItem(this.dataset.id,this.dataset.tipo,this.dataset.name,this.dataset.bk)">🗑</button></div></div>`;
    }).join('') + '</div>';
    return;
  }
  const allChecked = state.items.length > 0 && state.items.every(it => state.trashSelected.has(trashKey(it)));
  el.innerHTML = `<table class="list"><thead><tr><th style="width:32px"><input type="checkbox" class="chk" ${(allChecked ? 'checked' : '')} onclick="toggleAllTrashChk(this.checked)"></th><th>${txH('Nome')}</th><th>${txH('Tipo')}</th><th>${txH('Tamanho')}</th><th>${txH('Expira em')}</th><th style="text-align:right">${txH('Ações')}</th></tr></thead><tbody>${state.items.map((it) => {
      const k = trashKey(it);
      const sel = state.trashSelected.has(k);
      return `<tr class="${(sel ? 'selected' : '')}" data-tkey="${esc(k)}" onclick="toggleTrashSelect(this.dataset.tkey)"><td onclick="event.stopPropagation()"><input type="checkbox" class="chk" ${(sel ? 'checked' : '')} data-tkey="${esc(k)}" onclick="toggleTrashSelect(this.dataset.tkey)"></td><td><div class="row-name"><span>${(it.tipo === 'dir' ? '📁' : '📄')}</span><span translate="no">${esc(it.name)}</span>${cloudBadgeHtml(it)}</div><div style="font-size:11px;color:var(--muted)">${esc(it.originalPath || '')}</div></td><td>${(it.incompleto ? partesBadgeHtml(it, true) : '<span class="badge trash">' + (it.tipo === 'dir' ? tx('Pasta') : (it.partCount > 1 ? tx('{} partes', it.partCount) : tx('Ficheiro'))) + '</span>')}</td><td style="color:var(--muted)">${(it.tipo === 'dir' ? '—' : fmtBytes(it.size))}</td><td style="color:var(--muted)">${txH('{} dia(s)', it.daysLeft)}</td><td style="text-align:right;white-space:nowrap" onclick="event.stopPropagation()"><button class="btn sm primary" data-id="${esc(it.id)}" data-tipo="${esc(it.tipo)}" data-bk="${esc(it.backend || 'teledrive')}" onclick="restoreTrashItem(this.dataset.id,this.dataset.tipo,this.dataset.bk)">↩ Restaurar</button> <button class="btn sm danger" data-id="${esc(it.id)}" data-tipo="${esc(it.tipo)}" data-bk="${esc(it.backend || 'teledrive')}" data-name="${esc(it.name)}" onclick="deleteTrashItem(this.dataset.id,this.dataset.tipo,this.dataset.name,this.dataset.bk)">${txH('🗑 Apagar')}</button></td></tr>`;
    }).join('')}</tbody></table>`;
}

// ---------- Caminho editável nas migalhas (como no Explorador do Windows) ----------
// Clicar no espaço vazio das migalhas mostra o caminho numa caixa de texto, já selecionado para copiar
// (o do disco montado, ex.: T:\Vídeos, ou o do painel se o disco não estiver montado). Escrever outro
// caminho e carregar em Enter abre essa pasta; Esc ou clicar fora volta às migalhas.
function pastaEditavel() {
  return !state.isTrash && !state.globalFilter && !String(state.path || '/').startsWith('/_');
}
async function editarCaminho() {
  const el = document.getElementById('crumbs');
  if (!el || el.classList.contains('a-editar') || !pastaEditavel()) return;
  const p = state.path || '/';
  let txt = p;
  try {
    const r = await api('/_api/caminho-sistema', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caminho: encodeURIComponent(p) }) });
    if (r && r.montado && r.caminho) txt = r.caminho;
  } catch (e) {}
  el.classList.add('a-editar');
  el.innerHTML = '<input type="text" class="crumbs-edit" spellcheck="false" autocomplete="off" translate="no" aria-label="' + esc(tx('Caminho da pasta')) + '" title="' + esc(tx('Escreva um caminho e carregue em Enter para abrir a pasta. Esc para cancelar.')) + '">';
  const inp = el.querySelector('input');
  inp.value = txt;
  let feito = false;
  const fechar = function (irPara) {
    if (feito) return;
    feito = true;
    el.classList.remove('a-editar');
    if (irPara !== undefined && irPara !== null) go(irPara);
    else updateChrome();
  };
  inp.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); fechar(caminhoDoTexto(inp.value)); }
    else if (e.key === 'Escape') { e.preventDefault(); fechar(null); }
  });
  inp.addEventListener('blur', function () { fechar(null); });
  inp.focus();
  inp.select();
}
/** Texto escrito na caixa → caminho do painel. Aceita «/Vídeos/Séries», «Vídeos\Séries», «T:\Vídeos»
 *  ou o ponto de montagem no Linux (/home/.../Telegram/Vídeos). */
function caminhoDoTexto(t) {
  let s = String(t || '').trim().replace(/^"(.*)"$/, '$1').replace(/\\/g, '/');
  if (!s) return state.path || '/';
  const mounts = (state.status && state.status.mounts) || {};
  const pontos = [{ p: mounts.telegram }, { p: mounts.gdrive, gd: true }]
    .concat((state.discos || []).map(function (d) { return { p: d.ponto }; }))
    .filter(function (x) { return x.p; })
    .map(function (x) { return { p: String(x.p).replace(/\\/g, '/').replace(/\/+$/, ''), gd: !!x.gd }; })
    .sort(function (a, b) { return b.p.length - a.p.length; });
  for (const x of pontos) {
    const low = s.toLowerCase(), pl = x.p.toLowerCase();
    if (low === pl || low.indexOf(pl + '/') === 0) {
      s = s.slice(x.p.length) || '/';
      if (x.gd) s = s.replace(/^\/o meu disco(?=\/|$)/i, '') || '/';
      break;
    }
  }
  if (/^[A-Za-z]:(\/|$)/.test(s)) s = s.slice(2) || '/';
  s = '/' + s.replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/$/, '');
  return s;
}
document.addEventListener('click', function (e) {
  const el = document.getElementById('crumbs');
  if (el && e.target === el) editarCaminho();
});
