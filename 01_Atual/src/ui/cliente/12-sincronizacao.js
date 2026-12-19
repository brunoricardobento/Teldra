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
  function modoTxt(m) { return m === 'atualizar' ? 'Atualizar (só envia)' : 'Espelho (PC → Teldra)'; }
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
    } catch (x) { corpo().innerHTML = '<div class="set-card">Não consegui ler as sincronizações: ' + e(x.message) + '</div>'; return; }
    desenhar();
  }

  // Várias sincronizações podem correr ao mesmo tempo: uma tarefa (e um cartão) por sincronização.
  function guardarTarefas(d) { S.tarefas = d.tarefas || (d.tarefa ? [d.tarefa] : []); S.tarefa = S.tarefas.find(function (t) { return t.ativa; }) || S.tarefas[0] || null; }
  function ativas() { return (S.tarefas || []).filter(function (t) { return t.ativa; }); }
  function correA(id) { return ativas().some(function (t) { return t.parId === id; }); }
  // O progresso de cada tarefa vive dentro do cartão da sua sincronização (pedido do Bruno, 17/12: plano e progresso juntos).
  // Em cima só ficam as tarefas de sincronizações que já não estão na lista; na comparação e na edição não aparecem.
  function tarefaDe(id) { return (S.tarefas || []).find(function (t) { return t.parId === id; }) || null; }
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
    var linha2 = '<span>' + enviados + ' de ' + t.ficheirosTotal + ' ficheiros enviados</span>'
      + (t.ficheirosComErro ? ' · <span class="sync-erro-txt">' + t.ficheirosComErro + ' com erro</span>' : '')
      + (t.porEnviar && !t.ativa ? ' · <span>' + t.porEnviar + ' por enviar</span>' : '')
      + ' · <span>' + fmtBytes(Math.max(0, t.bytesFeitos - (t.bytesComErro || 0))) + ' de ' + fmtBytes(t.bytesTotal) + '</span>';
    if (t.soConverter) linha2 = '🎞 Só converter: nada é enviado para o Telegram.';
    var estado = t.ativa
      ? (t.fase === 'a criar pastas' ? '📁 A criar as pastas no disco (' + t.pastasFeitas + ' de ' + t.pastasTotal + ')…'
        : t.esperaFloodSeg ? '⏳ O Telegram pediu uma pausa (FloodWait). Retoma sozinho dentro de ' + tempoTxt(t.esperaFloodSeg) + '.'
        : (t.conversao && t.conversao.aEsperar && !t.pausada && !t.aCancelar) ? '⏳ Envio à espera: a conversão é mais lenta do que o envio (o processador está a ler vídeos antigos).'
        : t.aCancelar ? (t.cancelarJa ? '✖ A cancelar já: a descartar o envio em curso…'
          : (t.cancelarEspera && t.cancelarEspera.envio && t.cancelarEspera.conversao) ? '⏳ A cancelar… não começa nada novo e espera que acabem o envio e a conversão em curso. O que já foi enviado fica.'
          : (t.cancelarEspera && t.cancelarEspera.conversao) ? '⏳ A cancelar… à espera que a conversão em curso acabe (o MP4 fica na pasta e sobe na próxima sincronização).'
          : '⏳ A cancelar… a terminar o ficheiro em curso. A sincronização para quando ele acabar de subir; o que já foi enviado fica.')
        : t.aPausar ? (t.aInterromper ? '⏸ A pausar já: a interromper o envio em curso…' : '⏳ A pausar… a terminar o ficheiro em curso. A pausa começa quando ele acabar de subir.')
        : (t.pausada && t.motivoPausa) ? '<span class="sync-aviso">⏸ <span>' + (t.motivoPausa.tipo === 'origem' ? 'Disco desligado' : 'Em pausa') + '</span>: <span>' + e(t.motivoPausa.texto) + '</span></span>'
        : t.pausada ? (t.conversao ? (t.conversao.atual ? '⏸ Em pausa: o envio parou; a conversão em curso termina e depois também para.' : '⏸ Em pausa: envio e conversão parados.') : '⏸ Em pausa.')
        : t.soConverter ? 'A converter os vídeos para MP4, ao ritmo da placa gráfica.'
        : (fmtBytes(t.velocidade) + '/s · faltam ' + tempoTxt(t.segundosRestantes)))
      : ('Terminou: ' + e(t.fase) + (t.fim ? ' às ' + new Date(t.fim).toLocaleTimeString(LOCALE) : '') + '.');
    var h = '<div class="set-card sync-tarefa">'
      + '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>' + (t.ativa ? (t.pausada ? '⏸ Em pausa' : t.soConverter ? '🎞 A converter' : '🔄 A sincronizar') : t.fase === 'cancelada' ? '✖ Sincronização' : (t.totalErros ? '⚠️ Sincronização' : '✅ Sincronização')) + ': ' + e(t.nome) + '</b>'
      + '<span class="sync-pct">' + pct.toFixed(pct < 10 ? 1 : 0) + '%</span></div>'
      + '<div class="bar sync-bar"><div style="width:' + pct + '%"></div></div>'
      + '<div class="sync-sub">' + linha2 + (t.apagarTotal ? ' · Reciclagem: ' + t.apagados + ' de ' + t.apagarTotal : '') + '</div>'
      + (t.atual ? '<div class="sync-sub" title="' + e(t.atual.rel) + '">📤 ' + e(t.atual.rel) + ' (' + fmtBytes(t.atual.feitos) + ' de ' + fmtBytes(t.atual.bytes) + ')</div>' : '')
      + linhasConversaoTarefa(t)
      + '<div class="sync-sub">' + estado + '</div>';
    if (t.apagamentosAdiados) h += '<div class="sync-sub sync-aviso">⚠️ ' + t.apagamentosAdiados + ' item(ns) a apagar ficaram por fazer: são mais de 10% do disco. Carrega em Comparar e confirma, se for isso que queres.</div>';
    if (t.totalErros) {
      // A caixa é redesenhada a cada segundo: o estado aberto/fechado fica guardado em S.errosAbertos.
      h += '<details class="sync-sub sync-erros"' + (S.errosAbertos ? ' open' : '') + ' ontoggle="syncErrosToggle(this.open)"><summary>⚠️ ' + t.totalErros + ' erro(s)</summary>';
      if (t.errosResumo && t.errosResumo.length > 0 && t.totalErros > t.erros.length) {
        h += '<div class="sync-erros-resumo"><b>Erros mais comuns:</b>' + t.errosResumo.map(function (x) { return '<div>' + x.n + ' × ' + e(x.erro) + '</div>'; }).join('') + '</div>'
          + '<div><b>Últimos ' + t.erros.length + ':</b></div>';
      }
      h += '<div class="sync-erros-lista">' + t.erros.map(function (x) { return '<div><span translate="no">' + e(x.rel || '—') + '</span>: ' + e(x.erro) + '</div>'; }).join('') + '</div></details>';
    }
    if (t.ativa) h += '<div class="sync-sub">💡 Podes minimizar (—) ou fechar esta janela: a sincronização continua em segundo plano e fica numa linha no canto do painel.</div>';
    if (t.ativa) h += '<div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">'
      + '<button class="btn sm" onclick="minimizarSincronizacao()">— Minimizar</button>'
      + (t.aCancelar
        // A cancelar: «Cancelar já» (vermelho cheio) ou desistir do cancelamento.
        ? (t.cancelarJa ? '' : '<button class="btn sm sync-ja-cancelar" onclick="syncCancelarJa(' + q + ')" title="Para já: o ficheiro em curso é descartado (não fica no disco). O que já foi enviado fica.">✖ Cancelar já (descarta o ficheiro em curso)</button>'
          + '<button class="btn sm" onclick="syncNaoCancelar(' + q + ')" title="Desiste do cancelamento e a sincronização continua">↩ Não cancelar</button>')
        // Pausa / a pausar: «Pausar já» (âmbar), Retomar e Cancelar.
        : (t.aPausar && !t.aInterromper ? '<button class="btn sm sync-ja-pausar" onclick="syncInterromper(' + q + ')" title="Pausa já: o ficheiro em curso é interrompido e volta a subir do zero quando retomares">⏸ Pausar já (o ficheiro em curso recomeça do zero)</button>' : '')
          + '<button class="btn sm" onclick="syncPausar(' + (!t.pausada) + ',' + q + ')">' + (t.pausada ? '▶ Retomar' : '⏸ Pausar') + '</button>'
          + '<button class="btn sm danger" onclick="syncCancelar(' + q + ')">✕ Cancelar</button>')
      + '</div>';
    return h + '</div>';
  }

  /** Progresso da conversão para MP4 dentro do cartão da sincronização. */
  function linhasConversaoTarefa(t) {
    var c = t.conversao;
    if (!c) return '';
    var h = '';
    var COD = { h264_nvenc: 'NVENC (GPU)', h264_qsv: 'Quick Sync (GPU)', h264_amf: 'AMF (GPU)', h264_vaapi: 'VA-API (GPU)', h264_videotoolbox: 'VideoToolbox (GPU)', libx264: 'libx264 (CPU)' };
    if (c.atual) h += '<div class="sync-sub" title="' + e(c.atual.formato || '') + '">🎞 <span>' + (c.atual.acao === 'remux' ? 'A mudar o contentor para MP4' : 'A converter para MP4') + '</span>: <span translate="no">' + e(c.atual.rel) + ' · ' + (c.atual.pct || 0) + '%' + (COD[c.atual.codificador] ? ' · ' + COD[c.atual.codificador] : '') + '</span></div>';
    else if (c.prontos && c.feitos < c.total && !t.pausada && !c.independente) h += '<div class="sync-sub">🎞 <span>' + (c.prontos + ' vídeo(s) em MP4 à espera de vez para subir; a conversão seguinte começa quando um deles subir.') + '</span></div>';
    if (c.aEsperarVez && !c.atual) h += '<div class="sync-sub">🎞 <span>À espera de vez: outra sincronização está a converter (uma conversão de cada vez no PC).</span></div>';
    if (c.semEspaco) h += '<div class="sync-sub sync-aviso">⏸ <span>' + ('Conversão em pausa: só ' + c.semEspaco.livreGB + ' GB livres em ' + c.semEspaco.disco + ' (mínimo ' + c.semEspaco.minimoGB + ' GB). Retoma sozinha quando houver espaço.') + '</span></div>';
    h += '<div class="sync-sub"><span>' + ('Vídeos: ' + c.feitos + ' de ' + c.total + ' verificados · ' + c.convertidos + ' em MP4') + '</span>'
      + (c.falhados ? ' · <span class="sync-erro-txt">' + (c.seFalhar === 'enviar' ? c.falhados + ' foram como estavam' : c.falhados + ' com erro') + '</span>' : '') + '</div>';
    if (c.falhados && c.seFalhar !== 'enviar') h += '<div class="sync-sub sync-aviso sync-comerro-aviso">⚠️ <span>' + (c.falhados + ' vídeo(s) não converteram e não foram enviados: estão à espera da tua decisão.') + '</span> '
      + '<button class="btn sm" onclick="syncComErro(\'' + t.parId + '\')">🎞 Ver vídeos com erro</button></div>';
    if (c.avisos && c.avisos.length) h += '<div class="sync-sub sync-aviso">' + c.avisos.map(function (x) { return '<div>⚠️ ' + e(x) + '</div>'; }).join('') + '</div>';
    return h;
  }

  /** Opções «Converter vídeos para MP4» no ecrã da comparação (ficam guardadas na sincronização). */
  function blocoConversao(pl, par) {
    var c = par.conversao || { ativo: false, guardarAoLado: true, original: 'manter' };
    var a = pl.conversao;
    // Sem vídeos a enviar (nem, com a conversão ligada, vídeos na pasta para «Só converter»): só uma linha discreta.
    if (pl.videosAEnviar === 0 && !(c.ativo && pl.videosNaPasta)) return '<div class="sync-sub sync-conv-nada">🎞 Sem vídeos nesta sincronização.</div>';
    var partes = !c.ativo ? ['desligado']
      : [c.soConverter && c.guardarAoLado !== false ? 'só converter' : 'ligado',
        c.guardarAoLado !== false ? 'MP4 na pasta' : 'MP4 só no Telegram',
        c.original === 'reciclar' && c.guardarAoLado !== false ? 'original para a Reciclagem' : 'original fica'];
    if (c.ativo && a && a.disponivel !== false && (a.converter + a.remux)) partes.push((a.converter + a.remux) + ' vídeo(s) · ~' + tempoTxt(a.segundos));
    var h = '<details class="sync-conv sync-dobra"' + (S.convAberta ? ' open' : '') + ' ontoggle="syncDobra(\'conv\', this.open)">'
      + '<summary>🎞 <span>Converter para MP4:</span> ' + partes.map(function (x) { return '<span>' + x + '</span>'; }).join(' · ') + '</summary>'
      + '<label class="sync-opcao"><input type="checkbox" id="syncConvAtivo" ' + (c.ativo ? 'checked' : '') + ' onchange="syncMudarConversao(true)"> <span><b>🎞 Converter os vídeos para o formato nativo do Teldra</b> <span translate="no">(MP4 · H.264 8 bits + AAC)</span> <span>antes de enviar: abrem no painel e no Chromecast sem conversão.</span></span></label>';
    if (c.ativo) {
      h += '<div class="sync-conv-opcoes">'
        + '<label class="sync-opcao"><input type="checkbox" id="syncConvAoLado" ' + (c.guardarAoLado !== false ? 'checked' : '') + ' onchange="syncMudarConversao(false)"> <span><b>Guardar o MP4 na pasta do original</b> <span>(recomendado). Sem isto, o MP4 vai só para o Telegram e o original fica no PC como está.</span></span></label>'
        + '<div class="sync-sub">O ficheiro original:</div>'
        + '<label class="sync-opcao"><input type="radio" name="syncConvOriginal" value="manter" ' + (c.original !== 'reciclar' ? 'checked' : '') + ' onchange="syncMudarConversao(false)"> <span>Fica na pasta (as próximas sincronizações ignoram-no e enviam só o MP4).</span></label>'
        + '<label class="sync-opcao"><input type="radio" name="syncConvOriginal" value="reciclar" ' + (c.original === 'reciclar' ? 'checked' : '') + (c.guardarAoLado === false ? ' disabled' : '') + ' onchange="syncMudarConversao(false)"> <span>Vai para a Reciclagem do PC, só depois de o MP4 estar enviado.</span></label>';
      if (c.guardarAoLado !== false) {
        h += '<label class="sync-opcao"><input type="checkbox" id="syncConvSo" ' + (c.soConverter ? 'checked' : '') + ' onchange="syncMudarConversao(true)"> <span><b>Só converter</b> <span>(guarda o MP4 na pasta e não envia nada para o Telegram; com «Reciclagem», o original vai logo depois de o MP4 ser verificado).</span></span></label>'
          + '<div class="sync-sub sync-conv-min"><span>Pausar a conversão com menos de</span> <input type="number" id="syncConvMin" min="1" max="10000" value="' + (c.minLivreGB || 20) + '" onchange="syncMudarConversao(false)"> <span>GB livres no disco do original.</span></div>'
          + '<div class="sync-sub">⚡ Com o MP4 na pasta do original, a conversão corre ao ritmo da placa gráfica, sem esperar pelo envio.</div>';
      }
      if (!c.soConverter || c.guardarAoLado === false) {
        h += '<div class="sync-sub">Se um vídeo não converter (por exemplo, um ficheiro estragado):</div>'
          + '<label class="sync-opcao"><input type="radio" name="syncConvFalha" value="nao-enviar" ' + (c.seFalhar !== 'enviar' ? 'checked' : '') + ' onchange="syncMudarConversao(false)"> <span><b>Não enviar</b> <span>(recomendado): fica na lista «Vídeos com erro», onde o podes ver no VLC e mandar para a Reciclagem.</span></span></label>'
          + '<label class="sync-opcao"><input type="radio" name="syncConvFalha" value="enviar" ' + (c.seFalhar === 'enviar' ? 'checked' : '') + ' onchange="syncMudarConversao(false)"> <span>Enviar como está.</span></label>';
      }
      if (a && a.disponivel === false) h += '<div class="sync-sub sync-aviso">⚠️ O ffmpeg não está instalado neste PC: os vídeos vão como estão.</div>';
      else if (a && !a.videos) h += '<div class="sync-sub">' + (a.soConverter ? 'Não há vídeos para converter nesta pasta.' : 'Não há vídeos para enviar nesta sincronização.') + '</div>';
      else if (a && !(a.converter + a.remux)) h += '<div class="sync-sub">✅ Os vídeos a enviar já estão em MP4 compatível: nada a converter.</div>';
      else if (a) {
        h += '<div class="sync-sub sync-conv-resumo"><b>' + ('🎞 A converter: ' + (a.converter + a.remux) + ' vídeo(s) · ~' + fmtBytes(a.bytesMp4) + ' · ~' + tempoTxt(a.segundos)) + '</b></div>';
        if (a.remux) h += '<div class="sync-sub">' + (a.remux + ' só mudam de contentor (a imagem já é H.264): segundos cada, sem perda de qualidade.') + '</div>';
        if (a.estimado) h += '<div class="sync-sub">' + ('Estimativa pela amostra de ' + a.analisados + ' de ' + a.videos + ' vídeos.') + '</div>';
      }
      if (pl.jaConvertidos) h += '<div class="sync-sub">' + (pl.jaConvertidos + ' vídeo(s) já convertidos antes: o original fica de fora.') + '</div>';
      h += '<div class="sync-sub">💡 A conversão é feita numa pasta oculta «.teldra-converting» na raiz do disco de cada vídeo (o MP4 chega à pasta do original sem cópia) e esvazia-se no fim. O envio começa pelos outros ficheiros enquanto o primeiro vídeo converte.</div>'
        + '</div>';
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
    if (!S.pares.length) h += '<div class="set-card"><b>Ainda não há sincronizações.</b><div class="sync-sub">Uma sincronização liga uma pasta do PC a uma pasta de um disco do Teldra. Carregas em Comparar para ver o que muda e em Sincronizar para enviar. Os envios respeitam os teus Limites de Taxa.</div></div>';
    S.pares.forEach(function (p) {
      var u = p.ultimo;
      var ult = u ? ('Última: ' + fmtDate(u.quando) + ' · ' + e(u.fase) + ' · ' + (u.enviados || 0) + ' enviado(s)' + (u.apagados ? ', ' + u.apagados + ' para a Reciclagem' : '') + (u.erros ? ', ' + u.erros + ' erro(s)' : '') + (u.erroMsg ? ' (' + e(u.erroMsg) + ')' : '')) : 'Ainda não correu.';
      var prog = progressoHtml(p.id);
      h += '<div class="set-card sync-par' + (prog ? ' sync-par-ativo' : '') + '">'
        + '<div style="display:flex;justify-content:space-between;gap:8px"><b>' + e(p.nome) + '</b><span class="sync-modo">' + modoTxt(p.modo) + '</span></div>'
        + '<div class="sync-caminhos"><span title="Pasta do PC">💻 ' + e(p.local) + '</span><span class="sync-seta">→</span><span title="Pasta no Teldra">☁️ ' + e(p.destino) + (nomeDisco(p.discoId) ? ' <i translate="no">(' + e(nomeDisco(p.discoId)) + ')</i>' : '') + '</span></div>'
        + (prog ? '<div class="sync-progresso" id="syncProg-' + p.id + '">' + prog + '</div>' : '')
        + (p.comErro ? '<div class="sync-sub"><button class="btn sm" onclick="syncComErro(\'' + p.id + '\')">🎞 <span>Vídeos com erro</span> (' + p.comErro + ')</button></div>' : '')
        + '<div class="sync-sub">' + (p.intervaloMin ? '⏱ Automática de ' + p.intervaloMin + ' em ' + p.intervaloMin + ' min, com o Teldra aberto. ' : 'Só à mão. ') + ult + '</div>'
        + '<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">'
        + '<button class="btn sm" onclick="syncEditar(\'' + p.id + '\')">✎ Editar</button>'
        + '<button class="btn sm danger" onclick="syncApagarPar(\'' + p.id + '\')">🗑 Remover</button>'
        + '<button class="btn sm" ' + (correA(p.id) ? 'disabled' : '') + ' onclick="syncComparar(\'' + p.id + '\')">🔍 Comparar</button>'
        + '</div></div>';
    });
    h += '<div style="display:flex;justify-content:flex-end"><button class="btn primary" onclick="syncEditar(\'\')">＋ Nova sincronização</button></div>';
    return h;
  }

  /** Janela «Vídeos com erro»: os vídeos que não converteram, com tudo o que se pode fazer a cada um. */
  function hms(seg) { seg = Math.round(seg || 0); var h = Math.floor(seg / 3600), m = Math.floor(seg % 3600 / 60), x = seg % 60; return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x; }
  function janelaComErro() {
    var el = document.getElementById('syncComErroModal');
    if (!el) {
      el = document.createElement('div');
      el.className = 'modal-bg'; el.id = 'syncComErroModal';
      el.innerHTML = '<div class="modal wide sync-modal"><div class="modal-hd"><h3>🎞 Vídeos com erro</h3><button class="btn sm" onclick="syncComErroFechar()" title="Fechar">✕</button></div><div class="modal-bd" id="syncComErroCorpo"></div></div>';
      document.body.appendChild(el);
    }
    return el;
  }
  function desenharComErro() {
    var c = document.getElementById('syncComErroCorpo'); if (!c) return;
    var l = S.comErroLista;
    var par = S.pares.find(function (x) { return x.id === S.comErroPar; }) || {};
    if (!l) { c.innerHTML = '<div class="sync-sub">A carregar…</div>'; return; }
    if (!l.length) { c.innerHTML = '<div class="set-card"><b>✅ Não há vídeos com erro.</b></div>'; return; }
    var sel = S.comErroSel || {};
    var nSel = l.filter(function (x) { return sel[x.rel]; }).length;
    var h = '<div class="sync-sub">' + e(par.nome || '') + ' · <span>Estes vídeos não converteram para MP4 e não foram enviados. Vê o original e o MP4 com erro e escolhe o que fazer: marca um ou vários e usa os botões de baixo.</span></div>'
      + '<label class="sync-opcao"><input type="checkbox" ' + (nSel === l.length ? 'checked' : '') + ' onchange="syncComErroTodosSel(this.checked)"> <span>Marcar todos</span> (' + l.length + ')</label>'
      + '<div class="sync-comerro">';
    l.forEach(function (x, i) {
      var porque = x.durMp4 && x.durOrig ? '<span>' + ('O MP4 ficou com ' + hms(x.durMp4) + ' e o original tem ' + hms(x.durOrig) + ': o original deve estar estragado a partir daí.') + '</span>' : e(x.motivo);
      h += '<div class="sync-comerro-item"><label class="sync-opcao"><input type="checkbox" ' + (sel[x.rel] ? 'checked' : '') + ' onchange="syncComErroSel(' + i + ', this.checked)"> <span><span translate="no">' + e(x.rel) + '</span>'
        + (x.aEnviar ? ' <span class="sync-tag novo">a enviar como está</span>' : '') + (x.enviado ? ' <span class="sync-tag alterado">no Telegram</span>' : '') + (!x.existe ? ' <span class="sync-tag">já não está no PC</span>' : '')
        + '<div class="sync-sub">' + porque + '</div></span></label><div class="sync-comerro-bts">'
        + (x.existe ? '<button class="btn sm" onclick="syncComErroAbrir(' + i + ',\'vlc\')" title="Ver o original no VLC">▶ Original</button><button class="btn sm" onclick="syncComErroAbrir(' + i + ',\'pasta\')" title="Abrir a pasta do original">📁 Original</button>' : '')
        + (x.temMp4 ? '<button class="btn sm" onclick="syncComErroAbrir(' + i + ',\'vlc-mp4\')" title="Ver o MP4 com erro no VLC">▶ MP4</button><button class="btn sm" onclick="syncComErroAbrir(' + i + ',\'pasta-mp4\')" title="Abrir a pasta do MP4 com erro">📁 MP4</button>' : '')
        + '</div></div>';
    });
    h += '</div>';
    var marcados = l.filter(function (x) { return sel[x.rel]; });
    var conta = function (f) { return marcados.filter(f).length; };
    var bt = function (acao, txt, n, cls, titulo) { return '<button class="btn sm' + (cls ? ' ' + cls : '') + '" ' + (n ? '' : 'disabled') + ' onclick="syncComErroFazer(\'' + acao + '\')" title="' + titulo + '"><span>' + txt + '</span> (' + n + ')</button>'; };
    h += '<div class="sync-sub"><b>' + (nSel ? nSel + ' marcado(s):' : 'Marca um ou mais vídeos para escolher o que fazer.') + '</b></div>'
      + '<div class="sync-comerro-acoes">'
      + bt('enviar-original', '☁️ Enviar o original e apagar o MP4 com erro', conta(function (x) { return x.existe && !x.enviado && !x.aEnviar; }), 'primary', 'Sobe o ficheiro original, tal como está (já, se esta sincronização estiver a correr; senão na próxima). Depois de subir, o MP4 com erro é apagado.')
      + bt('usar-mp4', '✅ Usar o MP4 mesmo assim', conta(function (x) { return x.temMp4 && x.existe; }), '', 'O MP4 com erro vai para a pasta do original e é enviado no lugar dele')
      + bt('tentar', '↻ Tentar converter de novo', conta(function (x) { return x.existe; }), '', 'Volta a converter na próxima sincronização')
      + bt('descartar-mp4', '✖ Apagar o MP4 com erro', conta(function (x) { return x.temMp4; }), 'danger', 'Apaga só o MP4 que falhou; o original fica')
      + bt('reciclar', '🗑 Original para a Reciclagem e apagar o MP4 com erro', conta(function (x) { return x.existe; }), 'danger', 'O original vai para a Reciclagem do PC, o MP4 com erro é apagado e o vídeo sai da lista')
      + bt('apagar', '☁️ Apagar do Telegram', conta(function (x) { return x.enviado; }), 'danger', 'Manda para a Reciclagem do Teldra os que já tinham subido')
      + '</div>';
    c.innerHTML = h;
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
    if (acao === 'reciclar' && !confirm('Mandar ' + rels.length + ' vídeo(s) para a Reciclagem do PC? O MP4 com erro de cada um também é apagado.')) return;
    if (acao === 'apagar' && !confirm('Mandar ' + rels.length + ' vídeo(s) do Telegram para a Reciclagem do Teldra?')) return;
    if (acao === 'descartar-mp4' && !confirm('Apagar ' + rels.length + ' MP4 com erro? Os originais ficam.')) return;
    try {
      var d;
      if (acao === 'tentar') { for (var k = 0; k < rels.length; k++) await pedir(BASE + '/com-erro/tentar', { id: id, rel: rels[k] }); toast('Voltam a ser convertidos na próxima sincronização: ' + rels.length, 4000); }
      else {
        d = await pedir(BASE + { 'enviar-original': '/com-erro/enviar-original', 'usar-mp4': '/com-erro/usar-mp4', 'descartar-mp4': '/com-erro/descartar-mp4', reciclar: '/com-erro/reciclar', apagar: '/com-erro/apagar-disco' }[acao], { id: id, rels: rels });
        if (d.erros && d.erros.length) toast(d.erros.map(function (x) { return x.rel + ': ' + x.erro; }).join('\n'), 8000);
        else if (d.agora != null) toast(d.agora ? 'A enviar já, nesta sincronização: ' + d.agora + (d.depois ? ' · na próxima sincronização: ' + d.depois : '') : 'Sobem na próxima sincronização: ' + d.depois, 5000);
        else toast('Feito: ' + d.ok, 3000);
      }
    } catch (err) { toast(err.message, 6000); }
    S.comErroSel = {};
    await recarregarComErro();
    // Escolha feita e nada mais por decidir (lista vazia ou só vídeos já a enviar como estão): a janela sai da frente.
    var resta = S.comErroLista || [];
    if (S.comErroPar && resta.every(function (x) { return x.aEnviar; })) syncComErroFechar();
  };

  function formEditar() {
    var p = S.editar || {};
    var novo = !p.id;
    var exc = (p.exclusoes || S.exclusoesPadrao).join('\n');
    return '<div class="set-card">'
      + '<b>' + (novo ? 'Nova sincronização' : 'Editar «' + e(p.nome) + '»') + '</b>'
      + '<div class="field"><label>Nome</label><input id="syncNome" maxlength="80" placeholder="Ex.: Fotos do telemóvel" value="' + e(p.nome || '') + '"></div>'
      + '<div class="field"><label>Pasta do PC</label><div style="display:flex;gap:6px"><input id="syncLocal" placeholder="C:\\Fotos ou /home/bruno/Fotos" value="' + e(p.local || '') + '"><button class="btn" onclick="syncEscolherPasta()">📁 Escolher…</button></div></div>'
      + '<div class="field"><label>Subpastas a incluir</label><div class="sync-sub" id="syncSubResumo">' + resumoSubpastas() + '</div>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm" onclick="syncArvore()">📂 Escolher subpastas…</button></div>'
      + '<div id="syncArvore" class="sync-arvore"></div></div>'
      + campoDisco(p)
      + '<div class="field"><label>Pasta no Teldra (destino)</label><div style="display:flex;gap:6px"><input id="syncDestino" placeholder="/Telegram/Cópias/Fotos" value="' + e(p.destino || '') + '"><button class="btn" onclick="syncUsarPastaAberta()" title="Usa a pasta que está aberta no painel">Pasta aberta</button></div>'
      + '<div class="sync-sub">Se a pasta ainda não existir, o Teldra cria-a na primeira sincronização.</div></div>'
      + '<div class="field"><label>Modo</label>'
      + '<label class="sync-opcao"><input type="radio" name="syncModo" value="espelho" ' + (p.modo !== 'atualizar' ? 'checked' : '') + '> <span><b>Espelho</b>: o disco fica igual à pasta do PC. O que já não estiver no PC vai para a Reciclagem do Teldra.</span></label>'
      + '<label class="sync-opcao"><input type="radio" name="syncModo" value="atualizar" ' + (p.modo === 'atualizar' ? 'checked' : '') + '> <span><b>Atualizar</b>: só envia ficheiros novos e alterados. Nunca apaga nada no disco.</span></label></div>'
      + '<div class="field"><label>Sincronizar sozinho de N em N minutos (0 = só à mão)</label><input id="syncIntervalo" type="number" min="0" max="1440" value="' + (p.intervaloMin || 0) + '"></div>'
      + '<div class="field"><label>Ignorar (um padrão por linha; * e ? servem de curinga; com / aplica-se ao caminho)</label><textarea id="syncExclusoes" rows="5" class="sync-txt">' + e(exc) + '</textarea></div>'
      + '<div style="display:flex;gap:6px;justify-content:flex-end"><button class="btn" onclick="syncVoltar()">Cancelar</button><button class="btn primary" onclick="syncGuardar()">Guardar</button></div>'
      + '</div>';
  }

  // ---------- Subpastas a incluir (árvore com caixas; as desmarcadas ficam de fora) ----------
  function lc(x) { return String(x).toLowerCase(); }
  function excluida(rel) { return (S.excluir || []).some(function (x) { return lc(rel) === lc(x) || lc(rel).indexOf(lc(x) + '/') === 0; }); }
  function antepassadoExcluido(rel) { return (S.excluir || []).some(function (x) { return lc(rel).indexOf(lc(x) + '/') === 0; }); }
  function resumoSubpastas() {
    var l = S.excluir || [];
    if (!l.length) return 'Todas as subpastas entram (as novas também).';
    return '<span>' + (l.length + ' subpasta(s) de fora:') + '</span> <span translate="no">' + l.slice(0, 4).map(e).join(', ') + (l.length > 4 ? ', …' : '') + '</span>';
  }
  function linhasArvore(rel, nivel) {
    var filhos = S.arvore[rel];
    if (!filhos) return '<div class="sync-sub" style="padding-left:' + (nivel * 18) + 'px">A ler as subpastas…</div>';
    if (!filhos.length) return nivel ? '' : '<div class="sync-sub">Esta pasta não tem subpastas.</div>';
    return filhos.map(function (x) {
      var bloq = antepassadoExcluido(x.rel), marc = !excluida(x.rel), aberto = S.abertos[lc(x.rel)];
      var r = '<div class="sync-arv-linha" style="padding-left:' + (nivel * 18) + 'px">'
        + (x.temSubpastas ? '<span class="sync-arv-seta" onclick="syncSubAbrir(' + e(JSON.stringify(x.rel)) + ')">' + (aberto ? '▾' : '▸') + '</span>' : '<span class="sync-arv-seta"></span>')
        + '<label><input type="checkbox" ' + (marc ? 'checked ' : '') + (bloq ? 'disabled ' : '') + 'onchange="syncSubMarcar(' + e(JSON.stringify(x.rel)) + ', this.checked)"> <span translate="no">📁 ' + e(x.nome) + '</span></label>'
        + ' <i class="sync-arv-info">' + fmtBytes(x.bytes) + (x.completo ? '' : '+') + ' · <span>' + (x.ficheiros + (x.completo ? '' : '+') + ' ficheiro(s)') + '</span></i></div>';
      if (aberto) r += linhasArvore(x.rel, nivel + 1);
      return r;
    }).join('');
  }
  function desenharArvore() {
    var a = document.getElementById('syncArvore'), r = document.getElementById('syncSubResumo');
    if (r) r.innerHTML = resumoSubpastas();
    if (!a || !S.arvoreLocal) return;
    a.innerHTML = '<div class="sync-sub">Desmarca as subpastas que não queres enviar. No Espelho, o que já estiver no disco dessas pastas nunca vai para a Reciclagem.</div>'
      + '<div style="display:flex;gap:6px;margin:4px 0"><button class="btn sm" onclick="syncSubTodas(true)">☑ Todas</button><button class="btn sm" onclick="syncSubTodas(false)">☐ Nenhuma</button></div>'
      + '<div class="sync-arv-lista">' + linhasArvore('', 0) + '</div>';
  }
  async function lerSubpastas(rel) {
    try { var d = await pedir(BASE + '/subpastas', { local: S.arvoreLocal, rel: rel }); S.arvore[rel] = d.subpastas || []; }
    catch (x) { S.arvore[rel] = []; toast(x.message, 6000); }
    desenharArvore();
  }
  window.syncArvore = function () {
    var local = (document.getElementById('syncLocal').value || '').trim();
    if (!local) { toast('Indica primeiro a pasta do PC.', 4000); return; }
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
    return '<div class="field"><label>Disco de destino</label><select id="syncDisco">'
      + ds.map(function (d) { return '<option value="' + e(d.id) + '"' + (String(d.id) === sel ? ' selected' : '') + ' translate="no">' + e(d.nome || d.title) + (d.ativo ? ' ★' : '') + '</option>'; }).join('')
      + '</select><div class="sync-sub">' + (ds.length > 1 ? 'Com vários discos no painel, a vista fundida mostra-os juntos: escolhe aqui em qual ficam os ficheiros (★ = disco ativo).' : 'Os ficheiros ficam neste disco, mesmo que mais tarde ative outro.') + '</div></div>';
  }

  function lista(titulo, itens, fmt, total) {
    if (!itens.length) return '';
    return '<details class="sync-lista"' + (itens.length <= 30 ? ' open' : '') + '><summary>' + titulo + ' (' + total + ')</summary><div class="sync-itens">'
      + itens.map(fmt).join('') + (total > itens.length ? '<div class="sync-sub">… e mais ' + (total - itens.length) + '.</div>' : '') + '</div></details>';
  }

  /** Cartões da comparação: cada um abre por baixo a lista dos seus ficheiros. */
  function cartoesPlano(pl) {
    var r = pl.resumo, lp = pl.lidoNoPc || {};
    var enviarFmt = function (x) { return '<div><span class="sync-tag ' + x.motivo + '">' + (x.motivo === 'novo' ? 'novo' : 'alterado') + '</span>' + (x.conv ? '<span class="sync-tag conv" title="' + (x.conv === 'remux' ? 'Só muda de contentor' : 'Conversão completa') + '">MP4</span>' : '') + '<span translate="no">' + e(x.rel) + '</span> <i>' + fmtBytes(x.bytes) + '</i></div>'; };
    var simples = function (x) { return '<div><span translate="no">' + e(x.rel) + '</span> <i>' + fmtBytes(x.bytes) + '</i></div>'; };
    // Alterado: o que mudou entre o PC e o disco (tamanho e data dos dois lados).
    var alteradoFmt = function (x) {
      if (x.discoBytes == null) return enviarFmt(x);
      var lado = function (nome, b, m) { return '<span>' + nome + '</span> ' + fmtBytes(b) + (m ? ' · ' + fmtDate(m) : ''); };
      return '<div class="sync-item-alt"><div>' + (x.conv ? '<span class="sync-tag conv">MP4</span>' : '') + '<span translate="no">' + e(x.rel) + '</span></div><div class="sync-sub">'
        + (x.incompleto ? '<span>No disco está incompleto (faltam partes).</span>' : lado('PC:', x.bytes, x.pcMtime) + ' → ' + lado('disco:', x.discoBytes, x.discoMtime)) + '</div></div>';
    };
    var motivoIgn = function (r) {
      return r === 'atalho' ? 'atalho para outra pasta' : r === 'pasta desmarcada' ? 'subpasta desmarcada' : r === 'vazio' ? 'vazio (0 bytes): o Telegram não guarda ficheiros vazios'
        : r === 'com erro' ? 'vídeo com erro (não converteu)' : 'regra «' + e(r) + '»';
    };
    var ignorados = (lp.ignorados || []).concat((pl.vaziosLista || []).map(function (x) { return { rel: x, regra: 'vazio' }; }), (pl.comErroLista || []).map(function (x) { return { rel: x, regra: 'com erro' }; }));
    var cs = [
      { id: 'novos', n: r.novos, txt: 'novos', itens: pl.novosLista || pl.enviar.filter(function (x) { return x.motivo === 'novo'; }), fmt: enviarFmt },
      { id: 'alterados', n: r.alterados, txt: 'alterados', itens: pl.alteradosLista || pl.enviar.filter(function (x) { return x.motivo === 'alterado'; }), fmt: alteradoFmt },
      { id: 'enviar', n: r.novos + r.alterados, valor: fmtBytes(r.bytesEnviar), txt: 'a enviar', itens: pl.enviar, fmt: enviarFmt },
      { id: 'reciclagem', n: r.apagarItens, valor: r.apagarFicheiros, txt: 'para a Reciclagem', itens: pl.apagar, fmt: function (x) { return '<div>' + (x.tipo === 'dir' ? '📁 ' : '') + '<span translate="no">' + e(x.rel) + '</span>' + (x.tipo === 'file' ? ' <i>' + fmtBytes(x.bytes) + '</i>' : '') + '</div>'; } },
      { id: 'iguais', n: r.iguais, txt: 'iguais', itens: pl.iguaisLista || [], fmt: simples },
      { id: 'ignorados', n: (lp.excluidos || 0) + (lp.atalhos || 0) + (r.vazios || 0) + (pl.comErro || 0), txt: 'ignorados', itens: ignorados, fmt: function (x) { return '<div><span translate="no">' + e(x.rel) + '</span> <i>(<span>' + motivoIgn(x.regra) + '</span>)</i></div>'; } },
    ];
    if (r.pastasNovas) cs.push({ id: 'pastas', n: r.pastasNovas, txt: 'pastas novas', itens: pl.pastas.map(function (x) { return { rel: x }; }), fmt: function (x) { return '<div>📁 <span translate="no">' + e(x.rel) + '</span></div>'; } });
    var aberto = cs.find(function (c) { return c.id === S.cartao && c.n; });
    var h = '<div class="sync-resumo sync-cartoes">'
      + cs.map(function (c) {
        return '<button type="button" class="sync-cartao' + (aberto === c ? ' ativo' : '') + '"' + (c.n ? ' onclick="syncCartao(\'' + c.id + '\')" title="Ver a lista"' : ' disabled') + '>'
          + '<span>' + (c.valor != null ? c.valor : c.n) + '</span>' + c.txt + '</button>';
      }).join('') + '</div>';
    S._cartaoAberto = aberto || null;
    if (aberto) {
      h += '<div class="sync-cartao-lista">'
        + (aberto.itens.length > 10 ? '<input class="sync-filtro" placeholder="Filtrar pelo nome…" value="' + e(S.cartaoFiltro || '') + '" oninput="syncCartaoFiltro(this.value)">' : '')
        + '<div class="sync-itens" id="syncCartaoItens">' + itensCartao() + '</div></div>';
    }
    return h;
  }
  /** Lista do cartão aberto: filtrada pelo nome, os primeiros 50 e «Mostrar mais». */
  function itensCartao() {
    var c = S._cartaoAberto; if (!c) return '';
    if (!c.itens.length) return '<div class="sync-sub">A lista não está disponível.</div>';
    var f = String(S.cartaoFiltro || '').toLowerCase().trim();
    var l = f ? c.itens.filter(function (x) { return String(x.rel).toLowerCase().indexOf(f) >= 0; }) : c.itens;
    var ver = S.cartaoVer || 50;
    var h = l.slice(0, ver).map(c.fmt).join('');
    if (!l.length) h += '<div class="sync-sub">Nenhum ficheiro com esse nome.</div>';
    if (l.length > ver) h += '<button class="btn sm" onclick="syncCartaoMais()">' + ('Mostrar mais (' + (l.length - ver) + ')') + '</button>';
    else if (!f && c.n > c.itens.length) h += '<div class="sync-sub">' + ('… e mais ' + (c.n - c.itens.length) + '.') + '</div>';
    return h;
  }
  window.syncCartaoFiltro = function (v) { S.cartaoFiltro = v; S.cartaoVer = 50; var d = document.getElementById('syncCartaoItens'); if (d) d.innerHTML = itensCartao(); };
  window.syncCartaoMais = function () { S.cartaoVer = (S.cartaoVer || 50) + 200; var d = document.getElementById('syncCartaoItens'); if (d) d.innerHTML = itensCartao(); };

  function vistaPlano() {
    var pl = S.plano, r = pl.resumo;
    var par = S.pares.find(function (x) { return x.id === pl.parId; }) || {};
    var nada = !pl.enviar.length && !pl.apagar.length && !pl.pastas.length;
    var lp = pl.lidoNoPc || {};
    var h = '<div class="set-card">'
      + '<b>🔍 Comparação: ' + e(par.nome) + ' · ' + modoTxt(pl.modo) + '</b>'
      + (pl.discoNome ? '<div class="sync-sub">💽 <span>Disco de destino:</span> <b translate="no">' + e(String(pl.discoNome).replace(/^TeleDrive\s+/, '').replace(/\s*\(.*\)\s*$/, '')) + '</b> <span translate="no">' + e(pl.destinoReal || par.destino) + '</span></div>' : '')
      + cartoesPlano(pl)
      + (lp && !lp.ficheiros
        ? '<div class="sync-sub sync-aviso">⚠️ Não encontrei nenhum ficheiro na pasta do PC <b>' + e(par.local) + '</b>. Confirma o caminho (no Explorador, clica na barra de endereço da pasta e copia o caminho).' + (r.ficheirosRemotos ? ' Por segurança, a sincronização fica bloqueada enquanto a pasta estiver vazia.' : '') + '</div>'
        : (nada ? '<div class="sync-sub">✅ Está tudo igual. Não há nada para sincronizar.</div>' : ''))
      + (pl.sugestoes && pl.sugestoes.length
        ? '<div class="sync-sub">Os teus ficheiros parecem estar noutra pasta. O Windows mostra «' + e(par.local.split(/[\\/]/).pop()) + '», mas a pasta verdadeira é:</div>'
          + pl.sugestoes.map(function (x, i) { return '<div class="sync-sugestao"><span title="' + e(x.origem) + '">📁 ' + e(x.caminho) + ' <i>(' + e(x.origem) + ')</i></span><button class="btn sm primary" onclick="syncUsarSugestao(' + i + ')">Usar esta</button></div>'; }).join('')
        : '');
    h += blocoConversao(pl, par);
    if (!pl.destinoExiste) h += '<div class="sync-sub">A pasta de destino ainda não existe e vai ser criada.</div>';
    if (pl.avisos.length) h += lista('⚠️ Avisos', pl.avisos, function (x) { return '<div>' + e(x.rel) + ': ' + e(x.aviso) + '</div>'; }, pl.avisos.length);
    if (pl.errosLeitura && pl.errosLeitura.length) h += lista('⚠️ Não consegui ler no PC', pl.errosLeitura, function (x) { return '<div>' + e(x.rel) + ': ' + e(x.erro) + '</div>'; }, pl.errosLeitura.length);
    if (r.requerConfirmacao) h += '<label class="sync-opcao sync-aviso"><input type="checkbox" id="syncConfirmar"> <span>Vão para a Reciclagem <b>' + r.apagarFicheiros + ' de ' + r.ficheirosRemotos + '</b> ficheiros do disco (mais de 10%). Confirmo que é isto que quero. Sem esta caixa, só envio e não apago nada.</span></label>';
    var ativa = correA(pl.parId);
    var so = !!(par.conversao && par.conversao.ativo && par.conversao.soConverter);
    h += '<div style="display:flex;gap:6px;justify-content:flex-end"><button class="btn" onclick="syncVoltar()">Voltar</button>'
      + '<button class="btn" onclick="syncComparar(\'' + pl.parId + '\')">↻ Comparar de novo</button>'
      + (so ? '<button class="btn primary" ' + (ativa || !(pl.conversao && (pl.conversao.converter + pl.conversao.remux)) ? 'disabled' : '') + ' onclick="syncIniciar(\'' + pl.parId + '\')">🎞 Só converter</button></div>'
        : '<button class="btn primary" ' + (nada || ativa ? 'disabled' : '') + ' onclick="syncIniciar(\'' + pl.parId + '\')">⇅ Sincronizar</button></div>');
    return h + '</div>';
  }
  window.syncCartao = function (id) { S.cartao = S.cartao === id ? null : id; S.cartaoFiltro = ''; S.cartaoVer = 50; desenhar(); };
  window.syncDobra = function (qual, aberto) { if (qual === 'conv') S.convAberta = aberto; else S.detAberto = aberto; };

  /** Linha única na caixa do canto, enquanto a janela está fechada (minimizada). */
  window.linhaSincronizacaoTray = function () {
    if (S.aberto) return '';
    return ativas().map(function (t) {
      var pct = Math.floor(t.percentagem || 0);
      var det = t.fase === 'a criar pastas' ? 'A criar pastas (' + t.pastasFeitas + ' de ' + t.pastasTotal + ')'
        : t.esperaFloodSeg ? 'Pausa do Telegram (FloodWait): retoma em ' + tempoTxt(t.esperaFloodSeg)
        : (t.conversao && t.conversao.aEsperar && t.conversao.atual && !t.pausada) ? 'A converter um vídeo para MP4 (' + (t.conversao.atual.pct || 0) + '%)'
        : t.aCancelar ? 'A cancelar… a terminar o ficheiro em curso'
        : t.aPausar ? 'A pausar… a terminar o ficheiro em curso'
        : t.pausada ? 'Em pausa'
        : t.soConverter ? ((t.conversao && t.conversao.atual) ? 'A converter um vídeo para MP4 (' + (t.conversao.atual.pct || 0) + '%)' : 'Só converter')
        : (t.ficheirosFeitos + ' de ' + t.ficheirosTotal + ' ficheiros · ' + fmtBytes(t.velocidade) + '/s' + (t.segundosRestantes != null ? ' · faltam ' + tempoTxt(t.segundosRestantes) : ''));
      return '<div class="tray-pano sync-tray" onclick="abrirSincronizacao()" title="Abrir «Sincronizar pastas»">'
        + '<div class="tray-row-hd"><b>' + (t.soConverter ? '🎞 ' : '🔄 ') + e(t.nome) + '</b><span>' + pct + '%</span></div>'
        + '<div class="tray-det">' + e(det) + '</div>'
        + '<div class="bar bar-global"><div style="width:' + pct + '%"></div></div></div>';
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
    acabaram.forEach(function (t) { toast('Sincronização «' + t.nome + '» ' + t.fase + '.', 5000); });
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
    corpo().innerHTML = '<div class="sync-sub">A carregar…</div>';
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
    if (ativa) toast('A sincronização continua. Vê o progresso no canto e clica lá para voltar.', 4000);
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
    if (p.indexOf('/_') === 0 && p.indexOf('/_disco/') !== 0) { toast('Abre no painel uma pasta do disco: Recentes, Com estrela e Reciclagem não servem de destino.', 5000); return; }
    document.getElementById('syncDestino').value = p;
    var m = /^\/_disco\/(-?[0-9]+)/.exec(p), sd = document.getElementById('syncDisco');
    if (sd && m) sd.value = m[1];
    if (p === '/' || /^\/_disco\/-?[0-9]+\/?$/.test(p)) toast('Destino: a raiz do disco.', 3000);
  };
  window.syncEscolherPasta = async function () {
    var aviso = avisoEspera('Abre-se uma janela do sistema para escolheres a pasta…');
    try { var d = await pedir(BASE + '/escolher-pasta', {}); if (d.caminho) document.getElementById('syncLocal').value = d.caminho; }
    catch (x) { toast('Não deu para abrir a janela de pastas: escreve o caminho à mão.'); }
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
    if (naRaiz && modo === 'espelho' && !confirm('O destino é a raiz do disco e o modo é Espelho: tudo o que estiver no disco e não estiver na pasta do PC vai para a Reciclagem do Teldra.\n\nAo comparar à mão vês a lista antes; as sincronizações automáticas correm sem a mostrar. Guardar assim?')) return;
    try { await pedir(BASE + '/guardar', corpoP); toast('Sincronização guardada.'); S.vista = 'lista'; S.editar = null; carregar(); }
    catch (x) { toast(x.message, 6000); }
  };
  window.syncApagarPar = async function (id) {
    var p = S.pares.find(function (x) { return x.id === id; });
    if (!p || !confirm('Remover a sincronização «' + p.nome + '»? Os ficheiros no PC e no Teldra ficam como estão.')) return;
    try { await pedir(BASE + '/apagar', { id: id }); carregar(); } catch (x) { toast(x.message, 6000); }
  };
  window.syncComparar = async function (id) {
    corpo().innerHTML = '<div id="syncTarefaBox">' + tarefasHtml() + '</div><div class="set-card">🔍 A comparar a pasta do PC com o disco…</div>';
    try { var d = await pedir(BASE + '/comparar', { id: id }); S.plano = d.plano; S.vista = 'plano'; desenhar(); }
    catch (x) { toast(x.message, 7000); S.vista = 'lista'; desenhar(); }
  };
  window.syncUsarSugestao = async function (i) {
    var pl = S.plano, sug = pl && pl.sugestoes && pl.sugestoes[i];
    if (!sug) return;
    try { await pedir(BASE + '/mudar-pasta', { id: pl.parId, local: sug.caminho }); toast('Pasta do PC mudada para ' + sug.caminho); var d = await pedir(BASE); S.pares = d.pares || []; syncComparar(pl.parId); }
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
      ? 'Cancelar a sincronização? O ficheiro em curso acaba de subir e depois para. O que já foi enviado fica. (Enquanto espera, podes escolher «Cancelar já».)'
      : 'Cancelar a sincronização? O que já foi enviado fica.')) return;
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
