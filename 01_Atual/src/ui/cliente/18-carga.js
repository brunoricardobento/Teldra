// ==================== VÍDEOS PESADOS: AVISO, PAUSA PARA CARREGAR E VERSÃO LEVE ====================
// Pedido do Bruno (11/12), igual no PC e na app Android:
//  1) depois de um engasgo real, se o vídeo pede mais MB/s do que o Telegram tem dado, explica-o;
//  2) se o vídeo ENGASGAR mesmo (parado ≥ 3 s sem o utilizador pausar), pausa e mostra «A carregar… X%» e retoma
//     com ~60 s guardados. Nada de pausas preventivas por estimativa (decisão do Bruno, 11/12: o buffer que o
//     navegador diz ter à frente é curto mesmo quando a ligação chega e causava pausas falsas),
//     com «Continuar já» para quem prefere arriscar (na TV faz o servidor: src/transmitir.js + src/tampao.js);
//  3) nesse aviso, e se as pausas se repetirem, oferece uma vez «Criar versão leve» (~5 Mbps, até 1080p).

const cargaLocal = { caminho: '', autoPausa: false, pausadoEm: 0, quedas: 0, continuarAte: 0, inicioEm: 0, ultimoTempo: 0, ultimoBuf: 0, semCrescer: 0, paradoDesde: 0, paradoEm: -1 };
const ENGASGO_MS = 3000;
const cargaAvisos = { pesado: new Set(), leve: new Set() };

function ehDoDrive(it) { return !!(it && (it.inGoogleDrive || it.origem === 'gdrive' || it.backend === 'gdrive')); }
function podeVersaoLeve() { return !!(state.status && state.status.ffmpegAvailable); }

