// ==================== TRANSFERÊNCIAS: PANORAMA DOS ENVIOS E CONFLITOS ====================
// A caixa do canto mostra o lote de envios inteiro (ficheiros que faltam, bytes, % global e
// tempo restante), com a lista dos que estão a subir e dos que esperam, expansível.
// O painel pergunta ao servidor sempre (1,5 s com trabalho, 4 s sem), por isso a caixa
// volta a aparecer sozinha quando há uma pausa entre ficheiros.

// Separador decimal da língua do painel (3,83 GB em PT; 3.83 GB em inglês e chinês).
const SEP_DECIMAL = (function () { try { return (1.5).toLocaleString(typeof LOCALE === 'string' ? LOCALE : undefined).charAt(1) || ','; } catch (e) { return ','; } })();
function bytesLegiveis(b) {
  b = Number(b) || 0;
  if (b >= 1073741824) return (b / 1073741824).toFixed(2).replace('.', SEP_DECIMAL) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1).replace('.', SEP_DECIMAL) + ' MB';
  if (b >= 1024) return Math.round(b / 1024) + ' KB';
  return b + ' B';
}
function tempoLegivel(seg) {
  if (seg == null || !isFinite(seg)) return '';
  seg = Math.max(0, Math.round(seg));
  if (seg < 60) return seg + ' s';
  if (seg < 3600) return Math.round(seg / 60) + ' min';
  const h = Math.floor(seg / 3600), m = Math.round((seg % 3600) / 60);
  return h + ' h' + (m ? ' ' + m + ' min' : '');
}
function dataLegivel(ms) {
  if (!ms) return '—';
  const d = new Date(ms), z = n => String(n).padStart(2, '0');
  return z(d.getDate()) + '/' + z(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
}
function trayAberto() { try { return localStorage.getItem('tdd_tray_aberto') === '1'; } catch (e) { return false; } }
function alternarTray() {
  try { localStorage.setItem('tdd_tray_aberto', trayAberto() ? '0' : '1'); } catch (e) {}
  renderTray((state.status && state.status.active) || []);
}

/** Junta ao panorama do servidor o que só o painel sabe: ficheiros do navegador ainda por enviar. */
function panoramaComPainel(envios, ativos) {
  const fila = (state.filaPainel || []).map(f => ({ nome: f.name, tamanho: f.size || 0, disco: 'painel' }));
  const u = state.pendingUpload;
  const uNaNuvem = u && (ativos || []).some(t => t.name === u.nomeServidor && /^(enviando|guardando)/.test(t.type));
  if (u && !uNaNuvem) fila.unshift({ nome: u.name, tamanho: u.total || 0, disco: 'painel', aPreparar: true });
  if (!envios && !fila.length) return null;
  const p = envios ? Object.assign({}, envios, { fila: (envios.fila || []).slice() }) : {
    ficheirosFeitos: 0, ficheirosTotal: 0, bytesFeitos: 0, bytesTotal: 0, pct: 0, velocidade: 0, segundosRestantes: null, terminado: false, emCurso: [], fila: [], filaMais: 0, falhados: 0,
  };
  if (fila.length) {
    p.terminado = false;
    p.fila = fila.concat(p.fila);
    p.ficheirosTotal += fila.length;
    p.bytesTotal += fila.reduce((s, f) => s + f.tamanho, 0);
    p.pct = p.bytesTotal ? Math.min(100, Math.round((p.bytesFeitos / p.bytesTotal) * 100)) : 0;
    if (p.velocidade > 0) p.segundosRestantes = Math.round(Math.max(0, p.bytesTotal - p.bytesFeitos) / p.velocidade);
  }
  return p;
}

// ---------- Operações do painel (criar pasta, mover, copiar, apagar…) com Cancelar ----------
// Aparecem na caixa do canto se demorarem mais de 0,7 s: tempo a passar, barra (com o
// progresso do servidor quando há ficheiros para contar, senão a barra de espera) e ✕.
function novoOpId() { return 'op' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
async function comOperacao(rotulo, fn) {
  const op = { id: novoOpId(), rotulo: rotulo, inicio: Date.now(), ctrl: new AbortController(), total: 0, feitos: 0, visivel: false, aCancelar: false };
  state.operacoes = (state.operacoes || []).concat(op);
  const redesenhar = () => renderTray((state.status && state.status.active) || []);
  const tVer = setTimeout(() => { op.visivel = true; redesenhar(); }, 700);
  const relogio = setInterval(() => { if (op.visivel) redesenhar(); }, 1000);
  try {
    return await fn(op.id, op.ctrl.signal);
  } catch (e) {
    if (e && e.name === 'AbortError') { toast(tx('Pedido cancelado. O que já estava feito no Telegram fica feito.'), 5000); try { loadList(); } catch (e2) {} return null; }
    throw e;
  } finally {
    clearTimeout(tVer); clearInterval(relogio);
    state.operacoes = (state.operacoes || []).filter(x => x !== op);
    redesenhar();
  }
}
function cancelarOperacao(id) {
  const op = (state.operacoes || []).find(x => x.id === id);
  if (!op || op.aCancelar) return;
  op.aCancelar = true;
  renderTray((state.status && state.status.active) || []);
  // O servidor para antes do próximo ficheiro. Se o passo atual for longo, o painel deixa de esperar ao fim de 2 s.
  api('/_api/operacao/cancelar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) }).catch(() => {});
  setTimeout(() => { try { op.ctrl.abort(); } catch (e) {} }, 2000);
}
function linhaOperacao(op) {
  const seg = Math.round((Date.now() - op.inicio) / 1000);
  const temPct = op.total > 0;
  const pct = temPct ? Math.min(100, Math.round((op.feitos / op.total) * 100)) : 0;
  const det = (op.aCancelar ? tx('A cancelar… ') : '') + (temPct ? (op.total === 1 ? tx('{} de {} ficheiro · ', op.feitos, op.total) : tx('{} de {} ficheiros · ', op.feitos, op.total)) : tx('À espera do Telegram · ')) + seg + ' s';
  const b = `<button class="tray-cancel" data-op="${esc(op.id)}" onclick="event.stopPropagation();cancelarOperacao(this.dataset.op)" title="${txH('Cancelar pedido')}">✕</button>`;
  return '<div class="tray-item"><div class="tray-row-hd"><span class="tray-nome" translate="no" title="' + esc(op.rotulo) + '">' + esc(op.rotulo) + '</span>'
    + '<span style="display:flex;align-items:center;gap:6px">' + (temPct ? '<span>' + pct + '%</span>' : '') + b + '</span></div>'
    + '<div class="tray-det">' + esc(det) + '</div>'
    + '<div class="bar' + (temPct ? '' : ' bar-indef') + '"><div style="width:' + (temPct ? pct : 35) + '%"></div></div></div>';
}

/** «à espera da tua escolha (vídeo H.264 nível 5.2)»: o motivo vem do servidor em português; traduz-se à parte (motivoVideo). */
function rotuloTipoTransferencia(tipo) {
  const m = /^(à espera da tua escolha \(vídeo )([\s\S]+)(\))$/.exec(String(tipo || ''));
  return m ? m[1] + motivoVideo(m[2]) + m[3] : tipo;
}

/** Pergunta simples com botões. Devolve o valor do botão escolhido, ou null se fechar. */
function escolher(titulo, texto, botoes) {
  return new Promise(function (resolve) {
    const bg = document.createElement('div');
    bg.className = 'modal-bg show';
    const fim = (v) => { bg.remove(); resolve(v); };
    bg.innerHTML = '<div class="modal" style="max-width:460px"><div class="modal-hd"><h3>' + esc(titulo) + '</h3><button class="btn sm" data-v="">✕</button></div>'
      + '<div class="modal-bd"><p style="margin:0;font-size:13px;line-height:1.5">' + esc(texto) + '</p></div>'
      + '<div class="modal-ft" style="flex-wrap:wrap">' + botoes.map(b => '<button class="btn' + (b.principal ? ' primary' : '') + '" data-v="' + esc(b.valor) + '">' + esc(b.texto) + '</button>').join('') + '</div></div>';
    bg.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-v]');
      if (btn) fim(btn.dataset.v || null);
      else if (e.target === bg) fim(null);
    });
    document.body.appendChild(bg);
  });
}

