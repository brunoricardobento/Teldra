// ==================== VÍDEOS QUE O NAVEGADOR NÃO LÊ ====================
// Degraus: 1) direto; 2) remux sem converter (ffmpeg -c copy para MP4 fragmentado ou WebM),
// convertendo só o áudio se for preciso (leve); 3) conversão do vídeo (H.264 ou VP8), que pesa no processador.
// O degrau escolhe-se com o ffprobe (servidor) e o canPlayType (navegador), sem esperar que falhe.
// Em modo adaptado o stream não tem duração própria: player.compat guarda o início e a duração real.

const COMPAT_CODEC_V = {
  h264: ['video/mp4; codecs="avc1.640028"', 'mp4'],
  hevc: ['video/mp4; codecs="hvc1.1.6.L120.90"', 'mp4'],
  av1: ['video/mp4; codecs="av01.0.08M.08"', 'mp4'],
  vp9: ['video/webm; codecs="vp9"', 'webm'],
  vp8: ['video/webm; codecs="vp8"', 'webm'],
};
const COMPAT_CODEC_A = {
  aac: { mp4: 'audio/mp4; codecs="mp4a.40.2"' },
  mp3: { mp4: 'audio/mp4; codecs="mp3"' },
  opus: { mp4: 'audio/mp4; codecs="opus"', webm: 'audio/webm; codecs="opus"' },
  flac: { mp4: 'audio/mp4; codecs="flac"' },
  vorbis: { webm: 'audio/webm; codecs="vorbis"' },
  ac3: { mp4: 'audio/mp4; codecs="ac-3"' },
  eac3: { mp4: 'audio/mp4; codecs="ec-3"' },
};

function podeTocar(mime) {
  const v = document.createElement('video');
  return !!mime && v.canPlayType(mime) !== '';
}

/** Decide o degrau a partir do ffprobe. Devolve null se o direto serve. */
function escolherDegrau(info, audioIndex = 0) {
  if (!info || !info.ok || !info.video) return null;
  const vc = info.video.codec;
  const fmt = info.format || '';
  const aud = (info.audio || [])[audioIndex] || (info.audio || [])[0] || null;
  const vInfo = COMPAT_CODEC_V[vc];
  const videoOk = !!vInfo && podeTocar(vInfo[0]) && !/10le|12le/.test(info.video.pixFmt || '');
  const contentor = /webm/.test(fmt) ? 'webm' : (/mp4|mov/.test(fmt) ? 'mp4' : 'outro');
  const alvo = videoOk ? vInfo[1] : (podeTocar(COMPAT_CODEC_V.h264[0]) ? 'mp4' : 'webm');
  const audioOkEm = (f) => !aud || !!(COMPAT_CODEC_A[aud.codec] && podeTocar(COMPAT_CODEC_A[aud.codec][f]));
  const audioConv = alvo === 'webm' ? 'opus' : 'aac';
  if (videoOk) {
    const contentorOk = contentor === alvo || (contentor === 'mp4' && alvo === 'mp4');
    if (contentorOk && audioOkEm(alvo) && audioIndex === 0) return null; // direto
    return { tipo: 'remux', fmt: alvo, v: 'copy', a: aud ? (audioOkEm(alvo) ? 'copy' : audioConv) : 'none' };
  }
  return { tipo: 'conversao', fmt: alvo, v: alvo === 'mp4' ? 'h264' : 'vp8', a: aud ? audioConv : 'none' };
}

function urlCompat(path, d, start, audioIndex, vc) {
  return '/_api/video-compat?path=' + encodeURIComponent(path) + '&fmt=' + d.fmt + '&v=' + d.v + '&a=' + d.a
    + '&audio=' + (audioIndex || 0) + '&start=' + (start || 0).toFixed(3) + '&vc=' + encodeURIComponent(vc || '');
}