/** «Criar versão leve»: o original fica; ao lado aparece «nome (leve).mp4». */
async function criarVersaoLeve(caminho) {
  if (!caminho) return;
  const nome = caminho.split('/').pop();
  if (!confirm('Criar uma versão leve de «' + nome + '»?\n\nO Teldra baixa o vídeo, converte-o neste PC para cerca de 5 Mbps (no máximo 1080p) e envia «' + nome.replace(/\.[^.]+$/, '') + ' (leve).mp4» para a mesma pasta. O original fica como está.\n\nA versão leve passa bem numa ligação lenta. A conversão pode demorar e usa muito o processador.')) return;
  try {
    await api('/_api/conversao/converter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [caminho], leve: true }) });
    toast('A criar a versão leve… (acompanha na caixa das transferências)', 6000);
  } catch (e) { toast('Erro: ' + e.message, 5000); }
}

/** Faixa de aviso por cima do leitor (ou na capa da TV). tipo: 'carga' | 'pesado' | 'leve'. */
function mostrarFaixaCarga(alvo, tipo, html) {
  if (!alvo) return;
  let f = alvo.querySelector('.carga-faixa[data-tipo="' + tipo + '"]');
  if (!html) { if (f) f.remove(); return; }
  if (!f) {
    f = document.createElement('div');
    f.className = 'carga-faixa carga-' + tipo;
    f.dataset.tipo = tipo;
    f.onclick = (e) => e.stopPropagation();
    f.ondblclick = (e) => e.stopPropagation();
    alvo.appendChild(f);
  }
  if (f.dataset.html !== html) { f.innerHTML = html; f.dataset.html = html; }
}
function htmlAvisoPesado(pede, tem, caminho) {
  return '<span>⚠️ ' + esc(i18n('Este vídeo pede cerca de {a} MB/s e o Telegram tem dado {b} MB/s: pode parar para carregar.').replace('{a}', fmtMBs(pede)).replace('{b}', fmtMBs(tem))) + '</span>'
    + (podeVersaoLeve() && caminho ? '<button class="btn sm" data-cp="' + esc(caminho) + '" onclick="criarVersaoLeve(this.dataset.cp)">' + esc(i18n('Criar versão leve')) + '</button>' : '')
    + '<button class="btn sm" onclick="this.parentNode.remove()" title="' + esc(i18n('Fechar')) + '">✕</button>';
}
function htmlSugestaoLeve(caminho) {
  return '<span>🐢 ' + esc(i18n('Este vídeo é pesado para a tua ligação. Criar uma versão leve?')) + '</span>'
    + '<button class="btn sm" data-cp="' + esc(caminho) + '" onclick="criarVersaoLeve(this.dataset.cp);this.parentNode.remove()">' + esc(i18n('Criar versão leve')) + '</button>'
    + '<button class="btn sm" onclick="this.parentNode.remove()" title="' + esc(i18n('Fechar')) + '">✕</button>';
}
function htmlCarga(pct, aoContinuar) {
  return '<span>⏳ ' + esc(i18n('A carregar… {p}%').replace('{p}', String(Math.max(0, Math.min(99, pct || 0))))) + '</span>'
    + '<button class="btn sm primary" onclick="' + aoContinuar + '">' + esc(i18n('Continuar já')) + '</button>';
}
function fmtMBs(x) { return (Math.round(Number(x) * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }); }

// ---- Leitor do painel (vídeo e música a tocar neste PC) ----
function palcoCarga() { return document.getElementById('videoStage') || document.querySelector('#pvBody .player-stage') || document.getElementById('pvBody'); }
function bufferAFrente(el) {
  const t = el.currentTime, b = el.buffered;
  for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.5 && b.end(i) >= t) return b.end(i) - t;
  return 0;
}
function cargaContinuarJa() {
  cargaLocal.autoPausa = false;
  cargaLocal.paradoDesde = 0;
  cargaLocal.continuarAte = Date.now() + 90000;
  mostrarFaixaCarga(palcoCarga(), 'carga', '');
  if (player.el) player.el.play().catch(() => {});
}
async function avisoPesadoLocal(it, el) {
  if (cargaAvisos.pesado.has(it.path) || ehDoDrive(it) || !it.size || !isFinite(el.duration) || el.duration <= 0) return;
  cargaAvisos.pesado.add(it.path);
  const pede = it.size / el.duration / 1048576;
  let tem = 0;
  try { tem = (await api('/_api/velocidade-telegram')).mbs || 0; } catch {}
  if (tem > 0 && pede > tem * 0.9 && player.playlist[player.index] === it) mostrarFaixaCarga(palcoCarga(), 'pesado', htmlAvisoPesado(pede, tem, it.path));
}
function vigiarCargaLocal() {
  const el = player.el;
  const it = player.playlist && player.playlist[player.index];
  if (!el || !it || (player.kind !== 'video' && player.kind !== 'audio') || transmitirAtivo() || player.compat) {
    if (cargaLocal.autoPausa) { cargaLocal.autoPausa = false; mostrarFaixaCarga(palcoCarga(), 'carga', ''); }
    return;
  }
  if (cargaLocal.caminho !== it.path) {
    Object.assign(cargaLocal, { caminho: it.path, autoPausa: false, quedas: 0, continuarAte: 0, inicioEm: Date.now(), ultimoTempo: 0, paradoDesde: 0, paradoEm: -1 });
    mostrarFaixaCarga(palcoCarga(), 'carga', '');
  }
  const dur = el.duration;
  if (!isFinite(dur) || dur <= 0) return;
  // Saltou (barra, teclas): uns segundos de folga, o navegador está a ir buscar o sítio novo
  if (Math.abs(el.currentTime - cargaLocal.ultimoTempo) > 3 || el.seeking) cargaLocal.inicioEm = Date.now();
  cargaLocal.ultimoTempo = el.currentTime;
  const frente = bufferAFrente(el);
  const restante = dur - el.currentTime;
  const alvo = Math.max(10, Math.min(60, restante - 2));
  if (cargaLocal.autoPausa) {
    if (!el.paused && Date.now() - cargaLocal.pausadoEm > 1500) { cargaContinuarJa(); return; } // carregou em Play
    cargaLocal.semCrescer = frente <= cargaLocal.ultimoBuf + 0.2 ? cargaLocal.semCrescer + 1 : 0;
    cargaLocal.ultimoBuf = frente;
    // Chegou ao alvo, ao fim, ou o navegador não guarda mais (o tampão dele está cheio): continua
    if (frente >= alvo || frente >= restante - 1 || cargaLocal.semCrescer >= 8) {
      cargaLocal.autoPausa = false;
      mostrarFaixaCarga(palcoCarga(), 'carga', '');
      el.play().catch(() => {});
      return;
    }
    mostrarFaixaCarga(palcoCarga(), 'carga', htmlCarga(Math.round((frente / alvo) * 100), 'cargaContinuarJa()'));
    return;
  }
  // Só conta como engasgo: a tocar (não pausado pelo utilizador), e o tempo não anda há ENGASGO_MS
  if (el.paused || el.ended) { cargaLocal.paradoDesde = 0; return; }
  if (el.currentTime !== cargaLocal.paradoEm || !cargaLocal.paradoDesde) { cargaLocal.paradoEm = el.currentTime; cargaLocal.paradoDesde = Date.now(); return; }
  const folga = Date.now() - cargaLocal.inicioEm < 8000 ? ENGASGO_MS + 3000 : ENGASGO_MS; // depois de abrir ou saltar
  if (Date.now() < cargaLocal.continuarAte || !cargaLocal.paradoDesde || Date.now() - cargaLocal.paradoDesde < folga) return;
  if (restante > 5) {
    Object.assign(cargaLocal, { autoPausa: true, pausadoEm: Date.now(), ultimoBuf: frente, semCrescer: 0 });
    cargaLocal.quedas++;
    el.pause();
    if (it.category === 'video') avisoPesadoLocal(it, el); // a explicação só depois de engasgar mesmo
    mostrarFaixaCarga(palcoCarga(), 'carga', htmlCarga(Math.round((frente / alvo) * 100), 'cargaContinuarJa()'));
    if (cargaLocal.quedas >= 3 && it.category === 'video' && podeVersaoLeve() && !ehDoDrive(it) && !cargaAvisos.leve.has(it.path)) {
      cargaAvisos.leve.add(it.path);
      mostrarFaixaCarga(palcoCarga(), 'leve', htmlSugestaoLeve(it.path));
    }
  }
}
if (!new URLSearchParams(location.search).get('popup')) setInterval(vigiarCargaLocal, 1000);