// tipo (opcional): «a descarregar», «a transmitir»… fica fora do translate="no", para passar pelas traduções; o nome não.
function linhaTransferencia(nome, pct, detalhe, botao, tipo) {
  const cab = tipo
    ? '<span class="tray-nome"><span>' + esc(rotuloTipoTransferencia(tipo)) + '</span>: <span translate="no" title="' + esc(nome) + '">' + esc(nome) + '</span></span>'
    : '<span class="tray-nome" translate="no" title="' + esc(nome) + '">' + esc(nome) + '</span>';
  return '<div class="tray-item"><div class="tray-row-hd">' + cab
    + '<span style="display:flex;align-items:center;gap:6px"><span>' + pct + '%</span>' + (botao || '') + '</span></div>'
    + (detalhe ? '<div class="tray-det">' + esc(detalhe) + '</div>' : '')
    + '<div class="bar"><div style="width:' + pct + '%"></div></div></div>';
}

// ---------- Anti-FloodWait, de forma discreta ----------
// Só aparece quando o Telegram pediu uma pausa (FloodWait): ⏳ com a contagem durante a pausa,
// ⓘ cinzento enquanto o ritmo está reduzido e até 10 minutos depois. O detalhe (quando, quanto
// tempo pediu, o que mudou nos workers) fica no title e na caixa expandida. Nunca toasts.
function horaCurta(ms) { const d = new Date(ms), z = n => String(n).padStart(2, '0'); return z(d.getHours()) + ':' + z(d.getMinutes()); }
function detalheFlood(u) {
  if (!u) return '';
  return u.recuperadoEm
    ? tx('O Telegram pediu {} s às {}. Envios em pausa {} s; ritmo normal reposto às {}.', u.segundos, horaCurta(u.em), u.pausaSeg, horaCurta(u.recuperadoEm))
    : tx('O Telegram pediu {} s às {}. Envios em pausa {} s; depois retomam com 1 worker e sobem até {}.', u.segundos, horaCurta(u.em), u.pausaSeg, (u.workersMax || 1));
}
// Limite de velocidade das contas sem Premium (FLOOD_PREMIUM_WAIT): não é abuso, só espera.
function detalhePremium(lp) {
  if (!lp) return '';
  return tx('O Telegram limita a velocidade de envio das contas sem Premium depois de muitos GB enviados. O Teldra espera o que ele pede e continua. Pausas nos últimos minutos: {}.', lp.vezes);
}
function linhaFlood(f, aberto) {
  if (!f) return '';
  let txt, cls = 'tray-flood';
  if (f.pausaSeg > 0) { txt = tx('⏳ Pausa pedida pelo Telegram (FloodWait): retoma em {}', tempoLegivel(f.pausaSeg)); cls += ' ativo'; }
  else if (f.recuperando) txt = tx('ⓘ Ritmo reduzido depois de um FloodWait: {} de {} workers', f.recuperando.workers, f.recuperando.max);
  else if (f.ultimo) txt = tx('ⓘ Houve um FloodWait às {}', horaCurta(f.ultimo.em));
  else if (f.limitadoPremium) txt = tx('ⓘ Velocidade limitada pelo Telegram (conta sem Premium)');
  else return '';
  const det = f.ultimo ? detalheFlood(f.ultimo) : detalhePremium(f.limitadoPremium);
  return '<div class="' + cls + '" title="' + esc(det) + '">' + esc(txt) + '</div>'
    + (aberto && det ? '<div class="tray-det tray-flood-det">' + esc(det) + '</div>' : '');
}