function mostrarAvisoVideo(texto) {
  if (pipSis) restoreMediaModal(); // o aviso tem botões: precisa do painel
  const st = elLeitor('videoStage');
  if (!st) { toast(texto, 9000); return; }
  let box = elLeitor('vidAviso');
  if (!box) {
    box = document.createElement('div');
    box.id = 'vidAviso';
    box.onclick = (e) => e.stopPropagation();
    box.ondblclick = (e) => e.stopPropagation();
    box.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:80%;background:rgba(0,0,0,.82);color:#fff;padding:14px 16px;border-radius:10px;font-size:13px;line-height:1.5;z-index:5;text-align:center';
    st.appendChild(box);
  }
  box.innerHTML = texto;
  descongelarImagem();
}
function limparAvisoVideo() { const b = elLeitor('vidAviso'); if (b) b.remove(); }

/** Ao recomeçar o vídeo noutro ponto, a última imagem fica à vista até haver uma nova (senão parecia fechar e abrir). */
function congelarImagem(v) {
  const st = elLeitor('videoStage');
  if (!st || !v.videoWidth || v.readyState < 2) return; // já há uma congelada, ou ainda não há imagem
  descongelarImagem();
  try {
    const c = document.createElement('canvas');
    c.id = 'vidCongelado';
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    c.style.cssText = 'position:absolute;left:' + v.offsetLeft + 'px;top:' + v.offsetTop + 'px;width:' + v.offsetWidth + 'px;height:' + v.offsetHeight + 'px;object-fit:contain;pointer-events:none;z-index:1';
    v.insertAdjacentElement('afterend', c);
  } catch {}
}
function descongelarImagem() { const c = elLeitor('vidCongelado'); if (c) c.remove(); }
function limparAvisoVideo() { const b = elLeitor('vidAviso'); if (b) b.remove(); }

/** Chamado ao abrir um vídeo: sonda em paralelo com o arranque direto e troca de degrau se for preciso. */
async function videoCompatIniciar(it, el) {
  player.compat = null;
  player.mediaInfo = null;
  limparAvisoVideo();
  descongelarImagem();
  const caminho = it.path;
  let info = null;
  try { info = await api('/_api/media-info?path=' + encodeURIComponent(caminho)); } catch {}
  if (player.playlist[player.index] !== it) return; // entretanto mudou de vídeo
  player.mediaInfo = info;
  const d = escolherDegrau(info);
  if (!d || !info.ffmpeg) return;
  // Se o navegador já está a tocar bem (só o contentor é estranho, ex.: MKV), não interrompe
  if (d.tipo === 'remux' && d.a === 'copy' && el.readyState >= 2 && el.videoWidth > 0 && !el.error) return;
  if (tocaDiretoNoutraFaixa(caminho, d, info)) return;
  videoCompatAplicar(d, el.currentTime || 0, true);
}

/**
 * Disco secundário do painel: se o navegador lê outra faixa de som, o vídeo toca direto com ela, como sempre tocou
 * (saltos imediatos). As outras faixas escolhem-se no menu do áudio e passam pelo vídeo adaptado.
 */
function tocaDiretoNoutraFaixa(caminho, d, info) {
  return /^\/_disco\//.test(caminho) && !!d && d.tipo === 'remux' && ((info && info.audio) || []).some((a) => COMPAT_CODEC_A[a.codec] && podeTocar(COMPAT_CODEC_A[a.codec][d.fmt]));
}

