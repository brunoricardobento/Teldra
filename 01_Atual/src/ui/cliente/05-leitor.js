// ==================== PLAYER COMPLETO + MINI-PLAYER + LEGENDAS ====================
async function openItem(idx) {
  const it = state.items[idx];
  if (!it) return;
  if (it.type === 'dir') return go(it.vpath || it.path);
  if (videoSoNoSistema(it)) return abrirNoSistema(it.path, { media: true }); // o painel não lê (ex.: .rmvb): VLC
  const acao = acaoAbrirPredefinida(it);
  if (acao === 'sistema') return abrirNoSistema(it.path, { media: it.category === 'audio' || it.category === 'video' });
  if (acao === 'browser') return openInBrowser(idx);
  openInternalWindow(idx);
}

/** Vídeos que nenhum navegador lê (RealMedia): são vídeo na lista, mas abrem sempre no VLC / programa do sistema. */
function videoSoNoSistema(it) { return !!it && it.type === 'file' && /\.(rmvb|rm)$/i.test(it.name || it.path || ''); }

/** A lista do leitor: a da pasta à vista, ou a que vinha de trás, mas só se tiver o ficheiro pedido.
 *  Com o painel noutra pasta, o ⤢ da barra da TV abria o primeiro filme dessa pasta em vez do que estava a dar. */
function listaDoLeitor(item, daPasta, anterior) {
  const tem = (l) => Array.isArray(l) && l.some(x => x.path === item.path);
  return tem(daPasta) ? daPasta : (tem(anterior) ? anterior : [item]);
}

async function startMediaPlayer(item, opcoes) {
  if (videoSoNoSistema(item)) return abrirNoSistema(item.path, { media: true });
  // Durante uma transmissão, abrir um vídeo ou uma música manda-o para a TV (como no YouTube/Spotify).
  // Para ver no PC ao mesmo tempo: «Reproduzir neste PC» no clique direito (opcoes.local). Decisão do Bruno, 11/12.
  if (!(opcoes && opcoes.local) && typeof transmitirAdotarParaAbrir === 'function') await transmitirAdotarParaAbrir(item);
  // Leitor de música minimizado: outra música do painel toca nele e fica minimizado (pedido do Bruno, 06/12)
  if (item.category === 'audio' && player.kind === 'audio' && player.minimized) {
    player.playlist = listaDoLeitor(item, state.items.filter(x => x.type === 'file' && x.category === 'audio'));
    player.index = player.playlist.findIndex(x => x.path === item.path);
    updateRepeatShuffleBtns();
    return loadCurrentMedia();
  }
  recolherPipSistema();
  const dock = document.getElementById('videoMiniDock');
  if (dock && dock.firstChild) {
    const oldV = dock.querySelector('video');
    if (oldV) { oldV.pause(); oldV.removeAttribute('src'); oldV.load?.(); }
    clearVideoTracks();
    dock.classList.remove('show', 'canto', 'ctl');
    dock.innerHTML = '';
  }
  const kind = item.category;
  const list = state.items.filter(x => x.type === 'file' && x.category === kind && !videoSoNoSistema(x)); // a lista do leitor salta os .rmvb
  player.kind = kind;
  player.playlist = listaDoLeitor(item, list, opcoes && opcoes.fila);
  player.index = player.playlist.findIndex(x => x.path === item.path);
  player.minimized = false;
  player.ccOpen = false;
  player.vidCtxOpen = false;
  player.activeSubPath = '';
  const bg = document.getElementById('bgAudio');
  if (kind === 'video') bg.pause();
  document.getElementById('miniPlayer').classList.remove('show');
  document.getElementById('content').classList.remove('has-mini');
  renderPlayerModal();
  await loadCurrentMedia();
}

