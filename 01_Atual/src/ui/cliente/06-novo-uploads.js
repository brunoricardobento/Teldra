// ==================== + NOVO / UPLOADS / PASTAS / MOVER / APAGAR / LIXO ====================
function toggleNewMenu(ev) { ev.stopPropagation(); renderDestPickers(); document.getElementById('newDropdown').classList.toggle('show'); }
function closeNewMenu() { document.getElementById('newDropdown').classList.remove('show'); }
function openMkdir() {
  renderDestPickers();
  document.getElementById('mkdirName').value = '';
  document.getElementById('mkdirModal').classList.add('show');
  setTimeout(() => document.getElementById('mkdirName').focus(), 40);
}
async function submitMkdir() {
  const rel = document.getElementById('mkdirName').value.trim().replace(/^\/+|\/+$/g, '');
  if (!rel) return;
  const tgt = resolveWriteTarget();
  const base = tgt ? (tgt.basePath === '/' ? '' : tgt.basePath) : (state.path === '/' ? '' : state.path);
  closeModal('mkdirModal');
  try {
    const r = await comOperacao(tx('A criar a pasta «{}»', rel), (opId, signal) => api('/_api/mkdir', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: base + '/' + rel, opId }) }));
    if (r) toast(tx('Pasta criada ({}): {}', (tgt?.label || 'Drive'), rel));
    await loadList();
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