function renderTray(active) {
  const el = document.getElementById('tray');
  if (!el) return;
  active = active || [];
  const p = panoramaComPainel(state.envios || null, active);
  const partes = [];
  const aberto = trayAberto();

  const jaMostrado = p ? panoramaTray(p, active, partes, aberto) : null;
  function panoramaTray(p, active, partes, aberto) {
    const faltam = Math.max(0, p.ficheirosTotal - p.ficheirosFeitos);
    const emCurso = (p.emCurso || []);
    // Just one file on its way and nothing waiting: one line only (the list repeated the same file, 18/12).
    const unico = !p.terminado && emCurso.length === 1 && p.ficheirosTotal <= 1 && !(p.fila || []).some(f => !f.aPreparar);
    // One file still being read from the disk (copy in File Explorer: rclone hands it to the Teldra first):
    // one line with that progress and its ✕, not «0%» + «Em fila» + «recebendo» (18/12).
    const filaNomes = (p.fila || []).map(f => f.nome);
    const aLer = !p.terminado && !emCurso.length && p.ficheirosTotal <= 1 && filaNomes.length === 1
      ? active.find(t => t.type === 'recebendo' && t.name === filaNomes[0]) : null;
    if (aLer) {
      const pctL = aLer.total ? Math.min(100, Math.round((aLer.done / aLer.total) * 100)) : 0;
      const xL = aLer.cancelable ? `<button class="tray-cancel" data-tid="${esc(aLer.id)}" onclick="event.stopPropagation();cancelTransfer(this.dataset.tid)" title="${txH('Cancelar envio')}">✕</button>` : '';
      partes.push('<div class="tray-pano">'
        + '<div class="tray-row-hd"><b>' + esc(tx('↑ A enviar: {}', aLer.name)) + '</b><span style="display:flex;align-items:center;gap:6px"><span>' + pctL + '%</span>' + xL + '</span></div>'
        + '<div class="tray-det">' + esc(tx('A ler do disco: {} de {}', bytesLegiveis(aLer.done), bytesLegiveis(aLer.total))) + '</div>'
        + '<div class="bar bar-global"><div style="width:' + pctL + '%"></div></div></div>');
      if (state.flood) partes.push(linhaFlood(state.flood, aberto));
      return aLer.id;
    }
    let titulo, linha2;
    if (p.terminado) {
      titulo = p.ficheirosFeitos === 1 ? tx('✓ Envios concluídos: {} ficheiro', p.ficheirosFeitos) : tx('✓ Envios concluídos: {} ficheiros', p.ficheirosFeitos);
      linha2 = bytesLegiveis(p.bytesFeitos) + (p.falhados ? tx(' · {} com erro', p.falhados) : '');
    } else {
      titulo = unico ? tx('↑ A enviar: {}', (emCurso[0].nome || '…'))
        : (p.ficheirosTotal === 1 ? tx('↑ A enviar: {} de {} ficheiro', p.ficheirosFeitos, p.ficheirosTotal) : tx('↑ A enviar: {} de {} ficheiros', p.ficheirosFeitos, p.ficheirosTotal)) + (faltam ? tx(' (faltam {})', faltam) : '');
      linha2 = tx('{} de {}', bytesLegiveis(p.bytesFeitos), bytesLegiveis(p.bytesTotal) + (p.filaSemTamanho ? '+' : '')) + (p.velocidade > 0 ? ' · ' + bytesLegiveis(p.velocidade) + '/s' : '') + (p.segundosRestantes != null ? tx(' · faltam ~{}', tempoLegivel(p.segundosRestantes)) : (p.velocidade > 0 ? '' : tx(' · a calcular o tempo…')));
    }
    const xUnico = unico && emCurso[0].cancelavel ? `<button class="tray-cancel" data-tid="${esc(emCurso[0].id)}" onclick="event.stopPropagation();cancelarEnvio(this.dataset.tid)" title="${txH('Cancelar envio')}">✕</button>` : '';
    partes.push('<div class="tray-pano" onclick="alternarTray()" title="' + (aberto ? tx('Esconder a lista') : tx('Ver a lista de envios')) + '">'
      + '<div class="tray-row-hd"><b>' + esc(titulo) + '</b><span style="display:flex;align-items:center;gap:6px"><span>' + p.pct + '%</span>' + (unico ? xUnico : '<span class="tray-seta">' + (aberto ? '▾' : '▸') + '</span>') + '</span></div>'
      + '<div class="tray-det">' + esc(linha2) + '</div>'
      + '<div class="bar bar-global"><div style="width:' + p.pct + '%"></div></div></div>');

    const paradoGd = p.terminado ? '' : linhaEnviosGoogle(p);
    if (paradoGd) partes.push(paradoGd);
    const fl = state.flood;
    if (paradoGd && !emCurso.length) { /* nada a preparar: espera pela conta */ }
    else if (fl) partes.push(linhaFlood(fl, aberto));
    else if (!p.terminado && !emCurso.length && (p.fila || []).length && !state.pendingUpload) partes.push(`<div class="tray-det">${txH('Entre ficheiros: a preparar o próximo envio…')}</div>`);
    if (unico) { /* the header already says it all, with its ✕ */ }
    else if (!aberto) {
      const atual = emCurso[0] || (p.fila && p.fila[0]);
      if (atual && !p.terminado) partes.push(`<div class="tray-det">${txH('Agora: {}{}', esc(atual.nome || '…'), (emCurso.length > 1 ? tx(' e mais {}', (emCurso.length - 1)) : ''))}</div>`);
    } else {
      const lista = [];
      for (const t of emCurso) {
        const pct = t.total ? Math.min(100, Math.round((t.feito / t.total) * 100)) : 0;
        const b = t.cancelavel ? `<button class="tray-cancel" data-tid="${esc(t.id)}" onclick="event.stopPropagation();cancelTransfer(this.dataset.tid)" title="${txH('Cancelar')}">✕</button>` : '';
        lista.push(linhaTransferencia(t.nome, pct, tx('{} de {} · a enviar', bytesLegiveis(t.feito), bytesLegiveis(t.total)), b));
      }
      const u = state.pendingUpload;
      if (u) {
        const pctLocal = u.total ? Math.min(100, Math.round((u.done / u.total) * 100)) : 0;
        if (!emCurso.some(t => t.nome === u.nomeServidor)) {
          const b = `<button class="tray-cancel" data-tid="" onclick="event.stopPropagation();cancelarEnvio('')" title="${txH('Cancelar envio')}">✕</button>`;
          lista.push(linhaTransferencia(u.name, pctLocal, pctLocal >= 100 ? tx('A preparar o envio para {}…', (u.destino || tx('a nuvem'))) : tx('A passar para o servidor local…'), b));
        }
      }
      const espera = (p.fila || []).filter(f => !f.aPreparar);
      if (espera.length) {
        lista.push(`<div class="tray-fila-hd">${txH('Em fila ({})', (espera.length + (p.filaMais || 0)))}</div>`);
        espera.slice(0, 60).forEach(f => lista.push('<div class="tray-fila"><span class="tray-nome">' + esc(f.nome || 'ficheiro') + '</span><span>' + (f.tamanho ? bytesLegiveis(f.tamanho) : '') + '</span></div>'));
        const resto = espera.length - 60 + (p.filaMais || 0);
        if (resto > 0) lista.push(`<div class="tray-det">${txH('… e mais {}', resto)}</div>`);
      }
      if (lista.length) partes.push('<div class="tray-lista">' + lista.join('') + '</div>');
    }
  }

  // Outras transferências (descargas, cópias a baixar, receções): como antes, uma linha cada.
  for (const t of active) {
    if (/^(enviando|guardando|sincroniza)/.test(t.type)) continue;
    if (t.type === 'recebendo' && state.pendingUpload && t.name === state.pendingUpload.nomeServidor) continue;
    if (jaMostrado && t.id === jaMostrado) continue;
    const pct = t.total ? Math.min(100, Math.round((t.done / t.total) * 100)) : 0;
    const b = t.cancelable ? `<button class="tray-cancel" data-tid="${esc(t.id)}" onclick="cancelTransfer(this.dataset.tid)" title="${txH('Cancelar transferência')}">✕</button>` : '';
    partes.push(linhaTransferencia(t.name, pct, '', b, t.type));
  }

  // Operações do painel à espera do Telegram (com Cancelar), no topo.
  (state.operacoes || []).filter(op => op.visivel).reverse().forEach(op => partes.unshift(linhaOperacao(op)));

  // Sincronizar pastas: uma só linha (clicar reabre a janela). Ver cliente/12-sincronizacao.js.
  if (typeof linhaSincronizacaoTray === 'function') { const ls = linhaSincronizacaoTray(); if (ls) partes.unshift(ls); }

  // Pausa do Telegram sem lote de envios à vista (ex.: só a sincronização): a linha aparece na mesma.
  if (!p && state.flood && state.flood.pausaSeg > 0) partes.push(linhaFlood(state.flood, aberto));
  linhasPendentesRclone().forEach(function (l) { partes.push(l); });

  if (!partes.length) { el.classList.remove('show'); el.innerHTML = ''; return; }
  el.innerHTML = partes.join('');
  el.classList.add('show');
}

