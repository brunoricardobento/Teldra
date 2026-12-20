// ==================== TRANSMITIR PARA A TV (Chromecast e DLNA) ====================
// Botão 📺 nos leitores de vídeo e música e no visor de fotos. O servidor (src/transmitir.js) procura
// os aparelhos, liga-se a eles e serve o ficheiro na rede local (com conversão para o Chromecast).
// Enquanto transmite, os botões do leitor (Play, saltos, barra, volume, Anterior/Seguinte) comandam a TV.
const cast = {
  ativo: false, aparelho: null, caminho: '', tipo: '', estado: '', tempo: 0, duracao: 0,
  volume: 1, mudo: false, seq: 0, ultimoFim: 0, lista: [], timer: null, saltoTimer: null,
  aEscolherLegendas: false, imgAtual: '', imagens: null, ffmpeg: true,
};

function transmitirAtivo() { return cast.ativo; }

// Ícone Cast (o mesmo desenho dos telemóveis: ecrã com ondas no canto); ligado = ecrã preenchido.
const ICONE_CAST = '<svg class="ico-cast" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11z"/><path class="ico-cast-on" fill="currentColor" d="M19 7H5v1.63c3.96 1.28 7.09 4.41 8.37 8.37H19V7z"/></svg>';


/** O que se pode transmitir agora: o leitor aberto (vídeo/música) ou a foto aberta. */
function alvoTransmitir() {
  if ((player.kind === 'video' || player.kind === 'audio') && player.playlist[player.index]) {
    return { tipo: player.kind, item: player.playlist[player.index] };
  }
  if (cast.imgAtual) return { tipo: 'image', item: { path: cast.imgAtual, name: cast.imgAtual.split('/').pop() } };
  return null;
}

function fecharPopTransmitir() {
  const p = document.getElementById('castPop');
  if (p) p.remove();
  document.removeEventListener('mousedown', foraDoPopTransmitir, true);
}
function foraDoPopTransmitir(ev) {
  const p = document.getElementById('castPop');
  if (p && !p.contains(ev.target) && !(ev.target.closest && ev.target.closest('[data-cast-btn]'))) fecharPopTransmitir();
}

async function abrirTransmitir(ev, procurarDeNovo) {
  if (ev) ev.stopPropagation();
  const btn = ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect ? ev.currentTarget : document.getElementById('pvCast');
  let pop = document.getElementById('castPop');
  if (pop && !procurarDeNovo) { fecharPopTransmitir(); return; }
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'castPop';
    pop.className = 'cast-pop';
    pop.onclick = (e) => e.stopPropagation();
    pop.ondblclick = (e) => e.stopPropagation();
    // Em ecrã inteiro só se vê o que está dentro do elemento em ecrã inteiro: o menu vai para lá
    (document.fullscreenElement || document.webkitFullscreenElement || document.body).appendChild(pop);
    const r = btn ? btn.getBoundingClientRect() : { left: 20, bottom: 60, right: 300 };
    const larg = 330;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - larg - 8, r.right - larg)) + 'px';
    if (r.bottom + 260 > window.innerHeight && r.top > 280) pop.style.bottom = (window.innerHeight - r.top + 6) + 'px';
    else pop.style.top = (r.bottom + 6) + 'px';
    setTimeout(() => document.addEventListener('mousedown', foraDoPopTransmitir, true), 0);
  }
  desenharPopTransmitir(true);
  try {
    const r = await emCurso(tx('A procurar aparelhos na rede'), () => api('/_api/transmitir/aparelhos' + (procurarDeNovo || !cast.lista.length ? '?procurar=1' : '')), 'procurar-aparelhos');
    cast.lista = r.aparelhos || [];
    cast.ffmpeg = r.ffmpeg !== false;
  } catch (e) {
    cast.lista = [];
  }
  if (document.getElementById('castPop')) desenharPopTransmitir(false);
}