async function videoCompatAplicar(d, start, autoplay, audioIndex) {
  const v = elLeitor('vidEl');
  const it = player.playlist[player.index];
  if (!v || !it) return;
  const info = player.mediaInfo || {};
  // Converter pesa: antes, pergunta (ou usa a escolha guardada). Saltos dentro da mesma conversão não perguntam.
  if (d.tipo === 'conversao' && !d.confirmado && !(player.compat && player.compat.tipo === 'conversao')) {
    return videoCompatPerguntar(d, start, autoplay, audioIndex);
  }
  const ai = audioIndex != null ? audioIndex : (player.compat ? player.compat.audioIndex : 0);
  const duracao = info.duration || (player.compat ? player.compat.duracao : (isFinite(v.duration) ? v.duration : 0)) || 0;
  const meu = player.compat = { ...d, inicio: start || 0, duracao, audioIndex: ai, espera: true, tocar: !!autoplay };
  limparAvisoVideo();
  congelarImagem(v);
  // Sem converter a imagem, o vídeo só pode recomeçar numa imagem completa, que pode estar segundos antes do ponto
  // pedido. Pergunta-se onde é, para o relógio e as legendas contarem daí.
  if (d.v === 'copy' && start > 0.5) {
    try { v.pause(); } catch {}
    try { const r = await api('/_api/video-ponto?path=' + encodeURIComponent(it.path) + '&start=' + start.toFixed(3)); if (r.inicio >= 0 && r.inicio <= start) meu.inicio = r.inicio; } catch {}
    if (player.compat !== meu || player.playlist[player.index] !== it) return; // entretanto saltou outra vez ou mudou de vídeo
    if (!v.paused) autoplay = true; // carregou em Play durante a espera
  }
  start = meu.inicio;
  meu.espera = false;
  limparAvisoVideo();
  soltarFalas();
  v.src = urlCompat(it.path, d, start, ai, info.video && info.video.codec);
  v.addEventListener('loadeddata', descongelarImagem, { once: true });
  posicionarLegendas();
  acompanharSaltoLegendas();
  v.playbackRate = player.speed || 1;
  if (autoplay) v.play().catch(() => {});
  videoCompatMedir(v, it); // vê se a reprodução acompanha (conversão, ligação ou descodificação)
  if (!videoCompatAplicar._avisado || videoCompatAplicar._avisado !== it.path) {
    videoCompatAplicar._avisado = it.path;
    const cod = info.video ? info.video.codec.toUpperCase() : '';
    toast(d.tipo === 'remux'
      ? tx('Vídeo adaptado ao navegador sem conversão{}.', (d.a === 'aac' || d.a === 'opus' ? tx(' (só o áudio é convertido)') : ''))
      : tx('Este navegador não lê {}: a converter em direto. É pesado: num PC fraco o vídeo pode engasgar.', cod), 6000);
  }
}

/** Erro do <video>: se ainda não estamos em modo adaptado, tenta o degrau certo ou explica porquê. */
async function videoCompatErro(el) {
  if (player.kind !== 'video' || el.id !== 'vidEl') return;
  const it = player.playlist[player.index];
  if (!it) return;
  let info = player.mediaInfo;
  if (!info) {
    try { info = await api('/_api/media-info?path=' + encodeURIComponent(it.path)); player.mediaInfo = info; }
    catch (e) {
      // Sem resposta (Teldra parado) ou com um erro do servidor, o problema não é o codec: não o culpar.
      if (player.playlist[player.index] !== it) return;
      return mostrarAvisoVideo(e && e.data
        ? `${txH('⚠️ Não foi possível abrir este vídeo.')}<br><small>${esc(tx(e.message))}</small>`
        : `${txH('⚠️ O Teldra não está a responder.')}<br><small>${txH('O problema não é do vídeo. Feche esta janela e abra o Teldra outra vez pelo atalho.')}</small>`);
    }
  }
  const cod = info && info.video ? info.video.codec.toUpperCase() : tx('deste vídeo');
  if (player.compat) {
    if (player.compat.tipo === 'remux' && info && info.ffmpeg) {
      // O remux não chegou: último degrau, converter
      const alvo = podeTocar(COMPAT_CODEC_V.h264[0]) ? 'mp4' : 'webm';
      return videoCompatAplicar({ tipo: 'conversao', fmt: alvo, v: alvo === 'mp4' ? 'h264' : 'vp8', a: (info.audio || []).length ? (alvo === 'mp4' ? 'aac' : 'opus') : 'none' }, videoCompatTempo(el), true);
    }
    return mostrarAvisoVideo(`${txH('⚠️ Não foi possível adaptar este vídeo ao navegador.')}<br><small>${txH('Vê o registo do servidor (servidor-err.log) para o erro do ffmpeg.')}</small><br><br><button class="btn sm primary" onclick="abrirAtualNoSistema()">${txH('↗ Abrir no programa do sistema')}</button>`);
  }
  if (info && info.ffmpeg) {
    const d = escolherDegrau(info) || { tipo: 'remux', fmt: 'mp4', v: 'copy', a: 'aac' };
    return videoCompatAplicar(d, 0, true);
  }
  if (prefVideoNaoLido() === 'sistema') return videoAbrirNoSistemaEFechar(it);
  mostrarAvisoVideo(`${txH('Este navegador não consegue ler o vídeo (codec {}).', esc(cod))}<br>${txH('O recomendado é abrir no programa do sistema (o VLC, se estiver instalado).')}<br><small>${txH('Converter no painel precisa do')} <b>ffmpeg</b> ${txH('e é pesado: num PC fraco o vídeo pode engasgar.')}</small><br><br><button class="btn sm primary" onclick="abrirAtualNoSistema()">${txH('↗ Abrir no programa do sistema')}</button> <button class="btn sm" onclick="definirPrefVideoNaoLido('sistema');videoAbrirNoSistemaEFechar(player.playlist[player.index])" title="${txH('Muda-se em Definições → Discos & Arranque')}">${txH('Abrir sempre no programa do sistema')}</button>`);
}

