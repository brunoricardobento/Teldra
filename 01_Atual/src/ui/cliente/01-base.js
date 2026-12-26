function loadSavedUiSources() {
  try {
    const raw = JSON.parse(localStorage.getItem('tdd_ui_sources') || 'null');
    if (raw && typeof raw === 'object') return { telegram: raw.telegram !== false, gdrive: raw.gdrive !== false };
  } catch {}
  return { telegram: true, gdrive: true };
}

const state = {
  path: '/',
  loggedIn: false,
  writable: true,
  isTrash: false,
  isSpecial: false,
  globalFilter: false,
  mergedMode: false,
  activeSources: [],
  writeTargets: [],
  uiSources: loadSavedUiSources(),
  uploadTarget: localStorage.getItem('tdd_upload_target') || 'teledrive',
  items: [],
  view: normalizarVista(localStorage.getItem('tdd_view') || 'miniaturas'),
  typeFilter: 'all',
  sort: localStorage.getItem('tdd_sort') || 'name',
  sortDir: localStorage.getItem('tdd_sdir') || 'asc',
  search: '',
  selected: new Set(),
  trashSelected: new Set(),
  lastClickedIdx: -1,
  history: [],
  histIdx: -1,
  detailsOpen: false,
  status: null,
  settings: null,
  pendingUpload: null,
  renameFrom: null,
  movePaths: [],
  moveDest: null,
  moveExpanded: { teledrive: false, gdrive: false },
  treeExpanded: new Set(),
  lastFolders: [],
  allFolders: [],
  deleteTargets: [],
  dragPaths: null,
  qrPollTimer: null,
};

function saveUiSources() {
  try { localStorage.setItem('tdd_ui_sources', JSON.stringify(state.uiSources)); } catch {}
}

function effectiveSources() {
  const s = state.status;
  if (!s) {
    const out = [];
    if (state.uiSources.telegram) out.push('telegram');
    if (state.uiSources.gdrive) out.push('gdrive');
    return out.length ? out : ['telegram', 'gdrive'];
  }
  const hasTd = !!s.telegramLoggedIn;
  const hasGd = !!s.gdriveLoggedIn;
  let td = hasTd && state.uiSources.telegram;
  let gd = hasGd && state.uiSources.gdrive;
  if (!td && !gd) {
    if (hasTd) { td = true; state.uiSources.telegram = true; }
    if (hasGd) { gd = true; state.uiSources.gdrive = true; }
  }
  const out = [];
  if (td) out.push('telegram');
  if (gd) out.push('gdrive');
  return out;
}

function renderCloudToggles() {
  const s = state.status || {};
  const hasTd = !!s.telegramLoggedIn;
  const hasGd = !!s.gdriveLoggedIn;
  const eff = new Set(effectiveSources());
  const tdOn = eff.has('telegram');
  const gdOn = eff.has('gdrive');

  const bTg = document.getElementById('btnUiTg');
  const bGd = document.getElementById('btnUiGd');
  const swTg = document.getElementById('swUiTg');
  const swGd = document.getElementById('swUiGd');
  if (bTg) {
    bTg.className = 'ctog' + (tdOn ? ' on-tg' : '') + (!hasTd ? ' unlinked' : '');
    swTg.textContent = !hasTd ? 'LOGIN' : (tdOn ? 'ON' : 'OFF');
  }
  if (bGd) {
    // ON só com ligação real: conta recusada pela Google = «ERRO», desativada pelo utilizador = «PAUSA».
    const recusado = hasGd && googleRecusado();
    bGd.className = 'ctog' + (recusado ? ' sem-ligacao' : gdOn ? ' on-gd' : '') + (!hasGd ? ' unlinked' : '');
    swGd.textContent = recusado ? tx('ERRO') : googlePausado() ? tx('PAUSA') : !hasGd ? 'LOGIN' : (gdOn ? 'ON' : 'OFF');
  }
  const pill = document.getElementById('cloudModePill');
  const hint = document.getElementById('cloudModeHint');
  if (tdOn && gdOn) {
    pill.textContent = tx('Fundido');
    hint.textContent = tx('🔀 Telegram + Google Drive fundidos');
  } else if (tdOn) {
    pill.textContent = 'Telegram';
    hint.textContent = tx('✈️ A mostrar só Telegram');
  } else if (gdOn) {
    pill.textContent = 'Google Drive';
    hint.textContent = tx('☁️ A mostrar só Google Drive');
  } else {
    pill.textContent = '—';
    hint.textContent = tx('Ligue uma conta nas Definições');
  }
  renderDestPickers();
}