function desenharPopTransmitir(aProcurar) {
  const pop = document.getElementById('castPop');
  if (!pop) return;
  const alvo = alvoTransmitir();
  const precisaImagem = alvo && alvo.tipo !== 'audio';
  const lista = cast.lista.filter((a) => !precisaImagem || a.video);
  const soSom = cast.lista.length - lista.length;
  let h = `<div class="cast-pop-hd"><b>${txH('📺 Transmitir para…')}</b><button class="btn sm" onclick="abrirTransmitir(null, true)" title="${txH('Procurar outra vez na rede')}">${txH('↻ Procurar')}</button></div>`;
  if (cast.ativo) {
    h += `<div class="cast-pop-now">${txH('A transmitir para')} <b translate="no">${esc(cast.aparelho ? cast.aparelho.nome : '')}</b><button class="btn sm danger" onclick="transmitirParar(true)">${txH('⏹ Parar a transmissão')}</button></div>`;
  }
  if (aProcurar && !lista.length) h += `<div class="cast-pop-msg">${txH('A procurar aparelhos na rede…')}</div>`;
  for (const a of lista) {
    const atual = cast.ativo && cast.aparelho && cast.aparelho.id === a.id;
    h += '<button class="cast-dev' + (atual ? ' on' : '') + '" onclick="transmitirPara(\'' + esc(a.id).replace(/'/g, '&#39;') + '\')">'
      + '<span class="cast-ico">' + (a.tipo === 'chromecast' ? (a.video ? '📺' : '🔊') : '🖥️') + '</span>'
      + '<span class="cast-nm"><span translate="no">' + esc(a.nome) + '</span><small>' + (a.tipo === 'chromecast' ? 'Chromecast' : 'DLNA') + (a.modelo ? ' · <span translate="no">' + esc(a.modelo) + '</span>' : '') + '</small></span>'
      + (atual ? '<span class="cast-ok">✓</span>' : '') + '</button>';
  }
  if (!aProcurar && !lista.length) {
    h += `<div class="cast-pop-msg">${txH('Não encontrei nenhum aparelho.')}<br>${txH('Confirma que a TV (ou o Chromecast) está ligada e na mesma rede que este PC. No Windows, a Firewall tem de deixar o Teldra receber ligações na rede privada.')}</div>`;
  }
  if (soSom && !aProcurar) h += `<div class="cast-pop-msg small">${txH('{} aparelho(s) só de som (ex.: Nest Mini) aparecem na música.', soSom)}</div>`;
  if (alvo && alvo.tipo === 'video' && !cast.ffmpeg && !aProcurar) {
    h += `<div class="cast-pop-msg small">${txH('Sem o ffmpeg, os vídeos vão como estão: o Chromecast só mostra H.264 e VP8 (os .avi antigos podem dar só som).')}</div>`;
  }
  pop.innerHTML = h;
}

/** Monta o pedido para o servidor com o item atual (tempo, faixa de som e legendas do leitor). */
function corpoTransmitir(aparelhoId, alvo, inicio) {
  const corpo = { aparelho: aparelhoId, caminho: alvo.item.path, tipo: alvo.tipo, inicio: Math.max(0, inicio || 0) };
  if (alvo.tipo === 'video') {
    if (player.activeAudio !== '' && player.activeAudio != null) corpo.faixaAudio = Number(player.activeAudio) || 0;
    const sp = player.activeSubPath || '';
    if (sp.startsWith('embedded:')) {
      const idx = Number(sp.slice('embedded:'.length));
      const meta = (player.embeddedSubs || []).find((e) => e.subIndex === idx);
      corpo.legenda = { embutida: idx, nome: meta ? meta.label : tx('Legendas') };
    } else if (sp && sp.charAt(0) === '/') corpo.legendaCaminho = sp;
    else if (sp.startsWith('local:') && player.localSubVtt) { corpo.legendaTexto = player.localSubVtt; corpo.legendaNome = player.localSubName; }
    if (sp) {
      corpo.legendaAtraso = player.subOffset || 0;
      corpo.legendaEstilo = estiloLegendasTv();
    }
  }
  return corpo;
}

function tempoLocalAtual() {
  const el = player.el;
  if (!el) return 0;
  try { return el.id === 'vidEl' ? videoCompatTempo(el) : (el.currentTime || 0); } catch { return el.currentTime || 0; }
}

async function transmitirPara(aparelhoId) {
  const ap = cast.lista.find((a) => a.id === aparelhoId);
  const alvo = alvoTransmitir();
  if (!ap || !alvo) return;
  fecharPopTransmitir();
  const inicio = cast.ativo ? cast.tempo : (alvo.tipo === 'image' ? 0 : tempoLocalAtual());
  try {
    const r = await emCurso(tx('A ligar a «{}»', ap.nome), () => api('/_api/transmitir/iniciar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpoTransmitir(ap.id, alvo, inicio)),
    }), 'transmitir');
    entrarModoTransmitir(ap, alvo, r);
  } catch (e) {
    await janelaEscolha({ titulo: tx('Não foi possível transmitir'), texto: esc(e.message || String(e)), botoes: [{ id: 'ok', texto: 'OK', principal: true }] });
  }
}

