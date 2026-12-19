// ==================== EDITOR EM TEMPO REAL DE DOCUMENTOS (TXT, DOCX, XLSX, PPTX) ====================
const EDITABLE_DOC_EXTS = new Set([
  'docx','xlsx','xls','ods','pptx',
  'txt','md','markdown','json','csv','tsv','xml','html','htm','css',
  'js','mjs','cjs','ts','jsx','tsx','py','sh','bash','bat','ps1',
  'yml','yaml','toml','ini','conf','cfg','log','sql','srt','vtt','ass','ssa','sub','env',
]);
const OFFICE_EXTS = new Set(['docx','xlsx','xls','ods','pptx']);
function isEditableDocName(name) {
  const ext = (String(name || '').split('.').pop() || '').toLowerCase();
  return EDITABLE_DOC_EXTS.has(ext);
}
function isPlainTextDocName(name) {
  const ext = (String(name || '').split('.').pop() || '').toLowerCase();
  return EDITABLE_DOC_EXTS.has(ext) && !OFFICE_EXTS.has(ext);
}
// Word, Excel e PowerPoint: os do disco Google Drive abrem no Drive web (webViewLink);
// os restantes (Telegram) abrem no programa do sistema, pelo disco montado.
const OFFICE_SISTEMA_EXTS = new Set([
  'doc','docm','dot','dotx','dotm','rtf','odt','ott',
  'xlsm','xlsb','xlt','xltx','xltm','ots',
  'ppt','pptm','pps','ppsx','ppsm','pot','potx','potm','odp','otp',
]);
function isOfficeDocName(name) {
  const ext = (String(name || '').split('.').pop() || '').toLowerCase();
  return OFFICE_EXTS.has(ext) || OFFICE_SISTEMA_EXTS.has(ext);
}
function officeNoSistemaPorDefeito(it) {
  return !!(it && it.type === 'file' && !it.webViewLink && isOfficeDocName(it.name));
}
// ==================== PREDEFINIÇÃO DE ABERTURA (separada: Teldra/Telegram e Google Drive) ====================
// auto = comportamento de origem; sistema | browser | interna = sempre essa ação.
const PREF_ABRIR = { td: 'tdd_abrir_td', gd: 'tdd_abrir_gd' };
const ABRIR_NOMES = { sistema: 'Abrir no programa do sistema', browser: 'Abrir no browser', interna: 'Abrir com janela interna' };
function origemAbrir(it) { return it && (it.inGoogleDrive || it.origem === 'gdrive') ? 'gd' : 'td'; }
function prefAbrir(origem) {
  try { const v = localStorage.getItem(PREF_ABRIR[origem]); return ABRIR_NOMES[v] ? v : 'auto'; } catch { return 'auto'; }
}
function definirPrefAbrir(origem, v) {
  try { if (ABRIR_NOMES[v]) localStorage.setItem(PREF_ABRIR[origem], v); else localStorage.removeItem(PREF_ABRIR[origem]); } catch {}
}
/** Ação usada no duplo clique e posta no topo do clique direito. */
function acaoAbrirPredefinida(it) {
  if (!it || it.type !== 'file') return 'interna';
  const p = prefAbrir(origemAbrir(it));
  if (p !== 'auto') return p;
  if (it.category === 'audio' || it.category === 'video') return 'interna';
  if (preferInternalAsDefault(it)) return 'interna';
  if (officeNoSistemaPorDefeito(it)) return 'sistema';
  return 'browser';
}
async function escolherPrefAbrir(origem) {
  const nomeOrigem = origem === 'gd' ? 'Google Drive' : '{{APP_NOME}} (Telegram)';
  const atual = prefAbrir(origem);
  const marca = (v) => (atual === v ? '✓ ' : '');
  const { escolha } = await janelaEscolha({
    titulo: 'Predefinição de abertura',
    texto: 'O que faz o duplo clique nos ficheiros do <b>' + esc(nomeOrigem) + '</b>?<br><br>'
      + '<b>Automático</b>: vídeos e músicas no leitor, imagens e texto na janela interna, '
      + (origem === 'gd' ? 'o resto no Google Drive web.' : 'Word, Excel e PowerPoint no programa do sistema e o resto no browser.'),
    botoes: [
      { id: 'auto', texto: marca('auto') + 'Automático', principal: atual === 'auto' },
      { id: 'sistema', texto: marca('sistema') + 'Programa do sistema', principal: atual === 'sistema' },
      { id: 'browser', texto: marca('browser') + 'Browser', principal: atual === 'browser' },
      { id: 'interna', texto: marca('interna') + 'Janela interna', principal: atual === 'interna' },
    ],
  });
  if (!escolha) return;
  definirPrefAbrir(origem, escolha);
  const sel = document.getElementById(origem === 'gd' ? 'selAbrirGd' : 'selAbrirTd');
  if (sel) sel.value = escolha;
  toast('Predefinição guardada para o ' + nomeOrigem + '.');
}