// ---- Na TV: o servidor pausa e retoma; aqui mostra-se o estado e os avisos na capa ----
function transmitirContinuarJa() { return transmitirComando('continuarJa'); }
function avisosCargaTransmitir(r) {
  const capa = document.querySelector('.cast-capa:not(.barra)');
  if (!capa || !r) return;
  mostrarFaixaCarga(capa, 'carga', r.carga !== null && r.carga !== undefined ? htmlCarga(r.carga, 'transmitirContinuarJa()') : '');
  const caminho = r.caminho || cast.caminho;
  if (cast.tipo === 'video' && r.quedas >= 1 && r.pedeMBs > 0 && r.velMBs > 0 && r.pedeMBs > r.velMBs * 0.9 && !cargaAvisos.pesado.has('tv:' + caminho)) {
    cargaAvisos.pesado.add('tv:' + caminho);
    mostrarFaixaCarga(capa, 'pesado', htmlAvisoPesado(r.pedeMBs, r.velMBs, caminho));
  }
  if (cast.tipo === 'video' && r.quedas >= 3 && podeVersaoLeve() && !cargaAvisos.leve.has(caminho)) {
    cargaAvisos.leve.add(caminho);
    mostrarFaixaCarga(capa, 'leve', htmlSugestaoLeve(caminho));
  }
}