// «Enviar ficheiros» / «Enviar pasta inteira»: the system's own window (Windows/Linux) gives the server the
// real paths and the server uploads the originals straight from the disk: no temporary copy, and the upload
// goes on with the panel closed. Only without such a window (Linux with no zenity/kdialog) the browser's picker.
async function pickUpload() { if (!(await enviarDoPc('ficheiros'))) abrirSeletorDoNavegador('filePicker'); }
async function pickFolderUpload() { if (!(await enviarDoPc('pasta'))) abrirSeletorDoNavegador('folderPicker'); }
function abrirSeletorDoNavegador(id) { const fp = document.getElementById(id); fp.value = ''; fp.click(); }
/** true = handled here (sent, cancelled or explained); false = use the browser's picker. */
async function enviarDoPc(modo) {
  if (!state.loggedIn) { toast(tx('Inicie sessão e abra uma pasta para enviar.')); return true; }
  const destino = await destinoDoEnvio();
  if (!destino) { toast(tx('Esta vista não é uma pasta. Abra uma pasta para enviar.'), 5000); return true; }
  let r;
  try {
    r = await emCurso(modo === 'pasta' ? tx('Escolha a pasta na janela que se abriu…') : tx('Escolha os ficheiros na janela que se abriu…'), function () {
      return api('/_api/enviar-do-pc/escolher', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modo: modo, titulo: tx(modo === 'pasta' ? 'Teldra · Escolher a pasta a enviar' : 'Teldra · Escolher os ficheiros a enviar') }) });
    }, 'enviar-do-pc');
  } catch (e) { return false; }
  if (!r || r.semJanela) return false;
  if (r.cancelado) return true;
  const itens = r.itens || [];
  if (!itens.length && !(r.pastasVazias || []).length) { toast(tx('A pasta escolhida está vazia.')); return true; }
  const baseDir = destino.baseDir || '/';
  if (destino.foraDaVista) toast(tx('As vistas de filtro e pesquisa não são pastas: a enviar para «{}».', (destino.nome || '/')), 5000);
  // Ficheiros que já existem: a mesma pergunta Substituir / Saltar / Manter os dois.
  let decisoes = {};
  try {
    const v = await api('/_api/conflitos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destDir: baseDir, itens: itens }) });
    if (v.conflitos && v.conflitos.length) {
      const c = await perguntarConflitos(v.conflitos, itens.length, '«' + baseDir + '»');
      if (!c) return true;
      decisoes = c.decisoes || {};
    }
  } catch (e) {}
  try {
    const ini = await api('/_api/enviar-do-pc/iniciar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.id, destDir: baseDir, decisoes: decisoes }) });
    if (ini.total) toast((ini.total === 1 ? tx('A enviar {} ficheiro para {} diretamente do disco. Pode fechar o painel: o envio continua.', ini.total, destino.label) : tx('A enviar {} ficheiros para {} diretamente do disco. Pode fechar o painel: o envio continua.', ini.total, destino.label)), 7000);
    else if (ini.saltados) toast((ini.saltados === 1 ? tx('{} ficheiro saltado (já existia).', ini.saltados) : tx('{} ficheiros saltados (já existiam).', ini.saltados)), 5000);
    loadStatus();
    if ((r.pastasVazias || []).length) await loadList();
  } catch (e) { toast(tx('Erro no upload: {}', tx(e.message)), 6000); }
  return true;
}
// Errors of the uploads from the disk (the panel may have been closed meanwhile): shown once each.
function avisarErrosEnvioDoPc(est) {
  if (!est) return;
  if (state.envioDoPcErros == null) { state.envioDoPcErros = est.errosSeq || 0; return; }
  const novos = (est.erros || []).filter(function (e) { return e.seq > state.envioDoPcErros; });
  state.envioDoPcErros = Math.max(state.envioDoPcErros, est.errosSeq || 0);
  if (novos.length) toast(tx('Não foi possível enviar «{}»: {}', novos[0].nome, tx(novos[0].erro)), 8000);
}
function handlePickedFiles(files) { if (files && files.length) uploadQueue([...files]); }
function handlePickedFolder(files) { if (files && files.length) uploadQueue([...files], true); }
// Para onde vai um envio. Numa pasta normal é a própria pasta. Nas vistas de filtro (Vídeos,
// Documentos…) e na pesquisa, que não são pastas, vai para a pasta de onde se veio (ou a raiz):
// pede-se a listagem dessa pasta sem filtro para saber em que disco se escreve.
async function destinoDoEnvio() {
  const deTarget = (tgt, caminho) => ({
    baseDir: tgt ? (tgt.basePath === '/' ? '' : tgt.basePath) : (caminho === '/' ? '' : caminho),
    label: (tgt && tgt.label) || 'Drive',
  });
  if (state.writable && !state.isTrash) return deTarget(resolveWriteTarget(), state.path);
  if (state.isTrash) return null;
  const caminho = (!state.isSpecial && state.path && state.path.charAt(0) === '/' && state.path.indexOf('/_') !== 0) ? state.path : '/';
  try {
    const eff = effectiveSources();
    const qs = new URLSearchParams({ path: caminho, type: 'all', sources: eff.join(',') || 'telegram,gdrive' });
    const d = await api('/_api/list?' + qs.toString());
    if (!d || !d.writable) return null;
    const alvos = d.writeTargets || [];
    const tgt = alvos.find(t => t.kind === state.uploadTarget) || alvos[0] || null;
    return Object.assign(deTarget(tgt, d.path || caminho), { foraDaVista: true, nome: d.path || caminho });
  } catch (e) { return null; }
}
// fileList: File[] ou, vindo de pastas arrastadas, [{ file, rel }]. pastasVazias: caminhos relativos a criar.
async function uploadQueue(fileList, preserveRel = false, pastasVazias = []) {
  if (!state.loggedIn) { toast(tx('Inicie sessão e abra uma pasta para enviar.')); return; }
  const destino = await destinoDoEnvio();
  if (!destino) { toast(tx('Esta vista não é uma pasta. Abra uma pasta para enviar.'), 5000); return; }
  const baseDir = destino.baseDir;
  const tgtLabel = destino.label;
  if (destino.foraDaVista) toast(tx('As vistas de filtro e pesquisa não são pastas: a enviar para «{}».', (destino.nome || '/')), 5000);
  const itens = fileList.map(x => {
    if (x && x.file) return { file: x.file, rel: String(x.rel || x.file.name).replace(/^\/+/, '') };
    return { file: x, rel: String(preserveRel && x.webkitRelativePath ? x.webkitRelativePath : x.name).replace(/^\/+/, '') };
  });
  for (const rel of pastasVazias) {
    try { await api('/_api/mkdir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: baseDir + '/' + rel }) }); } catch (e) {}
  }
  if (!itens.length) { if (pastasVazias.length) await loadList(); return; }
  // Ficheiros que já existem: pergunta Substituir / Saltar / Manter os dois.
  let decisoes = {};
  try {
    const v = await api('/_api/conflitos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destDir: baseDir || '/', itens: itens.map(x => ({ rel: x.rel, tamanho: x.file.size, mtime: x.file.lastModified })) }) });
    if (v.conflitos && v.conflitos.length) {
      const c = await perguntarConflitos(v.conflitos, itens.length, '«' + (baseDir || '/') + '»');
      if (!c) return;
      decisoes = c.decisoes || {};
    }
  } catch (e) {}
  const aEnviar = itens.filter(x => decisoes[x.rel] !== 'saltar');
  const saltados = itens.length - aEnviar.length;
  // A fila do painel entra no panorama dos envios (13-transferencias.js).
  const fila = aEnviar.map(x => ({ name: x.file.name, size: x.file.size }));
  state.filaPainel = (state.filaPainel || []).concat(fila);
  for (let i = 0; i < aEnviar.length; i++) {
    state.filaPainel = state.filaPainel.filter(f => f !== fila[i]);
    await uploadOne(aEnviar[i].file, baseDir + '/' + aEnviar[i].rel, tgtLabel, decisoes[aEnviar[i].rel] || '');
  }
  if (saltados) toast((saltados === 1 ? tx('{} ficheiro saltado (já existia).', saltados) : tx('{} ficheiros saltados (já existiam).', saltados)), 5000);
  await loadList();
}
// Arrastar do PC: as pastas chegam como entradas (webkitGetAsEntry). Enviadas como File davam
// «Falha de rede no upload», porque o navegador não consegue ler uma pasta como ficheiro.
// As entradas têm de ser pedidas durante o próprio evento drop; a leitura pode vir depois.
function entradasArrastadas(dt) {
  const out = [];
  for (const it of (dt && dt.items) ? [...dt.items] : []) {
    if (it.kind !== 'file') continue;
    const en = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null;
    if (en) out.push(en);
  }
  return out;
}
function lerFicheiroDaEntrada(en) { return new Promise((res, rej) => en.file(res, rej)); }
async function lerFilhosDaPasta(en) {
  const leitor = en.createReader(), todos = [];
  // readEntries devolve aos bocados (100 de cada vez no Chrome/Edge): ler até vir vazio.
  for (;;) {
    const lote = await new Promise((res, rej) => leitor.readEntries(res, rej));
    if (!lote.length) return todos;
    todos.push(...lote);
  }
}
async function recolherEntradas(entradas) {
  const ficheiros = [], pastasVazias = [];
  async function visitar(en, rel) {
    if (en.isFile) {
      try { ficheiros.push({ file: await lerFicheiroDaEntrada(en), rel: rel }); } catch (e) {}
    } else if (en.isDirectory) {
      const filhos = await lerFilhosDaPasta(en);
      if (!filhos.length) pastasVazias.push(rel);
      for (const f of filhos) await visitar(f, rel + '/' + f.name);
    }
  }
  for (const en of entradas) await visitar(en, en.name);
  return { ficheiros, pastasVazias };
}
async function enviarArrastados(dt) {
  const entradas = entradasArrastadas(dt);
  if (!entradas.some(en => en.isDirectory)) {
    const fs0 = [...dt.files];
    if (!confirmarArrastoGrande(fs0)) return;
    return uploadQueue(fs0);
  }
  const r = await emCurso(tx('A ler as pastas arrastadas…'), function () { return recolherEntradas(entradas); });
  if (!r.ficheiros.length && !r.pastasVazias.length) { toast(tx('As pastas arrastadas estão vazias.')); return; }
  if (!confirmarArrastoGrande(r.ficheiros.map(x => x.file))) return;
  return uploadQueue(r.ficheiros, true, r.pastasVazias);
}
// What is dragged onto the panel is sent by this window: if it closes or reloads midway, that upload stops.
// For big files, «Enviar ficheiros» reads them straight from the disk and does not depend on the window.
const ARRASTO_GRANDE = 2 * 1024 * 1024 * 1024;
function confirmarArrastoGrande(ficheiros) {
  const grandes = (ficheiros || []).filter(f => f && f.size > ARRASTO_GRANDE);
  if (!grandes.length) return true;
  const total = grandes.reduce((s, f) => s + f.size, 0);
  return confirm(tx('Arrastou {} ({}).\n\nO que se arrasta para o painel é enviado por esta janela: se ela fechar ou recarregar a meio, o envio para.\nPara ficheiros grandes é melhor «＋ Novo → Enviar ficheiros» (lê diretamente do disco e continua com o painel fechado) ou copiá-los para o disco do Teldra no Explorador.\n\nEnviar assim mesmo?', (grandes.length === 1 ? '«' + grandes[0].name + '»' : tx('{} ficheiros grandes', grandes.length)), fmtBytes(total)));
}
// While the browser is sending: a Web Lock keeps the browser from freezing or discarding the page, and
// closing the panel asks first.
function segurarJanelaDuranteEnvio(promessa) {
  try { if (navigator.locks && navigator.locks.request) navigator.locks.request('teldra-envio-painel', function () { return promessa; }).catch(function () {}); } catch (e) {}
}
window.addEventListener('beforeunload', function (e) {
  if (!state.pendingUpload && !(state.filaPainel && state.filaPainel.length)) return;
  e.preventDefault();
  e.returnValue = '';
});

function uploadOne(file, destPath, tgtLabel = 'Drive', conflito = '') {
  const p = uploadOneXhr(file, destPath, tgtLabel, conflito);
  segurarJanelaDuranteEnvio(p);
  return p;
}
function uploadOneXhr(file, destPath, tgtLabel, conflito) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    state.pendingUploadXhr = xhr;
    xhr.open('POST', '/_api/upload?path=' + encodeURIComponent(destPath) + (conflito ? '&conflito=' + encodeURIComponent(conflito) : ''));
    state.pendingUpload = { name: file.name, nomeServidor: String(destPath).split('/').pop(), destino: tgtLabel, done: 0, total: file.size, phase: tx('A transferir para servidor local...') };
    renderTray(state.status?.active || []);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        state.pendingUpload.done = ev.loaded; state.pendingUpload.total = ev.total;
        state.pendingUpload.phase = ev.loaded >= ev.total ? (tx('A enviar para {}...', tgtLabel)) : tx('A transferir para servidor local...');
        renderTray(state.status?.active || []);
      }
    };
    xhr.onload = () => {
      state.pendingUpload = null;
      state.pendingUploadXhr = null;
      if (xhr.status >= 200 && xhr.status < 300) toast(tx('Enviado ({}): {}', tgtLabel, file.name));
      else if (xhr.status === 409 && /"cancelado":true/.test(xhr.responseText || '')) toast(tx('Upload cancelado.'));
      else {
        let msg = xhr.responseText;
        try { msg = JSON.parse(msg).error || msg; } catch {}
        toast(tx('Erro no upload: {}', msg), 5000);
      }
      loadStatus(); resolve();
    };
    xhr.onabort = () => { state.pendingUpload = null; state.pendingUploadXhr = null; toast(tx('Upload cancelado.')); loadStatus(); resolve(); };
    xhr.onerror = () => { state.pendingUpload = null; state.pendingUploadXhr = null; toast(tx('Falha de rede no upload'), 5000); loadStatus(); resolve(); };
    xhr.send(file);
  });
}