function preferInternalAsDefault(it) {
  if (!it || it.type !== 'file') return false;
  if (it.category === 'image') return true;
  return isPlainTextDocName(it.name);
}

const docEd = {
  open: false,
  path: '',
  name: '',
  kind: 'text',
  dirty: false,
  saving: false,
  autoSave: false,
  autoTimer: null,
  sheets: [],
  activeSheet: 0,
  slides: [],
  activeSlide: 0,
};

function updateDocStatusBadge() {
  const st = document.getElementById('docEdStatus');
  if (!st) return;
  if (docEd.saving) { st.textContent = 'A guardar...'; st.className = 'pill warn'; }
  else if (docEd.dirty) { st.textContent = '● Alterações por guardar'; st.className = 'pill warn'; }
  else { st.textContent = '✓ Guardado'; st.className = 'pill ok'; }
}

function markDocDirty() {
  docEd.dirty = true;
  updateDocStatusBadge();
  if (docEd.autoSave) {
    clearTimeout(docEd.autoTimer);
    docEd.autoTimer = setTimeout(() => { if (docEd.open && docEd.dirty && !docEd.saving) saveDocEditor(true); }, 2000);
  }
}

async function openDocEditor(it) {
  docEd.open = true;
  docEd.path = it.path;
  docEd.name = it.name;
  docEd.dirty = false;
  docEd.saving = false;
  clearTimeout(docEd.autoTimer);
  document.getElementById('docEdTitle').textContent = '📝 ' + it.name;
  const dl = document.getElementById('docEdDownload');
  dl.href = encPath(it.path) + '?download=1';
  dl.setAttribute('download', it.name);
  document.getElementById('docEdBody').innerHTML = '<div class="empty">A carregar documento...</div>';
  updateDocStatusBadge();
  document.getElementById('docEditorModal').classList.add('show');
  try {
    const r = await api('/_api/doc/read?path=' + encodeURIComponent(it.path));
    docEd.kind = r.kind;
    if (r.kind === 'xlsx') {
      docEd.sheets = (r.sheets || [{ name: 'Folha1', rows: [['']] }]).map(sh => {
        const rows = (sh.rows || []).map(row => [...row]);
        while (rows.length < 15) rows.push([]);
        const cols = Math.max(8, ...rows.map(rw => rw.length));
        for (const rw of rows) while (rw.length < cols) rw.push('');
        return { name: sh.name || 'Folha1', rows };
      });
      docEd.activeSheet = 0;
    } else if (r.kind === 'pptx') {
      docEd.slides = (r.slides && r.slides.length) ? r.slides.map((s, i) => ({ index: i + 1, title: s.title || '', text: s.text || '' })) : [{ index: 1, title: 'Diapositivo 1', text: '' }];
      docEd.activeSlide = 0;
    }
    renderDocEditor(r);
  } catch (e) {
    document.getElementById('docEdBody').innerHTML = '<div class="empty"><h3>Erro ao abrir documento</h3><p>' + esc(e.message) + '</p></div>';
  }
}

