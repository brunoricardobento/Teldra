// ==================== VÍDEO MINIMIZADO: JANELA DO SISTEMA (PICTURE-IN-PICTURE) ====================
// 🗕 Minimizar um vídeo (Bruno, 22/12): vai para uma janela do sistema, que se mexe à vontade e fica por cima dos
// outros programas. Por ordem: janela com os comandos e as legendas do Teldra (Document Picture-in-Picture, Edge e
// Chrome), o PiP simples do sistema (sem legendas) e, sem nenhum dos dois, o canto do painel.
// O <video> muda de documento sem parar; os botões têm os comandos ligados daqui, porque a janela nova não tem o código.
var pipSis = null; // { w, raiz, timer }

/** Elementos do palco do vídeo: no painel ou, minimizado, na janela do sistema. */
function elLeitor(id) { return document.getElementById(id) || (pipSis && pipSis.w.document.getElementById(id)) || null; }

function minimizarLeitor() {
  if (player.kind === 'video' && !transmitirAtivo()) return minimizarVideo();
  minimizeMediaModal();
}
async function minimizarVideo() {
  if (pipSis || player.minimized) return;
  const el = player.el;
  if (await abrirPipSistema()) return;
  if (player.el !== el || player.kind !== 'video' || player.minimized) return;
  try { await el.requestPictureInPicture(); } catch { if (player.el === el && player.kind === 'video' && !player.minimized) encolherVideoCanto(); }
}

const CSS_PIP = `html,body{margin:0;height:100%;background:#000;overflow:hidden}
.player-stage{position:fixed!important;inset:0;width:100%!important;height:100%!important;max-height:none!important;border-radius:0!important;margin:0!important}
.player-stage>:not(video){display:none!important}
.player-stage video{width:100%!important;height:100%!important;max-height:none!important;object-fit:contain}
video::cue{font-size:calc(var(--pip-cue,1)*4.6vw)!important}
.pip-ctl{position:fixed;inset:0;opacity:0;transition:opacity .15s;background:linear-gradient(rgba(0,0,0,.5),transparent 35%,transparent 80%,rgba(0,0,0,.6));font-family:system-ui,sans-serif;color:#fff}
.pip-ctl.on{opacity:1}
.pip-cima,.pip-baixo{position:absolute;left:8px;right:8px;display:flex;align-items:center;gap:6px}
.pip-cima{top:8px;justify-content:space-between}
.pip-baixo{bottom:4px}
.pip-meio{position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);display:flex;justify-content:center;gap:12px}
.pip-ctl button{border:none;border-radius:50%;width:34px;height:34px;background:rgba(15,23,42,.75);color:#fff;font-size:15px;cursor:pointer;display:grid;place-items:center;padding:0}
.pip-ctl button:hover{background:rgba(37,99,235,.9)}
.pip-ctl input{flex:1;min-width:0;accent-color:#3b9eff}
.pip-ctl span{font-size:12px}`;

/** Devolve false se este navegador não tiver a janela (ou a recusar). */
async function abrirPipSistema() {
  const api = window.documentPictureInPicture;
  const el = player.el;
  if (!api || !el) return false;
  const prop = el.videoWidth && el.videoHeight ? el.videoHeight / el.videoWidth : 9 / 16;
  let w;
  try { w = await api.requestWindow({ width: 480, height: Math.max(200, Math.min(640, Math.round(480 * prop))) }); } catch { return false; }
  const st = document.getElementById('videoStage');
  // Fechou-se o leitor enquanto a janela abria
  if (!st || player.el !== el || player.kind !== 'video' || player.minimized) { w.close(); return true; }
  const d = w.document;
  d.title = document.getElementById('pvTitle').textContent;
  d.documentElement.style.cssText = document.documentElement.style.cssText; // cor e fundo das legendas
  d.documentElement.style.setProperty('--pip-cue', String((player.subSizeRem || 2.75) / 2.75));
  for (const s of document.querySelectorAll('style')) d.head.appendChild(d.importNode(s, true));
  const css = d.createElement('style'); css.textContent = CSS_PIP; d.head.appendChild(css);
  minimizeMediaModal(); // sai do ecrã inteiro, fecha menus e tira o leitor da frente
  document.getElementById('videoMiniDock').classList.remove('show');
  document.getElementById('miniPlayer').classList.remove('show');
  document.getElementById('content').classList.remove('has-mini');
  pipSis = { w, raiz: null, timer: 0 };
  d.body.appendChild(st);
  desenharComandosPip(d);
  // Fechar a janela no ✕ dela (ou «voltar ao separador»): o vídeo volta ao leitor do painel
  w.addEventListener('pagehide', () => { if (pipSis && pipSis.w === w) { recolherPipSistema(); restoreMediaModal(); } });
  w.addEventListener('keydown', teclaPip);
  return true;
}