/** Escolha guardada «programa do sistema»: abre logo fora e fecha o leitor, sem avisos no painel. */
function videoAbrirNoSistemaEFechar(it) {
  if (!it) return;
  try { if (player.el) player.el.pause(); } catch {}
  abrirNoSistema(it.path, { media: true });
  closePreview();
}

// ==================== MEDIR SE A REPRODUÇÃO ACOMPANHA ====================
// Vale para todos os vídeos do painel (direto, adaptado ou convertido). Duas medidas, numa janela de
// 20 s de reprodução pedida (o tempo em pausa, com o painel escondido ou logo a seguir ao arranque não conta):
//  - o vídeo andou menos de 80% do tempo pedido (fica parado à espera: conversão ou ligação lentas);
//  - o navegador deitou fora mais de 15% das imagens (descodificar não acompanha: a imagem atrasa-se do som).
// Se falhar, pausa e propõe o programa do sistema (VLC, Celluloid, mpv…), com «Continuar mesmo assim».
const MEDIR_JANELA_S = 20;
const MEDIR_MIN_RACIO = 0.8;
const MEDIR_MAX_PERDIDAS = 0.15;
function videoCompatPararMedicao() { clearInterval(videoCompatMedir._t); videoCompatMedir._t = null; }
function videoCompatMedir(v, it) {
  videoCompatPararMedicao();
  if (!v || !it || videoCompatMedir._ignorar === it.path) return; // «Continuar mesmo assim» neste vídeo
  const compat = player.compat;
  const qual = () => { try { const q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality(); return q ? { tot: q.totalVideoFrames || 0, perd: q.droppedVideoFrames || 0 } : null; } catch { return null; } };
  let arrancou = false, pedido = 0, andou = 0, ultT = null, ultRel = 0, q0 = null;
  const novaJanela = () => { pedido = 0; andou = 0; q0 = qual(); };
  videoCompatMedir._t = setInterval(() => {
    const atual = elLeitor('vidEl');
    if (atual !== v || player.compat !== compat || player.playlist[player.index] !== it || player.kind !== 'video') return videoCompatPararMedicao();
    const agora = performance.now() / 1000;
    if (!arrancou) { if (v.currentTime > 1 && !v.paused) { arrancou = true; ultT = v.currentTime; ultRel = agora; novaJanela(); } return; } // o arranque não conta
    const dtRel = agora - ultRel, dtVid = v.currentTime - ultT;
    ultRel = agora; ultT = v.currentTime;
    if (v.paused || v.ended || dtVid < 0 || document.hidden) { if (dtVid < 0 || document.hidden) novaJanela(); return; } // pausa, salto ou painel escondido
    pedido += dtRel * (v.playbackRate || 1);
    andou += dtVid;
    if (pedido < MEDIR_JANELA_S) return;
    const q1 = qual();
    const imagens = q0 && q1 ? q1.tot - q0.tot : 0;
    const perdidas = imagens > 100 ? (q1.perd - q0.perd) / imagens : 0;
    const parado = andou / pedido < MEDIR_MIN_RACIO;
    if (!parado && perdidas <= MEDIR_MAX_PERDIDAS) return novaJanela(); // acompanha
    videoCompatPararMedicao();
    const converte = !!(compat && compat.tipo === 'conversao');
    const t = videoCompatTempo(v);
    if (converte) { try { v.pause(); v.removeAttribute('src'); v.load?.(); } catch {} } // fecha o pedido: o servidor para o ffmpeg
    else { try { v.pause(); } catch {} }
    videoCompatMedir._parado = { compat, t, it, converte };
    const porque = converte
      ? `${txH('Este PC não consegue converter este vídeo a tempo')}<br><small>${txH('(a conversão fica atrás do vídeo; o processador ou a ligação não chegam).')}</small>`
      : parado
        ? `${txH('O vídeo está sempre a parar à espera de dados')}<br><small>${txH('(a ligação ou o disco não chegam para o ver no painel).')}</small>`
        : `${txH('O painel não consegue mostrar este vídeo a tempo')}<br><small>${txH('(perdeu {}% das imagens: a imagem atrasa-se em relação ao som). Um programa dedicado usa melhor a placa gráfica.', Math.round(perdidas * 100))}</small>`;
    mostrarAvisoVideo(`${porque}<br><br><button class="btn sm primary" onclick="abrirAtualNoSistema()">${txH('↗ Abrir no programa do sistema')}</button> <button class="btn sm" onclick="videoCompatContinuarLento()">${txH('Continuar mesmo assim')}</button>`);
  }, 2000);
}
function videoCompatContinuarLento() {
  const p = videoCompatMedir._parado;
  if (!p || player.playlist[player.index] !== p.it) return;
  videoCompatMedir._ignorar = p.it.path;
  limparAvisoVideo();
  if (!p.converte) { try { player.el.play().catch(() => {}); } catch {} return; }
  const c = p.compat;
  player.compat = null; // recomeça a conversão no ponto onde parou
  videoCompatAplicar({ tipo: c.tipo, fmt: c.fmt, v: c.v, a: c.a, confirmado: true }, p.t, true, c.audioIndex);
}