function renderDocEditor(data) {
  const body = document.getElementById('docEdBody');
  if (docEd.kind === 'text') {
    body.innerHTML = '<textarea id="docTextArea" class="doc-text" spellcheck="false" oninput="markDocDirty()"></textarea>';
    document.getElementById('docTextArea').value = data?.text || '';
    return;
  }
  if (docEd.kind === 'docx') {
    body.innerHTML = ''
      + '<div class="doc-toolbar">'
      + '<button class="btn sm" type="button" onclick="docFmt(\'formatBlock\',\'H1\')"><b>H1</b></button>'
      + '<button class="btn sm" type="button" onclick="docFmt(\'formatBlock\',\'H2\')"><b>H2</b></button>'
      + '<button class="btn sm" type="button" onclick="docFmt(\'formatBlock\',\'P\')">Normal</button>'
      + '<button class="btn sm" type="button" onclick="docFmt(\'bold\')"><b>B</b></button>'
      + '<button class="btn sm" type="button" onclick="docFmt(\'italic\')"><i>I</i></button>'
      + '<button class="btn sm" type="button" onclick="docFmt(\'underline\')"><u>U</u></button>'
      + '<button class="btn sm" type="button" onclick="docFmt(\'insertUnorderedList\')">• Lista</button>'
      + '<button class="btn sm" type="button" onclick="docInsertTable()">⊞ Tabela</button>'
      + '</div>'
      + '<div id="docRichPaper" class="doc-paper" contenteditable="true" oninput="markDocDirty()"></div>';
    document.getElementById('docRichPaper').innerHTML = data?.html || '<p></p>';
    return;
  }
  if (docEd.kind === 'xlsx') {
    renderSheetEditor();
    return;
  }
  if (docEd.kind === 'pptx') {
    renderSlideEditor();
  }
}

function docFmt(cmd, val) {
  document.getElementById('docRichPaper')?.focus();
  try { document.execCommand(cmd, false, val || null); } catch {}
  markDocDirty();
}
function docInsertTable() {
  document.getElementById('docRichPaper')?.focus();
  const tbl = '<table><tr><th>Coluna 1</th><th>Coluna 2</th></tr><tr><td></td><td></td></tr></table><p></p>';
  try { document.execCommand('insertHTML', false, tbl); } catch {}
  markDocDirty();
}