function renderPlayerModal() {
  const it = player.playlist[player.index];
  if (!it) return;
  const url = encPath(it.path);
  document.getElementById('pvTitle').textContent = it.name + ' (' + (player.index + 1) + '/' + player.playlist.length + ')';
  document.getElementById('pvMinBtn').style.display = '';
  document.getElementById('pvMaxBtn').style.display = player.kind === 'audio' ? '' : 'none';
  document.getElementById('pvSistema').style.display = '';
  // O Cast do vídeo e da música está nos controlos (ícone): o «Transmitir» do cabeçalho fica só nas fotos
  document.getElementById('pvCast').style.display = 'none';
  const dl = document.getElementById('pvDownload');
  dl.href = url + '?download=1'; dl.setAttribute('download', it.name);

  const sizePresets = [[2,tx('Pequeno')],[2.75,tx('Médio')],[3.5,tx('Grande')],[4.5,'Extra']];
  const ccPopHtml = player.kind === 'video'
    ? `<div class="cc-pop" id="ccPopover" onclick="event.stopPropagation()" ondblclick="event.stopPropagation()" oncontextmenu="event.stopPropagation()"><div class="cc-row"><span class="cc-lbl">${txH('Legenda:')}</span><select class="vid-ov-sel" id="subSelect" style="flex:1;max-width:none" onchange="rememberSubChoice(this.value);selectSubtitle(this.value)"><option value="">${txH('Desligadas')}</option></select><button class="vid-ov-btn" onclick="document.getElementById('localSubPick').click()" title="${txH('Carregar ficheiro de legendas do PC')}">📂 PC</button><input id="localSubPick" type="file" accept=".srt,.vtt,.ass,.ssa,.sub,.sbv" hidden onchange="loadLocalSubtitle(this.files[0])"></div><div class="cc-row"><span class="cc-lbl">${txH('Tamanho:')}</span>${sizePresets.map(([rem, nm]) => '<button class="vid-ov-btn ' + (Math.abs(player.subSizeRem - rem) < 0.05 ? 'on' : '') + '" data-ss="' + rem + '" onclick="setSubSizePreset(' + rem + ')">' + nm + '</button>').join('')}</div><div class="cc-row"><span class="cc-lbl"></span><button class="vid-ov-btn" onclick="stepSubSize(-0.25)" title="${txH('Diminuir')}">A-</button><span class="cc-val" id="subSizeLbl">${player.subSizeRem}rem</span><button class="vid-ov-btn" onclick="stepSubSize(0.25)" title="${txH('Aumentar')}">A+</button></div><div class="cc-row"><span class="cc-lbl">${txH('Posição:')}</span><button class="vid-ov-btn" onclick="stepSubLine(-5)" title="${txH('Subir legenda')}">↑</button><input class="cc-num" id="subLineInp" type="number" min="12" max="94" step="1" value="${player.subLine}" title="${txH('Altura da legenda em % a partir do topo (12 a 94)')}" onchange="setSubLine(this.value)" onkeydown="event.stopPropagation();if(event.key==='Enter')this.blur()"><span class="cc-unit">%</span><button class="vid-ov-btn" onclick="stepSubLine(5)" title="${txH('Descer legenda')}">↓</button><span class="cc-hint">12 = topo, 94 = fundo</span></div><div class="cc-row"><span class="cc-lbl">${txH('Atraso:')}</span><button class="vid-ov-btn" onclick="shiftSubOffset(-0.5)" title="${txH('Legenda mais cedo')}">-0.5s</button><input class="cc-num" id="subOffInp" type="number" step="0.1" value="${player.subOffset.toFixed(1)}" title="Atraso da legenda em segundos (negativo = mais cedo)" onchange="setSubOffset(this.value)" onkeydown="event.stopPropagation();if(event.key==='Enter')this.blur()"><span class="cc-unit">s</span><button class="vid-ov-btn" onclick="shiftSubOffset(0.5)" title="${txH('Legenda mais tarde')}">+0.5s</button><button class="vid-ov-btn" onclick="resetSubOffset()" title="${txH('Repor atraso a 0.0s')}">↺</button></div><div class="cc-row"><span class="cc-lbl">${txH('Cor:')}</span>${[['#ffffff',tx('Branco')],['#facc15',tx('Amarelo')],['#38bdf8',tx('Ciano')],['#4ade80',tx('Verde')]].map(([c,t]) => `<button class="cc-sw ${(player.subColor === c ? 'active' : '')}" data-sc="${c}" style="background:${c}" title="${txH('Cor: {}', t)}" onclick="setSubColor('${c}')"></button>`).join('')}</div><div class="cc-row"><span class="cc-lbl">${txH('Fundo:')}</span>${[['rgba(0,0,0,.78)',tx('Escuro'),'rgba(0,0,0,.85)','E'],['#000000',tx('Preto'),'#000','P'],['rgba(0,0,0,.4)',tx('Suave'),'rgba(15,23,42,.55)','S'],['transparent',tx('Sem fundo'),'repeating-linear-gradient(45deg,#334155,#334155 4px,#1e293b 4px,#1e293b 8px)','∅']].map(([bg,t,vis,ch]) => `<button class="cc-sw ${(player.subBg === bg ? 'active' : '')}" data-sb="${bg}" style="background:${vis};color:#fff" title="${txH('Fundo: {}', t)}" onclick="setSubBg('${bg}')">${ch}</button>`).join('')}</div><div class="cc-row cc-foot"><span class="cc-hint">${txH('As escolhas ficam guardadas para a próxima vez.')}</span><button class="vid-ov-btn" onclick="resetSubPrefs()" title="${txH('Repor tamanho, posição, atraso, cor e fundo')}">${txH('Repor tudo')}</button></div></div>`
    : '';

  const stageHtml = player.kind === 'video'
    ? `<div class="player-stage show-ov" id="videoStage" onmousemove="pingVideoOverlay()" onpointermove="pingVideoOverlay()" oncontextmenu="openVideoCtx(event)"><video id="vidEl" playsinline crossorigin="anonymous" controlsList="nodownload"></video><div class="vid-hit" onclick="onVideoClick()" ondblclick="onVideoDblClick()" oncontextmenu="openVideoCtx(event)"></div><button class="vid-win-pp" id="winPlayBtn" onclick="event.stopPropagation();playerTogglePlay()" onmousemove="pingVideoOverlay()" title="${txH('Play/Pause (Espaço)')}">▶</button><div class="vid-ov-hud" id="vidHud"></div>${ccPopHtml}<div class="vid-ctx" id="vidCtxMenu" onclick="event.stopPropagation()" ondblclick="event.stopPropagation()" oncontextmenu="event.preventDefault();event.stopPropagation()"></div><div class="vid-overlay" onclick="event.stopPropagation()" ondblclick="event.stopPropagation()" onmousemove="pingVideoOverlay()"><div class="p-seek"><span id="ovCur">0:00</span><input type="range" id="ovSeek" min="0" max="1000" value="0" oninput="playerSeekInput(this.value)"><span id="ovDur">0:00</span></div><div class="vid-ov-row"><div class="p-btns"><button class="vid-ov-btn" onpointerdown="segurarSalto(event,-1)" onclick="playerPrev()" title="${txH('Anterior (P) · premido: recuar')}">${txH('⏮ Anterior')}</button><button class="vid-ov-btn" id="ovPlayBtn" onclick="playerTogglePlay()" title="${txH('Play/Pause (Espaço)')}">▶ Play</button><button class="vid-ov-btn stop-red stop-tv" onclick="playerStopVideo()" title="${txH('Parar a transmissão')}">⏹ Stop</button><button class="vid-ov-btn" onpointerdown="segurarSalto(event,1)" onclick="playerNext()" title="${txH('Seguinte (N) · premido: avançar')}">${txH('Seguinte ⏭')}</button></div><div class="p-btns"><button class="vid-ov-btn" id="ovMuteBtn" onclick="playerToggleMute()" title="${txH('Silenciar (M)')}">🔊</button><input type="range" id="ovVol" min="0" max="1" step="0.05" value="1" style="width:76px;accent-color:var(--accent)" oninput="playerSetVol(this.value)"><select class="vid-ov-sel" id="ovSpeed" onchange="playerSetSpeed(this.value)" title="${txH('Velocidade')}"><option value="0.75">0.75x</option><option value="1" selected>1x</option><option value="1.25">1.25x</option><option value="1.5">1.5x</option><option value="2">2x</option></select><button class="vid-ov-btn" id="btnCcOvToggle" onclick="toggleCcMenu(event)" title="${txH('Legendas (CC)')}">💬 CC</button><button class="vid-ov-btn" onclick="playerPiP()" title="${txH('Picture-in-Picture (liberta o painel)')}">⧉ PiP</button><button class="vid-ov-btn cast-ico-btn" data-cast-btn onclick="abrirTransmitir(event)" title="${txH('Transmitir para a TV (Chromecast ou DLNA)')}">${ICONE_CAST}</button><button class="vid-ov-btn" onclick="playerFullscreen()" title="${txH('Ecrã inteiro (F / duplo clique)')}">⛶</button></div></div></div></div>`
    : `<div class="player-stage"><div class="audio-art"><div class="audio-cover" id="audCover"><div class="audio-disc">🎵</div></div><div style="font-size:17px;font-weight:600" id="audName" translate="no">${esc(it.name)}</div><div class="aud-artist" id="audArtist" translate="no"></div><div style="font-size:12px;color:var(--muted)" id="audMeta">${txH('{} · Faixa {} de {}', fmtBytes(it.size), (player.index + 1), player.playlist.length)}</div></div></div>`;

  const controlsHtml = `<div class="p-controls"><div class="p-seek"><span id="pCur">0:00</span><input type="range" id="pSeek" min="0" max="1000" value="0" oninput="playerSeekInput(this.value)"><span id="pDur">0:00</span></div><div class="p-row"><div class="p-btns"><button class="p-btn" onpointerdown="segurarSalto(event,-1)" onclick="playerPrev()" title="${txH('Anterior (P) · premido: recuar')}">${txH('⏮ Anterior')}</button><button class="p-btn play" id="pPlayBtn" onclick="playerTogglePlay()" title="${txH('Play/Pause (Espaço)')}">▶ Play</button><button class="p-btn stop-red stop-tv" onclick="playerStopVideo()" title="${txH('Parar a transmissão')}">⏹ Stop</button><button class="p-btn" onpointerdown="segurarSalto(event,1)" onclick="playerNext()" title="${txH('Seguinte (N) · premido: avançar')}">${txH('Seguinte ⏭')}</button><button class="p-btn ${(player.repeat !== 'off' ? 'on' : '')}" id="pRepeatBtn" onclick="playerCycleRepeat()" title="${txH('Repetir')}"></button><button class="p-btn ${(player.shuffle ? 'on' : '')}" id="pShuffleBtn" onclick="playerToggleShuffle()" title="${txH('Aleatório')}">🔀</button></div><div class="p-btns"><button class="p-btn" id="pMuteBtn" onclick="playerToggleMute()" title="${txH('Silenciar (M)')}">🔊</button><input type="range" id="pVol" min="0" max="1" step="0.05" value="1" style="width:76px;accent-color:var(--accent)" oninput="playerSetVol(this.value)"><select class="sel" id="pSpeed" onchange="playerSetSpeed(this.value)"><option value="0.75">0.75x</option><option value="1" selected>1x</option><option value="1.25">1.25x</option><option value="1.5">1.5x</option><option value="2">2x</option></select>${(player.playlist.length > 1 ? '<button class="p-btn" onclick="togglePlaylist()">' + tx('📃 Lista ({})', player.playlist.length) + '</button>' : '')}${(player.kind === 'video' ? `<button class="p-btn" id="btnCcToggle" onclick="toggleCcMenu(event)" title="${txH('Legendas (CC)')}">💬 CC</button>` : '')}${(player.kind === 'video' ? `<button class="p-btn" onclick="playerPiP()" title="${txH('Picture-in-Picture (liberta o painel)')}">⧉ PiP</button>` : '')}<button class="p-btn cast-ico-btn" data-cast-btn onclick="abrirTransmitir(event)" title="${txH('Transmitir para a TV (Chromecast ou DLNA)')}">${ICONE_CAST}</button>${(player.kind === 'video' ? `<button class="p-btn" onclick="playerFullscreen()" title="${txH('Ecrã inteiro (F)')}">⛶</button>` : '')}</div></div></div>`;

  const plHtml = '<div class="playlist-box" id="plBox">'
    + player.playlist.map((x, i) => '<div class="pl-item ' + (i === player.index ? 'now' : '') + '" onclick="playerJump(' + i + ')"><span translate="no">' + (i + 1) + '. ' + esc(x.name) + '</span><span style="color:var(--muted)">' + fmtBytes(x.size) + '</span></div>').join('')
    + '</div>';

  document.getElementById('pvBody').innerHTML = stageHtml + controlsHtml + plHtml;
  player.ccOpen = false;
  player.vidCtxOpen = false;
  for (const sid of ['pSpeed', 'ovSpeed']) { const sx = document.getElementById(sid); if (sx) sx.value = String(player.speed || 1); }
  if (player.kind === 'video') pingVideoOverlay();
  document.getElementById('previewModal').classList.add('show');
  document.getElementById('previewModal').classList.toggle('a-transmitir', transmitirAtivo());
  updateRepeatShuffleBtns();
  if (player.kind === 'audio') pintarCapaAudio(it, player.audInfoPath === it.path ? player.audInfo : null);
  if (typeof transmitirAtivo === 'function' && transmitirAtivo()) desenharCapaTransmitir();
}

// ---- Capa e etiquetas da música (servidor: /_api/audio-info e /_api/audio-capa) ----
async function carregarCapaAudio(it) {
  if (player.audInfoPath !== it.path) { player.audInfo = null; player.audInfoPath = it.path; }
  pintarCapaAudio(it, player.audInfo);
  let info = null;
  try { info = await api('/_api/audio-info?path=' + encodeURIComponent(it.path)); } catch {}
  if (player.kind !== 'audio' || player.playlist[player.index] !== it) return;
  player.audInfo = info; player.audInfoPath = it.path;
  pintarCapaAudio(it, info);
}
function urlCapaAudio(it, info) {
  if (!info) return '';
  if (info.capa === 'embutida') return '/_api/audio-capa?path=' + encodeURIComponent(it.path) + '&v=' + (it.size || 0) + '-' + (it.mtime || '');
  if (info.capa === 'pasta' && info.capaNome) return encPath(it.path.replace(/\/[^/]*$/, '') + '/' + info.capaNome);
  return '';
}
function htmlCapaAudio(url) {
  // Sem capa (ou se a imagem falhar): o disco genérico
  return url ? `<img src="${esc(url)}" alt="${txH('Capa do álbum')}" onerror="this.outerHTML='<div class=&quot;audio-disc&quot;>🎵</div>'">` : '<div class="audio-disc">🎵</div>';
}
function pintarCapaAudio(it, info) {
  const url = urlCapaAudio(it, info);
  const titulo = (info && info.titulo) || it.name;
  const sub = info ? [info.artista, info.album].filter(Boolean).join(' — ') : '';
  const cap = document.getElementById('audCover');
  if (cap && cap.dataset.url !== url) { cap.dataset.url = url; cap.innerHTML = htmlCapaAudio(url); }
  const nome = document.getElementById('audName'); if (nome) nome.textContent = titulo;
  const art = document.getElementById('audArtist'); if (art) art.textContent = sub;
  const mc = document.getElementById('mpCover');
  if (mc) { mc.style.display = ''; if (mc.dataset.url !== url) { mc.dataset.url = url; mc.innerHTML = htmlCapaAudio(url); } }
  const mt = document.getElementById('mpTitle');
  if (mt) { mt.textContent = titulo + (info && info.artista ? ' — ' + info.artista : ''); mt.title = [titulo, sub].filter(Boolean).join('\n'); }
  try {
    if ('mediaSession' in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: titulo, artist: (info && info.artista) || '', album: (info && info.album) || '', artwork: url ? [{ src: new URL(url, location.href).href }] : [] });
    }
  } catch {}
}