// Uploads rclone still holds from a previous session, for a disk that is not mounted (18/12).
// Discreet line in the box, with «Enviar agora» (mounts the disk) and «Descartar».
function linhasPendentesRclone() {
  return (state.pendentesRclone || []).map(function (x) {
    const txt = tx('⏸ {} por enviar de uma sessão anterior («{}»)', bytesLegiveis(x.bytes), x.nome);
    const det = tx('O Teldra foi fechado ou reiniciado a meio de uma cópia para este disco. A cópia está guardada na cache e fica à espera da sua decisão.');
    return `<div class="tray-flood ativo tray-pend" title="${esc(det)}"><span class="tray-nome">${esc(txt)}</span><span class="tray-pend-bts">${(x.podeEnviar ? `<button class="tray-bt" data-sub="${esc(x.sub)}" onclick="event.stopPropagation();enviarPendentesRclone(this.dataset.sub)">${txH('Enviar agora')}</button>` : '')}<button class="tray-bt" data-sub="${esc(x.sub)}" onclick="event.stopPropagation();descartarPendentesRclone(this.dataset.sub)">${txH('Descartar')}</button></span></div>`;
  });
}
// The same question in plain sight: a window when the panel finds one, until it is answered or put off.
const pendentesUi = { depois: new Set(), atual: null };
function mostrarPerguntaPendentes() {
  const modal = document.getElementById('pendentesModal');
  if (!modal) return;
  const lista = (state.pendentesRclone || []).filter(function (x) { return !pendentesUi.depois.has(x.sub); });
  if (!lista.length) {
    if (pendentesUi.atual) { pendentesUi.atual = null; closeModal('pendentesModal'); }
    return;
  }
  const x = lista[0];
  if (pendentesUi.atual && pendentesUi.atual.sub === x.sub && modal.classList.contains('show')) return;
  pendentesUi.atual = x;
  document.getElementById('pendentesNomes').textContent = (x.nomes || []).join(', ') + (x.ficheiros > (x.nomes || []).length ? ' …' : '');
  document.getElementById('pendentesDisco').textContent = x.nome;
  document.getElementById('pendentesTamanho').textContent = bytesLegiveis(x.bytes);
  modal.querySelector('.btn.primary').style.display = x.podeEnviar ? '' : 'none';
  modal.classList.add('show');
}
async function responderPendentes(escolha) {
  const x = pendentesUi.atual;
  pendentesUi.atual = null;
  closeModal('pendentesModal');
  if (!x) return;
  if (escolha === 'depois') { pendentesUi.depois.add(x.sub); mostrarPerguntaPendentes(); return; }
  if (escolha === 'enviar') await enviarPendentesRclone(x.sub);
  else await descartarPendentesRclone(x.sub, true);
  mostrarPerguntaPendentes();
}
async function enviarPendentesRclone(sub) {
  const x = (state.pendentesRclone || []).find(function (k) { return k.sub === sub; });
  try {
    await emCurso(tx('A retomar o envio para «{}»…', (x ? x.nome : sub)), function () {
      return api('/_api/pendentes/enviar', { method: 'POST', body: JSON.stringify({ sub: sub }) });
    }, 'pendentes-' + sub);
    state.pendentesRclone = (state.pendentesRclone || []).filter(function (k) { return k.sub !== sub; });
    renderTray((state.status && state.status.active) || []);
    try { await loadStatus(); } catch (e) {}
  } catch (e) { toast(tx('Não foi possível montar o disco: {}', tx(e.message)), 8000); }
}
async function descartarPendentesRclone(sub, jaPerguntado) {
  const x = (state.pendentesRclone || []).find(function (k) { return k.sub === sub; });
  if (!x) return;
  if (!jaPerguntado && !confirm(tx('Descartar {} por enviar para «{}»?\nA cópia guardada na cache é apagada, e também a parte que já tinha subido para o disco. O original no PC não é tocado.', bytesLegiveis(x.bytes), x.nome))) return;
  try {
    await emCurso(tx('A descartar o envio por acabar…'), function () {
      return api('/_api/pendentes/descartar', { method: 'POST', body: JSON.stringify({ sub: sub }) });
    }, 'pendentes-' + sub);
    state.pendentesRclone = (state.pendentesRclone || []).filter(function (k) { return k.sub !== sub; });
    renderTray((state.status && state.status.active) || []);
    try { await loadList(); } catch (e) {}
  } catch (e) { toast(tx('Não foi possível descartar: {}', tx(e.message)), 8000); }
}