function entrarModoTransmitir(ap, alvo, r) {
  cast.ativo = true;
  cast.aparelho = ap;
  cast.caminho = alvo.item.path;
  cast.tipo = alvo.tipo;
  cast.seq = r && r.seq || 0;
  cast.ultimoFim = 0;
  if (alvo.tipo !== 'image') {
    // O PC deixa de tocar (e de converter) enquanto a TV toca
    if (typeof videoCompatPararMedicao === 'function') videoCompatPararMedicao();
    const el = player.el;
    if (el) { el.pause(); el.removeAttribute('src'); el.load?.(); }
    clearVideoTracks();
  }
  aplicarEstadoTransmitir(r);
  desenharCapaTransmitir();
  clearInterval(cast.timer);
  cast.timer = setInterval(vigiarTransmitir, 1000);
}

/** Aviso por cima do leitor (ou barra no visor de fotos) enquanto transmite. */
function desenharCapaTransmitir() {
  document.querySelectorAll('.cast-capa').forEach((x) => x.remove());
  document.querySelectorAll('.player-stage.casting').forEach((x) => x.classList.remove('casting'));
  document.querySelectorAll('[data-cast-btn]').forEach((b) => b.classList.toggle('cast-on', cast.ativo));
  if (!cast.ativo) return;
  const nome = esc(cast.aparelho ? cast.aparelho.nome : '');
  const capa = document.createElement('div');
  capa.className = 'cast-capa' + (cast.tipo === 'image' ? ' barra' : (cast.tipo === 'audio' ? ' som' : ''));
  capa.onclick = (e) => e.stopPropagation();
  capa.ondblclick = (e) => e.stopPropagation();
  if (cast.tipo === 'image') {
    capa.innerHTML = `<span>${txH('📺 A transmitir para')} <b translate="no">${nome}</b></span><span class="cast-capa-btns"><button class="btn sm" onclick="transmitirImagemVizinha(-1)">${txH('◀ Anterior')}</button><button class="btn sm" onclick="transmitirImagemVizinha(1)">${txH('Seguinte ▶')}</button><button class="btn sm danger" onclick="transmitirParar(true)">${txH('⏹ Parar a transmissão')}</button></span>`;
    const alvo = document.querySelector('.standalone-viewer.show .sv-bd') || document.getElementById('pvBody');
    if (alvo) alvo.prepend(capa);
    return;
  }
  capa.innerHTML = `<div class="cast-capa-ico">📺</div><div>${txH('A transmitir para')} <b translate="no">${nome}</b></div><div class="cast-capa-est" id="castCapaEst"></div>${(cast.tipo === 'video' ? htmlEscolhasTransmitir() : '')}<button class="btn sm danger" onclick="transmitirParar(true)">${txH('⏹ Parar a transmissão')}</button>`;
  const palco = document.getElementById('videoStage') || document.querySelector('#pvBody .player-stage');
  if (palco) { palco.appendChild(capa); if (cast.tipo === 'video') palco.classList.add('casting'); }
  marcarEscolhasTransmitir();
  marcarMiniTransmitir();
}
/** Minileitor: «📺 Nome da TV» e ⏹ enquanto transmite (o ✕ fecha o leitor e a TV continua). */
function marcarMiniTransmitir() {
  const mp = document.getElementById('miniPlayer');
  if (!mp) return;
  const on = cast.ativo && (cast.tipo === 'audio' || cast.tipo === 'video');
  mp.classList.toggle('casting', on);
  const info = document.getElementById('mpCastInfo');
  if (info) info.textContent = on && cast.aparelho ? '📺 ' + cast.aparelho.nome : '';
}