async function loadCurrentMedia() {
  const it = player.playlist[player.index];
  if (!it) return;
  const url = encPath(it.path);
  const el = player.kind === 'video' ? elLeitor('vidEl') : document.getElementById('bgAudio');
  player.el = el;
  if (document.getElementById('pvTitle')) document.getElementById('pvTitle').textContent = it.name + ' (' + (player.index + 1) + '/' + player.playlist.length + ')';
  if (document.getElementById('audName')) document.getElementById('audName').textContent = it.name;
  if (document.getElementById('audMeta')) document.getElementById('audMeta').textContent = tx('{} · Faixa {} de {}', fmtBytes(it.size), (player.index + 1), player.playlist.length);
  if (document.getElementById('mpTitle')) document.getElementById('mpTitle').textContent = (player.kind === 'video' ? '🎬 ' : '🎵 ') + it.name;
  const dl = document.getElementById('pvDownload');
  if (dl) { dl.href = url + '?download=1'; dl.setAttribute('download', it.name); }
  document.querySelectorAll('#plBox .pl-item').forEach((row, i) => row.classList.toggle('now', i === player.index));

  // A transmitir para a TV: o item novo vai para a TV e o PC não toca (17-transmitir.js)
  if (typeof transmitirAtivo === 'function' && transmitirAtivo()) {
    if (player.kind === 'audio') carregarCapaAudio(it);
    else { const mc = document.getElementById('mpCover'); if (mc) mc.style.display = 'none'; }
    return transmitirItemAtual(it);
  }
  player.compat = null;
  if (player.kind === 'video') soltarFalas(); // as do vídeo anterior
  if (el.src !== location.origin + url) el.src = url;
  el.playbackRate = player.speed;
  bindMediaEvents(el);
  el.play().catch(() => {});
  if (player.kind === 'audio') carregarCapaAudio(it);
  else { const mc = document.getElementById('mpCover'); if (mc) mc.style.display = 'none'; }
  if (player.kind === 'video') videoCompatMedir(el, it); // direto: vê se a imagem acompanha o som
  if (player.kind === 'video') videoCompatIniciar(it, el);
  if (player.kind === 'video') await discoverSubtitles(it.path);
}

function bindMediaEvents(el) {
  if (el._tddBound) return;
  el._tddBound = true;
  const syncUi = () => {
    const cur = el.id === 'vidEl' ? videoCompatTempo(el) : (el.currentTime || 0);
    const dur = el.id === 'vidEl' ? videoCompatDuracao(el) : (el.duration || 0);
    const ratio = dur > 0 ? Math.round((cur / dur) * 1000) : 0;
    const playing = !el.paused && !el.ended;
    const set = (id, v) => { const x = document.getElementById(id); if (x) x.textContent = v; };
    const setVal = (id, v) => { const x = document.getElementById(id); if (x) x.value = v; };
    set('pCur', fmtTime(cur)); set('pDur', fmtTime(dur)); setVal('pSeek', ratio);
    set('ovCur', fmtTime(cur)); set('ovDur', fmtTime(dur)); setVal('ovSeek', ratio);
    set('mpCur', fmtTime(cur)); set('mpDur', fmtTime(dur)); setVal('mpSeek', ratio);
    set('pPlayBtn', playing ? '⏸ Pause' : '▶ Play');
    set('ovPlayBtn', playing ? '⏸ Pause' : '▶ Play');
    set('winPlayBtn', playing ? '⏸' : '▶');
    set('mpPlayBtn', playing ? '⏸' : '▶');
    const muteIco = el.muted || el.volume === 0 ? '🔇' : '🔊';
    set('pMuteBtn', muteIco);
    set('ovMuteBtn', muteIco);
    setVal('pVol', el.muted ? 0 : el.volume);
    setVal('ovVol', el.muted ? 0 : el.volume);
    if (el.tagName === 'VIDEO') atualizarPipSistema();
  };
  ['timeupdate','loadedmetadata','play','pause','volumechange'].forEach(ev => el.addEventListener(ev, syncUi));
  el.addEventListener('play', atualizarCantoPP); el.addEventListener('pause', atualizarCantoPP);
  if (el.tagName === 'VIDEO') {
    el.addEventListener('enterpictureinpicture', () => {
      if (player.kind !== 'video') return;
      if (player.pipDoCanto) return; // veio do canto: o canto fica onde está e volta a mostrar-se no fim
      player.minimized = true;
      if (player.ccOpen) toggleCcMenu(null, false);
      closeVideoCtx();
      document.getElementById('previewModal').classList.remove('show');
      const st = elLeitor('videoStage');
      const dock = document.getElementById('videoMiniDock');
      if (st && dock) {
        dock.innerHTML = '';
        dock.appendChild(st);
        dock.classList.remove('show');
        dock.classList.add('vid-pip-host');
      }
      document.getElementById('miniPlayer').classList.add('show');
      document.getElementById('content').classList.add('has-mini');
      updateRepeatShuffleBtns();
    });
    el.addEventListener('leavepictureinpicture', () => {
      if (player.pipDoCanto) { player.pipDoCanto = false; return; } // volta ao canto do painel
      if (player.kind === 'video' && player.minimized) restoreMediaModal();
    });
  }
  el.addEventListener('error', () => { videoCompatErro(el); });
  // Logo no início do salto («seeking»): o «seeked» só chega quando a imagem carrega, e as legendas perdiam esse tempo
  for (const ev of ['seeking', 'seeked']) el.addEventListener(ev, () => {
    if (player.activeSubPath && player.activeSubPath.startsWith('embedded:')) acompanharSaltoLegendas();
  });
  el.addEventListener('ended', () => {
    if (player.repeat === 'one') { el.currentTime = 0; el.play().catch(() => {}); }
    else playerNext(true);
  });
}

