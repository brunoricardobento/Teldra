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
      S.pares = d.pares || []; S.tarefa = d.tarefa; S.exclusoesPadrao = d.exclusoesPadrao || [];
    } catch (x) { corpo().innerHTML = '<div class="set-card">Não consegui ler as sincronizações: ' + e(x.message) + '</div>'; return; }
    desenhar();
  }

  function cartaoTarefa(t) {
    if (!t) return '';
    var pct = t.percentagem || 0;
    var linha2 = t.ficheirosFeitos + ' de ' + t.ficheirosTotal + ' ficheiros · ' + fmtBytes(t.bytesFeitos) + ' de ' + fmtBytes(t.bytesTotal);
    var estado = t.ativa
      ? (t.fase === 'a criar pastas' ? '📁 A criar as pastas no disco (' + t.pastasFeitas + ' de ' + t.pastasTotal + ')…'
        : t.esperaFloodSeg ? '⏳ O Telegram pediu uma pausa (FloodWait). Retoma sozinho dentro de ' + tempoTxt(t.esperaFloodSeg) + '.'
        : t.aPausar ? (t.aInterromper ? '⏹ A interromper o envio em curso…' : '⏳ A pausar… a terminar o ficheiro em curso. A pausa começa quando ele acabar de subir.')
        : t.pausada ? '⏸ Em pausa.'
        : (fmtBytes(t.velocidade) + '/s · faltam ' + tempoTxt(t.segundosRestantes)))
      : ('Terminou: ' + e(t.fase) + (t.fim ? ' às ' + new Date(t.fim).toLocaleTimeString(LOCALE) : '') + '.');
    var h = '<div class="set-card sync-tarefa">'
      + '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>' + (t.ativa ? '🔄 A sincronizar' : '✅ Sincronização') + ': ' + e(t.nome) + '</b>'
      + '<span class="sync-pct">' + pct.toFixed(pct < 10 ? 1 : 0) + '%</span></div>'
      + '<div class="bar sync-bar"><div style="width:' + pct + '%"></div></div>'
      + '<div class="sync-sub">' + linha2 + (t.apagarTotal ? ' · Reciclagem: ' + t.apagados + ' de ' + t.apagarTotal : '') + '</div>'
      + (t.atual ? '<div class="sync-sub" title="' + e(t.atual.rel) + '">📤 ' + e(t.atual.rel) + ' (' + fmtBytes(t.atual.feitos) + ' de ' + fmtBytes(t.atual.bytes) + ')</div>' : '')
      + '<div class="sync-sub">' + estado + '</div>';
    if (t.apagamentosAdiados) h += '<div class="sync-sub sync-aviso">⚠️ ' + t.apagamentosAdiados + ' item(ns) a apagar ficaram por fazer: são mais de 10% do disco. Carrega em Comparar e confirma, se for isso que queres.</div>';
    if (t.totalErros) h += '<details class="sync-sub"><summary>⚠️ ' + t.totalErros + ' erro(s)</summary>' + t.erros.map(function (x) { return '<div>' + e(x.rel || '—') + ': ' + e(x.erro) + '</div>'; }).join('') + '</details>';
    if (t.ativa) h += '<div class="sync-sub">💡 Podes minimizar (—) ou fechar esta janela: a sincronização continua em segundo plano e fica numa linha no canto do painel.</div>';
    if (t.ativa) h += '<div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">'
      + '<button class="btn sm" onclick="minimizarSincronizacao()">— Minimizar</button>'
      + (t.aPausar && !t.aInterromper ? '<button class="btn sm danger" onclick="syncInterromper()" title="O ficheiro em curso é descartado e volta a subir do zero quando retomares">⏹ Terminar imediatamente (o ficheiro em curso recomeça do zero)</button>' : '')
      + '<button class="btn sm" onclick="syncPausar(' + (!t.pausada) + ')">' + (t.pausada ? '▶ Retomar' : '⏸ Pausar') + '</button>'
      + '<button class="btn sm danger" onclick="syncCancelar()">✕ Cancelar</button></div>';
    return h + '</div>';
  }

  function desenhar() {
    var c = corpo(); if (!c) return;
    var h = '<div id="syncTarefaBox">' + cartaoTarefa(S.tarefa) + '</div>';
    if (S.vista === 'editar') h += formEditar();
    else if (S.vista === 'plano') h += vistaPlano();
    else h += vistaLista();
    c.innerHTML = h;
    atualizarPill();
  }

  function vistaLista() {
    var ativa = S.tarefa && S.tarefa.ativa;
    var h = '';
    if (!S.pares.length) h += '<div class="set-card"><b>Ainda não há sincronizações.</b><div class="sync-sub">Uma sincronização liga uma pasta do PC a uma pasta de um disco do Teldra. Carregas em Comparar para ver o que muda e em Sincronizar para enviar. Os envios respeitam os teus Limites de Taxa.</div></div>';
    S.pares.forEach(function (p) {
      var u = p.ultimo;
      var ult = u ? ('Última: ' + fmtDate(u.quando) + ' · ' + e(u.fase) + ' · ' + (u.enviados || 0) + ' enviado(s)' + (u.apagados ? ', ' + u.apagados + ' para a Reciclagem' : '') + (u.erros ? ', ' + u.erros + ' erro(s)' : '') + (u.erroMsg ? ' (' + e(u.erroMsg) + ')' : '')) : 'Ainda não correu.';
      h += '<div class="set-card sync-par">'
        + '<div style="display:flex;justify-content:space-between;gap:8px"><b>' + e(p.nome) + '</b><span class="sync-modo">' + modoTxt(p.modo) + '</span></div>'
        + '<div class="sync-caminhos"><span title="Pasta do PC">💻 ' + e(p.local) + '</span><span class="sync-seta">→</span><span title="Pasta no Teldra">☁️ ' + e(p.destino) + '</span></div>'
        + '<div class="sync-sub">' + (p.intervaloMin ? '⏱ Automática de ' + p.intervaloMin + ' em ' + p.intervaloMin + ' min, com o Teldra aberto. ' : 'Só à mão. ') + ult + '</div>'
        + '<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">'
        + '<button class="btn sm" onclick="syncEditar(\'' + p.id + '\')">✎ Editar</button>'
        + '<button class="btn sm danger" onclick="syncApagarPar(\'' + p.id + '\')">🗑 Remover</button>'
        + '<button class="btn sm" ' + (ativa ? 'disabled' : '') + ' onclick="syncComparar(\'' + p.id + '\')">🔍 Comparar</button>'
        + '</div></div>';
    });
    h += '<div style="display:flex;justify-content:flex-end"><button class="btn primary" onclick="syncEditar(\'\')">＋ Nova sincronização</button></div>';
    return h;
  }

  function formEditar() {
    var p = S.editar || {};
    var novo = !p.id;
    var exc = (p.exclusoes || S.exclusoesPadrao).join('\n');
    return '<div class="set-card">'
      + '<b>' + (novo ? 'Nova sincronização' : 'Editar «' + e(p.nome) + '»') + '</b>'
      + '<div class="field"><label>Nome</label><input id="syncNome" maxlength="80" placeholder="Ex.: Fotos do telemóvel" value="' + e(p.nome || '') + '"></div>'
      + '<div class="field"><label>Pasta do PC</label><div style="display:flex;gap:6px"><input id="syncLocal" placeholder="C:\\Fotos ou /home/bruno/Fotos" value="' + e(p.local || '') + '"><button class="btn" onclick="syncEscolherPasta()">📁 Escolher…</button></div></div>'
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

  function lista(titulo, itens, fmt, total) {
    if (!itens.length) return '';
    return '<details class="sync-lista"' + (itens.length <= 30 ? ' open' : '') + '><summary>' + titulo + ' (' + total + ')</summary><div class="sync-itens">'
      + itens.map(fmt).join('') + (total > itens.length ? '<div class="sync-sub">… e mais ' + (total - itens.length) + '.</div>' : '') + '</div></details>';
  }

  function vistaPlano() {
    var pl = S.plano, r = pl.resumo;
    var par = S.pares.find(function (x) { return x.id === pl.parId; }) || {};
    var nada = !pl.enviar.length && !pl.apagar.length && !pl.pastas.length;
    var h = '<div class="set-card">'
      + '<b>🔍 Comparação: ' + e(par.nome) + ' · ' + modoTxt(pl.modo) + '</b>'
      + '<div class="sync-resumo">'
      + '<div><span>' + r.novos + '</span>novos</div>'
      + '<div><span>' + r.alterados + '</span>alterados</div>'
      + '<div><span>' + fmtBytes(r.bytesEnviar) + '</span>a enviar</div>'
      + '<div><span>' + r.apagarFicheiros + '</span>para a Reciclagem</div>'
      + '<div><span>' + r.iguais + '</span>iguais</div>'
      + '</div>'
      + (r.vazios ? '<div class="sync-sub">' + r.vazios + ' ficheiro(s) vazios (0 bytes) ficam de fora: o Telegram não guarda ficheiros vazios.</div>' : '')
      + (pl.destinoExiste ? '' : '<div class="sync-sub">A pasta de destino ainda não existe e vai ser criada.</div>')
      + '<div class="sync-sub">Lidos no PC: ' + ((pl.lidoNoPc && pl.lidoNoPc.ficheiros) || 0) + ' ficheiro(s) em ' + ((pl.lidoNoPc && pl.lidoNoPc.pastas) || 0) + ' subpasta(s)'
      + (pl.lidoNoPc && pl.lidoNoPc.excluidos ? ', ' + pl.lidoNoPc.excluidos + ' ignorado(s)' : '') + (pl.lidoNoPc && pl.lidoNoPc.atalhos ? ', ' + pl.lidoNoPc.atalhos + ' atalho(s) saltado(s)' : '')
      + ' · No disco: ' + (r.ficheirosRemotos || 0) + ' ficheiro(s).</div>'
      + (pl.lidoNoPc && !pl.lidoNoPc.ficheiros
        ? '<div class="sync-sub sync-aviso">⚠️ Não encontrei nenhum ficheiro na pasta do PC <b>' + e(par.local) + '</b>. Confirma o caminho (no Explorador, clica na barra de endereço da pasta e copia o caminho).' + (r.ficheirosRemotos ? ' Por segurança, a sincronização fica bloqueada enquanto a pasta estiver vazia.' : '') + '</div>'
        : (nada ? '<div class="sync-sub">✅ Está tudo igual. Não há nada para sincronizar.</div>' : ''))
      + (pl.sugestoes && pl.sugestoes.length
        ? '<div class="sync-sub">Os teus ficheiros parecem estar noutra pasta. O Windows mostra «' + e(par.local.split(/[\\/]/).pop()) + '», mas a pasta verdadeira é:</div>'
          + pl.sugestoes.map(function (x, i) { return '<div class="sync-sugestao"><span title="' + e(x.origem) + '">📁 ' + e(x.caminho) + ' <i>(' + e(x.origem) + ')</i></span><button class="btn sm primary" onclick="syncUsarSugestao(' + i + ')">Usar esta</button></div>'; }).join('')
        : '');
    if (pl.lidoNoPc && pl.lidoNoPc.ignorados && pl.lidoNoPc.ignorados.length) h += lista('🚫 Ignorados no PC', pl.lidoNoPc.ignorados, function (x) { return '<div>' + e(x.rel) + ' <i>(' + (x.regra === 'atalho' ? 'atalho para outra pasta' : 'regra «' + e(x.regra) + '»') + ')</i></div>'; }, pl.lidoNoPc.excluidos + pl.lidoNoPc.atalhos);
    h += lista('📤 Enviar', pl.enviar, function (x) { return '<div><span class="sync-tag ' + x.motivo + '">' + (x.motivo === 'novo' ? 'novo' : 'alterado') + '</span>' + e(x.rel) + ' <i>' + fmtBytes(x.bytes) + '</i></div>'; }, r.novos + r.alterados);
    h += lista('📁 Pastas novas', pl.pastas, function (x) { return '<div>' + e(x) + '</div>'; }, r.pastasNovas);
    h += lista('♻️ Para a Reciclagem', pl.apagar, function (x) { return '<div>' + (x.tipo === 'dir' ? '📁 ' : '') + e(x.rel) + (x.tipo === 'file' ? ' <i>' + fmtBytes(x.bytes) + '</i>' : '') + '</div>'; }, r.apagarItens);
    if (pl.avisos.length) h += lista('⚠️ Avisos', pl.avisos, function (x) { return '<div>' + e(x.rel) + ': ' + e(x.aviso) + '</div>'; }, pl.avisos.length);
    if (pl.errosLeitura && pl.errosLeitura.length) h += lista('⚠️ Não consegui ler no PC', pl.errosLeitura, function (x) { return '<div>' + e(x.rel) + ': ' + e(x.erro) + '</div>'; }, pl.errosLeitura.length);
    if (r.requerConfirmacao) h += '<label class="sync-opcao sync-aviso"><input type="checkbox" id="syncConfirmar"> <span>Vão para a Reciclagem <b>' + r.apagarFicheiros + ' de ' + r.ficheirosRemotos + '</b> ficheiros do disco (mais de 10%). Confirmo que é isto que quero. Sem esta caixa, só envio e não apago nada.</span></label>';
    var ativa = S.tarefa && S.tarefa.ativa;
    h += '<div style="display:flex;gap:6px;justify-content:flex-end"><button class="btn" onclick="syncVoltar()">Voltar</button>'
      + '<button class="btn" onclick="syncComparar(\'' + pl.parId + '\')">↻ Comparar de novo</button>'
      + '<button class="btn primary" ' + (nada || ativa ? 'disabled' : '') + ' onclick="syncIniciar(\'' + pl.parId + '\')">⇅ Sincronizar</button></div>';
    return h + '</div>';
  }

  /** Linha única na caixa do canto, enquanto a janela está fechada (minimizada). */
  window.linhaSincronizacaoTray = function () {
    var t = S.tarefa;
    if (!t || !t.ativa || S.aberto) return '';
    var pct = Math.floor(t.percentagem || 0);
    var det = t.fase === 'a criar pastas' ? 'A criar pastas (' + t.pastasFeitas + ' de ' + t.pastasTotal + ')'
      : t.esperaFloodSeg ? 'Pausa do Telegram (FloodWait): retoma em ' + tempoTxt(t.esperaFloodSeg)
      : t.aPausar ? 'A pausar… a terminar o ficheiro em curso'
      : t.pausada ? 'Em pausa'
      : (t.ficheirosFeitos + ' de ' + t.ficheirosTotal + ' ficheiros · ' + fmtBytes(t.velocidade) + '/s' + (t.segundosRestantes != null ? ' · faltam ' + tempoTxt(t.segundosRestantes) : ''));
    return '<div class="tray-pano sync-tray" onclick="abrirSincronizacao()" title="Abrir «Sincronizar pastas»">'
      + '<div class="tray-row-hd"><b>🔄 ' + e(t.nome) + '</b><span>' + pct + '%</span></div>'
      + '<div class="tray-det">' + e(det) + '</div>'
      + '<div class="bar bar-global"><div style="width:' + pct + '%"></div></div></div>';
  };
  function refrescarTray() {
    try { if (typeof renderTray === 'function') renderTray((state.status && state.status.active) || []); } catch (x) {}
  }

  function atualizarPill() {
    var pill = document.getElementById('syncNavPill');
    if (!pill) return;
    var t = S.tarefa;
    if (t && t.ativa) { pill.style.display = ''; pill.textContent = t.esperaFloodSeg ? '⏳' : (t.pausada ? '⏸' : Math.floor(t.percentagem || 0) + '%'); }
    else pill.style.display = 'none';
  }

  async function tique() {
    try { var d = await pedir(BASE + '/estado'); var antes = S.tarefa && S.tarefa.ativa; S.tarefa = d.tarefa; }
    catch (x) { return agendar(); }
    var box = document.getElementById('syncTarefaBox');
    if (S.aberto && box) box.innerHTML = cartaoTarefa(S.tarefa);
    atualizarPill();
    refrescarTray();
    if (antes && S.tarefa && !S.tarefa.ativa) {
      toast('Sincronização «' + S.tarefa.nome + '» ' + S.tarefa.fase + '.', 5000);
      if (S.aberto) carregar();
      try { if (typeof loadList === 'function') loadList(); } catch (x) {}
    }
    agendar();
  }
  function agendar() {
    clearTimeout(S.timer);
    var rapido = (S.tarefa && S.tarefa.ativa) || S.aberto;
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
    var ativa = S.tarefa && S.tarefa.ativa;
    fecharSincronizacao();
    if (ativa) toast('A sincronização continua. Vê o progresso no canto e clica lá para voltar.', 4000);
  };
  window.syncVoltar = function () { S.vista = 'lista'; S.editar = null; S.plano = null; desenhar(); };
  window.syncEditar = function (id) {
    var sp = (typeof state !== 'undefined' && state.path) || '';
    var aberta = sp && sp !== '/' && (sp.indexOf('/_') !== 0 || sp.indexOf('/_disco/') === 0) ? sp : '';
    S.editar = id ? Object.assign({}, S.pares.find(function (x) { return x.id === id; })) : { destino: aberta };
    S.vista = 'editar'; desenhar();
  };
  window.syncUsarPastaAberta = function () {
    // Aceita a pasta aberta no painel, chegue-se lá pelo Meu Drive, pelas Subpastas ou pelo caminho de cima (a raiz incluída)
    var p = (typeof state !== 'undefined' && state.path) || '/';
    if (p.indexOf('/_') === 0 && p.indexOf('/_disco/') !== 0) { toast('Abre no painel uma pasta do disco: Recentes, Com estrela e Reciclagem não servem de destino.', 5000); return; }
    document.getElementById('syncDestino').value = p;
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
      nuvem: (S.editar && S.editar.nuvem) || ((typeof state !== 'undefined' && state.uploadTarget === 'gdrive' && !(state.uiSources && state.uiSources.telegram)) ? 'gdrive' : 'teledrive'),
      modo: modo, intervaloMin: Number(document.getElementById('syncIntervalo').value) || 0,
      exclusoes: document.getElementById('syncExclusoes').value.split(/\r?\n/),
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
    corpo().innerHTML = '<div id="syncTarefaBox">' + cartaoTarefa(S.tarefa) + '</div><div class="set-card">🔍 A comparar a pasta do PC com o disco…</div>';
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
      S.tarefa = d.tarefa; S.vista = 'lista'; S.plano = null; carregar(); agendar();
    } catch (x) { toast(x.message, 7000); }
  };
  window.syncPausar = async function (pausada) {
    try { var d = await pedir(BASE + '/pausar', { pausada: pausada }); S.tarefa = d.tarefa; var b = document.getElementById('syncTarefaBox'); if (b) b.innerHTML = cartaoTarefa(S.tarefa); atualizarPill(); } catch (x) { toast(x.message); }
  };
  window.syncInterromper = async function () {
    try { var d = await pedir(BASE + '/interromper', {}); S.tarefa = d.tarefa; var b = document.getElementById('syncTarefaBox'); if (b) b.innerHTML = cartaoTarefa(S.tarefa); refrescarTray(); } catch (x) { toast(x.message); }
  };
  window.syncCancelar = async function () {
    if (!confirm('Cancelar a sincronização? O ficheiro que está a meio é descartado; o que já foi enviado fica.')) return;
    try { var d = await pedir(BASE + '/cancelar', {}); S.tarefa = d.tarefa; } catch (x) { toast(x.message); }
  };
  // Primeira verificação (mostra a percentagem no botão se uma sincronização agendada estiver a correr).
  setTimeout(tique, 3000);
})();