/** Faixa de som e legendas da TV, à vista na capa (as mesmas do leitor: mudar recarrega na TV no mesmo ponto). */
function htmlEscolhasTransmitir() {
  const faixas = player.audioTracks || [];
  let h = '<div class="cast-escolhas">';
  if (faixas.length > 1) {
    h += `<label>${txH('🔊 Áudio')} <select class="vid-ov-sel" onchange="selectAudioTrack(this.value)">${faixas.map((a) => {
        const on = player.activeAudio === '' || player.activeAudio == null ? a.audioIndex === 0 : String(player.activeAudio) === String(a.audioIndex);
        return '<option value="' + a.audioIndex + '"' + (on ? ' selected' : '') + '>' + (a.default ? '★ ' : '') + esc(a.label) + '</option>';
      }).join('')}</select></label>`;
  }
  const sel = document.getElementById('subSelect');
  if (sel && sel.options.length > 1) {
    h += `<label>${txH('💬 Legendas')} <select class="vid-ov-sel" onchange="rememberSubChoice(this.value);selectSubtitle(this.value)">${sel.innerHTML}</select></label>`;
  }
  h += '</div>';
  // Copiar o innerHTML do menu não traz a opção escolhida: marca-a
  return h.replace('<select class="vid-ov-sel" onchange="rememberSubChoice', '<select class="vid-ov-sel" data-sub-cast onchange="rememberSubChoice');
}
function marcarEscolhasTransmitir() {
  const s = document.querySelector('select[data-sub-cast]');
  if (s && [...s.options].some((o) => o.value === (player.activeSubPath || ''))) s.value = player.activeSubPath || '';
}

const ESTADOS_TRANSMITIR = { 'a-ligar': tx('A ligar…'), 'a-preparar': tx('A preparar…'), 'a-carregar': tx('A carregar na TV…'), 'a-tocar': tx('A tocar'), pausa: tx('Em pausa'), parado: tx('Parado'), terminado: tx('Terminou'), desligado: tx('Ligação perdida') };

function aplicarEstadoTransmitir(r) {
  if (!r || !r.ativo) return;
  cast.estado = r.estado;
  cast.tempo = Number(r.tempo) || 0;
  cast.duracao = Number(r.duracao) || 0;
  cast.volume = typeof r.volume === 'number' && !isNaN(r.volume) ? r.volume : cast.volume;
  cast.mudo = !!r.mudo;
  if (cast.tipo === 'image') return;
  const a_tocar = r.estado === 'a-tocar' || r.estado === 'a-carregar' || r.estado === 'a-preparar';
  const set = (id, v) => { const x = document.getElementById(id); if (x) x.textContent = v; };
  const setVal = (id, v) => { const x = document.getElementById(id); if (x && document.activeElement !== x) x.value = v; };
  const ratio = cast.duracao > 0 ? Math.round((cast.tempo / cast.duracao) * 1000) : 0;
  for (const p of ['p', 'ov', 'mp']) { set(p + 'Cur', fmtTime(cast.tempo)); set(p + 'Dur', fmtTime(cast.duracao)); if (!cast.saltoTimer) setVal(p + 'Seek', ratio); }
  set('pPlayBtn', a_tocar ? '⏸ Pause' : '▶ Play');
  set('ovPlayBtn', a_tocar ? '⏸ Pause' : '▶ Play');
  set('winPlayBtn', a_tocar ? '⏸' : '▶');
  set('mpPlayBtn', a_tocar ? '⏸' : '▶');
  const muteIco = cast.mudo || cast.volume === 0 ? '🔇' : '🔊';
  set('pMuteBtn', muteIco); set('ovMuteBtn', muteIco);
  setVal('pVol', cast.mudo ? 0 : cast.volume); setVal('ovVol', cast.mudo ? 0 : cast.volume);
  if (typeof avisosCargaTransmitir === 'function') avisosCargaTransmitir(r);
  const est = document.getElementById('castCapaEst');
  if (est) {
    const partes = [ESTADOS_TRANSMITIR[r.estado] || '', r.convertido ? tx('Convertido para {} neste PC', r.convertido) : '', r.aviso || ''].filter(Boolean);
    est.textContent = partes.map((x) => (typeof i18n === 'function' ? tx(x) : x)).join(' · ');
  }
}

async function vigiarTransmitir() {
  if (!cast.ativo) { clearInterval(cast.timer); return; }
  let r;
  try { r = await api('/_api/transmitir/estado'); } catch { return; }
  if (!cast.ativo) return;
  if (!r.ativo) { sairModoTransmitir(false); return; }
  if (r.estado === 'desligado' || (r.erro && r.estado !== 'a-preparar')) {
    const msg = r.erro || tx('A ligação à TV foi perdida.');
    sairModoTransmitir(true);
    api('/_api/transmitir/comando', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'parar' }) }).catch(() => {});
    await janelaEscolha({ titulo: tx('Transmissão parada'), texto: esc(msg), botoes: [{ id: 'ok', texto: 'OK', principal: true }] });
    return;
  }
  aplicarEstadoTransmitir(r);
  // Faixa terminou na TV: a seguinte da lista (com Repetir e Aleatório)
  if (r.terminou && r.seq !== cast.ultimoFim && (cast.tipo === 'audio' || cast.tipo === 'video')) {
    cast.ultimoFim = r.seq;
    if (player.repeat === 'one') transmitirItem(player.playlist[player.index], 0);
    else playerNext(true);
  }
}