let _vidClickTimer = null, _ovHideTimer = null, _hudHideTimer = null;
function onPreviewBackdropClick(ev) {
  if (ev.target !== ev.currentTarget) return;
  if (player.kind === 'video' || player.kind === 'audio') {
    if (player.ccOpen) toggleCcMenu(null, false);
    if (player.vidCtxOpen) closeVideoCtx();
    return;
  }
  closePreview();
}
function onVideoClick() {
  if (player.vidCtxOpen) { closeVideoCtx(); return; }
  if (player.ccOpen) { toggleCcMenu(null, false); return; }
  pingVideoOverlay();
  clearTimeout(_vidClickTimer);
  _vidClickTimer = setTimeout(() => { playerTogglePlay(); }, 220);
}
function onVideoDblClick() {
  clearTimeout(_vidClickTimer);
  if (player.ccOpen) toggleCcMenu(null, false);
  closeVideoCtx();
  if (player.minimized) { restoreMediaModal(); return; }
  playerFullscreen();
}
function pingVideoOverlay() {
  const st = elLeitor('videoStage');
  if (!st) return;
  st.classList.add('show-ov');
  clearTimeout(_ovHideTimer);
  if (!player.ccOpen && !player.vidCtxOpen) {
    _ovHideTimer = setTimeout(() => {
      if (!player.ccOpen && !player.vidCtxOpen) st.classList.remove('show-ov');
    }, 5000);
  }
}
function toggleCcMenu(ev, force) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  closeVideoCtx();
  const pop = elLeitor('ccPopover');
  if (!pop) return;
  const next = typeof force === 'boolean' ? force : !player.ccOpen;
  player.ccOpen = next;
  pop.classList.toggle('show', next);
  for (const id of ['btnCcToggle', 'btnCcOvToggle']) {
    const b = document.getElementById(id);
    if (b) b.classList.toggle('on', next);
  }
  pingVideoOverlay();
}
function closeVideoCtx() {
  player.vidCtxOpen = false;
  const m = document.getElementById('vidCtxMenu');
  if (m) m.classList.remove('show');
}
function openVideoCtx(ev) {
  ev.preventDefault();
  ev.stopPropagation();
  if (player.minimized) return;
  if (player.ccOpen) toggleCcMenu(null, false);
  const st = elLeitor('videoStage');
  const m = document.getElementById('vidCtxMenu');
  if (!st || !m) return;
  const tracks = player.audioTracks || [];
  let html = '';
  // Com uma só faixa de som não há nada para escolher (Bruno, 27/12): o menu começa logo nas legendas
  if (tracks.length > 1) {
    html += `<div class="vid-ctx-hd">${txH('🔊 Faixa de Áudio')}</div>`;
    html += `<button class="dd-item" onclick="closeVideoCtx();selectAudioTrack('')"><span>${(player.activeAudio === '' ? '✓' : '&nbsp;')}</span><span>${txH('Original (direto)')}</span></button>`;
    for (const a of tracks) {
      const on = String(player.activeAudio) === String(a.audioIndex);
      html += '<button class="dd-item" onclick="closeVideoCtx();selectAudioTrack(\'' + a.audioIndex + '\')"><span>' + (on ? '✓' : '&nbsp;') + '</span><span>' + (a.default ? '★ ' : '') + esc(a.label) + '</span></button>';
    }
    html += '<div class="ctx-sep"></div>';
  }
  const activeSubLbl = player.activeSubPath
    ? (player.activeSubPath.startsWith('embedded:')
      ? ((player.embeddedSubs || []).find(e => ('embedded:' + e.subIndex) === player.activeSubPath)?.label || tx('Embutida'))
      : player.activeSubPath.split('/').pop())
    : tx('Desligadas');
  html += `<button class="dd-item" onclick="closeVideoCtx();toggleCcMenu(event,true)"><span>💬</span><span><b>${txH('Legendas (CC)')}</b> · ${esc(activeSubLbl)}</span></button>`;
  html += '<div class="ctx-sep"></div>';
  html += `<button class="dd-item" onclick="closeVideoCtx();abrirAtualNoSistema()"><span>↗</span><span>${txH('Abrir no programa do sistema')}</span></button>`;
  m.innerHTML = html;
  m.classList.add('show');
  player.vidCtxOpen = true;
  const rect = st.getBoundingClientRect();
  const mw = m.offsetWidth || 240, mh = m.offsetHeight || 160;
  const left = Math.max(8, Math.min(ev.clientX - rect.left, Math.max(8, rect.width - mw - 8)));
  const top = Math.max(8, Math.min(ev.clientY - rect.top, Math.max(8, rect.height - mh - 8)));
  m.style.left = left + 'px';
  m.style.top = top + 'px';
  pingVideoOverlay();
}
if (!window._tddFsListeners) {
  window._tddFsListeners = true;
  ['mousemove', 'pointermove'].forEach(ev => {
    document.addEventListener(ev, () => {
      const st = elLeitor('videoStage');
      if (!st) return;
      const fs = document.fullscreenElement || document.webkitFullscreenElement;
      if (fs === st) pingVideoOverlay();
    }, { passive: true });
  });
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(ev => {
    document.addEventListener(ev, () => { pingVideoOverlay(); });
  });
}
function showVideoHud(txt) {
  const h = elLeitor('vidHud');
  if (!h) return;
  h.textContent = txt;
  h.classList.add('show');
  clearTimeout(_hudHideTimer);
  _hudHideTimer = setTimeout(() => h.classList.remove('show'), 1100);
}
function playerTogglePlay() { if (transmitirAtivo()) return transmitirTocarPausa(); if (player.el) { if (player.el.paused) { player.el.play().catch(() => {}); showVideoHud('▶ Play'); } else { player.el.pause(); showVideoHud('⏸ Pause'); } } }
// O Stop para e fecha o leitor, tal como o ✕ (pedido do Bruno, 05/12).
// ⏹ Stop: só aparece a transmitir (.stop-tv). Para a TV e fecha o leitor.
function playerStopVideo() { stopPlayer({ pararTv: true }); }
function playerSkip(delta) { if (transmitirAtivo()) { showVideoHud((delta > 0 ? '+' : '') + delta + 's'); return transmitirSaltar(cast.tempo + delta); } if (player.compat && player.el && player.el.id === 'vidEl') { videoCompatSaltar(videoCompatTempo(player.el) + delta); showVideoHud((delta > 0 ? '+' : '') + delta + 's'); return; } if (player.el) { player.el.currentTime = Math.max(0, Math.min(player.el.duration || 0, (player.el.currentTime || 0) + delta)); showVideoHud((delta > 0 ? '+' : '') + delta + 's'); } }
function playerSeekInput(val) { if (transmitirAtivo()) return transmitirSaltarFracao(Number(val) / 1000); if (player.compat && player.el && player.el.id === 'vidEl') { videoCompatSaltar((Number(val) / 1000) * videoCompatDuracao(player.el)); return; } if (player.el && player.el.duration) player.el.currentTime = (Number(val) / 1000) * player.el.duration; }
function playerSetVol(v) { if (transmitirAtivo()) return transmitirVolume(v); if (player.el) { player.el.volume = Math.max(0, Math.min(1, Number(v))); player.el.muted = false; showVideoHud('🔊 ' + Math.round(player.el.volume * 100) + '%'); } }
function playerStepVol(delta) { if (transmitirAtivo()) return transmitirVolume((cast.mudo ? 0 : cast.volume) + delta); if (player.el) { const nv = Math.max(0, Math.min(1, (player.el.muted ? 0 : player.el.volume) + delta)); player.el.volume = nv; player.el.muted = nv === 0; showVideoHud((nv === 0 ? '🔇 ' : '🔊 ') + Math.round(nv * 100) + '%'); } }
function playerToggleMute() { if (transmitirAtivo()) { showVideoHud(cast.mudo ? '🔊' : tx('🔇 Mudo')); return transmitirComando('mudo', !cast.mudo); } if (player.el) { player.el.muted = !player.el.muted; showVideoHud(player.el.muted ? tx('🔇 Mudo') : ('🔊 ' + Math.round(player.el.volume * 100) + '%')); } }
function playerSetSpeed(v) {
  if (transmitirAtivo()) return;
  player.speed = Number(v);
  if (player.el) player.el.playbackRate = player.speed;
  for (const sid of ['pSpeed', 'ovSpeed']) { const sx = document.getElementById(sid); if (sx) sx.value = String(player.speed); }
}
function playerFullscreen() {
  const st = elLeitor('videoStage');
  if (!st || pipSis) return;
  if (document.fullscreenElement) document.exitFullscreen(); else st.requestFullscreen?.();
}
function playerJump(i) { if (i >= 0 && i < player.playlist.length) { player.index = i; loadCurrentMedia(); } }
// ---- Anterior/Seguinte premidos: recuar/avançar rápido (pedido do Bruno, 11/12, igual na app Android) ----
// Clique curto = faixa anterior/seguinte como sempre. Premido > 0,45 s = salta de 5 s em 5 s, cada vez mais depressa
// (10, 20, 30 s). Na TV e nos vídeos convertidos junta os saltos e só salta uma vez ao largar (cada salto recarrega).
const saltoHold = { timer: 0, intervalo: 0, ativo: false, dir: 0, inicio: 0, pendente: 0, usado: 0 };
function saltoSegurado() { if (Date.now() < saltoHold.usado) { saltoHold.usado = 0; return true; } return false; }
function segurarSalto(ev, dir) {
  if (ev.button !== undefined && ev.button !== 0) return;
  pararSalto(false);
  const alvo = ev.currentTarget;
  Object.assign(saltoHold, { dir, ativo: false, pendente: 0, inicio: Date.now() });
  const largar = () => { alvo.removeEventListener('pointerup', largar); alvo.removeEventListener('pointerleave', largar); alvo.removeEventListener('pointercancel', largar); pararSalto(true); };
  alvo.addEventListener('pointerup', largar); alvo.addEventListener('pointerleave', largar); alvo.addEventListener('pointercancel', largar);
  saltoHold.timer = setTimeout(() => {
    if (!player.el && !transmitirAtivo()) return;
    saltoHold.ativo = true;
    const passo = () => {
      const seg = (Date.now() - saltoHold.inicio) / 1000;
      const d = saltoHold.dir * (seg < 2 ? 5 : seg < 4 ? 10 : seg < 7 ? 20 : 30);
      const juntar = transmitirAtivo() || (player.compat && player.el && player.el.id === 'vidEl');
      if (juntar) { saltoHold.pendente += d; showVideoHud((saltoHold.dir > 0 ? '⏩ +' : '⏪ ') + saltoHold.pendente + 's'); }
      else if (player.el) { player.el.currentTime = Math.max(0, Math.min((player.el.duration || 0) - 0.5, (player.el.currentTime || 0) + d)); showVideoHud((saltoHold.dir > 0 ? '⏩ ' : '⏪ ') + fmtTempoSalto(player.el.currentTime)); }
    };
    passo();
    saltoHold.intervalo = setInterval(passo, 300);
  }, 450);
}
function pararSalto(aplicar) {
  clearTimeout(saltoHold.timer); clearInterval(saltoHold.intervalo);
  if (saltoHold.ativo) {
    saltoHold.usado = Date.now() + 500; // o clique que vem a seguir ao largar não muda de faixa
    if (aplicar && saltoHold.pendente) playerSkip(saltoHold.pendente);
  }
  saltoHold.ativo = false; saltoHold.pendente = 0;
}
function fmtTempoSalto(t) { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); }
function playerPrev() {
  if (saltoSegurado()) return;
  if (!player.playlist.length) return;
  if (player.el && player.el.currentTime > 4) { player.el.currentTime = 0; return; }
  player.index = (player.shuffle && player.playlist.length > 1)
    ? Math.floor(Math.random() * player.playlist.length)
    : (player.index - 1 + player.playlist.length) % player.playlist.length;
  loadCurrentMedia();
}
function playerNext(fromEnded = false) {
  if (!fromEnded && saltoSegurado()) return;
  if (!player.playlist.length) return;
  if (player.shuffle && player.playlist.length > 1) {
    let nxt = player.index;
    while (nxt === player.index) nxt = Math.floor(Math.random() * player.playlist.length);
    player.index = nxt;
    return loadCurrentMedia();
  }
  if (player.index + 1 < player.playlist.length) { player.index++; return loadCurrentMedia(); }
  if (player.repeat === 'all' || !fromEnded) { player.index = 0; return loadCurrentMedia(); }
}
function playerCycleRepeat() {
  player.repeat = player.repeat === 'off' ? 'all' : (player.repeat === 'all' ? 'one' : 'off');
  localStorage.setItem('tdd_repeat', player.repeat);
  updateRepeatShuffleBtns();
  toast(player.repeat === 'off' ? tx('Repetição desligada') : (player.repeat === 'all' ? tx('Repetir lista inteira') : tx('Repetir faixa atual')));
}
function playerToggleShuffle() {
  player.shuffle = !player.shuffle;
  localStorage.setItem('tdd_shuffle', player.shuffle ? '1' : '0');
  updateRepeatShuffleBtns();
  toast(player.shuffle ? tx('Modo aleatório ligado') : tx('Modo aleatório desligado'));
}
function updateRepeatShuffleBtns() {
  const lbl = player.repeat === 'one' ? '🔂 1' : (player.repeat === 'all' ? tx('🔁 Lista') : '🔁');
  for (const id of ['pRepeatBtn', 'mpRepeatBtn']) { const b = document.getElementById(id); if (b) { b.textContent = lbl; b.classList.toggle('on', player.repeat !== 'off'); } }
  for (const id of ['pShuffleBtn', 'mpShuffleBtn']) { const b = document.getElementById(id); if (b) b.classList.toggle('on', player.shuffle); }
}
function togglePlaylist() { document.getElementById('plBox')?.classList.toggle('show'); }

