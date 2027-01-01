// «Sincronizar pastas»: pasta do PC → disco do Teldra, ao estilo do FreeFileSync (rotas /_api/sincronizar-pastas*).
(function () {
  var S = { pares: [], tarefa: null, exclusoesPadrao: [], vista: 'lista', editar: null, plano: null, timer: null, aberto: false };
  var BASE = '/_api/sincronizar-pastas';
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // fetch próprio: o api() do painel desvia corpos com /_disco/ para o disco secundário, e aqui não se quer isso.
  async function pedir(url, body) {
    var opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    var r = await fetch(url, opts);
    var t = await r.text(), d = null;
    try { d = JSON.parse(t); } catch (x) { d = { error: t }; }
    if (!r.ok) { var err = new Error((d && d.error) || ('HTTP ' + r.status)); err.code = d && d.code; throw err; }
    return d;
  }
  function modoTxt(m) { return m === 'atualizar' ? tx('Atualizar (só envia)') : tx('Espelho (PC → Teldra)'); }
  function tempoTxt(seg) {
    if (seg == null) return '—';
    if (seg < 60) return seg + ' s';
    var h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60);
    return h ? (h + ' h ' + m + ' min') : (m + ' min ' + (seg % 60) + ' s');
  }
  function corpo() { return document.getElementById('syncCorpo'); }

  async function carregar() {
    try {
      var d = await pedir(BASE);
      S.pares = d.pares || []; guardarTarefas(d); S.exclusoesPadrao = d.exclusoesPadrao || [];
    } catch (x) { corpo().innerHTML = `<div class="set-card">${txH('Não consegui ler as sincronizações: {}', e(x.message))}</div>`; return; }
    desenhar();
  }

  // Várias sincronizações podem correr ao mesmo tempo: uma tarefa (e um cartão) por sincronização.
  function guardarTarefas(d) { S.tarefas = d.tarefas || (d.tarefa ? [d.tarefa] : []); S.tarefa = S.tarefas.find(function (t) { return t.ativa; }) || S.tarefas[0] || null; }
  function ativas() { return (S.tarefas || []).filter(function (t) { return t.ativa; }); }
  function correA(id) { return ativas().some(function (t) { return t.parId === id; }); }
  // O progresso de cada tarefa vive dentro do cartão da sua sincronização (pedido do Bruno, 17/12: plano e progresso juntos).
  // Em cima só ficam as tarefas de sincronizações que já não estão na lista; na comparação e na edição não aparecem.
  function tarefaDe(id) { return (S.tarefas || []).find(function (t) { return t.parId === id; }) || null; }
  // Fases que vêm do servidor em português: traduzidas aqui (antes «cancelada» aparecia assim no painel em inglês).
  function faseTxt(f) {
    var m = { 'cancelada': tx('cancelada'), 'concluída': tx('concluída'), 'concluída com erros': tx('concluída com erros'), 'erro': tx('erro'),
      'não correu': tx('não correu'), 'a enviar': tx('a enviar'), 'a criar pastas': tx('a criar pastas'), 'a converter': tx('a converter'),
      'a mover para a Reciclagem': tx('a mover para a Reciclagem') };
    return m[f] || f || '';
  }
  function tarefasHtml() {
    if (S.vista !== 'lista') return '';
    return (S.tarefas || []).filter(function (t) { return !S.pares.some(function (p) { return p.id === t.parId; }); }).map(cartaoTarefa).join('');
  }
  function progressoHtml(id) { var t = tarefaDe(id); return t ? cartaoTarefa(t) : ''; }
  function chaveTarefas() { return (S.tarefas || []).map(function (t) { return t.parId; }).sort().join('|'); }
  /** Atualiza o progresso dentro de cada cartão (e o bloco de cima) sem redesenhar a janela toda. */
  function refrescarProgresso() {
    if (S.vista === 'lista' && S._chaveTarefas !== chaveTarefas()) { desenhar(); return; }
    var alvos = [['syncTarefaBox', tarefasHtml()]];
    (S.tarefas || []).forEach(function (t) { alvos.push(['syncProg-' + t.parId, cartaoTarefa(t)]); });
    alvos.forEach(function (a) {
      var box = document.getElementById(a[0]); if (!box || box._html === a[1]) return;
      // Só redesenha se mudou algo (não fecha a lista de erros nem perde o scroll dela).
      var lista = box.querySelector('.sync-erros-lista'), topo = lista ? lista.scrollTop : 0;
      box.innerHTML = a[1]; box._html = a[1];
      lista = box.querySelector('.sync-erros-lista'); if (lista && topo) lista.scrollTop = topo;
    });
  }
  function cartaoTarefa(t) {
    if (!t) return '';
    var q = '\'' + t.parId + '\'';
    var pct = t.percentagem || 0;
    // Os ficheiros com erro não contam como enviados (nem na percentagem, que o servidor já desconta).
    var enviados = t.enviados != null ? t.enviados : t.ficheirosFeitos;
    var linha2 = `<span>${txH('{} de {} ficheiros enviados', enviados, t.ficheirosTotal)}</span>${(t.ficheirosComErro ? ` · <span class="sync-erro-txt">${txH('{} com erro', t.ficheirosComErro)}</span>` : '')}${(t.porEnviar && !t.ativa ? ` · <span>${txH('{} por enviar', t.porEnviar)}</span>` : '')} · <span>${txH('{} de {}', fmtBytes(Math.max(0, t.bytesFeitos - (t.bytesComErro || 0))), fmtBytes(t.bytesTotal))}</span>`;
    if (t.soConverter) linha2 = tx('🎞 Só converter: nada é enviado para o Telegram.');
    var estado = t.ativa
      ? (t.fase === 'a criar pastas' ? tx('📁 A criar as pastas no disco ({} de {})…', t.pastasFeitas, t.pastasTotal)
        : t.esperaFloodSeg ? tx('⏳ O Telegram pediu uma pausa (FloodWait). Retoma sozinho dentro de {}.', tempoTxt(t.esperaFloodSeg))
        : (t.conversao && t.conversao.aEsperar && !t.pausada && !t.aCancelar) ? tx('⏳ Envio à espera: a conversão é mais lenta do que o envio (o processador está a ler vídeos antigos).')
        : t.aCancelar ? (t.cancelarJa ? tx('✖ A cancelar já: a descartar o envio em curso…')
          : (t.cancelarEspera && t.cancelarEspera.envio && t.cancelarEspera.conversao) ? tx('⏳ A cancelar… não começa nada novo e espera que acabem o envio e a conversão em curso. O que já foi enviado fica.')
          : (t.cancelarEspera && t.cancelarEspera.conversao) ? tx('⏳ A cancelar… à espera que a conversão em curso acabe (o MP4 fica na pasta e sobe na próxima sincronização).')
          : tx('⏳ A cancelar… a terminar o ficheiro em curso. A sincronização para quando ele acabar de subir; o que já foi enviado fica.'))
        : t.aPausar ? (t.aInterromper ? tx('⏸ A pausar já: a interromper o envio em curso…') : tx('⏳ A pausar… a terminar o ficheiro em curso. A pausa começa quando ele acabar de subir.'))
        : (t.pausada && t.motivoPausa) ? '<span class="sync-aviso">⏸ <span>' + (t.motivoPausa.tipo === 'origem' ? tx('Disco desligado') : tx('Em pausa')) + '</span>: <span>' + '<span>' + e(tx(t.motivoPausa.texto)) + '</span>' + '</span></span>'
        : t.pausada ? (t.conversao ? (t.conversao.atual ? tx('⏸ Em pausa: envio e conversão parados. A conversão em curso continua do mesmo ponto quando retomares.') : tx('⏸ Em pausa: envio e conversão parados.')) : tx('⏸ Em pausa.'))
        : t.soConverter ? tx('A converter os vídeos para MP4, ao ritmo da placa gráfica.')
        : (tx('{}/s · faltam {}', fmtBytes(t.velocidade), tempoTxt(t.segundosRestantes))))
      : (tx('Terminou: {}{}.', e(faseTxt(t.fase)), (t.fim ? tx(' às {}', new Date(t.fim).toLocaleTimeString(LOCALE)) : '')));
    var h = '<div class="set-card sync-tarefa">'
      + '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>' + (t.ativa ? (t.pausada ? tx('⏸ Em pausa') : t.soConverter ? tx('🎞 A converter') : tx('🔄 A sincronizar')) : t.fase === 'cancelada' ? tx('✖ Sincronização') : (t.totalErros ? tx('⚠️ Sincronização') : tx('✅ Sincronização'))) + ': ' + e(t.nome) + '</b>'
      + '<span class="sync-pct">' + pct.toFixed(pct < 10 ? 1 : 0) + '%</span></div>'
      + '<div class="bar sync-bar"><div style="width:' + pct + '%"></div></div>'
      + '<div class="sync-sub">' + linha2 + (t.apagarTotal ? tx(' · Reciclagem: {} de {}', t.apagados, t.apagarTotal) : '') + '</div>'
      + (t.atual ? `<div class="sync-sub" title="${e(t.atual.rel)}">${txH('📤 {} ({} de {})', e(t.atual.rel), fmtBytes(t.atual.feitos), fmtBytes(t.atual.bytes))}</div>` : '')
      + linhasConversaoTarefa(t)
      + '<div class="sync-sub">' + estado + '</div>';
    if (t.apagamentosAdiados) h += `<div class="sync-sub sync-aviso">${txH('⚠️ {} item(ns) a apagar ficaram por fazer: são mais de 10% do disco. Carrega em Comparar e confirma, se for isso que queres.', t.apagamentosAdiados)}</div>`;
    if (t.totalErros) {
      // A caixa é redesenhada a cada segundo: o estado aberto/fechado fica guardado em S.errosAbertos.
      h += `<details class="sync-sub sync-erros"${(S.errosAbertos ? ' open' : '')} ontoggle="syncErrosToggle(this.open)"><summary>${txH('⚠️ {} erro(s)', t.totalErros)}</summary>`;
      if (t.errosResumo && t.errosResumo.length > 0 && t.totalErros > t.erros.length) {
        h += `<div class="sync-erros-resumo"><b>${txH('Erros mais comuns:')}</b>${t.errosResumo.map(function (x) { return '<div>' + x.n + ' × <span>' + e(tx(x.erro)) + '</span>' + '</div>'; }).join('')}</div><div><b>${txH('Últimos {}:', t.erros.length)}</b></div>`;
      }
      h += '<div class="sync-erros-lista">' + t.erros.map(function (x) { return '<div><span translate="no">' + e(x.rel || '—') + '</span>: <span>' + e(tx(x.erro)) + '</span></div>'; }).join('') + '</div></details>';
    }
    if (t.ativa) h += `<div class="sync-sub">${txH('💡 Podes minimizar (—) ou fechar esta janela: a sincronização continua em segundo plano e fica numa linha no canto do painel.')}</div>`;
    if (t.ativa) h += `<div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap"><button class="btn sm" onclick="minimizarSincronizacao()">${txH('— Minimizar')}</button>${(t.aCancelar
        // A cancelar: «Cancelar já» (vermelho cheio) ou desistir do cancelamento.
        ? (t.cancelarJa ? '' : `<button class="btn sm sync-ja-cancelar" onclick="syncCancelarJa(${q})" title="${txH('Para já: o ficheiro em curso é descartado (não fica no disco). O que já foi enviado fica.')}">${txH('✖ Cancelar já (descarta o ficheiro em curso)')}</button><button class="btn sm" onclick="syncNaoCancelar(${q})" title="${txH('Desiste do cancelamento e a sincronização continua')}">${txH('↩ Não cancelar')}</button>`)
        // Pausa / a pausar: «Pausar já» (âmbar), Retomar e Cancelar.
        : `${(t.aPausar && !t.aInterromper ? `<button class="btn sm sync-ja-pausar" onclick="syncInterromper(${q})" title="${txH('Pausa já: o ficheiro em curso é interrompido e volta a subir do zero quando retomares')}">${txH('⏸ Pausar já (o ficheiro em curso recomeça do zero)')}</button>` : '')}<button class="btn sm" onclick="syncPausar(${(!t.pausada)},${q})">${(t.pausada ? tx('▶ Retomar') : tx('⏸ Pausar'))}</button><button class="btn sm danger" onclick="syncCancelar(${q})">${txH('✕ Cancelar')}</button>`)}</div>`;
    return h + '</div>';
  }

  /** Progresso da conversão para MP4 dentro do cartão da sincronização. */
  function linhasConversaoTarefa(t) {
    var c = t.conversao;
    if (!c) return '';
    var h = '';
    var COD = { h264_nvenc: 'NVENC (GPU)', h264_qsv: 'Quick Sync (GPU)', h264_amf: 'AMF (GPU)', h264_vaapi: 'VA-API (GPU)', h264_videotoolbox: 'VideoToolbox (GPU)', libx264: 'libx264 (CPU)' };
    if (c.atual) h += '<div class="sync-sub" title="' + e(c.atual.formato || '') + '">🎞 <span>' + (c.atual.acao === 'remux' ? tx('A mudar o contentor para MP4') : tx('A converter para MP4')) + '</span>: <span translate="no">' + e(c.atual.rel) + ' · ' + (c.atual.pct || 0) + '%' + (COD[c.atual.codificador] ? ' · ' + COD[c.atual.codificador] : '') + '</span></div>';
    else if (c.prontos && c.feitos < c.total && !t.pausada && !c.independente) h += '<div class="sync-sub">🎞 <span>' + (tx('{} vídeo(s) em MP4 à espera de vez para subir; a conversão seguinte começa quando um deles subir.', c.prontos)) + '</span></div>';
    if (c.aEsperarVez && !c.atual) h += `<div class="sync-sub">🎞 <span>${txH('À espera de vez: outra sincronização está a converter (uma conversão de cada vez no PC).')}</span></div>`;
    if (c.semEspaco) h += '<div class="sync-sub sync-aviso">⏸ <span>' + (tx('Conversão em pausa: só {} GB livres em {} (mínimo {} GB). Retoma sozinha quando houver espaço.', c.semEspaco.livreGB, c.semEspaco.disco, c.semEspaco.minimoGB)) + '</span></div>';
    h += '<div class="sync-sub"><span>' + (tx('Vídeos: {} de {} verificados · {} em MP4', c.feitos, c.total, c.convertidos)) + '</span>'
      + (c.falhados ? ' · <span class="sync-erro-txt">' + (c.seFalhar === 'enviar' ? tx('{} foram como estavam', c.falhados) : tx('{} com erro', c.falhados)) + '</span>' : '') + '</div>';
    if (c.falhados && c.seFalhar !== 'enviar') h += `<div class="sync-sub sync-aviso sync-comerro-aviso">⚠️ <span>${(tx('{} vídeo(s) não converteram e não foram enviados: estão à espera da tua decisão.', c.falhados))}</span> <button class="btn sm" onclick="syncComErro('${t.parId}')">${txH('🎞 Ver vídeos com erro')}</button></div>`;
    if (c.avisos && c.avisos.length) h += '<div class="sync-sub sync-aviso">' + c.avisos.map(function (x) { return '<div>⚠️ <span>' + e(tx(x)) + '</span></div>'; }).join('') + '</div>';
    return h;
  }

  /** Opções «Converter vídeos para MP4» no ecrã da comparação (ficam guardadas na sincronização). */
  function blocoConversao(pl, par) {
    var c = par.conversao || { ativo: false, guardarAoLado: true, original: 'manter' };
    var a = pl.conversao;
    // Sem vídeos a enviar (nem, com a conversão ligada, vídeos na pasta para «Só converter»): só uma linha discreta.
    if (pl.videosAEnviar === 0 && !(c.ativo && pl.videosNaPasta)) return `<div class="sync-sub sync-conv-nada">${txH('🎞 Sem vídeos nesta sincronização.')}</div>`;
    var partes = !c.ativo ? ['desligado']
      : [c.soConverter && c.guardarAoLado !== false ? tx('só converter') : 'ligado',
        c.guardarAoLado !== false ? tx('MP4 na pasta') : tx('MP4 só no Telegram'),
        c.original === 'reciclar' && c.guardarAoLado !== false ? tx('original para a Reciclagem') : tx('original fica')];
    if (c.ativo && a && a.disponivel !== false && (a.converter + a.remux)) partes.push(tx('{} vídeo(s) · ~{}', (a.converter + a.remux), tempoTxt(a.segundos)));
    var h = `<details class="sync-conv sync-dobra"${(S.convAberta ? ' open' : '')} ontoggle="syncDobra('conv', this.open)"><summary>🎞 <span>${txH('Converter para MP4:')}</span> ${partes.map(function (x) { return '<span>' + x + '</span>'; }).join(' · ')}</summary><label class="sync-opcao"><input type="checkbox" id="syncConvAtivo" ${(c.ativo ? 'checked' : '')} onchange="syncMudarConversao(true)"> <span><b>${txH('🎞 Converter os vídeos para o formato nativo do Teldra')}</b> <span translate="no">(MP4 · H.264 8 bits + AAC)</span> <span>${txH('antes de enviar: abrem no painel e no Chromecast sem conversão.')}</span></span></label>`;
    if (c.ativo) {
      h += `<div class="sync-conv-opcoes"><label class="sync-opcao"><input type="checkbox" id="syncConvAoLado" ${(c.guardarAoLado !== false ? 'checked' : '')} onchange="syncMudarConversao(false)"> <span><b>${txH('Guardar o MP4 na pasta do original')}</b> <span>${txH('(recomendado). Sem isto, o MP4 vai só para o Telegram e o original fica no PC como está.')}</span></span></label><div class="sync-sub">${txH('O ficheiro original:')}</div><label class="sync-opcao"><input type="radio" name="syncConvOriginal" value="manter" ${(c.original !== 'reciclar' ? 'checked' : '')} onchange="syncMudarConversao(false)"> <span>${txH('Fica na pasta (as próximas sincronizações ignoram-no e enviam só o MP4).')}</span></label><label class="sync-opcao"><input type="radio" name="syncConvOriginal" value="reciclar" ${(c.original === 'reciclar' ? 'checked' : '')}${(c.guardarAoLado === false ? ' disabled' : '')} onchange="syncMudarConversao(false)"> <span>${txH('Vai para a Reciclagem do PC, só depois de o MP4 estar enviado.')}</span></label>`;
      if (c.guardarAoLado !== false) {
        h += `<label class="sync-opcao"><input type="checkbox" id="syncConvSo" ${(c.soConverter ? 'checked' : '')} onchange="syncMudarConversao(true)"> <span><b>${txH('Só converter')}</b> <span>${txH('(guarda o MP4 na pasta e não envia nada para o Telegram; com «Reciclagem», o original vai logo depois de o MP4 ser verificado).')}</span></span></label><div class="sync-sub sync-conv-min"><span>${txH('Pausar a conversão com menos de')}</span> <input type="number" id="syncConvMin" min="1" max="10000" value="${(c.minLivreGB || 20)}" onchange="syncMudarConversao(false)"> <span>${txH('GB livres no disco do original.')}</span></div><div class="sync-sub">${txH('⚡ Com o MP4 na pasta do original, a conversão corre ao ritmo da placa gráfica, sem esperar pelo envio.')}</div>`;
      }
      if (!c.soConverter || c.guardarAoLado === false) {
        h += `<div class="sync-sub">${txH('Se um vídeo não converter (por exemplo, um ficheiro estragado):')}</div><label class="sync-opcao"><input type="radio" name="syncConvFalha" value="nao-enviar" ${(c.seFalhar !== 'enviar' ? 'checked' : '')} onchange="syncMudarConversao(false)"> <span><b>${txH('Não enviar')}</b> <span>${txH('(recomendado): fica na lista «Vídeos com erro», onde o podes ver no VLC e mandar para a Reciclagem.')}</span></span></label><label class="sync-opcao"><input type="radio" name="syncConvFalha" value="enviar" ${(c.seFalhar === 'enviar' ? 'checked' : '')} onchange="syncMudarConversao(false)"> <span>${txH('Enviar como está.')}</span></label>`;
      }
      if (a && a.disponivel === false) h += `<div class="sync-sub sync-aviso">${txH('⚠️ O ffmpeg não está instalado neste PC: os vídeos vão como estão.')}</div>`;
      else if (a && !a.videos) h += '<div class="sync-sub">' + (a.soConverter ? tx('Não há vídeos para converter nesta pasta.') : tx('Não há vídeos para enviar nesta sincronização.')) + '</div>';
      else if (a && !(a.converter + a.remux)) h += `<div class="sync-sub">${txH('✅ Os vídeos a enviar já estão em MP4 compatível: nada a converter.')}</div>`;
      else if (a) {
        h += '<div class="sync-sub sync-conv-resumo"><b>' + (tx('🎞 A converter: {} vídeo(s) · ~{} · ~{}', (a.converter + a.remux), fmtBytes(a.bytesMp4), tempoTxt(a.segundos))) + '</b></div>';
        if (a.remux) h += '<div class="sync-sub">' + (tx('{} só mudam de contentor (a imagem já é H.264): segundos cada, sem perda de qualidade.', a.remux)) + '</div>';
        if (a.estimado) h += '<div class="sync-sub">' + (tx('Estimativa pela amostra de {} de {} vídeos.', a.analisados, a.videos)) + '</div>';
      }
      if (pl.jaConvertidos) h += '<div class="sync-sub">' + (tx('{} vídeo(s) já convertidos antes: o original fica de fora.', pl.jaConvertidos)) + '</div>';
      h += `<div class="sync-sub">${txH('💡 A conversão é feita numa pasta oculta «.teldra-converting» na raiz do disco de cada vídeo (o MP4 chega à pasta do original sem cópia) e esvazia-se no fim. O envio começa pelos outros ficheiros enquanto o primeiro vídeo converte.')}</div></div>`;
    }
    return h + '</details>';
  }

  function desenhar() {
    var c = corpo(); if (!c) return;
    var h = '<div id="syncTarefaBox">' + tarefasHtml() + '</div>';
    if (S.vista === 'editar') h += formEditar();
    else if (S.vista === 'plano') h += vistaPlano();
    else h += vistaLista();
    c.innerHTML = h;
    S._chaveTarefas = chaveTarefas();
    atualizarPill();
  }

  function vistaLista() {
    var h = '';
    if (!S.pares.length) h += `<div class="set-card"><b>${txH('Ainda não há sincronizações.')}</b><div class="sync-sub">${txH('Uma sincronização liga uma pasta do PC a uma pasta de um disco do Teldra. Carregas em Comparar para ver o que muda e em Sincronizar para enviar. Os envios respeitam os teus Limites de Taxa.')}</div></div>`;
    S.pares.forEach(function (p) {
      var u = p.ultimo;
      var ult = u ? (tx('Última: {} · {} · {} enviado(s){}{}{}', fmtDate(u.quando), e(faseTxt(u.fase)), (u.enviados || 0), (u.apagados ? tx(', {} para a Reciclagem', u.apagados) : ''), (u.erros ? tx(', {} erro(s)', u.erros) : ''), (u.erroMsg ? ' (' + e(u.erroMsg) + ')' : ''))) : tx('Ainda não correu.');
      var prog = progressoHtml(p.id);
      h += `<div class="set-card sync-par${(prog ? ' sync-par-ativo' : '')}"><div style="display:flex;justify-content:space-between;gap:8px"><b>${e(p.nome)}</b><span class="sync-modo">${modoTxt(p.modo)}</span></div><div class="sync-caminhos"><span title="${txH('Pasta do PC')}">💻 ${e(p.local)}</span><span class="sync-seta">→</span><span title="${txH('Pasta no Teldra')}">☁️ ${e(p.destino)}${(nomeDisco(p.discoId) ? ' <i translate="no">(' + e(nomeDisco(p.discoId)) + ')</i>' : '')}</span></div>${(prog ? '<div class="sync-progresso" id="syncProg-' + p.id + '">' + prog + '</div>' : '')}${(p.comErro ? `<div class="sync-sub"><button class="btn sm" onclick="syncComErro('${p.id}')">🎞 <span>${txH('Vídeos com erro')}</span> (${p.comErro})</button></div>` : '')}<div class="sync-sub">${(p.intervaloMin ? tx('⏱ Automática de {} em {} min, com o Teldra aberto. ', p.intervaloMin, p.intervaloMin) : tx('Só à mão. '))}${ult}</div><div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">${(p.nuvem !== 'gdrive' && p.repetidas !== 0 ? `<button class="btn sm" onclick="syncRepetidos('${p.id}')">🧹 <span>${txH('Cópias repetidas')}</span></button>` : '')}<button class="btn sm" onclick="syncEditar('${p.id}')">✎ <span>${txH('Editar')}</span></button><button class="btn sm danger" onclick="syncApagarPar('${p.id}')">🗑 <span>${txH('Remover')}</span></button><button class="btn sm" ${(correA(p.id) ? 'disabled' : '')} onclick="syncComparar('${p.id}')">🔍 <span>${txH('Comparar')}</span></button></div></div>`;
    });
    h += `<div style="display:flex;justify-content:flex-end"><button class="btn primary" onclick="syncEditar('')">${txH('＋ Nova sincronização')}</button></div>`;
    return h;
  }

  /** Janela «Vídeos com erro»: os vídeos que não converteram, com tudo o que se pode fazer a cada um. */
  function hms(seg) { seg = Math.round(seg || 0); var h = Math.floor(seg / 3600), m = Math.floor(seg % 3600 / 60), x = seg % 60; return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x; }
  function janelaComErro() {
    var el = document.getElementById('syncComErroModal');
    if (!el) {
      el = document.createElement('div');
      el.className = 'modal-bg'; el.id = 'syncComErroModal';
      el.innerHTML = `<div class="modal wide sync-modal"><div class="modal-hd"><h3>${txH('🎞 Vídeos com erro')}</h3><button class="btn sm" onclick="syncComErroFechar()" title="${txH('Fechar')}">✕</button></div><div class="modal-bd" id="syncComErroCorpo"></div></div>`;
      document.body.appendChild(el);
    }
    return el;
  }
  function desenharComErro() {
    var c = document.getElementById('syncComErroCorpo'); if (!c) return;
    var l = S.comErroLista;
    var par = S.pares.find(function (x) { return x.id === S.comErroPar; }) || {};
    if (!l) { c.innerHTML = `<div class="sync-sub">${txH('A carregar…')}</div>`; return; }
    if (!l.length) { c.innerHTML = `<div class="set-card"><b>${txH('✅ Não há vídeos com erro.')}</b></div>`; return; }
    var sel = S.comErroSel || {};
    var nSel = l.filter(function (x) { return sel[x.rel]; }).length;
    var h = `<div class="sync-sub">${e(par.nome || '')} · <span>${txH('Estes vídeos não converteram para MP4 e não foram enviados. Vê o original e o MP4 com erro e escolhe o que fazer: marca um ou vários e usa os botões de baixo.')}</span></div><label class="sync-opcao"><input type="checkbox" ${(nSel === l.length ? 'checked' : '')} onchange="syncComErroTodosSel(this.checked)"> <span>${txH('Marcar todos')}</span> (${l.length})</label><div class="sync-comerro">`;
    l.forEach(function (x, i) {
      var porque = x.durMp4 && x.durOrig ? '<span>' + (tx('O MP4 ficou com {} e o original tem {}: o original deve estar estragado a partir daí.', hms(x.durMp4), hms(x.durOrig))) + '</span>' : '<span>' + e(tx(x.motivo)) + '</span>';
      h += '<div class="sync-comerro-item"><label class="sync-opcao"><input type="checkbox" ' + (sel[x.rel] ? 'checked' : '') + ' onchange="syncComErroSel(' + i + ', this.checked)"> <span><span translate="no">' + e(x.rel) + '</span>'
        + (x.aEnviar ? ` <span class="sync-tag novo">${txH('a enviar como está')}</span>` : '') + (x.enviado ? ` <span class="sync-tag alterado">${txH('no Telegram')}</span>` : '') + (!x.existe ? ` <span class="sync-tag">${txH('já não está no PC')}</span>` : '')
        + '<div class="sync-sub">' + porque + '</div></span></label><div class="sync-comerro-bts">'
        + (x.existe ? `<button class="btn sm" onclick="syncComErroAbrir(${i},'vlc')" title="${txH('Ver o original no VLC')}">${txH('▶ Original')}</button><button class="btn sm" onclick="syncComErroAbrir(${i},'pasta')" title="${txH('Abrir a pasta do original')}">${txH('📁 Original')}</button>` : '')
        + (x.temMp4 ? `<button class="btn sm" onclick="syncComErroAbrir(${i},'vlc-mp4')" title="${txH('Ver o MP4 com erro no VLC')}">${txH('▶ MP4')}</button><button class="btn sm" onclick="syncComErroAbrir(${i},'pasta-mp4')" title="${txH('Abrir a pasta do MP4 com erro')}">${txH('📁 MP4')}</button>` : '')
        + '</div></div>';
    });
    h += '</div>';
    var marcados = l.filter(function (x) { return sel[x.rel]; });
    var conta = function (f) { return marcados.filter(f).length; };
    var bt = function (acao, txt, n, cls, titulo) { return '<button class="btn sm' + (cls ? ' ' + cls : '') + '" ' + (n ? '' : 'disabled') + ' onclick="syncComErroFazer(\'' + acao + '\')" title="' + titulo + '"><span>' + txt + '</span> (' + n + ')</button>'; };
    h += '<div class="sync-sub"><b>' + (nSel ? tx('{} marcado(s):', nSel) : tx('Marca um ou mais vídeos para escolher o que fazer.')) + '</b></div>'
      + '<div class="sync-comerro-acoes">'
      + bt('enviar-original', tx('☁️ Enviar o original e apagar o MP4 com erro'), conta(function (x) { return x.existe && !x.enviado && !x.aEnviar; }), 'primary', tx('Sobe o ficheiro original, tal como está (já, se esta sincronização estiver a correr; senão na próxima). Depois de subir, o MP4 com erro é apagado.'))
      + bt('usar-mp4', tx('✅ Usar o MP4 mesmo assim'), conta(function (x) { return x.temMp4 && x.existe; }), '', tx('O MP4 com erro vai para a pasta do original e é enviado no lugar dele'))
      + bt('tentar', tx('↻ Tentar converter de novo'), conta(function (x) { return x.existe; }), '', tx('Volta a converter na próxima sincronização'))
      + bt('descartar-mp4', tx('✖ Apagar o MP4 com erro'), conta(function (x) { return x.temMp4; }), 'danger', tx('Apaga só o MP4 que falhou; o original fica'))
      + bt('reciclar', tx('🗑 Original para a Reciclagem e apagar o MP4 com erro'), conta(function (x) { return x.existe; }), 'danger', tx('O original vai para a Reciclagem do PC, o MP4 com erro é apagado e o vídeo sai da lista'))
      + bt('apagar', tx('☁️ Apagar do Telegram'), conta(function (x) { return x.enviado; }), 'danger', tx('Manda para a Reciclagem do Teldra os que já tinham subido'))
      + '</div>';
    // Marcar uma caixa redesenha a lista: guarda e repõe a posição e a caixa em foco (saltava sempre para o topo).
    var lista = c.querySelector('.sync-comerro'), topo = lista ? lista.scrollTop : 0, topoJanela = c.scrollTop;
    var foco = [].indexOf.call(c.querySelectorAll('input[type=checkbox]'), document.activeElement);
    c.innerHTML = h;
    if (foco >= 0) { var cx = c.querySelectorAll('input[type=checkbox]')[foco]; if (cx) cx.focus({ preventScroll: true }); }
    lista = c.querySelector('.sync-comerro'); if (lista) lista.scrollTop = topo;
    c.scrollTop = topoJanela;
  }
  async function recarregarComErro() {
    var id = S.comErroPar; if (!id) return;
    try {
      var d = await pedir(BASE + '/com-erro', { id: id });
      S.comErroLista = d.itens;
      var vivos = {}; d.itens.forEach(function (x) { if ((S.comErroSel || {})[x.rel]) vivos[x.rel] = true; }); S.comErroSel = vivos;
      var par = S.pares.find(function (x) { return x.id === id; }); if (par) par.comErro = d.itens.length;
    } catch (x) { S.comErroLista = []; toast(x.message, 6000); }
    desenharComErro();
    if (S.vista === 'lista' && S.aberto) desenhar();
  }
  window.syncComErro = function (id) {
    S.comErroPar = id; S.comErroLista = null; S.comErroSel = {};
    janelaComErro().classList.add('show'); desenharComErro(); recarregarComErro();
  };
  window.syncComErroFechar = function () { var el = document.getElementById('syncComErroModal'); if (el) el.classList.remove('show'); S.comErroPar = null; };
  window.syncComErroSel = function (i, v) { var x = S.comErroLista[i]; if (!x) return; S.comErroSel = S.comErroSel || {}; if (v) S.comErroSel[x.rel] = true; else delete S.comErroSel[x.rel]; desenharComErro(); };
  window.syncComErroTodosSel = function (v) { S.comErroSel = {}; if (v) (S.comErroLista || []).forEach(function (x) { S.comErroSel[x.rel] = true; }); desenharComErro(); };
  window.syncComErroAbrir = async function (i, onde) {
    var x = S.comErroLista && S.comErroLista[i]; if (!x) return;
    try { await pedir(BASE + '/com-erro/abrir', { id: S.comErroPar, rel: x.rel, onde: onde }); } catch (err) { toast(err.message, 6000); }
  };
  window.syncComErroFazer = async function (acao) {
    var id = S.comErroPar, sel = S.comErroSel || {};
    var l = (S.comErroLista || []).filter(function (x) { return sel[x.rel]; });
    var f = { 'enviar-original': function (x) { return x.existe && !x.enviado && !x.aEnviar; }, 'usar-mp4': function (x) { return x.temMp4 && x.existe; }, tentar: function (x) { return x.existe; },
      'descartar-mp4': function (x) { return x.temMp4; }, reciclar: function (x) { return x.existe; }, apagar: function (x) { return x.enviado; } }[acao];
    var rels = l.filter(f).map(function (x) { return x.rel; });
    if (!rels.length) return;
    if (acao === 'reciclar' && !confirm(tx('Mandar {} vídeo(s) para a Reciclagem do PC? O MP4 com erro de cada um também é apagado.', rels.length))) return;
    if (acao === 'apagar' && !confirm(tx('Mandar {} vídeo(s) do Telegram para a Reciclagem do Teldra?', rels.length))) return;
    if (acao === 'descartar-mp4' && !confirm(tx('Apagar {} MP4 com erro? Os originais ficam.', rels.length))) return;
    try {
      var d;
      if (acao === 'tentar') { for (var k = 0; k < rels.length; k++) await pedir(BASE + '/com-erro/tentar', { id: id, rel: rels[k] }); toast(tx('Voltam a ser convertidos na próxima sincronização: {}', rels.length), 4000); }
      else {
        d = await pedir(BASE + { 'enviar-original': '/com-erro/enviar-original', 'usar-mp4': '/com-erro/usar-mp4', 'descartar-mp4': '/com-erro/descartar-mp4', reciclar: '/com-erro/reciclar', apagar: '/com-erro/apagar-disco' }[acao], { id: id, rels: rels });
        if (d.erros && d.erros.length) toast(d.erros.map(function (x) { return x.rel + ': ' + tx(x.erro); }).join('\n'), 8000);
        else if (d.agora != null) toast(d.agora ? tx('A enviar já, nesta sincronização: {}{}', d.agora, (d.depois ? tx(' · na próxima sincronização: {}', d.depois) : '')) : tx('Sobem na próxima sincronização: {}', d.depois), 5000);
        else toast(tx('Feito: {}', d.ok), 3000);
      }
    } catch (err) { toast(err.message, 6000); }
    S.comErroSel = {};
    await recarregarComErro();
    // Escolha feita e nada mais por decidir (lista vazia ou só vídeos já a enviar como estão): a janela sai da frente.
    var resta = S.comErroLista || [];
    if (S.comErroPar && resta.every(function (x) { return x.aEnviar; })) syncComErroFechar();
  };

  /** Janela «Cópias repetidas»: o mesmo ficheiro mais do que uma vez no canal; as cópias a mais vão para a Reciclagem do Teldra. */
  function desenharRepetidos() {
    var el = document.getElementById('syncRepetidosModal');
    if (!el) {
      el = document.createElement('div');
      el.className = 'modal-bg'; el.id = 'syncRepetidosModal';
      el.innerHTML = `<div class="modal wide sync-modal"><div class="modal-hd"><h3>🧹 <span>${txH('Cópias repetidas')}</span></h3><button class="btn sm" onclick="syncRepetidosFechar()" title="${txH('Fechar')}">✕</button></div><div class="modal-bd" id="syncRepetidosCorpo"></div></div>`;
      document.body.appendChild(el);
    }
    el.classList.toggle('show', !!S.repPar);
    var c = document.getElementById('syncRepetidosCorpo'), l = S.repLista;
    if (!l) { c.innerHTML = `<div class="sync-sub">${txH('A procurar cópias repetidas…')}</div>`; return; }
    if (!l.length) { c.innerHTML = `<div class="set-card"><b>${txH('✅ Não há cópias repetidas.')}</b></div>`; return; }
    var n = 0, bytes = 0;
    l.forEach(function (x) { n += x.ids.length; bytes += x.ids.length * x.bytes; });
    var h = `<div class="sync-sub">${txH('O mesmo ficheiro está mais do que uma vez no disco, com o mesmo nome e o mesmo tamanho. Fica sempre a cópia mais recente.')}</div><div class="set-card"><b>${txH('{} ficheiro(s) · {} cópia(s) a mais · {}', l.length, n, fmtBytes(bytes))}</b></div><div class="sync-comerro">`;
    l.forEach(function (x) { h += `<div class="sync-comerro-item"><span translate="no">${e(x.caminho)}</span><div class="sync-sub">${fmtBytes(x.bytes)} · <span>${txH('{} cópia(s) a mais', x.ids.length)}</span></div></div>`; });
    h += '</div><div class="sync-comerro-acoes">' + (S.repFeito
      ? `<span class="sync-sub">${txH('A limpar… {} de {}', S.repFeito.feitas, S.repFeito.total)}</span>`
      : `<button class="btn danger" onclick="syncRepetidosLimpar()">${txH('Mandar {} cópia(s) para a Reciclagem do Teldra', n)}</button>`) + '</div>';
    var lista = c.querySelector('.sync-comerro'), topo = lista ? lista.scrollTop : 0;
    c.innerHTML = h;
    lista = c.querySelector('.sync-comerro'); if (lista) lista.scrollTop = topo;
  }
  async function lerRepetidos() {
    var id = S.repPar; if (!id) return;
    var l = [];
    try { l = (await pedir(BASE + '/repetidos', { id: id })).itens; }
    catch (x) { toast(x.message, 6000); if (S.repPar === id) syncRepetidosFechar(); return; }
    var p = S.pares.find(function (x) { return x.id === id; });
    if (p) { p.repetidas = l.reduce(function (n, x) { return n + x.ids.length; }, 0); if (S.vista === 'lista') desenhar(); }
    if (S.repPar !== id) return;
    S.repLista = l; desenharRepetidos();
  }
  window.syncRepetidos = function (id) {
    if (S.repFeito) return; // uma limpeza de cada vez
    S.repPar = id; S.repLista = null; desenharRepetidos(); lerRepetidos();
  };
  window.syncRepetidosFechar = function () { S.repPar = null; desenharRepetidos(); };
  window.syncRepetidosLimpar = async function () {
    var id = S.repPar, ids = [];
    if (!id || S.repFeito) return;
    (S.repLista || []).forEach(function (x) { ids = ids.concat(x.ids); });
    if (!ids.length || !confirm(tx('Mandar {} cópia(s) a mais para a Reciclagem do Teldra? Fica uma de cada ficheiro. Podes repô-las enquanto não esvaziares a Reciclagem.', ids.length))) return;
    S.repFeito = { feitas: 0, total: ids.length }; desenharRepetidos();
    try {
      // Aos poucos, para mostrar o andamento; fechar a janela para depois do grupo em curso.
      for (var i = 0; i < ids.length && S.repPar === id; i += 10) {
        await pedir(BASE + '/repetidos/limpar', { id: id, ids: ids.slice(i, i + 10) });
        S.repFeito.feitas = Math.min(ids.length, i + 10);
        if (S.repPar === id) desenharRepetidos();
      }
      toast(tx('Feito: {}', S.repFeito.feitas), 4000);
    } catch (x) { toast(x.message, 7000); }
    S.repFeito = null;
    await lerRepetidos();
  };

  function formEditar() {
    var p = S.editar || {};
    var novo = !p.id;
    var exc = (p.exclusoes || S.exclusoesPadrao).join('\n');
    return `<div class="set-card"><b>${(novo ? tx('Nova sincronização') : tx('Editar «{}»', e(p.nome)))}</b><div class="field"><label>${txH('Nome')}</label><input id="syncNome" maxlength="80" placeholder="${txH('Ex.: Fotos do telemóvel')}" value="${e(p.nome || '')}"></div><div class="field"><label>${txH('Pasta do PC')}</label><div style="display:flex;gap:6px"><input id="syncLocal" placeholder="${txH('C:\\Fotos ou /home/bruno/Fotos')}" value="${e(p.local || '')}"><button class="btn" onclick="syncEscolherPasta()">${txH('📁 Escolher…')}</button></div></div><div class="field"><label>${txH('Subpastas a incluir')}</label><div class="sync-sub" id="syncSubResumo">${resumoSubpastas()}</div><div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm" onclick="syncArvore()">${txH('📂 Escolher subpastas…')}</button></div><div id="syncArvore" class="sync-arvore"></div></div>${campoDisco(p)}<div class="field"><label>${txH('Pasta no Teldra (destino)')}</label><div style="display:flex;gap:6px"><input id="syncDestino" placeholder="${txH('/Telegram/Cópias/Fotos')}" value="${e(p.destino || '')}"><button class="btn" onclick="syncUsarPastaAberta()" title="${txH('Usa a pasta que está aberta no painel')}">${txH('Pasta aberta')}</button></div><div class="sync-sub">${txH('Se a pasta ainda não existir, o Teldra cria-a na primeira sincronização.')}</div></div><div class="field"><label>${txH('Modo')}</label><label class="sync-opcao"><input type="radio" name="syncModo" value="espelho" ${(p.modo !== 'atualizar' ? 'checked' : '')}> <span><b>${txH('Espelho')}</b>${txH(': o disco fica igual à pasta do PC. O que já não estiver no PC vai para a Reciclagem do Teldra.')}</span></label><label class="sync-opcao"><input type="radio" name="syncModo" value="atualizar" ${(p.modo === 'atualizar' ? 'checked' : '')}> <span><b>${txH('Atualizar')}</b>${txH(': só envia ficheiros novos e alterados. Nunca apaga nada no disco.')}</span></label></div><div class="field"><label>Sincronizar sozinho de N em N minutos (0 = só à mão)</label><input id="syncIntervalo" type="number" min="0" max="1440" value="${(p.intervaloMin || 0)}"></div><div class="field"><label>${txH('Ignorar (um padrão por linha; * e ? servem de curinga; com / aplica-se ao caminho)')}</label><textarea id="syncExclusoes" rows="5" class="sync-txt">${e(exc)}</textarea></div><div style="display:flex;gap:6px;justify-content:flex-end"><button class="btn" onclick="syncVoltar()">${txH('Cancelar')}</button><button class="btn primary" onclick="syncGuardar()">${txH('Guardar')}</button></div></div>`;
  }

  // ---------- Subpastas a incluir (árvore com caixas; as desmarcadas ficam de fora) ----------
  function lc(x) { return String(x).toLowerCase(); }
  function excluida(rel) { return (S.excluir || []).some(function (x) { return lc(rel) === lc(x) || lc(rel).indexOf(lc(x) + '/') === 0; }); }
  function antepassadoExcluido(rel) { return (S.excluir || []).some(function (x) { return lc(rel).indexOf(lc(x) + '/') === 0; }); }
  function resumoSubpastas() {
    var l = S.excluir || [];
    if (!l.length) return tx('Todas as subpastas entram (as novas também).');
    return '<span>' + (tx('{} subpasta(s) de fora:', l.length)) + '</span> <span translate="no">' + l.slice(0, 4).map(e).join(', ') + (l.length > 4 ? ', …' : '') + '</span>';
  }
  function linhasArvore(rel, nivel) {
    var filhos = S.arvore[rel];
    if (!filhos) return `<div class="sync-sub" style="padding-left:${(nivel * 18)}px">${txH('A ler as subpastas…')}</div>`;
    if (!filhos.length) return nivel ? '' : `<div class="sync-sub">${txH('Esta pasta não tem subpastas.')}</div>`;
    return filhos.map(function (x) {
      var bloq = antepassadoExcluido(x.rel), marc = !excluida(x.rel), aberto = S.abertos[lc(x.rel)];
      var r = '<div class="sync-arv-linha" style="padding-left:' + (nivel * 18) + 'px">'
        + (x.temSubpastas ? '<span class="sync-arv-seta" onclick="syncSubAbrir(' + e(JSON.stringify(x.rel)) + ')">' + (aberto ? '▾' : '▸') + '</span>' : '<span class="sync-arv-seta"></span>')
        + '<label><input type="checkbox" ' + (marc ? 'checked ' : '') + (bloq ? 'disabled ' : '') + 'onchange="syncSubMarcar(' + e(JSON.stringify(x.rel)) + ', this.checked)"> <span translate="no">📁 ' + e(x.nome) + '</span></label>'
        + ' <i class="sync-arv-info">' + fmtBytes(x.bytes) + (x.completo ? '' : '+') + ' · <span>' + (tx('{} ficheiro(s)', (x.ficheiros + (x.completo ? '' : '+')))) + '</span></i></div>';
      if (aberto) r += linhasArvore(x.rel, nivel + 1);
      return r;
    }).join('');
  }
  function desenharArvore() {
    var a = document.getElementById('syncArvore'), r = document.getElementById('syncSubResumo');
    if (r) r.innerHTML = resumoSubpastas();
    if (!a || !S.arvoreLocal) return;
    a.innerHTML = `<div class="sync-sub">${txH('Desmarca as subpastas que não queres enviar. No Espelho, o que já estiver no disco dessas pastas nunca vai para a Reciclagem.')}</div><div style="display:flex;gap:6px;margin:4px 0"><button class="btn sm" onclick="syncSubTodas(true)">${txH('☑ Todas')}</button><button class="btn sm" onclick="syncSubTodas(false)">${txH('☐ Nenhuma')}</button></div><div class="sync-arv-lista">${linhasArvore('', 0)}</div>`;
  }
  async function lerSubpastas(rel) {
    try { var d = await pedir(BASE + '/subpastas', { local: S.arvoreLocal, rel: rel }); S.arvore[rel] = d.subpastas || []; }
    catch (x) { S.arvore[rel] = []; toast(x.message, 6000); }
    desenharArvore();
  }
  window.syncArvore = function () {
    var local = (document.getElementById('syncLocal').value || '').trim();
    if (!local) { toast(tx('Indica primeiro a pasta do PC.'), 4000); return; }
    if (S.arvoreLocal !== local) { S.arvore = {}; S.abertos = {}; S.arvoreLocal = local; }
    desenharArvore();
    if (!S.arvore['']) lerSubpastas('');
  };
  window.syncSubAbrir = function (rel) {
    S.abertos[lc(rel)] = !S.abertos[lc(rel)];
    desenharArvore();
    if (S.abertos[lc(rel)] && !S.arvore[rel]) lerSubpastas(rel);
  };
  window.syncSubMarcar = function (rel, marcado) {
    var l = (S.excluir || []).filter(function (x) { return lc(x) !== lc(rel) && lc(x).indexOf(lc(rel) + '/') !== 0; });
    if (!marcado) l.push(rel);
    S.excluir = l.sort();
    desenharArvore();
  };
  window.syncSubTodas = function (todas) {
    S.excluir = todas ? [] : (S.arvore[''] || []).map(function (x) { return x.rel; });
    desenharArvore();
  };

  // ---------- Disco de destino (com vários discos Telegram no painel, a vista fundida não diz em qual) ----------
  function discosDisponiveis() {
    return ((typeof state !== 'undefined' && state.discos) || []).filter(function (d) { return d.ativo || d.noPainel; });
  }
  function nomeDisco(id) {
    var d = ((typeof state !== 'undefined' && state.discos) || []).find(function (x) { return String(x.id) === String(id); });
    return d ? (d.nome || d.title || '') : '';
  }
  function discoDaPastaAberta() {
    var sp = (typeof state !== 'undefined' && state.path) || '';
    var m = /^\/_disco\/(-?[0-9]+)/.exec(sp);
    if (m) return m[1];
    var a = discosDisponiveis().find(function (d) { return d.ativo; });
    return a ? String(a.id) : '';
  }
  function campoDisco(p) {
    var ds = discosDisponiveis();
    if (!ds.length || p.nuvem === 'gdrive') return '';
    var sel = String(p.discoId || discoDaPastaAberta());
    return `<div class="field"><label>${txH('Disco de destino')}</label><select id="syncDisco">${ds.map(function (d) { return '<option value="' + e(d.id) + '"' + (String(d.id) === sel ? ' selected' : '') + ' translate="no">' + e(d.nome || d.title) + (d.ativo ? ' ★' : '') + '</option>'; }).join('')}</select><div class="sync-sub">${(ds.length > 1 ? 'Com vários discos no painel, a vista fundida mostra-os juntos: escolhe aqui em qual ficam os ficheiros (★ = disco ativo).' : tx('Os ficheiros ficam neste disco, mesmo que mais tarde ative outro.'))}</div></div>`;
  }

  function lista(titulo, itens, fmt, total) {
    if (!itens.length) return '';
    return '<details class="sync-lista"' + (itens.length <= 30 ? ' open' : '') + '><summary>' + titulo + ' (' + total + ')</summary><div class="sync-itens">'
      + itens.map(fmt).join('') + (total > itens.length ? `<div class="sync-sub">${txH('… e mais {}.', (total - itens.length))}</div>` : '') + '</div></details>';
  }

  /** Cartões da comparação: cada um abre por baixo a lista dos seus ficheiros. */
  function cartoesPlano(pl) {
    var r = pl.resumo, lp = pl.lidoNoPc || {};
    var enviarFmt = function (x) { return '<div><span class="sync-tag ' + x.motivo + '">' + (x.motivo === 'novo' ? 'novo' : 'alterado') + '</span>' + (x.conv ? '<span class="sync-tag conv" title="' + (x.conv === 'remux' ? tx('Só muda de contentor') : tx('Conversão completa')) + '">MP4</span>' : '') + '<span translate="no">' + e(x.rel) + '</span> <i>' + fmtBytes(x.bytes) + '</i></div>'; };
    var simples = function (x) { return '<div><span translate="no">' + e(x.rel) + '</span> <i>' + fmtBytes(x.bytes) + '</i></div>'; };
    // Alterado: o que mudou entre o PC e o disco (tamanho e data dos dois lados).
    var alteradoFmt = function (x) {
      if (x.discoBytes == null) return enviarFmt(x);
      var lado = function (nome, b, m) { return '<span>' + nome + '</span> ' + fmtBytes(b) + (m ? ' · ' + fmtDate(m) : ''); };
      return '<div class="sync-item-alt"><div>' + (x.conv ? '<span class="sync-tag conv">MP4</span>' : '') + '<span translate="no">' + e(x.rel) + '</span></div><div class="sync-sub">'
        + (x.incompleto ? `<span>${txH('No disco está incompleto (faltam partes).')}</span>` : lado(tx('PC:'), x.bytes, x.pcMtime) + ' → ' + lado(tx('disco:'), x.discoBytes, x.discoMtime)) + '</div></div>';
    };
    var motivoIgn = function (r) {
      return r === 'atalho' ? tx('atalho para outra pasta') : r === 'pasta desmarcada' ? tx('subpasta desmarcada') : r === 'vazio' ? tx('vazio (0 bytes): o Telegram não guarda ficheiros vazios')
        : r === 'com erro' ? tx('vídeo com erro (não converteu)') : tx('regra «{}»', e(r));
    };
    var ignorados = (lp.ignorados || []).concat((pl.vaziosLista || []).map(function (x) { return { rel: x, regra: 'vazio' }; }), (pl.comErroLista || []).map(function (x) { return { rel: x, regra: tx('com erro') }; }));
    var cs = [
      { id: 'novos', n: r.novos, txt: 'novos', itens: pl.novosLista || pl.enviar.filter(function (x) { return x.motivo === 'novo'; }), fmt: enviarFmt },
      { id: 'alterados', n: r.alterados, txt: 'alterados', itens: pl.alteradosLista || pl.enviar.filter(function (x) { return x.motivo === 'alterado'; }), fmt: alteradoFmt },
      { id: 'enviar', n: r.novos + r.alterados, valor: fmtBytes(r.bytesEnviar), txt: tx('a enviar'), itens: pl.enviar, fmt: enviarFmt },
      { id: 'reciclagem', n: r.apagarItens, valor: r.apagarFicheiros, txt: tx('para a Reciclagem'), itens: pl.apagar, fmt: function (x) { return '<div>' + (x.tipo === 'dir' ? '📁 ' : '') + '<span translate="no">' + e(x.rel) + '</span>' + (x.tipo === 'file' ? ' <i>' + fmtBytes(x.bytes) + '</i>' : '') + '</div>'; } },
      { id: 'iguais', n: r.iguais, txt: 'iguais', itens: pl.iguaisLista || [], fmt: simples },
      { id: 'ignorados', n: (lp.excluidos || 0) + (lp.atalhos || 0) + (r.vazios || 0) + (pl.comErro || 0), txt: 'ignorados', itens: ignorados, fmt: function (x) { return '<div><span translate="no">' + e(x.rel) + '</span> <i>(<span>' + motivoIgn(x.regra) + '</span>)</i></div>'; } },
    ];
    if (r.pastasNovas) cs.push({ id: 'pastas', n: r.pastasNovas, txt: tx('pastas novas'), itens: pl.pastas.map(function (x) { return { rel: x }; }), fmt: function (x) { return '<div>📁 <span translate="no">' + e(x.rel) + '</span></div>'; } });
    var aberto = cs.find(function (c) { return c.id === S.cartao && c.n; });
    var h = '<div class="sync-resumo sync-cartoes">'
      + cs.map(function (c) {
        return '<button type="button" class="sync-cartao' + (aberto === c ? ' ativo' : '') + '"' + (c.n ? ' onclick="syncCartao(\'' + c.id + '\')" title="Ver a lista"' : ' disabled') + '>'
          + '<span>' + (c.valor != null ? c.valor : c.n) + '</span>' + c.txt + '</button>';
      }).join('') + '</div>';
    S._cartaoAberto = aberto || null;
    if (aberto) {
      h += '<div class="sync-cartao-lista">'
        + (aberto.itens.length > 10 ? `<input class="sync-filtro" placeholder="${txH('Filtrar pelo nome…')}" value="${e(S.cartaoFiltro || '')}" oninput="syncCartaoFiltro(this.value)">` : '')
        + '<div class="sync-itens" id="syncCartaoItens">' + itensCartao() + '</div></div>';
    }
    return h;
  }
  /** Lista do cartão aberto: filtrada pelo nome, os primeiros 50 e «Mostrar mais». */
  function itensCartao() {
    var c = S._cartaoAberto; if (!c) return '';
    if (!c.itens.length) return `<div class="sync-sub">${txH('A lista não está disponível.')}</div>`;
    var f = String(S.cartaoFiltro || '').toLowerCase().trim();
    var l = f ? c.itens.filter(function (x) { return String(x.rel).toLowerCase().indexOf(f) >= 0; }) : c.itens;
    var ver = S.cartaoVer || 50;
    var h = l.slice(0, ver).map(c.fmt).join('');
    if (!l.length) h += `<div class="sync-sub">${txH('Nenhum ficheiro com esse nome.')}</div>`;
    if (l.length > ver) h += '<button class="btn sm" onclick="syncCartaoMais()">' + (tx('Mostrar mais ({})', (l.length - ver))) + '</button>';
    else if (!f && c.n > c.itens.length) h += '<div class="sync-sub">' + (tx('… e mais {}.', (c.n - c.itens.length))) + '</div>';
    return h;
  }
  window.syncCartaoFiltro = function (v) { S.cartaoFiltro = v; S.cartaoVer = 50; var d = document.getElementById('syncCartaoItens'); if (d) d.innerHTML = itensCartao(); };
  window.syncCartaoMais = function () { S.cartaoVer = (S.cartaoVer || 50) + 200; var d = document.getElementById('syncCartaoItens'); if (d) d.innerHTML = itensCartao(); };

  function vistaPlano() {
    var pl = S.plano, r = pl.resumo;
    var par = S.pares.find(function (x) { return x.id === pl.parId; }) || {};
    var nada = !pl.enviar.length && !pl.apagar.length && !pl.pastas.length;
    var lp = pl.lidoNoPc || {};
    var h = `<div class="set-card"><b>${txH('🔍 Comparação: {} · {}', e(par.nome), modoTxt(pl.modo))}</b>${(pl.discoNome ? `<div class="sync-sub">💽 <span>${txH('Disco de destino:')}</span> <b translate="no">${e(String(pl.discoNome).replace(/^TeleDrive\s+/, '').replace(/\s*\(.*\)\s*$/, ''))}</b> <span translate="no">${e(pl.destinoReal || par.destino)}</span></div>` : '')}${cartoesPlano(pl)}${(lp && !lp.ficheiros
        ? `<div class="sync-sub sync-aviso">${txH('⚠️ Não encontrei nenhum ficheiro na pasta do PC')} <b>${e(par.local)}</b>${txH('. Confirma o caminho (no Explorador, clica na barra de endereço da pasta e copia o caminho).{}', (r.ficheirosRemotos ? tx(' Por segurança, a sincronização fica bloqueada enquanto a pasta estiver vazia.') : ''))}</div>`
        : (nada ? `<div class="sync-sub">${txH('✅ Está tudo igual. Não há nada para sincronizar.')}</div>` : ''))}${(pl.sugestoes && pl.sugestoes.length
        ? `<div class="sync-sub">${txH('Os teus ficheiros parecem estar noutra pasta. O Windows mostra «{}», mas a pasta verdadeira é:', e(par.local.split(/[\\/]/).pop()))}</div>${pl.sugestoes.map(function (x, i) { return `<div class="sync-sugestao"><span title="${e(x.origem)}">📁 ${e(x.caminho)} <i>(${e(x.origem)})</i></span><button class="btn sm primary" onclick="syncUsarSugestao(${i})">${txH('Usar esta')}</button></div>`; }).join('')}`
        : '')}`;
    h += blocoConversao(pl, par);
    if (!pl.destinoExiste) h += `<div class="sync-sub">${txH('A pasta de destino ainda não existe e vai ser criada.')}</div>`;
    if (pl.avisos.length) h += lista(tx('⚠️ Avisos'), pl.avisos, function (x) { return '<div>' + '<span translate="no">' + e(x.rel) + '</span>: <span>' + e(tx(x.aviso)) + '</span>' + '</div>'; }, pl.avisos.length);
    if (pl.errosLeitura && pl.errosLeitura.length) h += lista(tx('⚠️ Não consegui ler no PC'), pl.errosLeitura, function (x) { return '<div><span translate="no">' + e(x.rel) + '</span>: <span>' + e(tx(x.erro)) + '</span></div>'; }, pl.errosLeitura.length);
    if (r.requerConfirmacao) h += `<label class="sync-opcao sync-aviso"><input type="checkbox" id="syncConfirmar"> <span>${txH('Vão para a Reciclagem')} <b>${txH('{} de {}', r.apagarFicheiros, r.ficheirosRemotos)}</b> ${txH('ficheiros do disco (mais de 10%). Confirmo que é isto que quero. Sem esta caixa, só envio e não apago nada.')}</span></label>`;
    var ativa = correA(pl.parId);
    var so = !!(par.conversao && par.conversao.ativo && par.conversao.soConverter);
    h += `<div style="display:flex;gap:6px;justify-content:flex-end"><button class="btn" onclick="syncVoltar()">${txH('Voltar')}</button><button class="btn" onclick="syncComparar('${pl.parId}')">${txH('↻ Comparar de novo')}</button>${(so ? `<button class="btn primary" ${(ativa || !(pl.conversao && (pl.conversao.converter + pl.conversao.remux)) ? 'disabled' : '')} onclick="syncIniciar('${pl.parId}')">${txH('🎞 Só converter')}</button></div>`
        : '<button class="btn primary" ' + (nada || ativa ? 'disabled' : '') + ' onclick="syncIniciar(\'' + pl.parId + '\')">⇅ Sincronizar</button></div>')}`;
    return h + '</div>';
  }
  window.syncCartao = function (id) { S.cartao = S.cartao === id ? null : id; S.cartaoFiltro = ''; S.cartaoVer = 50; desenhar(); };
  window.syncDobra = function (qual, aberto) { if (qual === 'conv') S.convAberta = aberto; else S.detAberto = aberto; };

  /** Linha única na caixa do canto, enquanto a janela está fechada (minimizada). */
  window.linhaSincronizacaoTray = function () {
    if (S.aberto) return '';
    return ativas().map(function (t) {
      var pct = Math.floor(t.percentagem || 0);
      var det = t.fase === 'a criar pastas' ? tx('A criar pastas ({} de {})', t.pastasFeitas, t.pastasTotal)
        : t.esperaFloodSeg ? tx('Pausa do Telegram (FloodWait): retoma em {}', tempoTxt(t.esperaFloodSeg))
        : (t.conversao && t.conversao.aEsperar && t.conversao.atual && !t.pausada) ? tx('A converter um vídeo para MP4 ({}%)', (t.conversao.atual.pct || 0))
        : t.aCancelar ? tx('A cancelar… a terminar o ficheiro em curso')
        : t.aPausar ? tx('A pausar… a terminar o ficheiro em curso')
        : t.pausada ? tx('Em pausa')
        : t.soConverter ? ((t.conversao && t.conversao.atual) ? tx('A converter um vídeo para MP4 ({}%)', (t.conversao.atual.pct || 0)) : tx('Só converter'))
        : (tx('{} de {} ficheiros · {}/s{}', t.ficheirosFeitos, t.ficheirosTotal, fmtBytes(t.velocidade), (t.segundosRestantes != null ? tx(' · faltam {}', tempoTxt(t.segundosRestantes)) : '')));
      return `<div class="tray-pano sync-tray" onclick="abrirSincronizacao()" title="${txH('Abrir «Sincronizar pastas»')}"><div class="tray-row-hd"><b>${(t.soConverter ? '🎞 ' : '🔄 ')}${e(t.nome)}</b><span>${pct}%</span></div><div class="tray-det">${e(det)}</div><div class="bar bar-global"><div style="width:${pct}%"></div></div></div>`;
    }).join('');
  };
  function refrescarTray() {
    try { if (typeof renderTray === 'function') renderTray((state.status && state.status.active) || []); } catch (x) {}
  }

  function atualizarPill() {
    var pill = document.getElementById('syncNavPill');
    if (!pill) return;
    var l = ativas(), t = l[0];
    if (l.length > 1) { pill.style.display = ''; pill.textContent = l.length + '×'; }
    else if (t) { pill.style.display = ''; pill.textContent = t.esperaFloodSeg ? '⏳' : t.aCancelar ? '✕' : (t.pausada ? '⏸' : Math.floor(t.percentagem || 0) + '%'); }
    else pill.style.display = 'none';
  }

  async function tique() {
    var antes = {};
    ativas().forEach(function (t) { antes[t.parId] = true; });
    try { var d = await pedir(BASE + '/estado'); guardarTarefas(d); }
    catch (x) { return agendar(); }
    if (S.aberto && corpo()) refrescarProgresso();
    atualizarPill();
    refrescarTray();
    var acabaram = (S.tarefas || []).filter(function (t) { return antes[t.parId] && !t.ativa; });
    acabaram.forEach(function (t) { toast(tx('Sincronização «{}» {}.', t.nome, faseTxt(t.fase)), 5000); });
    if (acabaram.length) {
      if (S.aberto) carregar();
      try { if (typeof loadList === 'function') loadList(); } catch (x) {}
    }
    agendar();
  }
  function agendar() {
    clearTimeout(S.timer);
    var rapido = ativas().length > 0 || S.aberto;
    S.timer = setTimeout(tique, rapido ? 1000 : 15000);
  }

  window.abrirSincronizacao = function () {
    S.aberto = true; S.vista = 'lista'; S.plano = null;
    document.getElementById('syncModal').classList.add('show');
    refrescarTray();
    corpo().innerHTML = `<div class="sync-sub">${txH('A carregar…')}</div>`;
    carregar(); agendar();
  };
  window.fecharSincronizacao = function () {
    S.aberto = false;
    document.getElementById('syncModal').classList.remove('show');
    refrescarTray();
    agendar();
  };
  window.minimizarSincronizacao = function () {
    var ativa = ativas().length > 0;
    fecharSincronizacao();
    if (ativa) toast(tx('A sincronização continua. Vê o progresso no canto e clica lá para voltar.'), 4000);
  };
  window.syncVoltar = function () { S.vista = 'lista'; S.editar = null; S.plano = null; desenhar(); };
  window.syncEditar = function (id) {
    var sp = (typeof state !== 'undefined' && state.path) || '';
    var aberta = sp && sp !== '/' && (sp.indexOf('/_') !== 0 || sp.indexOf('/_disco/') === 0) ? sp : '';
    S.editar = id ? Object.assign({}, S.pares.find(function (x) { return x.id === id; })) : { destino: aberta };
    S.excluir = (S.editar.pastasExcluidas || []).slice(); S.arvore = {}; S.abertos = {}; S.arvoreLocal = '';
    S.vista = 'editar'; desenhar();
  };
  window.syncUsarPastaAberta = function () {
    // Aceita a pasta aberta no painel, chegue-se lá pelo Meu Drive, pelas Subpastas ou pelo caminho de cima (a raiz incluída)
    var p = (typeof state !== 'undefined' && state.path) || '/';
    if (p.indexOf('/_') === 0 && p.indexOf('/_disco/') !== 0) { toast(tx('Abre no painel uma pasta do disco: Recentes, Favoritos, Ficheiros off-line e Reciclagem não servem de destino.'), 5000); return; }
    document.getElementById('syncDestino').value = p;
    var m = /^\/_disco\/(-?[0-9]+)/.exec(p), sd = document.getElementById('syncDisco');
    if (sd && m) sd.value = m[1];
    if (p === '/' || /^\/_disco\/-?[0-9]+\/?$/.test(p)) toast(tx('Destino: a raiz do disco.'), 3000);
  };
  window.syncEscolherPasta = async function () {
    var aviso = avisoEspera(tx('Abre-se uma janela do sistema para escolheres a pasta…'));
    try { var d = await pedir(BASE + '/escolher-pasta', {}); if (d.caminho) document.getElementById('syncLocal').value = d.caminho; }
    catch (x) { toast(tx('Não deu para abrir a janela de pastas: escreve o caminho à mão.')); }
    finally { aviso.fim(); }
  };
  window.syncGuardar = async function () {
    var modo = (document.querySelector('input[name="syncModo"]:checked') || {}).value || 'espelho';
    var corpoP = {
      id: S.editar && S.editar.id, nome: document.getElementById('syncNome').value,
      local: document.getElementById('syncLocal').value, destino: document.getElementById('syncDestino').value,
      discoId: document.getElementById('syncDisco') ? document.getElementById('syncDisco').value : undefined,
      nuvem: (S.editar && S.editar.nuvem) || ((typeof state !== 'undefined' && state.uploadTarget === 'gdrive' && !(state.uiSources && state.uiSources.telegram)) ? 'gdrive' : 'teledrive'),
      modo: modo, intervaloMin: Number(document.getElementById('syncIntervalo').value) || 0,
      exclusoes: document.getElementById('syncExclusoes').value.split(/\r?\n/),
      pastasExcluidas: S.excluir || [],
    };
    var dst = String(corpoP.destino || '').trim();
    var naRaiz = !dst || dst === '/' || /^\/_disco\/-?[0-9]+\/?$/.test(dst);
    if (naRaiz && modo === 'espelho' && !confirm(tx('O destino é a raiz do disco e o modo é Espelho: tudo o que estiver no disco e não estiver na pasta do PC vai para a Reciclagem do Teldra.\n\nAo comparar à mão vês a lista antes; as sincronizações automáticas correm sem a mostrar. Guardar assim?'))) return;
    try { await pedir(BASE + '/guardar', corpoP); toast(tx('Sincronização guardada.')); S.vista = 'lista'; S.editar = null; carregar(); }
    catch (x) { toast(x.message, 6000); }
  };
  window.syncApagarPar = async function (id) {
    var p = S.pares.find(function (x) { return x.id === id; });
    if (!p || !confirm(tx('Remover a sincronização «{}»? Os ficheiros no PC e no Teldra ficam como estão.', p.nome))) return;
    try { await pedir(BASE + '/apagar', { id: id }); carregar(); } catch (x) { toast(x.message, 6000); }
  };
  window.syncComparar = async function (id) {
    corpo().innerHTML = `<div id="syncTarefaBox">${tarefasHtml()}</div><div class="set-card">${txH('🔍 A comparar a pasta do PC com o disco…')}</div>`;
    try { var d = await pedir(BASE + '/comparar', { id: id }); S.plano = d.plano; S.vista = 'plano'; desenhar(); }
    catch (x) { toast(x.message, 7000); S.vista = 'lista'; desenhar(); }
  };
  window.syncUsarSugestao = async function (i) {
    var pl = S.plano, sug = pl && pl.sugestoes && pl.sugestoes[i];
    if (!sug) return;
    try { await pedir(BASE + '/mudar-pasta', { id: pl.parId, local: sug.caminho }); toast(tx('Pasta do PC mudada para {}', sug.caminho)); var d = await pedir(BASE); S.pares = d.pares || []; syncComparar(pl.parId); }
    catch (x) { toast(x.message, 6000); }
  };
  window.syncIniciar = async function (id) {
    var cx = document.getElementById('syncConfirmar');
    try {
      var d = await pedir(BASE + '/iniciar', { id: id, confirmarApagar: !!(cx && cx.checked) });
      guardarTarefas(d); S.vista = 'lista'; S.plano = null; carregar(); agendar();
    } catch (x) { toast(x.message, 7000); }
  };
  window.syncPausar = async function (pausada, id) {
    try { var d = await pedir(BASE + '/pausar', { pausada: pausada, id: id }); guardarTarefas(d); redesenharTarefa(); } catch (x) { toast(x.message); }
  };
  window.syncMudarConversao = async function (recomparar) {
    var pl = S.plano; if (!pl) return;
    var par = S.pares.find(function (x) { return x.id === pl.parId; }); if (!par) return;
    var at = document.getElementById('syncConvAtivo'), ao = document.getElementById('syncConvAoLado');
    var orig = document.querySelector('input[name="syncConvOriginal"]:checked');
    var antes = par.conversao || {};
    var so = document.getElementById('syncConvSo'), mn = document.getElementById('syncConvMin');
    var conv = { ativo: !!(at && at.checked), guardarAoLado: ao ? ao.checked : antes.guardarAoLado !== false, original: orig ? orig.value : (antes.original || 'manter'),
      soConverter: so ? so.checked : !!antes.soConverter, minLivreGB: mn ? Number(mn.value) || 20 : (antes.minLivreGB || 20) };
    var fal = document.querySelector('input[name="syncConvFalha"]:checked');
    conv.seFalhar = fal ? fal.value : (antes.seFalhar || 'nao-enviar');
    try {
      var d = await pedir(BASE + '/conversao', { id: pl.parId, conversao: conv });
      Object.assign(par, d.par);
      if (recomparar && conv.ativo) syncComparar(pl.parId); else desenhar();
    } catch (x) { toast(x.message, 6000); }
  };
  window.syncErrosToggle = function (aberto) { S.errosAbertos = !!aberto; };
  window.syncInterromper = async function (id) {
    try { var d = await pedir(BASE + '/interromper', { id: id }); guardarTarefas(d); redesenharTarefa(); } catch (x) { toast(x.message); }
  };
  function redesenharTarefa() {
    if (S.aberto && corpo()) refrescarProgresso();
    atualizarPill(); refrescarTray();
  }
  // Cancelar, como Pausar: espera que o ficheiro em curso acabe de subir; enquanto espera há «Cancelar já» e «Não cancelar».
  window.syncCancelar = async function (id) {
    var t = (S.tarefas || []).find(function (x) { return x.parId === id; }) || S.tarefa;
    var aMeio = t && t.atual && !t.esperaFloodSeg;
    if (!confirm(aMeio
      ? tx('Cancelar a sincronização? O ficheiro em curso acaba de subir e depois para. O que já foi enviado fica. (Enquanto espera, podes escolher «Cancelar já».)')
      : tx('Cancelar a sincronização? O que já foi enviado fica.'))) return;
    try { var d = await pedir(BASE + '/cancelar', { id: id }); guardarTarefas(d); redesenharTarefa(); } catch (x) { toast(x.message); }
  };
  window.syncCancelarJa = async function (id) {
    try { var d = await pedir(BASE + '/cancelar', { imediato: true, id: id }); guardarTarefas(d); redesenharTarefa(); } catch (x) { toast(x.message); }
  };
  window.syncNaoCancelar = async function (id) {
    try { var d = await pedir(BASE + '/nao-cancelar', { id: id }); guardarTarefas(d); redesenharTarefa(); } catch (x) { toast(x.message); }
  };

  // Primeira verificação (mostra a percentagem no botão se uma sincronização agendada estiver a correr).
  setTimeout(tique, 3000);
})();