function openRename(idx) {
  const it = state.items[idx]; if (!it) return;
  state.renameFrom = it.path;
  document.getElementById('renameInput').value = it.name;
  document.getElementById('renameModal').classList.add('show');
  setTimeout(() => {
    const inp = document.getElementById('renameInput'); inp.focus();
    const dot = it.type === 'file' ? it.name.lastIndexOf('.') : -1;
    inp.setSelectionRange(0, dot > 0 ? dot : it.name.length);
  }, 40);
}
async function submitRename() {
  const newName = document.getElementById('renameInput').value.trim().replace(/[\\/]/g, '_');
  if (!newName || !state.renameFrom) return;
  const dir = parentPath(state.renameFrom);
  const to = (dir === '/' ? '' : dir) + '/' + newName;
  const de = state.renameFrom;
  try {
    const r = await comOperacao(tx('A mudar o nome para «{}»', newName), (opId, signal) => api('/_api/rename', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: de, to, opId }) }));
    closeModal('renameModal'); if (r) toast(tx('Renomeado com sucesso.')); await loadList();
  } catch (e) { toast(tx('Erro ao renomear: {}', tx(e.message))); }
}

async function openMoveModal(paths) {
  if (!paths || !paths.length) return;
  state.movePaths = paths; state.moveDest = null;
  state.moveExpanded = { teledrive: false, gdrive: false };
  document.getElementById('moveTitle').textContent = paths.length === 1 ? (tx('Mover "{}" para...', paths[0].split('/').pop())) : (tx('Mover {} itens para...', paths.length));
  document.getElementById('moveFilter').value = '';
  document.getElementById('btnMoveConfirm').disabled = true;
  document.getElementById('moveModal').classList.add('show');
  try { state.allFolders = (await api('/_api/folders')).folders || []; renderMoveTree(); }
  catch (e) { toast(tx('Erro ao listar pastas: {}', tx(e.message))); }
}
function toggleMoveGroup(kind, ev) {
  if (ev) ev.stopPropagation();
  state.moveExpanded[kind] = !state.moveExpanded[kind];
  renderMoveTree();
}
function renderMoveTree() {
  const q = document.getElementById('moveFilter').value.trim().toLowerCase();
  const el = document.getElementById('moveTree');
  const blocked = new Set(state.movePaths.map(p => p.toLowerCase()));
  const valid = state.allFolders.filter(f => {
    const fl = f.path.toLowerCase();
    for (const b of blocked) if (fl === b || fl.startsWith(b + '/')) return false;
    return f.writable !== false;
  });

  const groups = [
    { kind: 'teledrive', label: tx('Meu Drive (Raiz)'), badge: '<span class="badge tg">✈️ Telegram</span>', rootMatch: (f) => f.origem === 'teledrive' && (f.path === '/' || f.path.toLowerCase() === '/telegram') },
    { kind: 'gdrive', label: tx('Meu Drive (Raiz)'), badge: '<span class="badge gd">☁️ Google Drive</span>', rootMatch: (f) => f.origem === 'gdrive' && (f.path === '/' || f.path.toLowerCase() === '/googledrive') },
  ];

  const htmlParts = [];
  for (const g of groups) {
    const allInGroup = valid.filter(f => f.origem === g.kind);
    if (!allInGroup.length) continue;
    const rootNode = allInGroup.find(g.rootMatch) || allInGroup[0];
    const rootPath = rootNode.path;
    const subs = allInGroup.filter(f => f.path !== rootPath && (!q || f.path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q)));
    if (q && !subs.length && !g.kind.includes(q) && !g.label.toLowerCase().includes(q)) continue;
    const expanded = !!q || !!state.moveExpanded[g.kind];
    htmlParts.push(
      `<div class="move-grp-hd ${(state.moveDest === rootPath ? 'picked' : '')}" data-dest="${esc(rootPath)}" onclick="pickMoveDest(this.dataset.dest)"><span class="move-exp" onclick="toggleMoveGroup('${g.kind}',event)" title="${txH('Expandir/Colapsar pastas')}">${(expanded ? '▼' : '▶')}</span><span>☁️ ${g.label}</span>${g.badge}<span style="margin-left:auto;font-size:11px;color:var(--muted)">${txH('{} pasta(s)', subs.length)}</span></div>`
    );
    if (expanded) {
      for (const f of subs) {
        const rel = rootPath === '/' ? f.path : f.path.slice(rootPath.length);
        const depth = Math.max(1, rel.split('/').filter(Boolean).length);
        htmlParts.push(
          '<div class="move-opt ' + (state.moveDest === f.path ? 'picked' : '') + '" style="padding-left:' + (16 + depth * 14) + 'px" data-dest="' + esc(f.path) + '" onclick="pickMoveDest(this.dataset.dest)"><span>📁</span><span translate="no">' + esc(f.name) + '</span></div>'
        );
      }
    }
  }
  el.innerHTML = htmlParts.join('') || `<div style="padding:14px;color:var(--muted);text-align:center">${txH('Nenhuma pasta encontrada')}</div>`;
}
function pickMoveDest(p) { state.moveDest = p; document.getElementById('btnMoveConfirm').disabled = false; renderMoveTree(); }
async function createFolderInMove() {
  const base = state.moveDest || '/';
  const name = prompt(tx('Nome da nova subpasta dentro de {}:', (base === '/' ? tx('Meu Drive') : base)));
  if (!name || !name.trim()) return;
  const target = (base === '/' ? '' : base) + '/' + name.trim().replace(/^\/+|\/+$/g, '');
  try {
    await api('/_api/mkdir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: target }) });
    state.allFolders = (await api('/_api/folders')).folders || [];
    state.moveDest = target; document.getElementById('btnMoveConfirm').disabled = false; renderMoveTree();
    toast(tx('Pasta criada: {}', target));
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}
async function submitMove() {
  if (!state.moveDest || !state.movePaths.length) return;
  const paths = state.movePaths.slice(), dest = state.moveDest;
  closeModal('moveModal');
  await executeBatchMove(paths, dest);
}
async function executeBatchMove(paths, destDir) {
  // Ficheiros com o mesmo nome no destino: a mesma pergunta do copiar (antes eram substituídos sem perguntar).
  let conflito = null;
  try {
    const v = await api('/_api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'move', verificar: true, paths, destDir }) });
    if (v.conflitos && v.conflitos.length) {
      conflito = await perguntarConflitos(v.conflitos, v.total, '«' + destDir + '»');
      if (!conflito) return;
    }
  } catch (e) {}
  try {
    const r = await comOperacao(tx('A mover {}', (paths.length === 1 ? '«' + paths[0].split('/').pop() + '»' : tx('{} itens', paths.length))), (opId, signal) => api('/_api/batch', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'move', paths, destDir, conflito, opId }) }));
    if (!r) { clearSelection(); return; }
    if (r.cancelado) { toast(tx('Cancelado: {} item(ns) já tinham sido movidos.', r.done), 5000); clearSelection(); await loadList(); return; }
    const salt = r.saltados ? (r.saltados === 1 ? tx(' {} ficheiro saltado (já existia).', r.saltados) : tx(' {} ficheiros saltados (já existiam).', r.saltados)) : '';
    if (r.errors?.length) toast(tx('Movidos {}; erro: {}', r.done, tx(r.errors[0].error)), 5000);
    else toast(tx('Movido(s) {} item(ns) para {}.{}', r.done, (destDir === '/' ? tx('Meu Drive') : destDir), salt), salt ? 5000 : undefined);
    clearSelection(); await loadList();
  } catch (e) { toast(tx('Erro ao mover: {}', tx(e.message))); }
}