function minimizeMediaModal() {
  if (player.kind !== 'audio' && player.kind !== 'video') return;
  if (player.ccOpen) toggleCcMenu(null, false);
  closeVideoCtx();
  const fs = document.fullscreenElement || document.webkitFullscreenElement;
  if (fs) { try { (document.exitFullscreen || document.webkitExitFullscreen)?.call(document); } catch {} }
  player.minimized = true;
  document.getElementById('previewModal').classList.remove('show');
  if (player.kind === 'video') {
    const st = elLeitor('videoStage');
    const dock = document.getElementById('videoMiniDock');
    if (st && dock) {
      dock.innerHTML = '';
      dock.appendChild(st);
      dock.classList.add('show');
    }
  } else {
    document.getElementById('pvBody').innerHTML = '';
  }
  document.getElementById('miniPlayer').classList.add('show');
  document.getElementById('content').classList.add('has-mini');
  updateRepeatShuffleBtns();
}
// ---- Vídeo encolhido no canto (estilo YouTube): toque mostra ⏯ (cima, esquerda), ✕ (cima, direita) e ⤢ (centro) ----
function encolherVideoCanto() {
  minimizeMediaModal();
  const dock = document.getElementById('videoMiniDock');
  if (!dock || !dock.querySelector('#videoStage')) return;
  dock.classList.add('canto');
  // Sem a barra do minileitor: os comandos ficam na própria janela pequena
  document.getElementById('miniPlayer').classList.remove('show');
  document.getElementById('content').classList.remove('has-mini');
  let c = dock.querySelector('.canto-ctl');
  if (!c) {
    c = document.createElement('div');
    c.className = 'canto-ctl';
    c.innerHTML = '<button class="canto-btn canto-pp" title="' + esc(tx('Reproduzir/Pausa')) + '"></button>'
      + '<button class="canto-btn canto-fechar" title="' + esc(tx('Fechar leitor')) + '">✕</button>'
      + '<button class="canto-btn canto-abrir" title="' + esc(tx('Abrir leitor')) + '">⤢</button>';
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      const b = e.target.closest('.canto-btn');
      if (!b) { mostrarCantoCtl(true); return; }
      if (b.classList.contains('canto-pp')) { playerTogglePlay(); mostrarCantoCtl(true); }
      else if (b.classList.contains('canto-fechar')) stopPlayer();
      else if (b.classList.contains('canto-abrir')) restoreMediaModal();
    });
    c.addEventListener('dblclick', (e) => { e.stopPropagation(); restoreMediaModal(); });
    c.addEventListener('mousemove', () => mostrarCantoCtl(true));
  }
  dock.appendChild(c);
  atualizarCantoPP();
  mostrarCantoCtl(true);
}
// A caixa das transferências fica empilhada por cima da janela pequena do vídeo: nenhuma tapa a outra (Bruno, 22/12).
// A altura do vídeo muda com o formato e quando os dados chegam, por isso é medida e não fixa.
function empilharTransferencias() {
  const dock = document.getElementById('videoMiniDock');
  const r = dock.getBoundingClientRect();
  const visivel = r.width > 1 && r.height > 1 && r.top < window.innerHeight && r.left < window.innerWidth;
  document.documentElement.style.setProperty('--topo-canto', visivel ? Math.ceil(window.innerHeight - r.top + 10) + 'px' : '0px');
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(empilharTransferencias).observe(document.getElementById('videoMiniDock'));
let cantoTimer = 0;
function mostrarCantoCtl(sim) {
  const dock = document.getElementById('videoMiniDock');
  if (!dock) return;
  dock.classList.toggle('ctl', !!sim);
  clearTimeout(cantoTimer);
  if (sim) cantoTimer = setTimeout(() => dock.classList.remove('ctl'), 3500);
  atualizarCantoPP();
}
function atualizarCantoPP() {
  const b = document.querySelector('#videoMiniDock .canto-pp');
  if (b && player.el) b.textContent = player.el.paused ? '▶' : '⏸';
}
function largarCanto() {
  const dock = document.getElementById('videoMiniDock');
  if (!dock) return;
  dock.classList.remove('canto', 'ctl');
  const c = dock.querySelector('.canto-ctl');
  if (c) c.remove();
}
// Janela do Teldra minimizada (ou noutro separador) com o vídeo no canto: passa para o PiP do sistema, que fica
// por cima de tudo. O navegador pode recusar sem um clique; nesse caso o vídeo continua no canto do painel.
document.addEventListener('visibilitychange', () => {
  const dock = document.getElementById('videoMiniDock');
  if (document.hidden && dock && dock.classList.contains('canto') && player.el && !player.el.paused && !document.pictureInPictureElement && player.el.requestPictureInPicture) {
    player.pipDoCanto = true;
    player.el.requestPictureInPicture().catch(() => { player.pipDoCanto = false; });
  }
});
try {
  navigator.mediaSession && navigator.mediaSession.setActionHandler('enterpictureinpicture', () => {
    if (!pipSis && player.el && player.kind === 'video' && player.el.requestPictureInPicture) { player.pipDoCanto = !!player.minimized; player.el.requestPictureInPicture().catch(() => {}); }
  });
} catch {}

function restoreMediaModal() {
  if (player.kind !== 'audio' && player.kind !== 'video') return;
  recolherPipSistema();
  player.minimized = false;
  player.pipDoCanto = false;
  largarCanto();
  document.getElementById('miniPlayer').classList.remove('show');
  document.getElementById('content').classList.remove('has-mini');
  if (player.kind === 'video') {
    if (document.pictureInPictureElement) { try { document.exitPictureInPicture?.().catch(() => {}); } catch {} }
    const dock = document.getElementById('videoMiniDock');
    const st = dock ? dock.querySelector('#videoStage') : null;
    const body = document.getElementById('pvBody');
    if (st && body) {
      body.prepend(st);
      dock.classList.remove('show');
      dock.classList.remove('vid-pip-host');
      document.getElementById('previewModal').classList.add('show');
    } else {
      renderPlayerModal();
    }
  } else {
    renderPlayerModal();
  }
  if (player.el) player.el.dispatchEvent(new Event('timeupdate'));
}
function stopPlayer(opcoes) {
  // Fechar o leitor (ou a foto) no ✕ não para a TV: fica a barra «A transmitir para…» (pedido do Bruno, 11/12).
  // Só o ⏹ (pararTv) para a transmissão.
  if (typeof transmitirAtivo === 'function' && transmitirAtivo()) {
    if (opcoes && opcoes.pararTv) transmitirParar(false); else transmitirLargar();
  }
  if (typeof cast === 'object') cast.imgAtual = '';
  recolherPipSistema();
  largarCanto();
  player.pipDoCanto = false;
  if (typeof videoCompatPararMedicao === 'function') videoCompatPararMedicao();
  if (player.ccOpen) toggleCcMenu(null, false);
  closeVideoCtx();
  if (document.pictureInPictureElement) { try { document.exitPictureInPicture?.().catch(() => {}); } catch {} }
  const fs = document.fullscreenElement || document.webkitFullscreenElement;
  if (fs) { try { (document.exitFullscreen || document.webkitExitFullscreen)?.call(document); } catch {} }
  const dock = document.getElementById('videoMiniDock');
  if (dock) {
    const v = dock.querySelector('video');
    if (v) { v.pause(); v.removeAttribute('src'); v.load?.(); }
    dock.classList.remove('show');
    dock.classList.remove('vid-pip-host');
    dock.innerHTML = '';
  }
  if (player.el) { player.el.pause(); player.el.removeAttribute('src'); player.el.load?.(); }
  clearVideoTracks();
  document.getElementById('miniPlayer').classList.remove('show');
  document.getElementById('content').classList.remove('has-mini');
  document.getElementById('previewModal').classList.remove('show');
  document.getElementById('pvBody').innerHTML = '';
  player.minimized = false;
  player.kind = null;
}

async function discoverSubtitles(videoPath) {
  const sel = elLeitor('subSelect');
  if (!sel) return;
  player.currentVideoPath = videoPath;
  player.activeAudio = '';
  player.localSubVtt = ''; player.localSubName = ''; // a legenda escolhida do PC só vale para o vídeo em que foi escolhida
  sel.innerHTML = `<option value="">${txH('A detetar faixas...')}</option>`;
  try {
    const r = await api('/_api/subtitles?video=' + encodeURIComponent(videoPath));
    player.videoSizeBytes = Number(r.size || 0);
    player.subtitles = r.subtitles || [];
    player.embeddedSubs = r.embedded || [];
    player.audioTracks = r.audioTracks || [];

    let html = `<option value="">${txH('Desligadas')}</option>`;
    if (player.embeddedSubs.length) {
      html += '<optgroup label="' + txH('🎬 Embutidas no vídeo') + '">'
        + player.embeddedSubs.map(e => '<option value="embedded:' + e.subIndex + '"' + (e.isBitmap ? ' disabled' : '') + '>' + (e.default ? '★ ' : '') + esc(e.label) + '</option>').join('')
        + '</optgroup>';
    }
    if (player.subtitles.length) {
      html += '<optgroup label="' + txH('📄 Ficheiros externos') + '">'
        + player.subtitles.map(s => '<option translate="no" value="' + esc(s.path) + '">' + (s.match ? '★ ' : '') + esc(s.name) + '</option>').join('')
        + '</optgroup>';
    }
    sel.innerHTML = html;
    const pref = subChoicePref();
    const prefEmb = pref.startsWith('emb:') ? player.embeddedSubs.find(e => !e.isBitmap && e.label === pref.slice(4)) : null;
    // Regra do Bruno (11/12): um só ficheiro de legenda na pasta do vídeo = escolhido sozinho, seja qual for o nome;
    // dois ou mais = nada automático, escolhe o utilizador. (Igual na app Android.)
    const externos = legendasExternasUnicas(player.subtitles);
    const autoExt = externos.length === 1 ? externos[0] : null;
    if (pref === 'off') {
      sel.value = '';
    } else if (autoExt) {
      sel.value = autoExt.path;
      await selectSubtitle(autoExt.path);
    } else if (externos.length === 0 && (prefEmb || internaPorOmissao(player.embeddedSubs))) {
      sel.value = 'embedded:' + (prefEmb || internaPorOmissao(player.embeddedSubs)).subIndex;
      await selectSubtitle(sel.value, !prefEmb);
    } else if (player.embeddedSubs.length || player.audioTracks.length > 1) {
      toast(tx('Detetadas {} legenda(s) e {} faixa(s) de áudio (botão direito no vídeo para Áudio/CC)', player.embeddedSubs.length, player.audioTracks.length), 4200);
    }
  } catch (e) {
    sel.innerHTML = `<option value="">${txH('Desligadas')}</option>`;
    console.error(e);
  }
  // A transmitir: a capa passa a mostrar as faixas de som e as legendas deste vídeo
  if (transmitirAtivo() && !cast.aEscolherLegendas) desenharCapaTransmitir();
}

async function selectAudioTrack(val) {
  if (transmitirAtivo()) { player.activeAudio = val; return transmitirRecarregar(); }
  const v = elLeitor('vidEl');
  if (!v || !player.currentVideoPath) return;
  const caminho = player.currentVideoPath;
  player.activeAudio = val;
  if (!player.mediaInfo || !player.mediaInfo.ok) { // a análise falhou ou ainda não chegou: sem ela não se sabe a duração
    try { const i = await api('/_api/media-info?path=' + encodeURIComponent(caminho)); if (player.currentVideoPath === caminho) player.mediaInfo = i; } catch {}
    if (player.currentVideoPath !== caminho || player.activeAudio !== val || elLeitor('vidEl') !== v) return; // entretanto mudou
  }
  const info = player.mediaInfo;
  const faixa = val === '' ? 0 : Number(val);
  const degrau = escolherDegrau(info, faixa);
  const aConverter = !!player.compat && player.compat.tipo === 'conversao' && val !== ''; // versão leve escolhida: mantém-se
  // O navegador lê esta faixa no próprio ficheiro: fica (ou volta) o vídeo direto, com a duração e os saltos todos
  const direto = info && info.ok ? (!degrau && !aConverter) || (val === '' && tocaDiretoNoutraFaixa(caminho, degrau, info)) : val === '';
  if (direto) {
    if (player.compat) {
      const ponto = videoCompatTempo(v), tocar = !v.paused || !!player.compat.tocar && !!player.compat.espera;
      player.compat = null;
      descongelarImagem();
      soltarFalas();
      v.src = encPath(caminho);
      posicionarLegendas();
      v.addEventListener('loadedmetadata', () => {
        if (ponto > 0.5) v.currentTime = ponto;
        if (tocar) v.play().catch(() => {});
      }, { once: true });
    }
    toast(tx('Áudio: Original (direto)'));
    return;
  }
  // As outras passam pelo vídeo adaptado: é ele que sabe em que ponto do filme recomeçou e quanto dura
  const c = player.compat;
  const d = c ? { tipo: c.tipo, fmt: c.fmt, v: c.v, a: c.a === 'none' ? 'none' : (c.fmt === 'webm' ? 'opus' : 'aac') } : degrau || { tipo: 'remux', fmt: 'mp4', v: 'copy', a: 'aac' };
  return videoCompatAplicar(d, videoCompatTempo(v), !v.paused || !!(c && c.espera && c.tocar), faixa);
}

/** ⧉ PiP: o mesmo que Minimizar (também em ecrã inteiro, onde o botão Minimizar não se vê). */
function playerPiP() {
  if (document.pictureInPictureElement) { document.exitPictureInPicture?.().catch(() => {}); return; }
  minimizarLeitor();
}
function parseVttTimeSecClient(ts) {
  const parts = String(ts || '').trim().split(':');
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2].replace(',', '.'));
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1].replace(',', '.'));
  return 0;
}