async function transmitirComando(acao, valor) {
  try {
    const r = await api('/_api/transmitir/comando', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao, valor }) });
    aplicarEstadoTransmitir(r);
    return r;
  } catch (e) { toast(tx('TV: {}', (e.message || e)), 4000); return null; }
}

function transmitirTocarPausa() {
  const a_tocar = cast.estado === 'a-tocar' || cast.estado === 'a-carregar';
  return transmitirComando(a_tocar ? 'pausa' : 'tocar');
}
function transmitirSaltar(t) {
  t = Math.max(0, cast.duracao ? Math.min(cast.duracao - 1, t) : t);
  cast.tempo = t;
  return emCurso(tx('A saltar na TV'), () => transmitirComando('saltar', t), 'transmitir-saltar');
}
/** A barra de tempo: espera que se largue (as conversões recomeçam a cada salto). */
function transmitirSaltarFracao(f) {
  clearTimeout(cast.saltoTimer);
  cast.saltoTimer = setTimeout(() => { cast.saltoTimer = null; transmitirSaltar(f * (cast.duracao || 0)); }, 450);
}
function transmitirVolume(v) {
  v = Math.max(0, Math.min(1, Number(v)));
  cast.volume = v;
  showVideoHud('🔊 ' + Math.round(v * 100) + '%');
  clearTimeout(cast.volTimer);
  cast.volTimer = setTimeout(() => transmitirComando('volume', v), 150);
}

/** Passa outro item (seguinte, anterior, outra faixa) para a TV. */
async function transmitirItem(it, inicio) {
  if (!cast.ativo || !it) return;
  const alvo = { tipo: player.kind || cast.tipo, item: it };
  cast.caminho = it.path;
  cast.tempo = inicio || 0;
  try {
    const r = await emCurso(tx('A passar «{}» para a TV', it.name), () => api('/_api/transmitir/iniciar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpoTransmitir(cast.aparelho.id, alvo, inicio || 0)),
    }), 'transmitir');
    cast.seq = r.seq || cast.seq;
    aplicarEstadoTransmitir(r);
    desenharCapaTransmitir();
  } catch (e) {
    toast(tx('TV: {}', (e.message || e)), 5000);
  }
}

/** Chamado pelo leitor (loadCurrentMedia) quando muda de item com a transmissão ligada. */
async function transmitirItemAtual(it) {
  // ⤢ da barra: o leitor volta a abrir-se sobre o que a TV já está a tocar (não recomeça)
  const retomar = cast.retomar === it.path;
  cast.retomar = '';
  if (player.kind === 'video') {
    cast.aEscolherLegendas = true;
    try { await discoverSubtitles(it.path); } finally { cast.aEscolherLegendas = false; }
  }
  if (retomar) {
    try { aplicarEstadoTransmitir(await api('/_api/transmitir/estado')); } catch {}
    desenharCapaTransmitir();
    return;
  }
  if (player.playlist[player.index] === it) await transmitirItem(it, 0);
}

// ---- Menu CC → TV: tamanho, cor e fundo mudam na hora; posição e atraso recarregam no mesmo ponto ----
function estiloLegendasTv() {
  return { tamanho: player.subSizeRem, cor: player.subColor, fundo: player.subBg, linha: player.subLine };
}
function transmitirEstiloLegendas() {
  if (!cast.ativo || cast.tipo !== 'video' || !player.activeSubPath) return;
  clearTimeout(cast.estiloTimer);
  cast.estiloTimer = setTimeout(() => transmitirComando('estiloLegendas', estiloLegendasTv()), 250);
}
function transmitirLegendasRecarregar() {
  if (!cast.ativo || cast.tipo !== 'video' || !player.activeSubPath) return;
  clearTimeout(cast.recarregarTimer);
  cast.recarregarTimer = setTimeout(transmitirRecarregar, 900); // espera que se acabe de carregar em +/−
}

/** Legenda ou faixa de som trocada no leitor: recarrega na TV no mesmo ponto. */
function transmitirRecarregar() {
  if (!cast.ativo || cast.aEscolherLegendas) return;
  const it = player.playlist[player.index];
  if (it) transmitirItem(it, cast.tempo);
}