function videoCompatTempo(el) { return player.compat && player.compat.espera ? player.compat.inicio : (player.compat ? player.compat.inicio : 0) + ((el && el.currentTime) || 0); }
function videoCompatDuracao(el) {
  if (player.compat && player.compat.duracao) return player.compat.duracao;
  return (el && isFinite(el.duration)) ? el.duration : 0;
}
/** Avançar/recuar em modo adaptado: recomeça o stream nesse ponto. */
function videoCompatSaltar(alvo) {
  const v = elLeitor('vidEl');
  if (!player.compat || !v) return false;
  const dur = videoCompatDuracao(v) || alvo;
  const t = Math.max(0, Math.min(dur - 1, alvo));
  // Ao arrastar a barra chegam muitos pedidos: só recomeça o stream quando o utilizador para
  clearTimeout(videoCompatSaltar._t);
  const tocar = player.compat.espera ? player.compat.tocar : !v.paused;
  videoCompatSaltar._t = setTimeout(() => {
    if (!player.compat) return;
    videoCompatAplicar({ tipo: player.compat.tipo, fmt: player.compat.fmt, v: player.compat.v, a: player.compat.a }, t, tocar);
  }, 350);
  return true;
}

// ==================== ABRIR NO PROGRAMA DO SISTEMA ====================
// Vídeo/áudio: se houver VLC, abre nele pelo endereço local (sem precisar do disco montado).
// Sem VLC, ou outro tipo de ficheiro: abre pelo disco montado com o programa associado; se o disco
// não estiver montado, propõe montá-lo. Os ficheiros cifrados funcionam nos dois caminhos (o servidor decifra).