function parseVttCuesClient(vttText) {
  const cues = [];
  const blocks = String(vttText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n').map(l => l.trimEnd()).filter(Boolean);
    if (!lines.length || lines[0] === 'WEBVTT') continue;
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) continue;
    const m = /^([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[ti]);
    if (!m) continue;
    const start = parseVttTimeSecClient(m[1]);
    const end = parseVttTimeSecClient(m[2]);
    const txt = lines.slice(ti + 1).join('\n').replace(/<\/?(i|b|u|c|v)[^>]*>/gi, '');
    if (isFinite(start) && isFinite(end) && end > start && txt.trim()) {
      cues.push({ start, end, text: txt });
    }
  }
  return cues;
}

function clearVideoTracks() {
  if (player.subAbort) { try { player.subAbort.abort(); } catch {} player.subAbort = null; }
  player.subWindows = [];
  player.subCues = [];
  player.subALer = null;
  avisoLegendas('');
  if (player.subTrackObj) {
    try {
      player.subTrackObj.mode = 'disabled';
      while (player.subTrackObj.cues && player.subTrackObj.cues.length) {
        player.subTrackObj.removeCue(player.subTrackObj.cues[0]);
      }
    } catch {}
    player.subTrackObj = null;
  }
  const v = elLeitor('vidEl');
  if (!v) return;
  v.querySelectorAll('track').forEach(t => t.remove());
  if (player.localSubBlobUrl) { URL.revokeObjectURL(player.localSubBlobUrl); player.localSubBlobUrl = null; }
}

/**
 * As legendas guardam-se com os tempos do filme (player.subCues). O <video> nem sempre conta desde o início do filme:
 * num vídeo adaptado, cada salto recomeça-o do zero no ponto escolhido (player.compat.inicio). Ao pôr as falas na
 * faixa desconta-se esse início e soma-se o atraso escolhido.
 */
function addEmbeddedCuesToTrack(trackObj, cues) {
  if (!trackObj || !cues.length) return;
  const existing = new Set(player.subCues.map((c) => Math.round(c.start * 10) + ':' + c.text));
  for (const c of cues) {
    const key = Math.round(c.start * 10) + ':' + c.text;
    if (existing.has(key)) continue;
    existing.add(key);
    player.subCues.push(c);
    porFalaNaFaixa(trackObj, c);
  }
}
function porFalaNaFaixa(trackObj, c) {
  const desvio = player.subOffset - (player.compat ? player.compat.inicio : 0);
  const e = c.end + desvio;
  if (e <= 0) return; // ficou para trás do ponto onde o vídeo recomeçou
  try {
    const cue = new VTTCue(Math.max(0, c.start + desvio), e, c.text);
    cue.snapToLines = false;
    cue.line = player.subLine;
    try { cue.lineAlign = 'end'; } catch {}
    trackObj.addCue(cue);
  } catch {}
}
/**
 * Tira as falas da faixa. Antes de mudar o endereço do vídeo é obrigatório: uma fala tirada depois de o vídeo recomeçar
 * fica desenhada para sempre no Edge e no Chrome, com as novas por cima (26/12).
 */
function soltarFalas() {
  const t = player.subTrackObj;
  try { while (t && t.cues && t.cues.length) t.removeCue(t.cues[0]); } catch {}
}
/** Volta a pôr as falas no sítio: mudou o atraso ou o ponto do filme onde o vídeo recomeçou. */
function posicionarLegendas() {
  const t = player.subTrackObj;
  if (!t) return;
  soltarFalas();
  for (const c of player.subCues) porFalaNaFaixa(t, c);
}