function colLetter(idx) {
  let s = '', n = idx + 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function renderSheetEditor() {
  const sh = docEd.sheets[docEd.activeSheet] || docEd.sheets[0];
  const cols = Math.max(1, ...(sh.rows || [[]]).map(r => r.length));
  const colWidths = Array.from({ length: cols }, (_, c) => {
    let maxLen = 4;
    for (const r of sh.rows) {
      const len = String(r[c] === undefined || r[c] === null ? '' : r[c]).length;
      if (len > maxLen) maxLen = len;
    }
    return Math.max(115, Math.min(340, maxLen * 8 + 24));
  });
  const tabsHtml = docEd.sheets.map((s, i) => '<button class="btn sm ' + (i === docEd.activeSheet ? 'primary' : '') + '" onclick="docEd.activeSheet=' + i + ';renderSheetEditor()" translate="no">' + esc(s.name) + '</button>').join('');
  let tbl = '<table class="sheet-tbl"><thead><tr><th style="width:42px;min-width:42px">#</th>';
  for (let c = 0; c < cols; c++) tbl += '<th style="width:' + colWidths[c] + 'px;min-width:' + colWidths[c] + 'px">' + colLetter(c) + '</th>';
  tbl += '</tr></thead><tbody>';
  sh.rows.forEach((row, rIdx) => {
    tbl += '<tr><th>' + (rIdx + 1) + '</th>';
    for (let c = 0; c < cols; c++) {
      const val = row[c] === undefined || row[c] === null ? '' : String(row[c]);
      tbl += '<td style="width:' + colWidths[c] + 'px;min-width:' + colWidths[c] + 'px"><input value="' + esc(val) + '" oninput="docEd.sheets[' + docEd.activeSheet + '].rows[' + rIdx + '][' + c + ']=this.value;markDocDirty()"></td>';
    }
    tbl += '</tr>';
  });
  tbl += '</tbody></table>';
  document.getElementById('docEdBody').innerHTML = ''
    + '<div class="doc-toolbar"><div class="sheet-tabs">' + tabsHtml
    + '<button class="btn sm" onclick="addSheetTab()">+ Folha</button>'
    + '<button class="btn sm" onclick="addSheetRow()">+ Linha</button>'
    + '<button class="btn sm" onclick="addSheetCol()">+ Coluna</button>'
    + '</div></div>'
    + '<div class="sheet-wrap">' + tbl + '</div>';
}
function addSheetTab() {
  const nome = prompt('Nome da nova folha:', 'Folha' + (docEd.sheets.length + 1));
  if (!nome || !nome.trim()) return;
  const rows = Array.from({ length: 12 }, () => Array(8).fill(''));
  docEd.sheets.push({ name: nome.trim().slice(0, 31), rows });
  docEd.activeSheet = docEd.sheets.length - 1;
  markDocDirty();
  renderSheetEditor();
}
function addSheetRow() {
  const sh = docEd.sheets[docEd.activeSheet];
  const cols = Math.max(8, ...(sh.rows || [[]]).map(r => r.length));
  sh.rows.push(Array(cols).fill(''));
  markDocDirty();
  renderSheetEditor();
}
function addSheetCol() {
  const sh = docEd.sheets[docEd.activeSheet];
  for (const r of sh.rows) r.push('');
  markDocDirty();
  renderSheetEditor();
}

function renderSlideEditor() {
  const cur = docEd.slides[docEd.activeSlide] || docEd.slides[0];
  const thumbs = docEd.slides.map((s, i) => '<button class="slide-thumb ' + (i === docEd.activeSlide ? 'active' : '') + '" onclick="docEd.activeSlide=' + i + ';renderSlideEditor()"><b>' + (i + 1) + '.</b> ' + esc(s.title || 'Sem título') + '</button>').join('');
  document.getElementById('docEdBody').innerHTML = ''
    + '<div class="doc-toolbar">'
    + '<button class="btn sm primary" onclick="addSlideItem()">+ Novo Diapositivo</button>'
    + '<button class="btn sm danger" onclick="removeSlideItem()" ' + (docEd.slides.length <= 1 ? 'disabled' : '') + '>🗑 Apagar Diapositivo</button>'
    + '<span style="margin-left:auto;font-size:12px;color:var(--muted)">Diapositivo ' + (docEd.activeSlide + 1) + ' de ' + docEd.slides.length + '</span>'
    + '</div>'
    + '<div class="slide-layout">'
    + '<div class="slide-list">' + thumbs + '</div>'
    + '<div class="slide-canvas">'
    + '<input id="slideTitleInp" placeholder="Título do diapositivo..." oninput="docEd.slides[docEd.activeSlide].title=this.value;markDocDirty()">'
    + '<textarea id="slideTextInp" placeholder="Conteúdo do diapositivo (um ponto por linha)..." oninput="docEd.slides[docEd.activeSlide].text=this.value;markDocDirty()"></textarea>'
    + '</div></div>';
  document.getElementById('slideTitleInp').value = cur.title || '';
  document.getElementById('slideTextInp').value = cur.text || '';
}
function addSlideItem() {
  docEd.slides.push({ index: docEd.slides.length + 1, title: 'Diapositivo ' + (docEd.slides.length + 1), text: '' });
  docEd.activeSlide = docEd.slides.length - 1;
  markDocDirty();
  renderSlideEditor();
}
function removeSlideItem() {
  if (docEd.slides.length <= 1) return;
  docEd.slides.splice(docEd.activeSlide, 1);
  docEd.activeSlide = Math.max(0, docEd.activeSlide - 1);
  markDocDirty();
  renderSlideEditor();
}

async function saveDocEditor(silent = false) {
  if (!docEd.open || docEd.saving) return;
  clearTimeout(docEd.autoTimer);
  docEd.saving = true;
  updateDocStatusBadge();
  try {
    const payload = { path: docEd.path, kind: docEd.kind };
    if (docEd.kind === 'text') payload.text = document.getElementById('docTextArea')?.value ?? '';
    else if (docEd.kind === 'docx') payload.html = document.getElementById('docRichPaper')?.innerHTML ?? '<p></p>';
    else if (docEd.kind === 'xlsx') payload.sheets = docEd.sheets;
    else if (docEd.kind === 'pptx') payload.slides = docEd.slides;
    await api('/_api/doc/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    docEd.dirty = false;
    if (!silent) toast('Documento guardado na nuvem: ' + docEd.name);
    if (document.body.classList.contains('standalone-win')) {
      try { if (window.opener && !window.opener.closed) window.opener.loadList?.(); } catch {}
    } else {
      loadList();
    }
  } catch (e) {
    toast('Erro ao guardar documento: ' + e.message, 5000);
  } finally {
    docEd.saving = false;
    updateDocStatusBadge();
  }
}

function popoutCurrentDoc() {
  if (!docEd.path) return;
  if (docEd.dirty && !confirm('Guarde primeiro ou confirme: abrir em nova janela agora sem as alterações por guardar?')) return;
  if (openStandaloneDocWindow({ path: docEd.path, name: docEd.name }, 'doc')) {
    docEd.dirty = false;
    closeDocEditor();
  } else {
    toast('O navegador bloqueou a nova janela popup.');
  }
}

function closeDocEditor() {
  if (docEd.dirty && !confirm('Tem alterações por guardar. Fechar mesmo assim?')) return;
  clearTimeout(docEd.autoTimer);
  docEd.open = false;
  docEd.dirty = false;
  if (document.body.classList.contains('standalone-win')) {
    window.close();
    return;
  }
  document.getElementById('docEditorModal').classList.remove('show');
  document.getElementById('docEdBody').innerHTML = '';
}

async function createNewDoc(kind) {
  if (!state.writable || !state.loggedIn) { toast('Ligue uma conta e abra uma pasta primeiro.'); return; }
  const extMap = { docx: '.docx', xlsx: '.xlsx', pptx: '.pptx', text: '.txt' };
  const defMap = { docx: 'Documento', xlsx: 'Folha', pptx: 'Apresentacao', text: 'Notas' };
  const raw = prompt('Nome do novo ficheiro (' + extMap[kind] + '):', defMap[kind] + extMap[kind]);
  if (!raw || !raw.trim()) return;
  let fname = raw.trim().replace(/[\\/]/g, '_');
  if (!fname.includes('.')) fname += extMap[kind];
  const tgt = resolveWriteTarget();
  const base = tgt ? (tgt.basePath === '/' ? '' : tgt.basePath) : (state.path === '/' ? '' : state.path);
  const fullPath = base + '/' + fname;
  try {
    await emCurso('A criar ' + fname + '…', async function () {
      await api('/_api/doc/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: fullPath, kind, title: fname.replace(/.[^.]+$/, '') }),
      });
      await loadList();
    });
    if (!openStandaloneDocWindow({ path: fullPath, name: fname }, 'doc')) {
      await openDocEditor({ path: fullPath, name: fname });
    }
  } catch (e) { toast('Erro ao criar documento: ' + e.message, 5000); }
}

// Clique direito → "Novo ficheiro de texto": cria logo o .txt na pasta de destino e abre o
// Renomear com o nome selecionado, como no Explorador do Windows.
async function novoFicheiroTexto() {
  if (!state.writable || !state.loggedIn) { toast('Ligue uma conta e abra uma pasta primeiro.'); return; }
  const tgt = resolveWriteTarget();
  const base = tgt ? (tgt.basePath === '/' ? '' : tgt.basePath) : (state.path === '/' ? '' : state.path);
  const usados = new Set(state.items.map(function (it) { return String(it.name).toLowerCase(); }));
  let fname = 'Novo ficheiro de texto.txt';
  for (let n = 2; usados.has(fname.toLowerCase()); n++) fname = 'Novo ficheiro de texto (' + n + ').txt';
  const fullPath = base + '/' + fname;
  try {
    await api('/_api/doc/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: fullPath, kind: 'text', title: fname.replace(/\.txt$/, '') }) });
    await loadList();
    const idx = state.items.findIndex(function (it) { return it.name === fname; });
    if (idx >= 0) openRename(idx); else toast('Criado: ' + fname);
  } catch (e) { toast('Erro ao criar o ficheiro de texto: ' + e.message, 5000); }
}

async function cancelTransfer(id) {
  // The upload this window is still sending: stop it here too, or the browser could send it again.
  const t = ((state.status && state.status.active) || []).find(x => x.id === id);
  if (t && state.pendingUpload && t.name === state.pendingUpload.nomeServidor) cancelPendingUpload();
  try {
    await api('/_api/transfer/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    toast('Transferência cancelada.');
    await loadStatus();
  } catch (e) { toast('Erro ao cancelar: ' + e.message); }
}
function cancelPendingUpload() {
  if (state.pendingUploadXhr) { try { state.pendingUploadXhr.abort(); } catch {} }
}

// Um envio = uma linha. O servidor tem duas entradas para o mesmo ficheiro ("recebendo" enquanto
// a janela lho passa, e "enviando (...)"/"guardando (...)" para a nuvem); juntam-se aqui à linha
// do envio, que mostra a fase e a percentagem total (metade local, metade nuvem).
function cancelarEnvio(tid) {
  if (tid) cancelTransfer(tid);
  cancelPendingUpload();
}
// Drag & Drop externo (PC -> upload)
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (state.dragPaths || !e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault(); dragDepth++;
  if (state.writable && state.loggedIn) {
    const tgt = resolveWriteTarget();
    const ov = document.getElementById('dropOverlay');
    ov.textContent = 'Largue aqui para enviar para ' + (tgt ? ((tgt.kind === 'gdrive' ? '☁️ ' : '✈️ ') + tgt.label) : 'esta pasta') + ' (' + state.path + ')';
    ov.classList.add('show');
  }
});
window.addEventListener('dragover', (e) => { if (!state.dragPaths && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
window.addEventListener('dragleave', () => { if (!state.dragPaths) { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.getElementById('dropOverlay').classList.remove('show'); } });
window.addEventListener('drop', (e) => {
  if (state.dragPaths || !e.dataTransfer?.files?.length) return;
  e.preventDefault(); dragDepth = 0; document.getElementById('dropOverlay').classList.remove('show');
  enviarArrastados(e.dataTransfer);
});
window.addEventListener('beforeunload', (e) => {
  if (docEd.open && docEd.dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});
window.addEventListener('click', () => {
  closeCtx();
  closeNewMenu();
  if (player.ccOpen) toggleCcMenu(null, false);
  closeVideoCtx();
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && docEd.open) {
    e.preventDefault();
    saveDocEditor();
    return;
  }
  const tag = (e.target.tagName || '').toLowerCase();
  const inInput = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
  const pvOpen = document.getElementById('previewModal').classList.contains('show');
  if (e.key === 'Escape') {
    closeCtx(); closeNewMenu();
    if (docEd.open) { if (!document.body.classList.contains('standalone-win')) closeDocEditor(); }
    else if (pvOpen && player.vidCtxOpen) closeVideoCtx();
    else if (pvOpen && player.ccOpen) toggleCcMenu(null, false);
    else if (pvOpen && !player.minimized) closePreview();
    else if (document.getElementById('settingsModal').classList.contains('show')) closeSettings();
    else if (state.selected.size) clearSelection();
    else if (document.querySelector('.modal-bg.show')) document.querySelectorAll('.modal-bg.show').forEach(m => m.classList.remove('show'));
    else if (!inInput && !player.minimized) fecharPainel();
    return;
  }
  if (inInput) return;
  if (!e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && visorImagemAberto()) { e.preventDefault(); visorImagem(e.key === 'ArrowLeft' ? -1 : 1); return; }
  if ((pvOpen || player.minimized) && player.el) {
    if (e.code === 'Space') { e.preventDefault(); playerTogglePlay(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); playerSkip(-5); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); playerSkip(5); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); playerStepVol(0.05); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); playerStepVol(-0.05); return; }
    if (e.key.toLowerCase() === 'n') { playerNext(); return; }
    if (e.key.toLowerCase() === 'p') { playerPrev(); return; }
    if (e.key.toLowerCase() === 'm') { playerToggleMute(); return; }
    if (e.key.toLowerCase() === 'f' && player.kind === 'video') { playerFullscreen(); return; }
    return;
  }
  if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
  if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); return; }
  if (e.key === '/') { e.preventDefault(); document.getElementById('searchInput').focus(); return; }
  // Ctrl+A ou Ctrl+T (à portuguesa) selecionam tudo; Ctrl+C copia a seleção. Ctrl+V é o evento 'paste'.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !document.querySelector('.modal-bg.show')) {
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 't') { e.preventDefault(); selectAll(); return; }
    if (k === 'c' && state.selected.size) { e.preventDefault(); copiarSelecao(); return; }
    if (k === 'x' && state.selected.size) { e.preventDefault(); cortarSelecao(); return; }
  }
  if (e.key === 'Delete' && state.selected.size) { e.preventDefault(); openDeleteSelected(); return; }
  if (e.key === 'F2' && state.selected.size === 1) {
    const idx = state.items.findIndex(x => x.path === [...state.selected][0]);
    if (idx >= 0) { e.preventDefault(); openRename(idx); }
  }
});