async function transmitirParar(retomarNoPc) {
  const t = cast.tempo;
  const eraMedia = cast.tipo === 'audio' || cast.tipo === 'video';
  sairModoTransmitir(false);
  try { await api('/_api/transmitir/comando', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'parar' }) }); } catch {}
  // Volta a tocar no PC, no ponto onde a TV ia
  if (retomarNoPc && eraMedia && player.kind && player.playlist[player.index]) {
    await loadCurrentMedia();
    const el = player.el;
    if (el && t > 1) {
      const ir = () => { try { if (player.compat && el.id === 'vidEl') videoCompatSaltar(t); else el.currentTime = t; } catch {} };
      if (el.readyState >= 1) ir(); else el.addEventListener('loadedmetadata', ir, { once: true });
    }
  }
}

function sairModoTransmitir() {
  cast.ativo = false;
  cast.aparelho = null;
  clearInterval(cast.timer);
  clearTimeout(cast.saltoTimer); cast.saltoTimer = null;
  desenharCapaTransmitir();
  fecharPopTransmitir();
  marcarMiniTransmitir();
}

// ---- Visor de imagens: fila com as imagens da lista onde se abriu (pasta ou separador «Imagens») ----
// A fila guarda só os caminhos (2000 fotos são 2000 textos, nada pesa); só se pré-carregam as vizinhas.
const visorImg = { lista: [], i: 0 };
function prepararFilaImagens(caminho) {
  const lista = (state.items || []).filter((x) => x.type === 'file' && x.category === 'image').map((x) => x.path);
  visorImg.lista = lista.includes(caminho) ? lista : [caminho];
  visorImg.i = Math.max(0, visorImg.lista.indexOf(caminho));
  window.__teldraFilaImagens = visorImg.lista; // a janela própria do visor lê-a por window.opener
}
/** Janela própria: a fila vem do painel que a abriu; sem ele, as imagens da pasta. */
async function filaImagensDaJanela(caminho) {
  let lista = null;
  try { const f = window.opener && window.opener.__teldraFilaImagens; if (Array.isArray(f) && f.includes(caminho)) lista = f.slice(); } catch {}
  if (!lista) {
    const pasta = caminho.replace(/\/[^/]*$/, '') || '/';
    try {
      const r = await api('/_api/list?path=' + encodeURIComponent(pasta));
      lista = (r.items || []).filter((x) => x.type === 'file' && x.category === 'image').map((x) => x.path);
    } catch {}
    if (!lista || !lista.includes(caminho)) lista = [caminho];
  }
  visorImg.lista = lista;
  visorImg.i = Math.max(0, lista.indexOf(caminho));
  atualizarContadorImagens();
  preCarregarVizinhas();
}
function visorImagemAberto() {
  if (player.kind) return false;
  return !!(document.querySelector('.standalone-viewer.show .img-visor') || document.querySelector('#previewModal.show .img-visor'));
}
/** ◀/▶ (botões, setas do teclado ou a barra da TV): imagem anterior/seguinte da fila. */
async function visorImagem(passo) {
  const n = visorImg.lista.length;
  if (n < 2) return;
  visorImg.i = (visorImg.i + passo + n) % n;
  cast.imgAtual = visorImg.lista[visorImg.i];
  mostrarImagemLocal(cast.imgAtual);
  preCarregarVizinhas();
  if (cast.ativo && cast.tipo === 'image') {
    try {
      await emCurso(tx('A passar a foto para a TV'), () => api('/_api/transmitir/iniciar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aparelho: cast.aparelho.id, caminho: cast.imgAtual, tipo: 'image', inicio: 0 }),
      }), 'transmitir');
      cast.caminho = cast.imgAtual;
    } catch (e) { toast(tx('TV: {}', (e.message || e)), 5000); }
  }
}
function transmitirImagemVizinha(passo) { return visorImagem(passo); }
function preCarregarVizinhas() {
  const n = visorImg.lista.length;
  if (n < 2) return;
  for (const d of [1, -1]) {
    const c = visorImg.lista[(visorImg.i + d + n) % n];
    if (/\.(heic|heif|tiff?)$/i.test(c)) continue; // o navegador não as mostra
    const im = new Image(); im.decoding = 'async'; im.src = encPath(c);
  }
}
function atualizarContadorImagens() {
  const n = visorImg.lista.length;
  document.querySelectorAll('.img-visor').forEach((v) => v.classList.toggle('so-uma', n < 2));
  document.querySelectorAll('.img-contador').forEach((x) => { x.textContent = n > 1 ? (visorImg.i + 1) + '/' + n : ''; });
}
/** HTML do visor: a imagem com ‹ › por cima. */
function htmlVisorImagem(caminho, classeImg) {
  return `<div class="img-visor${(visorImg.lista.length < 2 ? ' so-uma' : '')}"><img${(classeImg ? ' class="' + classeImg + '"' : '')} src="${encPath(caminho)}" alt=""><button class="img-nav esq" onclick="event.stopPropagation();visorImagem(-1)" title="${txH('Anterior (←)')}">‹</button><button class="img-nav dir" onclick="event.stopPropagation();visorImagem(1)" title="${txH('Seguinte (→)')}">›</button><span class="img-contador"></span></div>`;
}
/** Troca a foto mostrada no visor (janela própria ou janela interna). */
function mostrarImagemLocal(caminho) {
  const nome = caminho.split('/').pop();
  const img = document.querySelector('.standalone-viewer.show .sv-bd img') || document.querySelector('#pvBody img.preview-media');
  atualizarContadorImagens();
  if (img) img.src = encPath(caminho);
  const t = document.querySelector('.standalone-viewer.show .sv-hd b');
  if (t) t.textContent = '📄 ' + nome;
  if (document.getElementById('previewModal').classList.contains('show')) document.getElementById('pvTitle').textContent = nome;
  if (document.body.classList.contains('standalone-win')) document.title = nome + ' — Teldra';
}