function loadStaticVttIntoTrack(v, vttText, label) {
  const trackObj = v.addTextTrack('subtitles', label, 'pt');
  trackObj.mode = 'showing';
  player.subTrackObj = trackObj;
  addEmbeddedCuesToTrack(trackObj, parseVttCuesClient(vttText));
}

/** aoLer(texto, lidoAte): chamada à medida que as falas chegam; lidoAte = segundo do filme até onde já se leu. */
async function fetchEmbeddedWindow(idx, startSec, durSec, signal, aoLer) {
  const url = '/_api/subtitle-embedded?video=' + encodeURIComponent(player.currentVideoPath || '')
    + '&track=' + idx + '&offset=0&start=' + startSec + '&dur=' + durSec + (aoLer ? '&parcial=1' : '');
  const resp = await fetch(url, { signal });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: tx('Erro na legenda') }));
    throw new Error(err.error || tx('Não foi possível carregar esta legenda.'));
  }
  if (!aoLer || !resp.body) return await resp.text();
  const leitor = resp.body.getReader(), letras = new TextDecoder();
  let tudo = '', porDar = '';
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    const s = letras.decode(value, { stream: true });
    tudo += s; porDar += s;
    const corte = porDar.lastIndexOf('\n\n'); // só blocos inteiros
    if (corte < 0) continue;
    const pronto = porDar.slice(0, corte + 2);
    porDar = porDar.slice(corte + 2);
    const m = pronto.match(/NOTE lido \d+/g);
    aoLer(pronto, m ? Number(m[m.length - 1].slice(10)) : 0);
  }
  return tudo;
}

async function loadEmbeddedProgressive(idx, label, startAt) {
  const v = elLeitor('vidEl');
  if (!v) return;
  const ctrl = new AbortController();
  player.subAbort = ctrl;
  const trackObj = v.addTextTrack('subtitles', label, 'pt');
  trackObj.mode = 'showing';
  player.subTrackObj = trackObj;

  const isSmall = player.videoSizeBytes > 0 && player.videoSizeBytes < 140 * 1024 * 1024;
  if (isSmall) {
    const aviso = avisoEspera(tx('A carregar legenda embutida "{}"…', label));
    player.subALer = { start: 0, end: Infinity };
    let vtt;
    try { vtt = await fetchEmbeddedWindow(idx, 0, 0, ctrl.signal); }
    catch (e) { aviso.fim(); if (!ctrl.signal.aborted) toast(tx('Erro ao carregar a legenda: {}', (e.message || e)), 6000); return; }
    aviso.fim();
    if (ctrl.signal.aborted) return;
    player.subALer = null;
    player.subWindows.push({ start: 0, end: Infinity });
    addEmbeddedCuesToTrack(trackObj, parseVttCuesClient(vtt));
    toast(tx('Legenda ativada: {}', label));
    return;
  }

  seguirLegendasInternas(idx, label, ctrl, startAt);
}

// Legendas internas de um vídeo grande: lê primeiro um bocado curto no sítio onde o vídeo está (aparecem depressa) e
// depois vai lendo à frente dele, sem parar e sem se adiantar muito: cada leitura gasta pedidos ao Telegram.
const LEG_PRIMEIRO_S = 20, LEG_BOCADO_S = 60, LEG_ADIANTE_S = 90;
/** Primeiro segundo sem legendas lidas, a contar de sec. */
function fimDasLegendasLidas(sec) {
  let p = sec;
  for (;;) {
    const w = player.subWindows.find(x => p >= x.start && p < x.end);
    if (!w) return p;
    if (w.end === Infinity) return Infinity;
    p = w.end;
  }
}
/** Aviso dentro do vídeo (também se vê em ecrã inteiro). */
function avisoLegendas(texto) {
  mostrarFaixaCarga(elLeitor('videoStage'), 'legendas', texto ? '<span>💬 ' + esc(texto) + '</span> <b>' + txH('Aguarde…') + '</b>' : '');
}
async function seguirLegendasInternas(idx, label, ctrl, startAt) {
  const v = elLeitor('vidEl');
  const trackObj = player.subTrackObj;
  const vale = () => !ctrl.signal.aborted && player.subTrackObj === trackObj && elLeitor('vidEl') === v;
  const pausa = (ms) => new Promise(r => setTimeout(r, ms));
  let falhas = 0;
  while (vale()) {
    const t = player.subWindows.length ? videoCompatTempo(v) : Math.max(videoCompatTempo(v), startAt || 0); // tempo do filme
    const ini = fimDasLegendasLidas(t);
    const fim = player.compat ? videoCompatDuracao(v) : v.duration;
    if (ini > t + LEG_ADIANTE_S || (isFinite(fim) && fim > 0 && ini >= fim)) { await pausa(1000); continue; }
    const jaFaltam = ini <= t + 1;
    const start = Math.max(0, Math.floor(ini)), dur = jaFaltam ? LEG_PRIMEIRO_S : LEG_BOCADO_S;
    player.subALer = { start, end: start + dur };
    if (jaFaltam) avisoLegendas(tx('A sincronizar legenda para {}…', fmtTime(start)));
    const primeira = !player.subWindows.length;
    const janela = { start, end: start };
    try {
      // As falas aparecem mal são lidas: esperar pelo bocado inteiro atrasava-as vários segundos depois de um salto
      const vtt = await fetchEmbeddedWindow(idx, start, dur, ctrl.signal, (texto, lido) => {
        if (!vale()) return;
        const falas = parseVttCuesClient(texto), agora = videoCompatTempo(v);
        addEmbeddedCuesToTrack(trackObj, falas);
        if (lido > agora || falas.some(c => c.end + player.subOffset > agora)) avisoLegendas('');
        if (lido <= janela.end) return;
        if (janela.end === start) player.subWindows.push(janela);
        janela.end = lido;
      });
      if (!vale()) return;
      if (janela.end === start) player.subWindows.push(janela);
      janela.end = start + dur;
      addEmbeddedCuesToTrack(trackObj, parseVttCuesClient(vtt));
      avisoLegendas('');
      falhas = 0;
      if (primeira) toast(tx('Legenda ativada: {}', label));
    } catch (e) {
      if (!vale()) return;
      avisoLegendas('');
      if (!player.subWindows.length) { toast(tx('Erro ao carregar a legenda: {}', (e.message || e)), 6000); return; }
      await pausa(Math.min(30000, 3000 * ++falhas)); // o Telegram pode estar a pedir pausas: insiste cada vez menos
    }
    if (vale()) player.subALer = null;
  }
}
/** Depois de um salto: deixa cair a leitura que já não serve e recomeça no sítio novo. */
function acompanharSaltoLegendas() {
  clearTimeout(acompanharSaltoLegendas._t);
  // Ao arrastar a barra chegam muitos saltos seguidos: só conta o último
  acompanharSaltoLegendas._t = setTimeout(() => {
    const v = elLeitor('vidEl');
    if (!v || !player.subTrackObj || !player.activeSubPath.startsWith('embedded:')) return;
    if (player.subWindows.some(w => w.end === Infinity)) return; // já lá está a legenda inteira
    const t = videoCompatTempo(v), ler = player.subALer;
    // Já lidas, ou a leitura a meio é a que faz falta: segue como está
    if (ler ? (ler.end > t && ler.start <= fimDasLegendasLidas(t) + 1) : fimDasLegendasLidas(t) > t) return;
    if (player.subAbort) { try { player.subAbort.abort(); } catch {} }
    avisoLegendas('');
    player.subALer = null;
    const ctrl = new AbortController();
    player.subAbort = ctrl;
    const idx = Number(player.activeSubPath.slice('embedded:'.length));
    const meta = (player.embeddedSubs || []).find(e => e.subIndex === idx);
    seguirLegendasInternas(idx, meta ? meta.label : '', ctrl, t);
  }, 300);
}

function subChoicePref() {
  try { return localStorage.getItem('tdd_sub_choice') || ''; } catch { return ''; }
}
// Guarda a escolha de legenda para os próximos vídeos: desligadas, uma faixa
// embutida com o mesmo nome (ex.: "Português") ou, por omissão, o ficheiro externo
// com o nome do vídeo.
function rememberSubChoice(val) {
  let pref = '';
  if (!val) pref = 'off';
  else if (val.startsWith('embedded:')) {
    const meta = (player.embeddedSubs || []).find(e => ('embedded:' + e.subIndex) === val);
    if (meta && meta.label) pref = 'emb:' + meta.label;
  }
  try { if (pref) localStorage.setItem('tdd_sub_choice', pref); else localStorage.removeItem('tdd_sub_choice'); } catch {}
}
/**
 * Sem ficheiro de legenda na pasta, a interna também nasce ligada (Bruno, 26/12): a marcada como principal no vídeo
 * ou, sem marca, a única que houver. Com várias sem marca, escolhe o utilizador. As forçadas (só partes)
 * não contam, mesmo que só o nome o diga: há filmes com «★ FORÇADA» como principal e a completa ao lado.
 */