// ---------- Vigiar as transferências sempre ----------
/** Discos lidos pela primeira vez neste PC: um aviso por disco, com o andamento, até a leitura acabar. */
const avisosLeituraDisco = new Map();
function mostrarLeiturasDiscos(lista) {
  const vivos = new Set();
  (lista || []).forEach(function (l) {
    vivos.add(l.id);
    const msg = tx('A ler o disco «{}» pela primeira vez ({} mensagens). Os outros discos continuam a funcionar.', l.nome, l.lidas);
    const a = avisosLeituraDisco.get(l.id);
    if (a) a.texto(msg); else avisosLeituraDisco.set(l.id, avisoEspera(msg, 'leitura:' + l.id));
  });
  avisosLeituraDisco.forEach(function (a, id) { if (!vivos.has(id)) { a.fim(); avisosLeituraDisco.delete(id); } });
}
let vigiaTransf = { ocupado: false, ultimo: 0, tinhaTrabalho: false, montagens: undefined };
async function lerTransferencias() {
  if (vigiaTransf.ocupado) return;
  vigiaTransf.ocupado = true;
  try {
    const r = await api('/_api/transferencias');
    if (state.status) state.status.active = r.active || [];
    state.envios = r.envios || null;
    state.flood = r.flood || null;
    state.pendentesRclone = r.pendentesRclone || [];
    mostrarLeiturasDiscos(r.leiturasDiscos);
    await vigiarLigacaoGoogle(r.gdriveLigacao);
    try { mostrarPerguntaPendentes(); } catch (e) {}
    for (const so of (r.operacoes || [])) {
      const op = (state.operacoes || []).find(x => x.id === so.id);
      if (op) { op.total = so.total || 0; op.feitos = so.feitos || 0; }
    }
    renderTray(r.active || []);
    if (typeof mostrarPerguntasConversao === 'function') mostrarPerguntasConversao(r.perguntasConversao || []);
    if (typeof window.mostrarPedidosChave === 'function') window.mostrarPedidosChave(r.pedidosChave || []);
    if (typeof avisarErrosEnvioDoPc === 'function') avisarErrosEnvioDoPc(r.envioDoPc);
    if (typeof r.montagens === 'string') {
      // Primeira resposta (painel acabado de abrir) ou servidor de volta depois de Reiniciar:
      // relê sempre, porque os discos podem ter montado entretanto.
      if (vigiaTransf.montagens !== r.montagens) {
        try { await loadStatus(); } catch (e) {}
        if (document.getElementById('settingsModal')?.classList.contains('show')) { try { await refreshSettings(); } catch (e) {} }
      }
      vigiaTransf.montagens = r.montagens;
    }
    // Releitura do canal em segundo plano: o botão «Sincronizar agora» mostra que está a verificar.
    const bSinc = document.getElementById('btnSincronizarAgora');
    if (bSinc && bSinc.disabled !== !!r.releitura) {
      bSinc.disabled = !!r.releitura;
      bSinc.textContent = r.releitura ? tx('⟳ A verificar…') : tx('⟳ Sincronizar agora');
    }
    // O índice do servidor mudou (apagado ou mudado noutro aparelho, releitura do canal): volta a listar,
    // exceto enquanto se escreve um nome (fica para a volta seguinte).
    if (typeof r.versaoIndice === 'number' && vigiaTransf.versaoIndice !== r.versaoIndice) {
      const aEscrever = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (vigiaTransf.versaoIndice === undefined) vigiaTransf.versaoIndice = r.versaoIndice;
      else if (!aEscrever) { vigiaTransf.versaoIndice = r.versaoIndice; try { loadList(); } catch (e) {} }
    }
    const temTrabalho = !!((r.active && r.active.length) || (state.operacoes && state.operacoes.length) || (r.envios && !r.envios.terminado) || state.pendingUpload || (state.filaPainel && state.filaPainel.length));
    // Acabou um lote: a lista da pasta mostra logo os ficheiros novos.
    if (vigiaTransf.tinhaTrabalho && !temTrabalho) { try { loadList(); } catch (e) {} }
    vigiaTransf.tinhaTrabalho = temTrabalho;
    vigiaTransf.falhas = 0;
  } catch (e) {
    mostrarLeiturasDiscos([]);
    vigiaTransf.montagens = undefined; // servidor em baixo (ex.: Reiniciar): ao voltar, o estado dos discos é relido
    // Servidor sem responder: as leituras dele já não existem; não deixar linhas «baixando» congeladas no painel
    vigiaTransf.falhas = (vigiaTransf.falhas || 0) + 1;
    if (vigiaTransf.falhas >= 3) { if (state.status) state.status.active = []; try { renderTray([]); } catch (e2) {} }
  } finally { vigiaTransf.ocupado = false; vigiaTransf.ultimo = Date.now(); }
}
setInterval(function () {
  if (document.hidden || document.body.classList.contains('standalone-win')) return;
  const intervalo = vigiaTransf.tinhaTrabalho ? 1500 : 4000;
  if (Date.now() - vigiaTransf.ultimo >= intervalo - 100) lerTransferencias();
}, 1500);