async function toggleStar(idx) {
  const it = state.items[idx]; if (!it) return;
  const targets = it.merged && Array.isArray(it.paths) ? it.paths : [it.path];
  try {
    await api('/_api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'star', paths: targets, starred: !it.fav }) });
    toast(!it.fav ? tx('Adicionado aos favoritos ⭐') : tx('Removido dos favoritos'));
    await loadList();
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}
async function bulkStar(starred) {
  const paths = [...state.selected]; if (!paths.length) return;
  await api('/_api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'star', paths, starred }) });
  toast(starred ? (tx('{} item(ns) adicionado(s) aos favoritos ⭐', paths.length)) : (tx('{} item(ns) removido(s) dos favoritos.', paths.length)));
  await loadList();
}
async function bulkToggleStar() {
  const selItems = state.items.filter(x => state.selected.has(x.path));
  if (!selItems.length) return;
  const allStarred = selItems.every(x => !!x.fav);
  await bulkStar(!allStarred);
}
function bulkDownload() {
  const files = state.items.filter(i => state.selected.has(i.path) && i.type === 'file');
  if (!files.length) { toast(tx('Selecione pelo menos 1 ficheiro.')); return; }
  files.forEach((f, idx) => setTimeout(() => {
    const a = document.createElement('a'); a.href = encPath(f.path) + '?download=1'; a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
  }, idx * 350));
}

function openDelete(idxs) {
  const targets = idxs.map(i => state.items[i]).filter(Boolean);
  if (!targets.length) return;
  state.deleteTargets = targets;
  const canTrash = targets.every(t => !t.avulso);
  if (targets.length === 1) {
    const it = targets[0];
    document.getElementById('delText').innerHTML = `${txH('Tem a certeza que pretende apagar')} <b translate="no">${esc(it.name)}</b>${(it.type === 'file' ? (' (' + fmtBytes(it.size) + (it.partCount > 1 ? (tx(', {} partes no Telegram', it.partCount)) : '') + ')') : (it.merged ? tx(' (pasta fundida nas 2 nuvens — Telegram e Google Drive)') : tx(' (pasta e todo o seu conteúdo)')))}?${(canTrash ? `<br><small style="color:var(--muted)">${txH('"Mover p/ Lixo" mantém recuperável durante 30 dias em')} <b>${txH('🗑️ Lixo')}</b>.</small>` : '')}`;
  } else {
    document.getElementById('delText').innerHTML = `${txH('Tem a certeza que pretende apagar')} <b>${txH('{} itens selecionados', targets.length)}</b>?`;
  }
  document.getElementById('btnDelTrash').style.display = canTrash ? '' : 'none';
  document.getElementById('deleteModal').classList.add('show');
}
function openDeleteSelected() { openDelete(state.items.map((x, i) => state.selected.has(x.path) ? i : -1).filter(i => i >= 0)); }
async function submitDelete(trash) {
  const paths = state.deleteTargets.flatMap(t => (t.merged && Array.isArray(t.paths) ? t.paths : [t.path]));
  closeModal('deleteModal');
  try {
    const r = await comOperacao((trash ? tx('A mover para a Reciclagem ') : tx('A apagar ')) + (paths.length === 1 ? '«' + paths[0].split('/').pop() + '»' : tx('{} itens', paths.length)), (opId, signal) => api('/_api/batch', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete', paths, trash, opId }) }));
    if (!r) { clearSelection(); return; }
    if (r.cancelado) toast(tx('Cancelado: {} item(ns) já tinham sido apagados.', r.done), 5000);
    else if (r.errors?.length) toast(tx('Erro: {}', tx(r.errors[0].error)), 5000);
    else toast(trash ? tx('Movido(s) para a Reciclagem.') : tx('Apagado(s) definitivamente.'));
    clearSelection(); await loadList();
  } catch (e) { toast(tx('Erro ao apagar: {}', tx(e.message))); }
}

async function restoreTrashItem(id, tipo, backend) {
  try { await api('/_api/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, tipo, backend }) }); toast(tx('Item restaurado!')); await loadList(); }
  catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}
async function deleteTrashItem(id, tipo, name, backend) {
  if (!confirm(tx('Apagar definitivamente "{}"?', name))) return;
  try { await api('/_api/trash-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, tipo, backend }) }); toast(tx('Apagado definitivamente.')); await loadList(); }
  catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}
async function confirmEmptyTrash() {
  const eff = effectiveSources();
  const lbl = eff.length === 2 ? 'Telegram + Google Drive' : (eff[0] === 'gdrive' ? 'Google Drive' : 'Telegram');
  if (!confirm(tx('Esvaziar permanentemente a Reciclagem de {}?', lbl))) return;
  try { await api('/_api/empty-trash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sources: eff }) }); toast(tx('Reciclagem esvaziada.')); await loadList(); }
  catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

/** Botão «Sincronizar agora»: novidades já; apagados e mudanças de outros aparelhos em segundo plano. */
async function sincronizarAgora() {
  const b = document.getElementById('btnSincronizarAgora');
  if (b && b.disabled) return;
  await syncNow();
  if (state.status && state.status.telegramLoggedIn) toast(tx('A verificar em segundo plano o que foi apagado ou mudado noutro aparelho. A lista atualiza-se sozinha.'), 6000);
}

async function syncNow() {
  const eff = effectiveSources();
  return emCurso(tx('A sincronizar…'), async function () {
    try { await api('/_api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sources: eff }) }); await loadList(); toast(tx('Sincronização concluída.')); }
    catch (e) { toast(tx('Falha: {}', tx(e.message)), 6000); }
  }, 'sincronizar');
}