function internaPorOmissao(lista) {
  const l = (lista || []).filter((e) => !e.isBitmap && !e.forced && !/for[çc]ad|forced|forzad|forzat/i.test(e.label || ''));
  return l.find((e) => e.default) || (l.length === 1 ? l[0] : null);
}
/** Ficheiros de legenda da pasta, contando o par .idx + .sub (VobSub) como um só e sem as legendas em imagem. */
function legendasExternasUnicas(lista) {
  const idx = new Set((lista || []).filter(s => s.ext === '.idx').map(s => s.name.replace(/\.idx$/i, '').toLowerCase()));
  return (lista || []).filter(s => s.ext !== '.idx' && !(s.ext === '.sub' && idx.has(s.name.replace(/\.sub$/i, '').toLowerCase())));
}
/** O menu das legendas mostra sempre a que está ativa (interna, da pasta ou escolhida do PC). */
function sincronizarMenuLegendas(val) {
  const sel = elLeitor('subSelect');
  if (!sel) return;
  if (val && val.startsWith('local:') && player.localSubName) {
    let grupo = sel.querySelector('optgroup[data-local]');
    if (!grupo) { grupo = document.createElement('optgroup'); grupo.label = tx('💻 Do PC'); grupo.dataset.local = '1'; sel.appendChild(grupo); }
    grupo.innerHTML = '<option translate="no" value="' + esc('local:' + player.localSubName) + '">' + esc(player.localSubName) + '</option>';
  }
  if ([...sel.options].some(o => o.value === (val || ''))) sel.value = val || '';
  marcarEscolhasTransmitir(); // e o menu do ecrã de transmissão, que é uma cópia deste
}
/** porOmissao: ligada pelo Teldra ao abrir o vídeo, sem o utilizador a ter escolhido. */
async function selectSubtitle(subVal, porOmissao) {
  player.activeSubPath = subVal || '';
  player.subPorOmissao = !!porOmissao;
  sincronizarMenuLegendas(player.activeSubPath);
  if (transmitirAtivo()) return transmitirTrocarLegenda();
  clearVideoTracks();
  const v = elLeitor('vidEl');
  if (!v || !subVal) return;
  try {
    if (subVal.startsWith('embedded:')) {
      const idx = Number(subVal.slice('embedded:'.length));
      const meta = (player.embeddedSubs || []).find(e => e.subIndex === idx);
      const label = meta ? meta.label : (tx('Faixa embutida #{}', (idx + 1)));
      await loadEmbeddedProgressive(idx, label, videoCompatTempo(v));
      return;
    }
    if (subVal.startsWith('local:')) {
      if (player.localSubVtt) loadStaticVttIntoTrack(v, player.localSubVtt, player.localSubName);
      return;
    }
    const label = subVal.split('/').pop();
    const url = '/_api/subtitle?path=' + encodeURIComponent(subVal) + '&offset=0&fps=' + player.subFps;
    const resp = await fetch(url);
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: tx('Erro na legenda') }));
      toast(err.error || tx('Não foi possível carregar esta legenda.'), 6000);
      return;
    }
    loadStaticVttIntoTrack(v, await resp.text(), label);
    toast(tx('Legenda ativada: {}', label));
  } catch (e) {
    if (e.name !== 'AbortError') toast(tx('Erro ao carregar legenda: {}', tx(e.message)), 5000);
  }
}
function setSubOffset(val) {
  const n = Number(String(val).replace(',', '.'));
  player.subOffset = Math.round(Math.max(-600, Math.min(600, isFinite(n) ? n : 0)) * 10) / 10;
  try { localStorage.setItem('tdd_sub_offset', String(player.subOffset)); } catch {}
  if (typeof transmitirLegendasRecarregar === 'function') transmitirLegendasRecarregar(); // o atraso vai no ficheiro da TV
  const inp = document.getElementById('subOffInp');
  if (inp) inp.value = player.subOffset.toFixed(1);
  posicionarLegendas();
}
function shiftSubOffset(delta) { setSubOffset(player.subOffset + delta); }
function resetSubOffset() { setSubOffset(0); }
function applySubSizeRem(rem) {
  player.subSizeRem = Math.round(Math.max(1.75, Math.min(6, Number(rem) || 2.75)) * 100) / 100;
  try { localStorage.setItem('tdd_sub_size_rem', String(player.subSizeRem)); } catch {}
  if (typeof transmitirEstiloLegendas === 'function') transmitirEstiloLegendas();
  document.documentElement.style.setProperty('--cue-size', player.subSizeRem + 'rem');
  const lbl = document.getElementById('subSizeLbl');
  if (lbl) lbl.textContent = player.subSizeRem + 'rem';
  document.querySelectorAll('#ccPopover [data-ss]').forEach(el => el.classList.toggle('on', Math.abs(Number(el.dataset.ss) - player.subSizeRem) < 0.05));
}
function setSubSizePreset(rem) { applySubSizeRem(rem); }
function stepSubSize(delta) { applySubSizeRem(player.subSizeRem + delta); }
function setSubLine(val) {
  const n = Math.round(Number(String(val).replace(',', '.')));
  player.subLine = Math.max(12, Math.min(94, isFinite(n) ? n : 88));
  try { localStorage.setItem('tdd_sub_line', String(player.subLine)); } catch {}
  if (typeof transmitirEstiloLegendas === 'function') transmitirEstiloLegendas(); // no Chromecast troca só a faixa (sem recarregar)
  const inp = document.getElementById('subLineInp');
  if (inp) inp.value = player.subLine;
  if (player.subTrackObj && player.subTrackObj.cues) {
    const list = [...player.subTrackObj.cues];
    for (const c of list) {
      c.snapToLines = false;
      c.line = player.subLine;
      try { c.lineAlign = 'end'; } catch {}
    }
  }
}
function stepSubLine(delta) { setSubLine(player.subLine + delta); }
function resetSubPrefs() {
  applySubSizeRem(2.75);
  setSubLine(88);
  setSubOffset(0);
  setSubColor('#ffffff');
  setSubBg('rgba(0,0,0,.78)');
}
function setSubColor(c) {
  player.subColor = c;
  try { localStorage.setItem('tdd_sub_color', c); } catch {}
  if (typeof transmitirEstiloLegendas === 'function') transmitirEstiloLegendas();
  document.documentElement.style.setProperty('--cue-color', c);
  document.querySelectorAll('#ccPopover [data-sc]').forEach(el => el.classList.toggle('active', el.dataset.sc === c));
}
function setSubBg(bg) {
  player.subBg = bg;
  try { localStorage.setItem('tdd_sub_bg', bg); } catch {}
  if (typeof transmitirEstiloLegendas === 'function') transmitirEstiloLegendas();
  document.documentElement.style.setProperty('--cue-bg', bg);
  document.querySelectorAll('#ccPopover [data-sb]').forEach(el => el.classList.toggle('active', el.dataset.sb === bg));
}
async function loadLocalSubtitle(file) {
  if (!file) return;
  clearVideoTracks();
  const v = elLeitor('vidEl');
  if (!v) return;
  const raw = await file.text();
  let vtt = raw;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext !== 'vtt') {
    if (ext === 'ass' || ext === 'ssa') {
      const lines = ['WEBVTT', ''];
      for (const l of raw.replace(/\r\n/g,'\n').split('\n')) {
        if (!/^dialogue:/i.test(l.trim())) continue;
        const p = l.slice(9).split(',');
        if (p.length < 10) continue;
        const fix = (t) => t.trim().replace(/^(\d):/,'0$1:') + '0';
        const txt = p.slice(9).join(',').replace(/\{[^}]*\}/g,'').replace(/\\N|\\n/g,'\n').trim();
        if (txt) { lines.push(fix(p[1]) + ' --> ' + fix(p[2])); lines.push(txt); lines.push(''); }
      }
      vtt = lines.join('\n');
    } else if (ext === 'sub' && /^\s*\{\d+\}\{\d+\}/m.test(raw)) {
      const lines = ['WEBVTT', ''];
      for (const l of raw.replace(/\r\n/g,'\n').split('\n')) {
        const m = /^\{(\d+)\}\{(\d+)\}(.*)$/.exec(l.trim());
        if (!m) continue;
        const f = (fr) => {
          const ms = Math.round((Number(fr)/23.976)*1000);
          return String(Math.floor(ms/3600000)).padStart(2,'0')+':'+String(Math.floor((ms%3600000)/60000)).padStart(2,'0')+':'+String(Math.floor((ms%60000)/1000)).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
        };
        lines.push(f(m[1]) + ' --> ' + f(m[2])); lines.push(m[3].replace(/\|/g,'\n').trim()); lines.push('');
      }
      vtt = lines.join('\n');
    } else {
      vtt = 'WEBVTT\n\n' + raw.replace(/\r\n/g,'\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    }
  }
  player.activeSubPath = 'local:' + file.name;
  player.localSubVtt = vtt; player.localSubName = file.name;
  sincronizarMenuLegendas(player.activeSubPath);
  if (transmitirAtivo()) { transmitirTrocarLegenda(); return; } // vai também para a TV
  loadStaticVttIntoTrack(v, vtt, file.name);
  toast(tx('Legenda local carregada: {}', file.name));
}

// Botões do leitor, desenhados com o Bruno (22/12), iguais no vídeo e na música:
//  ✕ (e Esc) fecha e para; a transmitir, a TV continua e fica a barra «A transmitir para…».
//  🗕 Minimizar encolhe: vídeo para uma janela do sistema (23-pip-sistema.js), música para a minibarra. Nada encolhe sem ser por este botão.
//  ⏹ Stop só existe a transmitir, para parar a TV.
function closePreview() { stopPlayer(); }
function closeModal(id) { document.getElementById(id).classList.remove('show'); }