function renderDestPickers() {
  const targets = state.writeTargets || [];
  const multi = targets.length > 1;
  if (targets.length && !targets.some(t => t.kind === state.uploadTarget)) {
    state.uploadTarget = targets[0].kind;
  }
  const newPick = document.getElementById('newDestPicker');
  const mkWrap = document.getElementById('mkdirDestWrap');
  if (newPick) newPick.style.display = multi ? 'flex' : 'none';
  if (mkWrap) mkWrap.style.display = multi ? '' : 'none';
  for (const [id, kind, cls] of [
    ['destBtnTg', 'teledrive', 'on-tg'],
    ['destBtnGd', 'gdrive', 'on-gd'],
    ['mkdirDestTg', 'teledrive', 'on-tg'],
    ['mkdirDestGd', 'gdrive', 'on-gd'],
  ]) {
    const el = document.getElementById(id);
    if (el) el.className = 'dest-btn' + (state.uploadTarget === kind ? ' ' + cls : '');
  }
}

function setUploadTarget(kind) {
  state.uploadTarget = kind;
  try { localStorage.setItem('tdd_upload_target', kind); } catch {}
  renderDestPickers();
}

function resolveWriteTarget() {
  const targets = state.writeTargets || [];
  if (!targets.length) return null;
  return targets.find(t => t.kind === state.uploadTarget) || targets[0];
}

async function toggleUiSource(which) {
  const s = state.status || {};
  if (which === 'telegram' && !s.telegramLoggedIn) {
    toast(tx('Ligue primeiro a sua conta Telegram.'));
    return openSettings('account');
  }
  if (which === 'gdrive' && googlePausado()) return pausarGoogle(false);
  if (which === 'gdrive' && !s.gdriveLoggedIn) {
    toast(tx('Ligue primeiro a sua conta Google Drive.'));
    return openSettings('gdrive');
  }
  const other = which === 'telegram' ? 'gdrive' : 'telegram';
  const otherConnected = other === 'telegram' ? !!s.telegramLoggedIn : !!s.gdriveLoggedIn;
  const eff = new Set(effectiveSources());
  if (eff.has(which)) {
    if (eff.size === 1) {
      if (otherConnected) {
        state.uiSources[which] = false;
        state.uiSources[other] = true;
      } else {
        toast(tx('Pelo menos uma nuvem tem de permanecer ligada na UI.'));
        return;
      }
    } else {
      state.uiSources[which] = false;
    }
  } else {
    state.uiSources[which] = true;
  }
  saveUiSources();
  renderCloudToggles();
  await loadList();
}

const player = {
  kind: null, playlist: [], index: -1,
  repeat: localStorage.getItem('tdd_repeat') || 'off',
  shuffle: localStorage.getItem('tdd_shuffle') === '1',
  speed: 1, subtitles: [], embeddedSubs: [], audioTracks: [], activeAudio: '',
  activeSubPath: '', currentVideoPath: '', videoSizeBytes: 0,
  subOffset: Math.max(-600, Math.min(600, Math.round((Number(localStorage.getItem('tdd_sub_offset')) || 0) * 10) / 10)), subAppliedOffset: 0, subFps: 23.976,
  subTrackObj: null, subWindows: [], subAbort: null, ccOpen: false, vidCtxOpen: false,
  subSizeRem: Math.max(1.75, Math.min(6, Number(localStorage.getItem('tdd_sub_size_rem')) || 2.75)),
  subLine: Math.max(12, Math.min(94, localStorage.getItem('tdd_sub_line') !== null ? Number(localStorage.getItem('tdd_sub_line')) : 88)),
  subColor: localStorage.getItem('tdd_sub_color') || '#ffffff',
  subBg: localStorage.getItem('tdd_sub_bg') || 'rgba(0,0,0,.78)',
  localSubBlobUrl: null, minimized: false, el: null,
};
document.documentElement.style.setProperty('--cue-size', player.subSizeRem + 'rem');
document.documentElement.style.setProperty('--cue-color', player.subColor);
document.documentElement.style.setProperty('--cue-bg', player.subBg);

const fmtBytes = (b) => {
  b = Number(b || 0);
  if (b >= 1024**3) return (b / 1024**3).toFixed(2) + ' GB';
  if (b >= 1024**2) return (b / 1024**2).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
  return b + ' B';
};
const fmtTime = (sec) => {
  if (!isFinite(sec) || sec < 0) return '0:00';
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? (h + ':' + String(m).padStart(2,'0') + ':' + String(s).padStart(2,'0')) : (m + ':' + String(s).padStart(2,'0'));
};
const fmtDate = (ms) => ms ? new Date(ms).toLocaleString(LOCALE, { dateStyle:'short', timeStyle:'short' }) : '—';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const encPath = (p) => String(p).split('/').map(encodeURIComponent).join('/');
const parentPath = (p) => {
  if (!p || p === '/' || p.startsWith('/_')) return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
};