// Fechar o leitor ou o visor no ✕ NÃO para a TV (pedido do Bruno, 11/12): a transmissão continua e o
// painel mostra a barra «A transmitir para…» com Pausa, Parar e ⤢ (volta a abrir o leitor no mesmo ponto).
// O ⏹ do leitor e o «Parar a transmissão» é que param a TV.
function transmitirLargar() {
  sairModoTransmitir();
  barraTransmitirVigiar(true);
}
const barraCast = { timer: null, r: null };
function barraTransmitirVigiar(ja) {
  if (document.body.classList.contains('standalone-win')) return;
  clearTimeout(barraCast.timer);
  barraCast.timer = setTimeout(barraTransmitirAtualizar, ja ? 300 : (barraCast.r ? 1500 : 4000));
}
async function barraTransmitirAtualizar() {
  let r = null;
  if (!cast.ativo) { try { r = await api('/_api/transmitir/estado'); } catch {} }
  barraCast.r = !cast.ativo && r && r.ativo ? r : null;
  desenharBarraTransmitir();
  barraTransmitirVigiar();
}
function desenharBarraTransmitir() {
  let b = document.getElementById('castBar');
  const r = barraCast.r;
  const content = document.getElementById('content');
  if (!r) { if (b) b.remove(); if (content) content.classList.remove('has-castbar'); return; }
  if (!b) { b = document.createElement('div'); b.id = 'castBar'; b.className = 'cast-bar'; document.body.appendChild(b); }
  if (content) content.classList.add('has-castbar');
  const media = r.tipo === 'audio' || r.tipo === 'video';
  const aTocar = r.estado === 'a-tocar' || r.estado === 'a-carregar' || r.estado === 'a-preparar';
  const ic = r.tipo === 'video' ? '🎬' : (r.tipo === 'audio' ? '🎵' : '🖼️');
  const nome = r.nome || String(r.caminho || '').split('/').pop();
  const tempo = media && r.duracao ? ' · ' + fmtTime(r.tempo) + ' / ' + fmtTime(r.duracao) : '';
  b.innerHTML = '<span class="cast-bar-ico">' + ICONE_CAST + '</span>'
    + '<div class="cast-bar-txt"><b translate="no">' + ic + ' ' + esc(nome) + '</b>'
    + '<span>' + esc(tx('A transmitir para')) + ' <b translate="no">' + esc(r.aparelho ? r.aparelho.nome : '') + '</b>' + tempo + '</span></div>'
    + (r.carga !== null && r.carga !== undefined
      ? '<span class="cast-bar-carga">⏳ ' + esc(tx('A carregar… {}%', String(r.carga))) + '</span><button class="btn sm primary" onclick="barraTransmitirContinuarJa()">' + esc(tx('Continuar já')) + '</button>'
      : '')
    + (media ? '<button class="p-btn" onclick="barraTransmitirTocarPausa()" title="' + esc(tx('Pausa / continuar')) + '">' + (aTocar ? '⏸' : '▶') + '</button>' : '')
    + '<button class="p-btn" onclick="barraTransmitirAbrir()" title="' + esc(tx('Abrir no leitor')) + '">⤢</button>'
    + '<button class="p-btn cast-bar-parar" onclick="barraTransmitirParar()" title="' + esc(tx('Parar a transmissão')) + '">⏹</button>';
}
async function barraTransmitirTocarPausa() {
  const r = barraCast.r; if (!r) return;
  const aTocar = r.estado === 'a-tocar' || r.estado === 'a-carregar';
  try {
    const n = await api('/_api/transmitir/comando', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: aTocar ? 'pausa' : 'tocar' }) });
    if (n && n.ativo) { barraCast.r = n; desenharBarraTransmitir(); }
  } catch (e) { toast(tx('TV: {}', (e.message || e)), 4000); }
}
async function barraTransmitirContinuarJa() {
  try {
    const n = await api('/_api/transmitir/comando', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'continuarJa' }) });
    if (n && n.ativo) { barraCast.r = n; desenharBarraTransmitir(); }
  } catch (e) { toast(tx('TV: {}', (e.message || e)), 4000); }
}
async function barraTransmitirParar() {
  barraCast.r = null; desenharBarraTransmitir();
  try { await api('/_api/transmitir/comando', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'parar' }) }); } catch {}
}
/** ⤢ na barra: abre o leitor (ou o visor) e retoma o comando da mesma transmissão, sem a recomeçar. */
async function barraTransmitirAbrir() {
  const r = barraCast.r; if (!r) return;
  const nome = String(r.caminho || '').split('/').pop();
  const it = (state.items || []).find((x) => x.path === r.caminho) || { path: r.caminho, name: nome, type: 'file', category: r.tipo, size: 0 };
  barraCast.r = null; desenharBarraTransmitir();
  if (player.kind || cast.imgAtual) stopPlayer(); // o leitor local (que não transmite) dá lugar ao da TV
  cast.ativo = true; cast.aparelho = r.aparelho; cast.caminho = r.caminho; cast.tipo = r.tipo;
  cast.seq = r.seq || 0; cast.ultimoFim = 0; cast.retomar = r.caminho;
  aplicarEstadoTransmitir(r);
  clearInterval(cast.timer); cast.timer = setInterval(vigiarTransmitir, 1000);
  if (r.tipo === 'image') {
    cast.retomar = '';
    prepararFilaImagens(it.path);
    openInternalModalFallback(it);
    desenharCapaTransmitir();
  } else {
    await startMediaPlayer(it);
  }
}
// ---- Abrir outro ficheiro durante uma transmissão: vai para a TV ----
function transmissaoEmCurso() { return cast.ativo || !!barraCast.r; }
/** Chamado ao abrir um vídeo/música: se a TV está a transmitir (leitor fechado, só a barra), retoma o comando
 *  dela para o ficheiro novo ir para lá. Um aparelho só de som (Nest Mini) não recebe vídeos: esses tocam aqui. */