const PREF_VIDEO_NAO_LIDO = 'tdd_video_nao_lido'; // perguntar | sistema | converter
function prefVideoNaoLido() { try { return localStorage.getItem(PREF_VIDEO_NAO_LIDO) || 'perguntar'; } catch { return 'perguntar'; } }
function definirPrefVideoNaoLido(v) { try { localStorage.setItem(PREF_VIDEO_NAO_LIDO, v); } catch {} }

/** Janela simples com botões. Resolve com { escolha, lembrar }; escolha é null se fechar. */
function janelaEscolha({ titulo, texto, botoes, lembrar }) {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg show';
    bg.style.zIndex = '130';
    bg.innerHTML = '<div class="modal" style="max-width:480px"><div class="modal-hd"><h3></h3><button class="btn sm" data-x>✕</button></div>'
      + '<div style="padding:14px 16px;font-size:13px;line-height:1.55" data-txt></div>'
      + (lembrar ? `<label style="display:flex;gap:8px;align-items:center;padding:0 16px 6px;font-size:12.5px;color:var(--muted)"><input type="checkbox" data-lembrar> ${txH('Lembrar a minha escolha (muda-se em Definições → Discos & Arranque)')}</label>` : '')
      + '<div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;padding:10px 16px 14px" data-bt></div></div>';
    bg.querySelector('h3').textContent = titulo;
    bg.querySelector('[data-txt]').innerHTML = texto;
    const tecla = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); fim(null); } };
    function fim(escolha) {
      const caixa = bg.querySelector('[data-lembrar]');
      bg.remove();
      document.removeEventListener('keydown', tecla, true);
      resolve({ escolha, lembrar: !!(caixa && caixa.checked) });
    }
    document.addEventListener('keydown', tecla, true);
    for (const b of botoes) {
      const el = document.createElement('button');
      el.className = 'btn' + (b.principal ? ' primary' : '');
      el.textContent = b.texto;
      el.onclick = () => fim(b.id);
      bg.querySelector('[data-bt]').appendChild(el);
    }
    bg.querySelector('[data-x]').onclick = () => fim(null);
    bg.addEventListener('click', (e) => { if (e.target === bg) fim(null); });
    document.body.appendChild(bg);
    const pr = bg.querySelector('.btn.primary');
    if (pr) pr.focus();
  });
}