// ---------- Pergunta de conflito: Substituir / Saltar / Manter os dois ----------
const conflitoUi = { lista: [], i: 0, decisoes: {}, resolver: null };
/**
 * Pergunta o que fazer aos ficheiros que já existem. Devolve { decisoes, padrao: null } ou null (cancelado).
 * total = ficheiros da operação toda (para o texto).
 */
function perguntarConflitos(conflitos, total, destino) {
  return new Promise(function (resolve) {
    if (!conflitos || !conflitos.length) return resolve({ decisoes: {}, padrao: null });
    conflitoUi.lista = conflitos;
    conflitoUi.i = 0;
    conflitoUi.decisoes = {};
    conflitoUi.resolver = resolve;
    const iguais = conflitos.filter(c => c.igual).length;
    document.getElementById('conflitoResumo').textContent = (conflitos.length === 1 ? tx('{} ficheiro já existe em {}{}.', conflitos.length, (destino || tx('esta pasta')), (total ? tx(' (de {} a enviar)', total) : '')) : tx('{} ficheiros já existem em {}{}.', conflitos.length, (destino || tx('esta pasta')), (total ? tx(' (de {} a enviar)', total) : '')));
    const boxIg = document.getElementById('conflitoIguaisBox');
    boxIg.style.display = iguais ? 'flex' : 'none';
    document.getElementById('conflitoIguaisN').textContent = iguais;
    document.getElementById('conflitoIguais').checked = true;
    document.getElementById('conflitoTodos').checked = false;
    document.getElementById('conflitoModal').classList.add('show');
    mostrarConflitoAtual();
  });
}
function conflitosPorDecidir() {
  const saltarIguais = document.getElementById('conflitoIguais').checked;
  return conflitoUi.lista.filter(c => !(c.rel in conflitoUi.decisoes) && !(saltarIguais && c.igual));
}
function mostrarConflitoAtual() {
  const resto = conflitosPorDecidir();
  if (!resto.length) return terminarConflitos();
  const c = resto[0];
  document.getElementById('conflitoNome').textContent = c.rel;
  document.getElementById('conflitoExistente').textContent = bytesLegiveis(c.existente.tamanho) + ' · ' + dataLegivel(c.existente.mtime)
    + (c.existente.incompleto ? ' · ⚠ ' + tx('incompleto') + ' (' + c.existente.partesVisiveis + '/' + c.existente.partCount + ' ' + tx('partes') + ')' : '');
  document.getElementById('conflitoNovo').textContent = bytesLegiveis(c.novo.tamanho) + ' · ' + dataLegivel(c.novo.mtime);
  document.getElementById('conflitoIgualAviso').style.display = c.igual ? 'block' : 'none';
  // Envio cortado a meio do mesmo tamanho: o botão principal continua o envio (o servidor confirma que é o
  // mesmo ficheiro e sobe só as partes em falta; se não for, envia-o inteiro).
  const ex = c.existente || {};
  const continuar = !!ex.incompleto && ex.tamanho === c.novo.tamanho;
  const faltam = Math.max(0, (ex.partCount || 0) - (ex.partesVisiveis || 0));
  const avisoInc = document.getElementById('conflitoIncompletoAviso');
  avisoInc.style.display = ex.incompleto ? 'block' : 'none';
  avisoInc.textContent = !ex.incompleto ? '' : continuar
    ? tx('O envio anterior ficou a meio. «Continuar envio» sobe só as partes em falta, se o ficheiro for o mesmo; se não for, envia-o inteiro.')
    : tx('O envio anterior ficou a meio e o ficheiro novo é diferente: «Substituir» envia-o inteiro e apaga o incompleto.');
  const bSub = document.getElementById('conflitoSubstituir');
  bSub.textContent = continuar ? tx('Continuar envio (faltam {} partes)', faltam) : tx('Substituir');
  bSub.title = continuar ? tx('Sobe só as partes que faltam') : tx('O novo troca o que está no disco');
  document.getElementById('conflitoTodosN').textContent = resto.length > 1 ? '(' + resto.length + ')' : '';
  document.getElementById('conflitoTodosBox').style.display = resto.length > 1 ? 'flex' : 'none';
}
function decidirConflito(acao) {
  const resto = conflitosPorDecidir();
  if (!resto.length) return terminarConflitos();
  const todos = document.getElementById('conflitoTodos').checked;
  (todos ? resto : [resto[0]]).forEach(c => { conflitoUi.decisoes[c.rel] = acao; });
  mostrarConflitoAtual();
}
function terminarConflitos() {
  if (document.getElementById('conflitoIguais').checked) {
    conflitoUi.lista.forEach(c => { if (c.igual && !(c.rel in conflitoUi.decisoes)) conflitoUi.decisoes[c.rel] = 'saltar'; });
  }
  closeModal('conflitoModal');
  const r = conflitoUi.resolver; conflitoUi.resolver = null;
  if (r) r({ decisoes: Object.assign({}, conflitoUi.decisoes), padrao: null });
}
function cancelarConflitos() {
  closeModal('conflitoModal');
  const r = conflitoUi.resolver; conflitoUi.resolver = null;
  if (r) r(null);
  toast(tx('Envio cancelado.'));
}