async function transmitirAdotarParaAbrir(item) {
  if (cast.ativo || !item || (item.category !== 'video' && item.category !== 'audio')) return;
  let r = null;
  try { r = await api('/_api/transmitir/estado'); } catch {}
  if (!r || !r.ativo || !r.aparelho || cast.ativo) return;
  const conhecido = (cast.lista || []).find((a) => a.id === r.aparelho.id);
  if (item.category === 'video' && conhecido && !conhecido.video) return;
  barraCast.r = null; desenharBarraTransmitir();
  // O que estiver a tocar neste PC para (a TV fica com o ficheiro novo)
  if (player.el) { try { player.el.pause(); } catch {} }
  if (typeof videoCompatPararMedicao === 'function') videoCompatPararMedicao();
  cast.ativo = true; cast.aparelho = r.aparelho; cast.caminho = r.caminho; cast.tipo = item.category;
  cast.seq = r.seq || 0; cast.ultimoFim = 0; cast.retomar = '';
  aplicarEstadoTransmitir(r);
  clearInterval(cast.timer); cast.timer = setInterval(vigiarTransmitir, 1000);
}
/** Clique direito → «Reproduzir neste PC»: toca aqui e a TV continua com o que tinha. */
function reproduzirNestePc(idx) {
  const it = state.items[idx];
  if (!it) return;
  if (cast.ativo) {
    transmitirLargar();
    stopPlayer();
  }
  startMediaPlayer(it, { local: true });
}

if (!new URLSearchParams(location.search).get('popup')) barraTransmitirVigiar(true);