async function abrirNoSistema(caminho, opts = {}) {
  // O caminho vai codificado para o pedido não ser desviado para o servidor de um disco do painel
  const pedir = () => api('/_api/abrir-sistema', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caminho: encodeURIComponent(caminho), media: !!opts.media }),
  });
  try {
    let r = await pedir();
    if (r.precisaMontar) {
      const { escolha } = await janelaEscolha({
        titulo: tx('Montar o disco?'),
        texto: `${(opts.media ? `${txH('Não encontrei o VLC neste PC, por isso o ficheiro abre pelo disco virtual, com o programa que o sistema usa para este tipo de ficheiro.')}<br><br>` : `${txH('O ficheiro abre pelo disco virtual, com o programa que o sistema usa para este tipo de ficheiro.')}<br><br>`)}${txH('O disco {} não está montado. Queres montá-lo agora?', '<b>' + esc(r.nome || '') + '</b>')}`,
        botoes: [{ id: null, texto: tx('Cancelar') }, { id: 'montar', texto: tx('Montar e abrir'), principal: true }],
      });
      if (escolha !== 'montar') return false;
      r = await emCurso(tx('A montar o disco{}…', (r.nome ? ' «' + r.nome + '»' : '')), async function () {
        if (r.montar && r.montar.tipo === 'disco') {
          await api('/_api/canais/montar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.montar.id }) });
        } else {
          await api('/_api/mount/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: r.montar && r.montar.tipo }) });
        }
        await new Promise((ok) => setTimeout(ok, 1500)); // dá tempo ao disco para aparecer no sistema
        return pedir();
      });
      // O disco foi montado aqui: os botões Montar/Ligar e a lista de discos passam a mostrá-lo
      try { await loadStatus(); } catch {}
      setTimeout(function () { try { loadStatus(); } catch {} }, 3000);
      if (typeof carregarCanais === 'function' && document.getElementById('settingsModal')?.classList.contains('show')) { try { carregarCanais(); } catch {} }
      if (r.precisaMontar) throw new Error(tx('O disco não ficou montado. Vê em Definições → Discos & Arranque.'));
    }
    toast(r.via === 'vlc' ? tx('A abrir no {}…', (r.programa || 'VLC')) : tx('A abrir no programa do sistema…'), 4000);
    return true;
  } catch (e) {
    toast('⚠️ ' + (e.message || e), 8000);
    return false;
  }
}

/** Botão do leitor: pausa o painel e abre o ficheiro atual no programa do sistema. */
function abrirAtualNoSistema() {
  const it = player.playlist[player.index];
  if (!it) return;
  try { if (player.el && !player.el.paused) player.el.pause(); } catch {}
  abrirNoSistema(it.path, { media: true });
}

/** Antes de converter (pesado): pergunta, ou usa a escolha guardada. */
async function videoCompatPerguntar(d, start, autoplay, audioIndex) {
  const it = player.playlist[player.index];
  const v = elLeitor('vidEl');
  if (!it || !v) return;
  try { v.pause(); } catch {}
  videoCompatPerguntar._pendente = { d, start, audioIndex, it };
  const info = player.mediaInfo || {};
  const cod = info.video ? String(info.video.codec || '').toUpperCase() : '';
  let escolha = prefVideoNaoLido();
  if (escolha === 'perguntar') {
    if (videoCompatPerguntar._aberta) return;
    videoCompatPerguntar._aberta = true;
    mostrarAvisoVideo(tx('Este vídeo não toca no painel…'));
    const r = await janelaEscolha({
      titulo: tx('Este vídeo não toca no painel'),
      texto: `${txH('O navegador não lê {}, nem diretamente nem adaptado sem conversão.', (cod ? `${txH('o codec')} <b>${esc(cod)}</b>` : tx('este vídeo')))}<br><br><b>${txH('Abrir no programa do sistema')}</b> ${txH('(recomendado): abre no VLC, se estiver instalado, ou pelo disco montado, com o programa do sistema.')}<br><b>${txH('Converter vídeo')}</b>${txH(': o Teldra converte-o em direto. É pesado: num PC fraco o vídeo pode engasgar (se não acompanhar, o Teldra avisa e para).')}`,
      botoes: [{ id: null, texto: tx('Cancelar') }, { id: 'converter', texto: tx('Converter vídeo (pesado)') }, { id: 'sistema', texto: tx('Abrir no programa do sistema'), principal: true }],
      lembrar: true,
    });
    videoCompatPerguntar._aberta = false;
    if (player.playlist[player.index] !== it) return; // entretanto mudou de vídeo
    escolha = r.escolha;
    if (r.lembrar && (escolha === 'sistema' || escolha === 'converter')) definirPrefVideoNaoLido(escolha);
  }
  if (escolha === 'converter') return videoCompatAplicar({ ...d, confirmado: true }, start, autoplay, audioIndex);
  if (escolha === 'sistema' && prefVideoNaoLido() === 'sistema') return videoAbrirNoSistemaEFechar(it); // escolha guardada: sem avisos
  if (escolha === 'sistema') abrirNoSistema(it.path, { media: true });
  mostrarAvisoVideo(`${txH('Este vídeo não toca no painel{}.', (cod ? ' (codec ' + esc(cod) + ')' : ''))}<br><br><button class="btn sm primary" onclick="abrirAtualNoSistema()">${txH('↗ Abrir no programa do sistema')}</button> <button class="btn sm" onclick="videoCompatConverterAgora()">${txH('⚙ Converter vídeo (pesado)')}</button>`);
}

function videoCompatConverterAgora() {
  const p = videoCompatPerguntar._pendente;
  if (!p || player.playlist[player.index] !== p.it) return;
  videoCompatAplicar({ ...p.d, confirmado: true }, p.start, true, p.audioIndex);
}