function desenharComandosPip(d) {
  const c = d.createElement('div');
  c.className = 'pip-ctl';
  const bt = (cls, simbolo, titulo) => `<button class="${cls}" title="${titulo}">${simbolo}</button>`;
  const lista = player.playlist.length > 1;
  c.innerHTML = `<div class="pip-cima">${bt('pip-abrir', '⤢', txH('Abrir leitor'))}${bt('pip-fechar', '✕', txH('Fechar leitor'))}</div>
    <div class="pip-meio">${lista ? bt('pip-ant', '⏮', txH('Anterior')) : ''}${bt('pip-pp', '⏸', txH('Reproduzir/Pausa'))}${lista ? bt('pip-seg', '⏭', txH('Seguinte')) : ''}${bt('pip-mudo', '🔊', txH('Silenciar (M)'))}</div>
    <div class="pip-baixo"><span class="pip-cur">0:00</span><input class="pip-seek" type="range" min="0" max="1000" value="0"><span class="pip-dur">0:00</span></div>`;
  const acoes = {
    'pip-abrir': restoreMediaModal, 'pip-fechar': () => stopPlayer(), 'pip-pp': playerTogglePlay, 'pip-mudo': playerToggleMute,
    'pip-ant': () => playerPrev(), 'pip-seg': () => playerNext(),
  };
  for (const [cls, fn] of Object.entries(acoes)) {
    const b = c.querySelector('.' + cls);
    if (b) b.addEventListener('click', (e) => { e.stopPropagation(); fn(); mostrarComandosPip(); });
  }
  const barra = c.querySelector('.pip-seek');
  barra.addEventListener('input', () => { playerSeekInput(barra.value); mostrarComandosPip(); });
  c.addEventListener('mousemove', mostrarComandosPip);
  c.addEventListener('dblclick', (e) => { if (!e.target.closest('button,input')) restoreMediaModal(); });
  d.body.appendChild(c);
  pipSis.raiz = c;
  atualizarPipSistema();
  mostrarComandosPip();
}
function mostrarComandosPip() {
  if (!pipSis || !pipSis.raiz) return;
  const p = pipSis;
  p.raiz.classList.add('on');
  clearTimeout(p.timer);
  p.timer = setTimeout(() => p.raiz.classList.remove('on'), 3000);
}
/** Tempo, barra e botões da janela, a cada mudança do vídeo (bindMediaEvents). */
function atualizarPipSistema() {
  if (!pipSis || !pipSis.raiz || !player.el) return;
  const q = (s) => pipSis.raiz.querySelector(s);
  const cur = videoCompatTempo(player.el), dur = videoCompatDuracao(player.el);
  q('.pip-cur').textContent = fmtTime(cur);
  q('.pip-dur').textContent = fmtTime(dur);
  if (pipSis.w.document.activeElement !== q('.pip-seek') || !q('.pip-seek').matches(':active')) q('.pip-seek').value = dur > 0 ? Math.round((cur / dur) * 1000) : 0;
  q('.pip-pp').textContent = player.el.paused ? '▶' : '⏸';
  q('.pip-mudo').textContent = player.el.muted || player.el.volume === 0 ? '🔇' : '🔊';
}
function teclaPip(e) {
  const k = e.key.toLowerCase();
  const fn = e.code === 'Space' ? playerTogglePlay
    : { arrowleft: () => playerSkip(-5), arrowright: () => playerSkip(5), arrowup: () => playerStepVol(0.05), arrowdown: () => playerStepVol(-0.05), m: playerToggleMute, n: () => playerNext(), p: () => playerPrev() }[k];
  if (!fn || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  fn();
  mostrarComandosPip();
}
/** Traz o vídeo de volta para o painel (escondido no canto) e fecha a janela. Quem chama decide o que mostrar. */
function recolherPipSistema() {
  const p = pipSis;
  if (!p) return;
  const st = p.w.document.getElementById('videoStage');
  pipSis = null;
  clearTimeout(p.timer);
  const dock = document.getElementById('videoMiniDock');
  if (st) { dock.innerHTML = ''; dock.appendChild(st); }
  try { p.w.close(); } catch {}
}