/** O servidor recusou a sessão do painel (401): fica um aviso fixo a explicar, em vez de toasts de erro. */
let _sessaoTerminou = false;
function sessaoTerminou() {
  if (_sessaoTerminou) return;
  _sessaoTerminou = true;
  mostrarAvisoServidor('🔒', tx('A sessão deste painel terminou'), tx('O Teldra foi aberto de novo e esta janela ficou com a sessão antiga. Feche-a e abra o painel pelo ícone do Teldra na bandeja (ou pelo atalho Iniciar-Teldra).'));
}
function toast(msg, ms = 3400) {
  if (_sessaoTerminou) return;
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- Avisos de tarefas em curso ----------
// Um pedido demorado (montar um disco num PC carregado pode levar mais de 1 min) fica no ecrã com
// «Aguarde…» até acabar; só então aparece o aviso normal com o resultado (ou o erro). Nunca desaparece
// sozinho ao fim de segundos, para não parecer que não funcionou.
const tarefasUi = new Map();
let tarefasSeq = 0;
function desenharTarefas() {
  const el = document.getElementById('toastTarefas');
  if (!el) return;
  const linhas = [...tarefasUi.values()];
  el.innerHTML = linhas.map(t => `<div class="tarefa-linha"><span class="tarefa-roda" aria-hidden="true"></span><span>${esc(t.msg)}</span> <b>${txH('Aguarde…')}</b></div>`).join('');
  el.classList.toggle('show', linhas.length > 0);
}
/**
 * Pergunta ao servidor de tempos a tempos. A volta seguinte só começa quando a anterior acaba: com setInterval, um
 * servidor ocupado (ex. a ler o Google Drive depois do login) deixava várias perguntas a meio e cada uma mostrava a
 * sua caixa «ligado com sucesso». Quem espera uma resposta dentro da volta vê em v.vivo se entretanto foi parada.
 */
function repetirAte(volta, ms) {
  const v = { vivo: true, relogio: 0, parar() { v.vivo = false; clearTimeout(v.relogio); } };
  const correr = async () => {
    try { await volta(v); } catch {}
    if (v.vivo) v.relogio = setTimeout(correr, ms);
  };
  v.relogio = setTimeout(correr, ms);
  return v;
}
/** Mostra uma tarefa em curso. Devolve { texto(nova), fim() }; fim() pode ser chamado várias vezes. */
function avisoEspera(msg, chave) {
  const id = ++tarefasSeq;
  const t = { msg: String(msg), chave: chave || '' };
  tarefasUi.set(id, t);
  desenharTarefas();
  return {
    texto(m) { if (tarefasUi.has(id)) { t.msg = String(m); desenharTarefas(); } },
    fim() { if (tarefasUi.delete(id)) desenharTarefas(); },
  };
}
/** Corre fn() com o aviso «msg Aguarde…» visível até acabar (com êxito ou erro).
 *  Com chave: um segundo clique na mesma tarefa, enquanto ela corre, não a repete e espera pela primeira. */
const tarefasPorChave = new Map();
function emCurso(msg, fn, chave) {
  if (chave && tarefasPorChave.has(chave)) return tarefasPorChave.get(chave);
  const a = avisoEspera(msg, chave);
  const pr = (async () => { try { return await fn(a); } finally { a.fim(); if (chave) tarefasPorChave.delete(chave); } })();
  if (chave) tarefasPorChave.set(chave, pr);
  return pr;
}

function rotaDisco(url, opts) {
  if (!opts || typeof opts.body !== 'string' || String(url).indexOf('/_api/') !== 0 || opts.body.indexOf('/_disco/') < 0) return url;
  let corpo;
  try { corpo = JSON.parse(opts.body); } catch (e) { return url; }
  let alvo = null, misto = false, fora = false;
  function ver(v) {
    if (typeof v !== 'string') return v;
    const dd = discoDoCaminho(v);
    if (dd) { if (alvo !== null && alvo !== dd.id) misto = true; alvo = dd.id; return dd.rel; }
    if (v.charAt(0) === '/') fora = true;
    return v;
  }
  Object.keys(corpo || {}).forEach(function (k) {
    const v = corpo[k];
    corpo[k] = Array.isArray(v) ? v.map(ver) : ver(v);
  });
  if (alvo === null) return url;
  if (misto || fora) throw new Error(tx('Não dá para mover ou copiar entre discos Telegram diferentes. Descarrega e volta a carregar no outro disco.'));
  opts.body = JSON.stringify(corpo);
  return prefixoDisco(alvo) + url;
}
/** Pedidos do painel a decorrer (as miniaturas esperam por eles; ver 14-miniaturas.js). */
const apiPendentes = new Map();
let apiSeq = 0;
async function api(url, opts = {}) {
  url = rotaDisco(url, opts);
  const fundo = /\/_api\/(transferencias|status|transmitir\/aparelhos|transmitir\/firewall|transmitir\/estado)\b/.test(url);
  const id = ++apiSeq;
  if (!fundo) apiPendentes.set(id, Date.now());
  let r, txt;
  try {
    r = await fetch(url, opts);
    txt = await r.text();
  } finally { apiPendentes.delete(id); }
  let data = null;
  try { data = JSON.parse(txt); } catch { data = { error: txt }; }
  if (r.status === 401) sessaoTerminou();
  if (!r.ok) {
    const err = new Error(data?.error || ('HTTP ' + r.status));
    err.data = data;
    throw err;
  }
  return data;
}

function fileEmoji(cat) {
  return ({ dir:'📁', video:'🎬', image:'🖼️', audio:'🎵', doc:'📄', other:'📦' })[cat] || '📦';
}