// As transferências são lidas em 13-transferencias.js (vigiarTransferencias), sempre, e não só enquanto há alguma ativa.

function openAbout() {
  if (typeof lerAtualizacoes === 'function') lerAtualizacoes();
  document.getElementById('aboutModal').classList.add('show');
}
function closeAbout() {
  document.getElementById('aboutModal').classList.remove('show');
}

async function openStandalonePopup(mode, popPath) {
  document.body.classList.add('standalone-win');
  const fname = String(popPath || '').split('/').pop() || 'Documento';
  document.title = fname + ' — {{APP_NOME}}';
  const popBtn = document.getElementById('btnDocPopout');
  if (popBtn) popBtn.style.display = 'none';
  if (mode === 'doc') {
    await openDocEditor({ path: popPath, name: fname });
    return;
  }
  const sv = document.getElementById('standaloneViewer');
  const url = encPath(popPath);
  const ext = (fname.split('.').pop() || '').toLowerCase();
  const isImg = ['jpg','jpeg','png','gif','webp','bmp','svg','ico','avif','jfif','tif','tiff','heic','heif'].includes(ext);
  const isFrame = ['pdf','html','htm','xml'].includes(ext);
  const bodyHtml = isImg
    ? htmlVisorImagem(popPath)
    : (isFrame
      ? '<iframe src="' + url + '"></iframe>'
      : '<div class="empty"><div style="font-size:52px">📄</div><h3 translate="no">' + esc(fname) + '</h3>'
        + '<p>Este tipo de ficheiro não tem pré-visualização embutida direta.</p>'
        + '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">'
        + '<a class="btn primary" href="' + url + '" target="_blank" rel="noopener">🌐 Abrir direto</a>'
        + '<a class="btn ok" href="' + url + '?download=1" download="' + esc(fname) + '">↓ Descarregar</a>'
        + '</div></div>');
  sv.innerHTML = '<div class="sv-hd"><b translate="no" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📄 ' + esc(fname) + '</b>'
    + '<div style="display:flex;gap:8px;align-items:center">'
    + (isImg ? '<button class="btn sm" data-cast-btn onclick="abrirTransmitir(event)" title="Transmitir para a TV (Chromecast ou DLNA)">' + ICONE_CAST + ' <span>Transmitir</span></button>' : '')
    + '<a class="btn primary sm" href="' + url + '?download=1" download="' + esc(fname) + '">↓ Descarregar</a>'
    + '<button class="btn sm" onclick="window.close()">✕</button>'
    + '</div></div>'
    + '<div class="sv-bd">' + bodyHtml + '</div>';
  sv.classList.add('show');
  if (isImg) { cast.imgAtual = popPath; filaImagensDaJanela(popPath); }
}
