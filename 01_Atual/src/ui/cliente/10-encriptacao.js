// Separador "🔒 Encriptação" das Definições: chave e envios cifrados compatíveis com o TeleDrive (rotas /_api/cifra*).
(function () {
  var cifraEstado = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  async function pedir(url, body) {
    var opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    var r = await fetch(url, opts);
    var t = await r.text(), d = null;
    try { d = JSON.parse(t); } catch (e) { d = { error: t }; }
    if (!r.ok) { var err = new Error((d && d.error) || ('HTTP ' + r.status)); err.code = d && d.code; throw err; }
    return d;
  }

  /** Data curta (dd/mm/aaaa hh:mm) para mostrar desde quando um disco usa a chave atual. */
  function dataCurta(ms) {
    var d = new Date(ms), z = function (n) { return (n < 10 ? '0' : '') + n; };
    return z(d.getDate()) + '-' + z(d.getMonth() + 1) + '-' + d.getFullYear() + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
  }
  /**
   * Preenche a caixa da dica com a dica atual (a da cópia que já está no canal), para não ter de a
   * escrever outra vez. Só mexe se a caixa ainda estiver vazia. Com `mostrar`, escreve também "Dica: …".
   */
  async function preencherDica(inputId, discoId, teldra, mostrarId) {
    var r;
    try { r = await pedir('/_api/cifra/copia', { id: discoId, teldra: !!teldra, outros: !teldra }); } catch (e) { return; }
    var dica = r && (r.dica || r.dicaSugerida);
    if (!dica) return;
    var el = inputId && document.getElementById(inputId);
    if (el && !el.value) { el.value = dica; el.title = r.dica ? tx('Dica atual da cópia no canal') : tx('Dica da cópia de outro disco com a mesma chave'); }
    var m = mostrarId && document.getElementById(mostrarId);
    if (m && r.dica) m.innerHTML = `${txH('Dica:')} <b>${esc(r.dica)}</b>`;
  }

  /**
   * Code to show at the top of the tab until the user closes it: the recovery code (shown only once, the
   * Teldra does not keep it) or the code to pass the key to another device (10 minutes).
   */
  var codigoPorMostrar = null;
  function horaCurta(ms) { var d = new Date(ms), z = function (n) { return (n < 10 ? '0' : '') + n; }; return z(d.getHours()) + ':' + z(d.getMinutes()); }
  function guardarCodigoDe(r) { if (r && r.codigoRecuperacao) codigoPorMostrar = { tipo: 'recuperacao', codigo: r.codigoRecuperacao }; }
  function cartaoCodigo(c) {
    var h = '<div class="set-card" style="border-color:var(--accent)">';
    if (c.tipo === 'recuperacao') {
      h += `<b>${txH('🗝️ Código de recuperação')}</b><div class="cifra-sub">${txH('Abre a chave se esqueceres a frase. Guarda-o fora do PC (em papel ou no gestor de palavras-passe). O Teldra não o guarda e não o volta a mostrar; podes criar um novo quando quiseres, e o anterior deixa de servir.')}</div>`;
    } else {
      h += `<b>${txH('📲 Passar a chave para outro aparelho')}</b><div class="cifra-sub">${txH('No outro aparelho (telemóvel ou PC com o Teldra e a mesma conta Telegram), escolhe «Recuperar sem a frase» e escreve este código. Serve uma só vez, até às')} <b>${esc(horaCurta(c.expira))}</b>.</div>`;
    }
    h += `<div translate="no" style="font:600 20px/1.4 ui-monospace,Consolas,monospace;letter-spacing:1px;margin:8px 0;user-select:all">${esc(c.codigo)}</div><div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm" data-codigo="copiar">${txH('Copiar')}</button>${(c.tipo === 'recuperacao' ? `<button class="btn sm primary" data-codigo="fechar">${txH('Já o guardei')}</button>`
        : `<button class="btn sm" data-codigo="cancelar">${txH('Cancelar código')}</button><button class="btn sm primary" data-codigo="fechar">${txH('Fechar')}</button>`)}${(c.erro ? '<div class="cifra-aviso">' + esc(c.erro) + '</div>' : '')}</div></div>`;
    return h;
  }
  function ligarCodigo(pane) {
    pane.querySelectorAll('[data-codigo]').forEach(function (b) {
      b.onclick = async function () {
        var a = b.getAttribute('data-codigo'), c = codigoPorMostrar;
        if (!c) return;
        if (a === 'copiar') {
          try { await navigator.clipboard.writeText(c.codigo); b.textContent = tx('✓ Copiado'); }
          catch (e) { b.textContent = tx('Seleciona e copia'); }
          return;
        }
        if (a === 'cancelar') { try { await pedir('/_api/cifra/passar/cancelar', { id: c.disco, msgId: c.msgId }); } catch (e) {} }
        if (a === 'fechar' && c.tipo === 'recuperacao' && !confirm(tx('Já guardaste o código de recuperação? Não volta a aparecer.'))) return;
        codigoPorMostrar = null;
        desenhar(a === 'cancelar' ? tx('Código cancelado: já não serve.') : '');
      };
    });
  }

  var pedidoCarregar = 0;
  async function carregar(msg) {
    var pane = document.getElementById('tabCifra');
    if (!pane) return;
    var meu = ++pedidoCarregar; // só o pedido mais recente desenha
    var est;
    try { est = await pedir('/_api/cifra'); }
    catch (e) { if (meu === pedidoCarregar) pane.innerHTML = `<div class="set-card">${txH('Não consegui ler o estado da encriptação: {}', esc(e.message))}</div>`; return; }
    if (meu !== pedidoCarregar) return;
    cifraEstado = est;
    desenhar(msg);
  }

  /** "do NAS Drive", "do NAS Drive e do Disco Teste" ou "de 3 discos". */
  function deDiscos(lista) {
    var nomes = lista.map(function (d) { return d.nome || d.title; });
    if (!nomes.length) return '';
    if (nomes.length > 2) return tx('de {} discos', nomes.length);
    return nomes.length === 1 ? tx('do {}', nomes[0]) : tx('do {} e do {}', nomes[0], nomes[1]);
  }
  /** Linha curta com um ⓘ que mostra a explicação longa. */
  function linhaComInfo(curta, longa) {
    return `<div class="cifra-sub" style="margin-top:4px">${curta} <button class="btn sm" style="padding:0 6px;min-height:0;line-height:18px" data-info title="${txH('Mais informação')}">ⓘ</button></div><div class="cifra-sub cifra-info" style="display:none;margin-top:4px">${longa}</div>`;
  }
  /** Linha de um disco: nome, contagem por chave, Tirar a cifra e o interruptor. */
  function linhaDisco(d, s) {
    var info = [];
    var NOMES_CHAVE = { teledrive: ['🔑', tx('na Chave TeleDrive')], teldra: ['🔐', tx('na Chave Teldra')], retirada: ['⚠', tx('em chave retirada')] };
    (d.chaves || []).forEach(function (c) {
      var nm = NOMES_CHAVE[c.tipo];
      if (!nm) { info.push(tx('{} cifrado(s) com chave desconhecida', c.n)); return; }
      var dt = c.desde ? ' ' + tx('de {}', dataCurta(c.desde)) : (c.ate ? tx(' (retirada a {})', dataCurta(c.ate)) : '');
      info.push(nm[0] + ' ' + c.n + ' ' + nm[1] + dt);
    });
    if (d.pendentes) info.push(tx('{} à espera da chave', d.pendentes));
    if (!d.contado && !d.aberto) info.push(tx('sem índice neste PC'));
    else if (!info.length) info.push(tx('nenhum ficheiro cifrado'));
    var tirar = (s.temChave || d.chavePropria) && d.cifrados !== 0;
    return '<div class="cifra-disco"><div><b>' + esc(d.nome || d.title) + '</b><div class="cifra-sub">' + esc(info.join(' · ')) + '</div></div>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">'
      + (tirar ? `<button class="btn sm" data-cifra="tirar" data-id="${esc(d.id)}" title="${txH('Volta a enviar sem cifra os ficheiros cifrados deste disco')}">${txH('Tirar a cifra')}</button>` : '')
      + (d.pedirFrase
        // Disco que já usa encriptação: por omissão a cifra fica ligada, só falta a frase.
        ? `<button class="cifra-interruptor ligado pendente" role="switch" aria-checked="true" data-cifra="ligar" data-id="${esc(d.id)}" title="${txH('Este disco já usa encriptação: escreve a frase para os envios irem cifrados. Para enviar sem cifra, escolhe Desligar.')}"><span class="cifra-trilho"><span class="cifra-botao"></span></span><span>${txH('Cifrar envios:')} <b>${txH('ligado · falta a frase')}</b></span></button><button class="btn sm" data-cifra="desligar" data-id="${esc(d.id)}" title="${txH('Os próximos envios deste disco vão sem cifra')}">${txH('Desligar')}</button>`
        : `<button class="cifra-interruptor${(d.cifrar ? ' ligado' : '')}" role="switch" aria-checked="${(d.cifrar ? 'true' : 'false')}" data-cifra="${(d.cifrar ? 'desligar' : 'ligar')}" data-id="${esc(d.id)}" title="${(d.cifrar ? tx('Carrega para desligar: os próximos envios vão sem cifra') : tx('Carrega para ligar: os próximos envios vão cifrados'))}"><span class="cifra-trilho"><span class="cifra-botao"></span></span><span>${txH('Cifrar envios:')} <b>${(d.cifrar ? 'ligado' : 'desligado')}</b></span></button>`)
      + '</div></div>';
  }

  function desenhar(msg) {
    var s = cifraEstado, pane = document.getElementById('tabCifra');
    var h = '';
    if (codigoPorMostrar && codigoPorMostrar.expira && codigoPorMostrar.expira < Date.now()) codigoPorMostrar = null;
    if (codigoPorMostrar) h += cartaoCodigo(codigoPorMostrar);
    if (msg) h += '<div class="set-card" style="border-color:var(--accent)">' + esc(msg) + '</div>';
    h += '<div id="cifraTarefaBox">' + (s.tarefa ? cartaoTarefa(s.tarefa) : '') + '</div>';
    if (!s.ligado) { h += `<div class="set-card">${txH('Liga primeiro a conta Telegram.')}</div>`; pane.innerHTML = h; ligarBotoes(pane); return; }
    var teldra = s.discosTeldra || [];
    var discos = s.discos || [];
    var partilham = discos.filter(function (d) { return teldra.indexOf(d.id) < 0; });
    var temDiscos = discos.length > 0;
    // 1. Chave TeleDrive: a chave e, lá dentro, os discos que a usam.
    h += '<div class="set-card"><b>' + (s.temChave ? (s.chaveDesde ? tx('🔑 Chave TeleDrive de {}', dataCurta(s.chaveDesde)) : tx('🔑 Chave TeleDrive')) : tx('⚪ Chave TeleDrive: ainda não há')) + '</b>'
      + linhaComInfo(s.temChave ? (partilham.length ? tx('Vale para {} e para o telemóvel.', (partilham.length > 1 ? tx('estes discos') : tx('este disco'))) : tx('Nenhum disco a usa.'))
          : tx('Liga "Cifrar envios" num disco para criar uma, ou usa "Restaurar chave" se já tens uma no TeleDrive.'),
        `${txH('É a chave do TeleDrive: a app TeleDrive original só guarda uma, por isso os discos que devem abrir nela usam esta. Fica neste PC (pasta dados) e a cópia dela vai para o canal, protegida pela tua frase de recuperação. Com a frase, qualquer telemóvel ou PC com o TeleDrive ou o Teldra restaura a chave. Os ficheiros cifrados aparecem no Telegram só como "….part", sem nome nem miniatura.')} <span class="cifra-aviso">${txH('Sem a frase e sem esta chave, os ficheiros cifrados ficam perdidos de vez.')}</span>`)
      + '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">'
      + (temDiscos ? `<button class="btn sm" data-cifra="restaurar" data-alvo="chave">${txH('Restaurar chave')}</button>` : '')
      + (temDiscos && s.temChave ? `<button class="btn sm" data-cifra="mudar-frase" data-alvo="chave" title="${txH('A mesma chave, protegida por outra frase. Também serve se esqueceste a frase atual')}">${txH('Mudar frase')}</button>` : '')
      + (temDiscos && s.temChave && partilham.length ? `<button class="btn sm" data-cifra="recuperacao" data-alvo="chave" title="${txH('Código para abrir a chave se esqueceres a frase')}">${txH('Código de recuperação')}</button>` : '')
      + (temDiscos && s.temChave && partilham.length ? `<button class="btn sm" data-cifra="passar" data-alvo="chave" title="${txH('Código de 10 minutos para o telemóvel ou outro PC receber esta chave sem a frase')}">${txH('Passar para outro aparelho')}</button>` : '')
      + (temDiscos ? `<button class="btn sm" data-cifra="recuperar" data-alvo="chave" title="${txH('Esqueceste a frase? Abre a chave com o código de recuperação ou pede-a a outro aparelho que já a tem')}">${txH('Recuperar sem a frase')}</button>` : '')
      + (temDiscos && s.temChave && partilham.length ? `<button class="btn sm" data-cifra="trocar" data-alvo="chave" title="${txH('Chave TeleDrive nova, com frase nova, e os ficheiros dela cifrados de novo')}">${txH('Trocar chave {}', esc(deDiscos(partilham)))}</button>` : '')
      + (temDiscos && totalAntigos(s) ? `<button class="btn sm primary" data-cifra="atualizar" data-alvo="chave" title="${txH('Volta a cifrar com a chave de cada disco os ficheiros que estão numa chave retirada')}">${txH('Atualizar cifra retirada ({})', totalAntigos(s))}</button>` : '')
      + (s.temChave ? `<button class="btn sm cifra-perigo" data-cifra="apagar-chave" data-alvo="chave">${txH('Apagar chave deste PC')}</button>` : '')
      + '</div><div id="cifraForm-chave"></div>';
    if (!discos.length) h += `<div class="cifra-sub" style="margin-top:6px">${txH('Nenhum disco. Cria ou escolhe um em "Discos Telegram".')}</div>`;
    partilham.forEach(function (d) {
      h += `<div style="margin-top:6px">${linhaDisco(d, s)}<div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm" data-cifra="separar" data-id="${esc(d.id)}" title="${txH('Dá a este disco uma chave própria. Os envios novos deixam de abrir na app TeleDrive original')}">${txH('Separar chave do {}…', esc(d.nome || d.title))}</button>${(d.copiaTeldra ? `<button class="btn sm" data-cifra="d-restaurar" data-id="${esc(d.id)}" title="${txH('Este canal tem uma cópia de uma Chave Teldra')}">Restaurar Chave Teldra</button>` : '')}</div><div id="cifraForm-${esc(d.id)}"></div></div>`;
    });
    h += '</div>';
    // 2. Um bloco por Chave Teldra, com o disco dela.
    discos.filter(function (d) { return teldra.indexOf(d.id) >= 0; }).forEach(function (d) {
      var nome = d.nome || d.title;
      h += '<div class="set-card" style="background:rgba(245,158,11,.05)"><b>' + (d.chaveDesde ? tx('🔐 Chave Teldra de {}', dataCurta(d.chaveDesde)) : tx('🔐 Chave Teldra')) + '</b>'
        + linhaComInfo(tx('Só do {}. Não abre na app TeleDrive original (Mahmud0808).', esc(nome)),
          tx('Chave própria deste disco, protegida pela frase que escolheste ao separar. A cópia está no canal como mensagem de texto (#teldra-keybackup), que o TeleDrive não mostra. Os botões abaixo só mexem neste disco. Com «Voltar à Chave TeleDrive» os ficheiros voltam a abrir também na app TeleDrive original.'))
        + linhaDisco(d, s) + botoesChaveDisco(d, s) + '<div id="cifraForm-' + esc(d.id) + '"></div></div>';
    });
    pane.innerHTML = h;
    ligarBotoes(pane);
    ligarCodigo(pane);
    pane.querySelectorAll('[data-info]').forEach(function (b) {
      b.onclick = function () { var x = b.parentNode.nextElementSibling; if (x) x.style.display = x.style.display === 'none' ? 'block' : 'none'; };
    });
    vigiarTarefa();
  }

  function tamanho(b) {
    b = Number(b) || 0;
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (i ? b.toFixed(b < 10 ? 2 : 1) : b) + ' ' + u[i];
  }

  var NOMES_TAREFA = { trocar: tx('Trocar Chave TeleDrive'), tirar: tx('Tirar a cifra'), atualizar: tx('Atualizar cifra'), 'trocar-disco': tx('Trocar Chave Teldra') };

  /** Linha de botões da chave de um disco: Separar, ou as ações da Chave Teldra (só neste disco). */
  function botoesChaveDisco(d, s) {
    var b = function (acao, txt, titulo, perigo) {
      return '<button class="btn sm' + (perigo ? ' cifra-perigo' : '') + '" data-cifra="' + acao + '" data-id="' + esc(d.id) + '"' + (titulo ? ' title="' + esc(titulo) + '"' : '') + '>' + txt + '</button>';
    };
    var nome = esc(d.nome || d.title);
    var h = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">'
      + b('d-restaurar', tx('Restaurar'), tx('Restaurar a Chave Teldra deste disco a partir da cópia no canal'))
      + b('d-recuperar', tx('Recuperar sem a frase'), tx('Esqueceste a frase? Abre a chave com o código de recuperação ou pede-a a outro aparelho que já a tem'))
      + b('d-mudar-frase', tx('Mudar frase'), tx('A mesma Chave Teldra, protegida por outra frase. Também serve se esqueceste a frase atual'))
      + b('d-recuperacao', tx('Código de recuperação'), tx('Código para abrir a Chave Teldra deste disco se esqueceres a frase'))
      + b('d-passar', tx('Passar para outro aparelho'), tx('Código de 10 minutos para o telemóvel ou outro PC receber esta Chave Teldra sem a frase'))
      + b('d-trocar', tx('Trocar chave do {}', nome), tx('Chave Teldra nova, com frase nova, e os ficheiros dela cifrados de novo'))
      + (d.porChave && d.porChave.teledrive ? b('d-passar-tudo', tx('Passar tudo para a Chave Teldra ({})', d.porChave.teledrive), tx('Os ficheiros que ainda estão na Chave TeleDrive passam para a Chave Teldra (deixam de abrir na app TeleDrive original)')) : '')
      + b('voltar', tx('Voltar à Chave TeleDrive…'), tx('Os ficheiros voltam a abrir também na app TeleDrive original'))
      + b('d-apagar', tx('Apagar deste PC'), tx('Esquece a Chave Teldra neste PC (a cópia no canal fica)'), true)
      + '</div>';
    return h;
  }

  /** Formulário curto e genérico: campos, uma confirmação opcional e um pedido ao servidor. */
  function formSimples(box, o) {
    var h = '<div class="cifra-form"' + (o.perigo ? ' style="border-color:#b91c1c"' : '') + '><b>' + esc(o.titulo) + '</b>';
    (o.textos || []).forEach(function (t) { h += '<div class="' + (t.aviso ? 'cifra-aviso' : 'cifra-sub') + '">' + t.html + '</div>'; });
    (o.campos || []).forEach(function (c) {
      h += '<input type="' + (c.tipo || 'password') + '" id="fs-' + c.id + '" placeholder="' + esc(c.ph) + '" autocomplete="' + (c.tipo === 'text' ? 'off' : 'new-password') + '"' + (c.max ? ' maxlength="' + c.max + '"' : '') + '>';
    });
    if (o.mostrarDica) h += '<div class="cifra-sub" id="fs-mostrar-dica"></div>';
    if (o.percebo) h += '<label style="display:flex;gap:8px;align-items:flex-start;font-size:12px"><input type="checkbox" id="fs-percebo"> <span>' + esc(o.percebo) + '</span></label>';
    h += `<div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm ${(o.perigo ? 'cifra-perigo' : 'primary')}" id="fs-ok">${esc(o.botao)}</button>${(o.esqueci ? `<button class="btn sm" id="fs-esqueci">${txH('Esqueci a frase')}</button>` : '')}<button class="btn sm" id="fs-cancelar">${txH('Cancelar')}</button></div><div id="fs-erro" class="cifra-aviso"></div></div>`;
    box.innerHTML = h;
    document.getElementById('fs-cancelar').onclick = function () { box.innerHTML = ''; };
    if (o.esqueci) document.getElementById('fs-esqueci').onclick = function () { o.esqueci(''); };
    if (o.dica) preencherDica(document.getElementById('fs-dica') && o.dica.preencher !== false ? 'fs-dica' : null, o.dica.id, o.dica.teldra, o.mostrarDica ? 'fs-mostrar-dica' : null);
    document.getElementById('fs-ok').onclick = async function () {
      var erro = document.getElementById('fs-erro');
      var v = {};
      (o.campos || []).forEach(function (c) { v[c.id] = document.getElementById('fs-' + c.id).value; });
      if (o.percebo) v.percebo = document.getElementById('fs-percebo').checked;
      var falta = o.validar ? o.validar(v) : '';
      if (falta) { erro.textContent = falta; return; }
      this.disabled = true; erro.textContent = o.aEspera || tx('A tratar… (pode demorar uns segundos)');
      try {
        var r = await pedir(o.url, o.corpo(v));
        guardarCodigoDe(r);
        await carregar(o.msg(r));
        if (typeof window.refresh === 'function') try { window.refresh(); } catch (e) {}
        if (o.depois) o.depois(r);
      } catch (e) {
        this.disabled = false; erro.textContent = e.message;
        // Wrong passphrase or no copy: the ways to recover the key, right there.
        if (o.esqueci && (e.code === 'EACCES' || e.code === 'ENOENT')) o.esqueci(e.message);
      }
    };
  }
  var MAXD = function () { return (cifraEstado && cifraEstado.maxDica) || 128; };
  var frase8 = function (a, b) { return Array.from(a || '').length < 8 ? tx('A frase tem de ter pelo menos 8 caracteres.') : (b !== undefined && a !== b ? tx('As duas frases não são iguais.') : ''); };
  function nomeDisco(id) { var d = (cifraEstado.discos || []).filter(function (x) { return x.id === id; })[0]; return d ? (d.nome || d.title) : id; }

  function formDisco(tipo, id, box) {
    var nome = nomeDisco(id);
    if (tipo === 'separar') return formSimples(box, {
      titulo: tx('Separar a chave do disco «{}»', nome), perigo: true,
      textos: [
        { aviso: true, html: tx('Os ficheiros cifrados novos deste disco deixam de abrir na app TeleDrive original (Mahmud0808). No Teldra, no PC e no telemóvel, abrem com a frase desta chave.') },
        { html: `${txH('O Teldra cria uma')} <b>${txH('Chave Teldra')}</b> ${txH('só para este disco, protegida pela frase que escolheres aqui, e guarda a cópia no canal como')} <b>${txH('mensagem de texto')}</b> ${txH('(#teldra-keybackup): o TeleDrive não a mostra, por isso não a confunde com a dele nem a apaga por engano. Os ficheiros que já lá estão ficam como estão, na Chave TeleDrive. Podes voltar atrás quando quiseres com «Voltar à Chave TeleDrive».')}` }],
      campos: [{ id: 'f1', ph: tx('Frase da Chave Teldra deste disco (mínimo 8 caracteres)') }, { id: 'f2', ph: tx('Repete a frase') }, { id: 'dica', tipo: 'text', ph: tx('Dica (opcional, fica visível no canal)'), max: MAXD() }],
      percebo: tx('Percebo que a app TeleDrive original deixa de abrir os ficheiros cifrados novos deste disco.'),
      botao: tx('Separar chave'),
      validar: function (v) { return frase8(v.f1, v.f2) || (v.percebo ? '' : tx('Marca a caixa para confirmar.')); },
      url: '/_api/cifra/separar', corpo: function (v) { return { id: id, frase: v.f1, frase2: v.f2, dica: v.dica, percebo: v.percebo }; },
      msg: function () { return tx('Disco «{}» separado: os envios novos usam a Chave Teldra.', nome); } });
    if (tipo === 'voltar') return formSimples(box, {
      titulo: tx('Voltar à Chave TeleDrive no disco «{}»', nome),
      textos: [{ html: tx('Os ficheiros da Chave Teldra deste disco são cifrados de novo com a Chave TeleDrive, em segundo plano, e voltam a abrir também na app TeleDrive original. Cada original só sai depois de a cópia nova estar no canal. No fim, as cópias da Chave Teldra são apagadas do canal.') }],
      botao: tx('Voltar à Chave TeleDrive'), aEspera: tx('A preparar…'),
      url: '/_api/cifra/voltar', corpo: function () { return { id: id }; },
      msg: function (r) { return r.ficheiros ? tx('A cifrar {} ficheiro(s) com a Chave TeleDrive, em segundo plano.', r.ficheiros) : tx('O disco «{}» voltou à Chave TeleDrive.', nome); } });
    if (tipo === 'd-restaurar') return formSimples(box, {
      titulo: tx('Restaurar a Chave Teldra do disco «{}»', nome),
      textos: [{ html: tx('Escreve a frase que usaste ao separar a chave deste disco.') },
      ],
      campos: [{ id: 'f1', ph: tx('Frase da Chave Teldra') }], dica: { id: id, teldra: true }, mostrarDica: true,
      botao: tx('Restaurar'), validar: function (v) { return v.f1 ? '' : tx('Escreve a frase.'); },
      esqueci: function (motivo) { formRecuperar(id, box, motivo); },
      depois: function () { ficaramFechados(id); },
      url: '/_api/cifra/disco/restaurar', corpo: function (v) { return { id: id, frase: v.f1, substituir: true }; },
      msg: function (r) { return tx('Chave Teldra restaurada.{}', (r.lidos ? tx(' {} ficheiro(s) passaram a aparecer.', r.lidos) : '')); } });
    if (tipo === 'd-mudar-frase') return formSimples(box, {
      titulo: tx('Mudar a frase da Chave Teldra de «{}»', nome),
      textos: [{ html: tx('A chave fica a mesma (os ficheiros não mudam). Só este disco muda.') },
        { html: tx('Esqueceste a frase atual? Deixa o campo vazio: este PC já tem a chave, por isso a frase nova passa a abri-la em todo o lado.') }],
      campos: [{ id: 'atual', ph: tx('Frase atual (se a esqueceste, deixa vazio)') }, { id: 'f1', ph: tx('Frase nova (mínimo 8 caracteres)') }, { id: 'f2', ph: tx('Repete a frase nova') }, { id: 'dica', tipo: 'text', ph: tx('Dica (opcional, fica visível no canal)'), max: MAXD() }], dica: { id: id, teldra: true },
      botao: tx('Mudar frase'), validar: function (v) { return frase8(v.f1, v.f2); },
      url: '/_api/cifra/disco/mudar-frase', corpo: function (v) { return { id: id, fraseAtual: v.atual, fraseNova: v.f1, fraseNova2: v.f2, dica: v.dica }; },
      msg: function (r) { return tx('Frase mudada.{}', (r.apagadas ? tx(' {} cópia(s) antiga(s) apagada(s).', r.apagadas) : '')); } });
    if (tipo === 'd-trocar') return formSimples(box, {
      titulo: tx('Trocar a Chave Teldra de «{}»', nome), perigo: true,
      textos: [{ html: `${txH('Cria uma Chave Teldra nova com uma')} <b>${txH('frase nova')}</b> ${txH('e cifra de novo com ela os ficheiros deste disco que estão na Chave Teldra atual. No fim, as cópias da chave antiga (protegidas pela frase antiga) saem do canal e a chave antiga é apagada deste PC: fica como se a chave tivesse sido criada de raiz, e quem souber a frase antiga deixa de abrir este disco. Os outros discos não mudam.')}` },
        { aviso: true, html: `${txH('Cada ficheiro é descarregado e enviado de novo; o original só sai depois de a cópia nova estar no canal. Escreve')} <b>APAGAR</b> ${txH('para confirmar.')}` }],
      campos: [{ id: 'f1', ph: tx('Frase atual da Chave Teldra') }, { id: 'n1', ph: tx('Frase nova (mínimo 8 caracteres)') }, { id: 'n2', ph: tx('Repete a frase nova') }, { id: 'dica', tipo: 'text', ph: tx('Dica da frase nova (opcional, fica visível no canal)'), max: MAXD() }, { id: 'conf', tipo: 'text', ph: 'APAGAR' }],
      dica: { id: id, teldra: true, preencher: false }, mostrarDica: true,
      botao: tx('Começar'), validar: function (v) { return !v.f1 ? tx('Escreve a frase atual.') : (frase8(v.n1, v.n2) || (v.n1 === v.f1 ? tx('A frase nova tem de ser diferente da atual.') : '') || (v.conf.trim() !== 'APAGAR' ? tx('Escreve APAGAR para confirmar.') : '')); },
      url: '/_api/cifra/disco/trocar', corpo: function (v) { return { id: id, frase: v.f1, fraseNova: v.n1, fraseNova2: v.n2, dica: v.dica, confirmacao: v.conf }; },
      msg: function (r) { return r.ficheiros ? tx('Chave Teldra nova. A cifrar {} ficheiro(s) em segundo plano.', r.ficheiros) : tx('Chave Teldra nova criada.'); } });
    if (tipo === 'd-passar-tudo') return formSimples(box, {
      titulo: tx('Passar tudo para a Chave Teldra em «{}»', nome),
      textos: [{ aviso: true, html: tx('Os ficheiros deste disco que ainda estão na Chave TeleDrive passam para a Chave Teldra e deixam de abrir na app TeleDrive original.') },
        { html: tx('Corre em segundo plano; cada original só sai depois de a cópia nova estar no canal.') }],
      botao: tx('Passar para a Chave Teldra'),
      url: '/_api/cifra/atualizar', corpo: function () { return { disco: id }; },
      msg: function (r) { return tx('A cifrar {} ficheiro(s) com a Chave Teldra, em segundo plano.', r.ficheiros); } });
    if (tipo === 'd-apagar') return formSimples(box, {
      titulo: tx('Apagar a Chave Teldra de «{}» deste PC', nome), perigo: true,
      textos: [{ aviso: true, html: `${txH('Os ficheiros da Chave Teldra deixam de abrir neste PC até a restaurares com a frase. A cópia no canal (mensagem #teldra-keybackup) fica. Escreve')} <b>APAGAR</b> ${txH('para confirmar.')}` }],
      campos: [{ id: 'conf', tipo: 'text', ph: 'APAGAR' }],
      botao: tx('Apagar chave'), validar: function (v) { return v.conf.trim() !== 'APAGAR' ? tx('Escreve APAGAR para confirmar.') : ''; },
      url: '/_api/cifra/disco/apagar', corpo: function (v) { return { id: id, confirmacao: v.conf }; },
      msg: function () { return tx('Chave Teldra apagada deste PC. Para voltar a abrir esses ficheiros, usa «Restaurar Chave Teldra».'); } });
  }
  function totalAntigos(s) { return (s.discos || []).reduce(function (t, d) { return t + (Number(d.chaveAntiga) || 0); }, 0); }
  var NOMES_ESTADO = { 'a-correr': tx('a correr'), pausada: tx('em pausa'), concluida: tx('concluída'), erro: tx('parada com erros'), cancelada: 'cancelada' };
  function cartaoTarefa(t) {
    var pct = t.bytesTotal ? Math.floor(100 * t.bytesFeitos / t.bytesTotal) : (t.ficheiros ? Math.floor(100 * (t.feitos + t.erros) / t.ficheiros) : 100);
    if (t.estado === 'concluida') pct = 100;
    var h = `<div class="set-card cifra-tarefa"><b>${esc(NOMES_TAREFA[t.tipo] || t.tipo)}${(t.discoNome ? ' · ' + esc(t.discoNome) : '')}</b> <span class="cifra-sub">(${esc(NOMES_ESTADO[t.estado] || t.estado)})</span><div class="cifra-barra"><div style="width:${pct}%"></div></div><div class="cifra-sub">${txH('{}% · {} de {} ficheiro(s) · {} de {}{}', pct, t.feitos, t.ficheiros, tamanho(t.bytesFeitos), tamanho(t.bytesTotal), (t.erros ? ` · <span class="cifra-aviso">${txH('{} com erro', t.erros)}</span>` : ''))}</div>${(t.atual && t.estado === 'a-correr' ? `<div class="cifra-sub">${txH('Agora: {}', esc(t.atual))}</div>` : '')}${(t.mensagem ? '<div class="cifra-sub">' + esc(t.mensagem) + '</div>' : '')}`;
    if (t.listaErros && t.listaErros.length) {
      h += `<details class="cifra-sub"><summary>${txH('Ver erros')}</summary>${t.listaErros.map(function (e) { return '<div><span translate="no">' + esc(e.nome) + '</span>: ' + esc(e.erro) + '</div>'; }).join('')}</details>`;
    }
    h += '<div style="display:flex;gap:6px;margin-top:6px">';
    if (t.estado === 'a-correr') h += `<button class="btn sm" data-cifra="t-pausar">${txH('Pausar')}</button>`;
    if (t.estado === 'pausada' || t.estado === 'erro') h += `<button class="btn sm primary" data-cifra="t-retomar">${txH('Retomar')}</button>`;
    if (t.estado === 'a-correr' || t.estado === 'pausada' || t.estado === 'erro') h += `<button class="btn sm" data-cifra="t-cancelar">${txH('Cancelar')}</button>`;
    else h += `<button class="btn sm" data-cifra="t-limpar">${txH('Fechar')}</button>`;
    h += `</div><div class="cifra-sub" style="margin-top:4px">${txH('Continua em segundo plano mesmo com esta janela fechada, e retoma sozinha depois de reiniciar o Teldra.')}</div></div>`;
    return h;
  }

  var temporizador = null;
  function vigiarTarefa() {
    clearTimeout(temporizador);
    var t = cifraEstado && cifraEstado.tarefa;
    if (!t || t.estado !== 'a-correr') return;
    temporizador = setTimeout(async function () {
      var pane = document.getElementById('tabCifra');
      if (!pane || !pane.offsetParent) { vigiarTarefa(); return; } // separador escondido: só espera
      try { cifraEstado = await pedir('/_api/cifra'); } catch (e) { vigiarTarefa(); return; }
      var antes = t.estado;
      var aberto = Array.prototype.some.call(pane.querySelectorAll('[id^="cifraForm-"]'), function (b) { return b.innerHTML.trim() !== ''; });
      var caixa = document.getElementById('cifraTarefaBox');
      if (aberto && caixa) {
        // Há um formulário aberto: só atualiza a barra, para não apagar o que se está a escrever.
        caixa.innerHTML = cifraEstado.tarefa ? cartaoTarefa(cifraEstado.tarefa) : '';
        ligarBotoes(caixa);
        vigiarTarefa();
      } else desenhar();
      if (antes === 'a-correr' && cifraEstado.tarefa && cifraEstado.tarefa.estado === 'concluida' && typeof window.refresh === 'function') try { window.refresh(); } catch (e) {}
    }, 2000);
  }

  function formMudarFrase(id, box) {
    box.innerHTML = `<div class="cifra-form"><b>${txH('Mudar a frase de recuperação')}</b><div class="cifra-sub">${txH('A chave fica a mesma (os ficheiros não mudam). O Teldra guarda no canal uma cópia nova da chave com a frase nova, igual à do TeleDrive, e apaga as cópias antigas que a frase atual abre.')}</div><input type="password" id="mfAtual" placeholder="${txH('Frase atual (se a esqueceste, deixa vazio)')}" autocomplete="current-password"><div class="cifra-sub">${txH('Esqueceste a frase atual? Deixa o campo vazio: este PC já tem a chave, por isso a frase nova passa a abri-la em todo o lado. As cópias antigas só saem do canal se este PC abrir todos os ficheiros cifrados do disco.')}</div><input type="password" id="mfNova" placeholder="${txH('Frase nova (mínimo 8 caracteres)')}" autocomplete="new-password"><input type="password" id="mfNova2" placeholder="${txH('Repete a frase nova')}" autocomplete="new-password"><input type="text" id="mfDica" maxlength="${(cifraEstado.maxDica || 128)}" placeholder="${txH('Dica (opcional, fica visível no canal)')}"><label style="display:flex;gap:8px;font-size:12px"><input type="checkbox" id="mfTodos" checked> ${txH('Mudar em todos os discos que têm cópia da chave')}</label><div style="display:flex;gap:6px"><button class="btn sm primary" id="mfOk">${txH('Mudar frase')}</button><button class="btn sm" id="mfCancelar">${txH('Cancelar')}</button></div><div id="mfErro" class="cifra-aviso"></div></div>`;
    document.getElementById('mfCancelar').onclick = function () { box.innerHTML = ''; };
    preencherDica('mfDica', id, false);
    document.getElementById('mfOk').onclick = async function () {
      var erro = document.getElementById('mfErro');
      var nova = document.getElementById('mfNova').value;
      if (Array.from(nova).length < 8) { erro.textContent = tx('A frase nova tem de ter pelo menos 8 caracteres.'); return; }
      if (nova !== document.getElementById('mfNova2').value) { erro.textContent = tx('As duas frases novas não são iguais.'); return; }
      this.disabled = true; erro.textContent = tx('A guardar a cópia nova… (demora uns segundos)');
      try {
        var r = await pedir('/_api/cifra/mudar-frase', { id: id, fraseAtual: document.getElementById('mfAtual').value, fraseNova: nova, fraseNova2: nova,
          dica: document.getElementById('mfDica').value, todos: document.getElementById('mfTodos').checked });
        cifraEstado = r;
        var m = tx('Frase mudada em {}.', r.discos.join(', '));
        if (r.apagadas) m += tx(' {} cópia(s) antiga(s) apagada(s).', r.apagadas);
        if (r.ficaram) m += tx(' {} cópia(s) antiga(s) ficaram no canal (a frase atual não as abriu).', r.ficaram);
        m += tx(' No telemóvel não muda nada: a chave é a mesma. Para a pôr num telemóvel que ainda não a tem, usa «Restaurar chave» com a frase nova.');
        desenhar(m);
      } catch (e) { this.disabled = false; erro.textContent = e.message; }
    };
  }

  async function formTarefa(tipo, id, box) {
    if (cifraEstado.tarefa && (cifraEstado.tarefa.estado === 'a-correr' || cifraEstado.tarefa.estado === 'pausada')) {
      box.innerHTML = `<div class="cifra-form cifra-aviso">${txH('Já há uma tarefa em curso. Termina-a ou cancela-a primeiro.')}</div>`;
      return;
    }
    box.innerHTML = `<div class="cifra-form cifra-sub">${txH('A contar os ficheiros cifrados{}… (pode demorar)', (tipo === 'trocar' ? tx(' em todos os discos') : ''))}</div>`;
    var est;
    try { est = await pedir('/_api/cifra/estimar', { tipo: tipo, id: id }); }
    catch (e) { box.innerHTML = '<div class="cifra-form cifra-aviso">' + esc(e.message) + '</div>'; return; }
    var h = `<div class="cifra-form" style="border-color:#b91c1c"><b>${(tipo === 'trocar' ? tx('Trocar a chave de encriptação') : tx('Tirar a cifra deste disco'))}</b><div><b>${txH('{} ficheiro(s), {}', est.ficheiros, tamanho(est.bytes))}</b> ${txH('para descarregar e voltar a enviar.')}</div><div class="cifra-aviso">${txH('Cada ficheiro é descarregado e enviado de novo {}. O original só é apagado do Telegram depois de a cópia nova estar confirmada. Com muitos dados pode levar horas, e usa a mesma quantidade de internet a descarregar e a enviar.', (tipo === 'trocar' ? tx('com a chave nova') : tx('sem cifra')))}</div>`;
    if (est.pendentes) h += `<div class="cifra-aviso">${txH('{} ficheiro(s) cifrado(s) não abrem com nenhuma chave deste PC e ficam como estão.', est.pendentes)}</div>`;
    if (est.falhas && est.falhas.length) h += `<div class="cifra-aviso">${txH('Não consegui ler: {}', esc(est.falhas.join('; ')))}</div>`;
    if (tipo === 'trocar') {
      h += `<div class="cifra-sub">${txH('A chave nova fica protegida por uma')} <b>${txH('frase nova')}</b> ${txH('e é guardada já no canal. A chave antiga fica guardada neste PC, por isso tudo continua a abrir durante a troca. Os discos com Chave Teldra não mudam. No fim, as cópias antigas da chave (protegidas pela frase antiga) são apagadas do canal e a chave antiga é apagada deste PC: fica como se a chave tivesse sido criada de raiz, e quem souber a frase antiga deixa de abrir os ficheiros.')} <b>${txH('No telemóvel (Teldra ou TeleDrive) tens de fazer "Restaurar chave" outra vez, com a frase nova')}</b>${txH(', para abrir os ficheiros.')}</div><input type="password" id="ttFrase" placeholder="${txH('Frase de recuperação atual')}" autocomplete="current-password"><input type="password" id="ttNova" placeholder="${txH('Frase nova (mínimo 8 caracteres)')}" autocomplete="new-password"><input type="password" id="ttNova2" placeholder="${txH('Repete a frase nova')}" autocomplete="new-password"><input type="text" id="ttDica" maxlength="${(cifraEstado.maxDica || 128)}" placeholder="${txH('Dica da frase nova (opcional, fica visível no canal)')}">`;
    } else {
      h += `<div class="cifra-sub">${txH('Os envios cifrados deste disco ficam desligados. A cópia da chave no canal fica, para os outros discos.')}</div>`;
    }
    h += `<div class="cifra-sub">${txH('Escreve')} <b>APAGAR</b> ${txH('para confirmar (os originais cifrados vão ser apagados).')}</div><input type="text" id="ttConf" autocomplete="off" placeholder="APAGAR"><div style="display:flex;gap:6px"><button class="btn sm cifra-perigo" id="ttOk"${(est.ficheiros || tipo === 'trocar' ? '' : ' disabled')}>${txH('Começar')}</button><button class="btn sm" id="ttCancelar">${txH('Cancelar')}</button></div><div id="ttErro" class="cifra-aviso"></div></div>`;
    box.innerHTML = h;
    document.getElementById('ttCancelar').onclick = function () { box.innerHTML = ''; };
    document.getElementById('ttOk').onclick = async function () {
      var erro = document.getElementById('ttErro');
      var conf = document.getElementById('ttConf').value;
      if (conf.trim() !== 'APAGAR') { erro.textContent = tx('Escreve APAGAR para confirmar.'); return; }
      var body = { tipo: tipo, id: id, confirmacao: conf };
      if (tipo === 'trocar') {
        body.frase = document.getElementById('ttFrase').value;
        body.dica = document.getElementById('ttDica').value;
        body.fraseNova = document.getElementById('ttNova').value;
        body.fraseNova2 = document.getElementById('ttNova2').value;
        if (!body.frase) { erro.textContent = tx('Escreve a frase de recuperação atual.'); return; }
        var fn = frase8(body.fraseNova, body.fraseNova2);
        if (fn) { erro.textContent = fn; return; }
        if (body.fraseNova === body.frase) { erro.textContent = tx('A frase nova tem de ser diferente da atual.'); return; }
      }
      this.disabled = true; erro.textContent = tipo === 'trocar' ? tx('A criar a chave nova e a guardá-la no canal…') : tx('A começar…');
      try {
        guardarCodigoDe(await pedir('/_api/cifra/tarefa/iniciar', body));
        await carregar(tipo === 'trocar' ? tx('Chave nova criada, com a frase nova. A troca corre em segundo plano. No telemóvel, faz "Restaurar chave" com a frase nova.') : tx('A tirar a cifra em segundo plano.'));
      } catch (e) { this.disabled = false; erro.textContent = e.message; }
    };
  }

  function ligarBotoes(pane) {
    pane.querySelectorAll('[data-cifra]').forEach(function (b) {
      b.onclick = function () { acao(b.getAttribute('data-cifra'), b.getAttribute('data-id'), b.getAttribute('data-alvo')); };
    });
  }

  function formApagarChave(box) {
    box.innerHTML = `<div class="cifra-form" style="border-color:#b91c1c"><b class="cifra-aviso" style="font-size:13px">${txH('Apagar a Chave TeleDrive deste PC')}</b><div class="cifra-aviso">${txH('Os ficheiros cifrados deixam de abrir neste PC até restaurares a chave com a frase de recuperação. Os envios cifrados dos discos que a usam ficam desligados. As Chaves Teldra dos discos separados ficam. A cópia da chave no Telegram (teledrive.keybackup) não é apagada, e o telemóvel continua igual.')}</div><div class="cifra-sub">${txH('Escreve')} <b>APAGAR</b> ${txH('para confirmar.')}</div><input type="text" id="cifraApagarTxt" autocomplete="off" placeholder="APAGAR"><div style="display:flex;gap:6px"><button class="btn sm cifra-perigo" id="cifraApagarOk">${txH('Apagar chave')}</button><button class="btn sm" id="cifraApagarCancelar">${txH('Cancelar')}</button></div><div id="cifraApagarErro" class="cifra-aviso"></div></div>`;
    document.getElementById('cifraApagarCancelar').onclick = function () { box.innerHTML = ''; };
    document.getElementById('cifraApagarOk').onclick = async function () {
      var erro = document.getElementById('cifraApagarErro');
      var txt = document.getElementById('cifraApagarTxt').value;
      if (txt.trim() !== 'APAGAR') { erro.textContent = tx('Escreve APAGAR para confirmar.'); return; }
      this.disabled = true; erro.textContent = tx('A confirmar que o Telegram tem cópia da chave…');
      try {
        cifraEstado = await pedir('/_api/cifra/apagar-chave', { confirmacao: txt });
        desenhar(tx('Chave apagada deste PC. Para voltar a abrir os ficheiros cifrados, usa "Restaurar chave" com a frase.'));
        if (typeof window.refresh === 'function') try { window.refresh(); } catch (e) {}
      } catch (e) { this.disabled = false; erro.textContent = e.message; }
    };
  }

  /** Formulários da chave: escolhe primeiro o disco cuja cópia da chave se usa (se houver mais do que um). */
  function comDisco(host, rotulo, fn) {
    var discos = cifraEstado.discos;
    var pref = discos.filter(function (d) { return d.ativo; })[0] || discos[0];
    if (discos.length < 2) { fn(pref.id, host); return; }
    host.innerHTML = '<div class="cifra-form" style="margin-bottom:0"><label class="cifra-sub" style="display:flex;gap:8px;align-items:center">' + esc(rotulo)
      + ' <select id="cifraDiscoSel">' + discos.map(function (d) { return '<option value="' + esc(d.id) + '"' + (d === pref ? ' selected' : '') + '>' + esc(d.nome || d.title) + '</option>'; }).join('')
      + '</select></label><div id="cifraForm-chave-sub"></div></div>';
    var sel = document.getElementById('cifraDiscoSel'), sub = document.getElementById('cifraForm-chave-sub');
    sel.onchange = function () { fn(sel.value, sub); };
    fn(sel.value, sub);
  }

  async function acao(tipo, id, alvo) {
    var host = document.getElementById('cifraForm-' + (alvo || id));
    // Um formulário de cada vez.
    document.querySelectorAll('#tabCifra [id^="cifraForm-"]').forEach(function (b) { if (b !== host && b.id !== 'cifraForm-chave-sub') b.innerHTML = ''; });
    if (tipo === 'apagar-chave') { formApagarChave(host); return; }
    if (tipo === 'recuperacao') { comDiscoPartilhado(host, tx('Chave TeleDrive do disco:'), formRecuperacao); return; }
    if (tipo === 'passar') { comDiscoPartilhado(host, tx('Chave TeleDrive do disco:'), formPassar); return; }
    if (tipo === 'recuperar') { comDisco(host, tx('Disco com os ficheiros por abrir:'), function (d, box) { formRecuperar(d, box, ''); }); return; }
    if (tipo === 'd-recuperar') { formRecuperar(id, host, ''); return; }
    if (tipo === 'd-recuperacao') { formRecuperacao(id, host); return; }
    if (tipo === 'd-passar') { formPassar(id, host); return; }
    if (tipo === 'mudar-frase') { comDisco(host, tx('Disco onde está a cópia da chave:'), formMudarFrase); return; }
    if (tipo === 'restaurar') { comDisco(host, tx('Restaurar a partir da cópia do disco:'), function (d, box) { formChave('restaurar', d, box); }); return; }
    if (tipo === 'trocar' || tipo === 'tirar') { formTarefa(tipo, id, host); return; }
    if (tipo === 'atualizar') { formAtualizar(host); return; }
    if (tipo === 'separar' || tipo === 'voltar' || tipo.indexOf('d-') === 0) { formDisco(tipo, id, host); return; }
    if (tipo === 'ligar' && (cifraEstado.discosTeldra || []).indexOf(id) >= 0) {
      try { cifraEstado = await pedir('/_api/cifra/ligar', { id: id }); desenhar(tx('Envios cifrados ligados (Chave Teldra).')); }
      catch (e) { desenhar(tx('Erro: {}', tx(e.message))); }
      return;
    }
    if (tipo.indexOf('t-') === 0) {
      try { await pedir('/_api/cifra/tarefa/' + tipo.slice(2), {}); await carregar(); }
      catch (e) { desenhar(tx('Erro: {}', tx(e.message))); }
      return;
    }
    if (tipo === 'desligar') {
      try { cifraEstado = await pedir('/_api/cifra/desligar', { id: id }); desenhar(tx('Envios cifrados desligados. Os ficheiros que já estão cifrados continuam a abrir.')); }
      catch (e) { desenhar(tx('Erro: {}', tx(e.message))); }
      return;
    }
    formChave(tipo, id, host);
  }

  /** Like comDisco, but only the disks on the shared key (the Chave Teldra has its own buttons). */
  function comDiscoPartilhado(host, rotulo, fn) {
    var teldra = cifraEstado.discosTeldra || [];
    var l = (cifraEstado.discos || []).filter(function (d) { return teldra.indexOf(d.id) < 0; });
    var pref = l.filter(function (d) { return d.ativo; })[0] || l[0];
    if (!pref) return;
    fn(pref.id, host);
  }
  function formRecuperacao(id, box) {
    var teldra = (cifraEstado.discosTeldra || []).indexOf(id) >= 0;
    formSimples(box, {
      titulo: teldra ? tx('Código de recuperação da Chave Teldra de «{}»', nomeDisco(id)) : tx('Código de recuperação da Chave TeleDrive'),
      textos: [{ html: tx('O Teldra cria um código aleatório e guarda no canal mais uma cópia da chave, protegida por esse código (mensagem de texto #teldra-recovery, que a app TeleDrive original não mostra). Se esqueceres a frase, o código abre a chave em qualquer aparelho com o Teldra. Só tu o vês: o Teldra não o guarda.') },
        { aviso: true, html: tx('Se já tinhas um código para esta chave, deixa de servir.') }],
      botao: tx('Criar código'), aEspera: tx('A guardar a cópia no canal… (demora uns segundos)'),
      url: '/_api/cifra/recuperacao/criar', corpo: function () { return { id: id }; },
      msg: function (r) { codigoPorMostrar = { tipo: 'recuperacao', codigo: r.codigo }; return ''; } });
  }
  function formPassar(id, box) {
    var teldra = (cifraEstado.discosTeldra || []).indexOf(id) >= 0;
    formSimples(box, {
      titulo: teldra ? tx('Passar a Chave Teldra de «{}» para outro aparelho', nomeDisco(id)) : tx('Passar a Chave TeleDrive para outro aparelho'),
      textos: [{ html: tx('Para o telemóvel ou outro PC que ainda não tem a chave, sem precisares da frase. O Teldra mostra um código de 8 letras e números que serve uma só vez, durante 10 minutos. No outro aparelho, com a mesma conta Telegram, escolhe «Recuperar sem a frase» e escreve-o.') }],
      botao: tx('Mostrar código'), aEspera: tx('A preparar… (demora uns segundos)'),
      url: '/_api/cifra/passar/criar', corpo: function () { return { id: id }; },
      msg: function (r) {
        codigoPorMostrar = { tipo: 'passar', codigo: r.codigo, expira: r.expira, msgId: r.msgId, disco: id };
        setTimeout(function () { if (codigoPorMostrar && codigoPorMostrar.msgId === r.msgId) { codigoPorMostrar = null; carregar(tx('O código para outro aparelho expirou.')); } }, Math.max(0, r.expira - Date.now()) + 1000);
        return '';
      } });
  }
  /**
   * «Recuperar a chave» (20/12, asked by Bruno): what to do when the passphrase does not open the key,
   * the same in the Android app. 1) recovery code (or the 8-character code of another device);
   * 2) ask another device that has the key (it shows Accept / Decline); 3) nothing of this: the files stay closed.
   */
  var pedidoAtual = null; // { disco, codigo, expira, temporizador }
  function formRecuperar(id, box, motivo) {
    var nome = nomeDisco(id);
    var h = '<div class="cifra-form"><b>' + esc(tx('Recuperar a chave de «{}»', nome)) + '</b>';
    if (motivo) h += '<div class="cifra-aviso">' + esc(motivo) + '</div>';
    h += `<div class="cifra-sub">${txH('Escolhe uma destas formas:')}</div>`
      + `<div class="cifra-sub"><b>${txH('1. Tenho o código de recuperação')}</b><br>${txH('O código de 24 letras e números que o Teldra mostrou quando criou a chave (também serve o código de 8 de «Passar para outro aparelho»). Os traços e os espaços não contam.')}</div>`
      + `<div style="display:flex;gap:6px;flex-wrap:wrap"><input type="text" id="rcCodigo" autocomplete="off" placeholder="${txH('Código')}" style="flex:1;min-width:180px"><button class="btn sm primary" id="rcUsar">${txH('Abrir chave')}</button></div>`
      + `<div class="cifra-sub" style="margin-top:8px"><b>${txH('2. Pedir a outro aparelho')}</b><br>${txH('O telemóvel ou outro PC com o Teldra, a mesma conta Telegram e esta chave. Lá aparece o pedido: aceita-o e a chave chega aqui sozinha, sem escrever nada.')}</div>`
      + `<div id="rcPedido"><button class="btn sm" id="rcPedir">${txH('Pedir a outro aparelho')}</button></div>`
      + `<div class="cifra-sub" style="margin-top:8px"><b>${txH('3. Não tenho nada disto')}</b><br>${txH('Sem a frase, sem o código de recuperação e sem outro aparelho com a chave, os ficheiros cifrados com ela não abrem: nem o Telegram nem o Teldra têm outra cópia.')}</div>`
      + `<div style="display:flex;gap:6px"><button class="btn sm" id="rcFechar">${txH('Fechar')}</button></div><div id="rcErro" class="cifra-aviso"></div></div>`;
    box.innerHTML = h;
    var erro = document.getElementById('rcErro');
    document.getElementById('rcFechar').onclick = function () { pararPedido(true); box.innerHTML = ''; };
    document.getElementById('rcUsar').onclick = async function () {
      var cod = document.getElementById('rcCodigo').value;
      if (!cod.replace(/[^0-9a-z]/gi, '').length) { erro.textContent = tx('Escreve o código.'); return; }
      this.disabled = true; erro.textContent = tx('A procurar a chave nos discos… (demora uns segundos)');
      try {
        var r = await pedir('/_api/cifra/codigo/usar', { id: id, codigo: cod, substituir: true });
        var m = r.ambito === 'teldra' ? tx('Chave Teldra do disco «{}» aberta.', r.disco) : tx('Chave TeleDrive aberta.');
        await carregar(tx('{} Se esqueceste a frase, escolhe agora «Mudar frase» e deixa a frase atual vazia.', (m + (r.lidos ? tx(' {} ficheiro(s) passaram a aparecer.', r.lidos) : ''))));
        if (typeof window.refresh === 'function') try { window.refresh(); } catch (e) {}
        ficaramFechados(id);
      } catch (e) { this.disabled = false; erro.textContent = e.message; }
    };
    document.getElementById('rcPedir').onclick = function () { pedirAOutro(id); };
    if (pedidoAtual && pedidoAtual.disco === id) mostrarPedido();
  }
  async function pedirAOutro(id) {
    var erro = document.getElementById('rcErro'), bt = document.getElementById('rcPedir');
    if (bt) bt.disabled = true;
    if (erro) erro.textContent = tx('A enviar o pedido… (demora uns segundos)');
    try {
      var r = await pedir('/_api/cifra/pedido/criar', { id: id });
      pararPedido(false);
      pedidoAtual = { disco: id, codigo: r.codigo, expira: r.expira, temporizador: null };
      if (erro) erro.textContent = '';
      mostrarPedido();
      vigiarPedido();
    } catch (e) { if (bt) bt.disabled = false; if (erro) erro.textContent = e.message; }
  }
  function mostrarPedido(texto) {
    var el = document.getElementById('rcPedido');
    if (!el || !pedidoAtual) return;
    el.innerHTML = `<div class="cifra-form" style="margin:4px 0"><div>${txH('Pedido enviado. Abre o Teldra no outro aparelho e aceita o pedido com o código')} <b translate="no" style="font:600 18px ui-monospace,Consolas,monospace;letter-spacing:2px">${esc(pedidoAtual.codigo)}</b>.</div><div class="cifra-sub">${txH('O pedido dura até às')} <b>${esc(horaCurta(pedidoAtual.expira))}</b>. ${txH('À espera da resposta…')}</div>${(texto ? '<div class="cifra-aviso">' + esc(texto) + '</div>' : '')}<div><button class="btn sm" id="rcCancelarPedido">${txH('Cancelar pedido')}</button></div></div>`;
    document.getElementById('rcCancelarPedido').onclick = function () { pararPedido(true); var e = document.getElementById('rcPedido'); if (e) e.innerHTML = `<button class="btn sm" id="rcPedir">${txH('Pedir a outro aparelho')}</button>`; var b = document.getElementById('rcPedir'); if (b) b.onclick = function () { pedirAOutro(pedidoAtual ? pedidoAtual.disco : null); }; };
  }
  function pararPedido(cancelar) {
    if (!pedidoAtual) return;
    if (pedidoAtual.temporizador) clearTimeout(pedidoAtual.temporizador);
    if (cancelar) pedir('/_api/cifra/pedido/cancelar', { id: pedidoAtual.disco }).catch(function () {});
    pedidoAtual = null;
  }
  function vigiarPedido() {
    var p = pedidoAtual;
    if (!p) return;
    p.temporizador = setTimeout(async function () {
      if (pedidoAtual !== p) return;
      var r;
      try { r = await pedir('/_api/cifra/pedido/estado', { id: p.disco }); } catch (e) { vigiarPedido(); return; }
      if (pedidoAtual !== p) return;
      if (r.estado === 'espera') { vigiarPedido(); return; }
      pedidoAtual = null;
      var nome = nomeDisco(p.disco);
      if (r.estado === 'aceite') {
        cifraEstado = r;
        var m = tx('Chave de «{}» recebida do outro aparelho.', nome) + (r.lidos ? tx(' {} ficheiro(s) passaram a aparecer.', r.lidos) : '');
        if (r.pendentes) m += ' ' + tx('Ainda há {} ficheiro(s) por abrir neste disco: estão noutra chave.', r.pendentes);
        m += ' ' + tx('Se esqueceste a frase, escolhe agora «Mudar frase» e deixa a frase atual vazia.');
        desenhar(m);
        if (typeof window.refresh === 'function') try { window.refresh(); } catch (e) {}
        return;
      }
      var texto = r.estado === 'recusado' ? tx('O outro aparelho recusou o pedido.')
        : r.estado === 'expirou' ? tx('O pedido expirou sem resposta. Confirma que o Teldra está aberto no outro aparelho e pede outra vez.')
        : (r.erro ? tx(r.erro) : tx('Não foi possível receber a chave.'));
      var el = document.getElementById('rcPedido');
      if (el) {
        el.innerHTML = `<div class="cifra-aviso">${esc(texto)}</div><button class="btn sm" id="rcPedir">${txH('Pedir outra vez')}</button>`;
        document.getElementById('rcPedir').onclick = function () { pedirAOutro(p.disco); };
      } else desenhar(texto);
    }, 3000);
  }
  /** After a key opens: if files of this disk are still closed, say so and offer the other ways. */
  function ficaramFechados(id) {
    var d = ((cifraEstado && cifraEstado.discos) || []).filter(function (x) { return x.id === id; })[0];
    if (!d || !d.pendentes) return;
    var host = document.getElementById('cifraForm-' + id) || document.getElementById('cifraForm-chave');
    if (!host) return;
    formRecuperar(id, host, tx('A chave abriu, mas {} ficheiro(s) de «{}» continuam fechados: estão noutra chave (por exemplo a Chave Teldra deste disco, com outra frase).', d.pendentes, nomeDisco(id)));
  }

  /**
   * Another device asks for a key this PC has (the panel opens by itself): Accept sends the key, sealed
   * for that device only; Decline answers no. Both screens show the same 4 digits.
   */
  var pedidoMostrado = null, pedidosRespondidos = {};
  window.mostrarPedidosChave = function (lista) {
    var modal = document.getElementById('pedidoChaveModal');
    if (!modal) return;
    var l = (lista || []).filter(function (x) { return !pedidosRespondidos[x.id + ':' + x.msgId]; });
    if (!l.length) {
      if (pedidoMostrado) { pedidoMostrado = null; closeModal('pedidoChaveModal'); }
      return;
    }
    var x = l[0];
    if (pedidoMostrado && pedidoMostrado.msgId === x.msgId && modal.classList.contains('show')) return;
    pedidoMostrado = x;
    document.getElementById('pedidoChaveQuem').textContent = x.aparelho === 'android' ? tx('O telemóvel pede a chave do disco') : tx('Outro PC pede a chave do disco');
    document.getElementById('pedidoChaveDisco').textContent = x.disco;
    document.getElementById('pedidoChaveCodigo').textContent = x.codigo;
    document.getElementById('pedidoChaveHora').textContent = tx('Válido até às {}.', horaCurta(x.expira));
    document.getElementById('pedidoChaveErro').textContent = '';
    modal.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
    modal.classList.add('show');
  };
  window.responderPedidoChave = async function (aceitar) {
    var x = pedidoMostrado, modal = document.getElementById('pedidoChaveModal');
    if (!x) { closeModal('pedidoChaveModal'); return; }
    modal.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    try {
      await pedir('/_api/cifra/pedido/responder', { id: x.id, msgId: x.msgId, aceitar: !!aceitar });
      pedidosRespondidos[x.id + ':' + x.msgId] = true;
      pedidoMostrado = null;
      closeModal('pedidoChaveModal');
      if (typeof toast === 'function') toast(aceitar ? tx('Chave enviada para o outro aparelho.') : tx('Pedido recusado.'), 5000);
    } catch (e) {
      pedidosRespondidos[x.id + ':' + x.msgId] = true;
      document.getElementById('pedidoChaveErro').textContent = e.message;
      modal.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
      pedidoMostrado = null;
    }
  };

  function formAtualizar(box) {
    var n = totalAntigos(cifraEstado);
    box.innerHTML = `<div class="cifra-form"><b>${txH('Atualizar a cifra retirada')}</b><div class="cifra-sub">${txH('Há {} ficheiro(s) cifrado(s) com uma chave retirada nos discos abertos no painel (o Teldra procura também nos outros). Só abrem neste PC. Cada um é descarregado e enviado de novo com a chave do disco (a Chave Teldra, se o disco tiver, senão a Chave TeleDrive); o original só é apagado depois de a cópia nova estar no canal. Corre em segundo plano, com pausa, e respeita os limites do Telegram.', n)}</div><div style="display:flex;gap:6px"><button class="btn sm primary" id="caOk">${txH('Começar')}</button><button class="btn sm" id="caCancelar">${txH('Cancelar')}</button></div><div id="caErro" class="cifra-aviso"></div></div>`;
    document.getElementById('caCancelar').onclick = function () { box.innerHTML = ''; };
    document.getElementById('caOk').onclick = async function () {
      var erro = document.getElementById('caErro');
      this.disabled = true; erro.textContent = tx('A procurar os ficheiros em todos os discos… (pode demorar)');
      try { var r = await pedir('/_api/cifra/atualizar', { todos: true }); await carregar(tx('A atualizar {} ficheiro(s) para a chave atual, em segundo plano.', r.ficheiros)); }
      catch (e) { this.disabled = false; erro.textContent = e.message; }
    };
  }

  /** Clique direito → «Atualizar cifra»: os caminhos escolhidos no painel (de qualquer disco). */
  window.atualizarCifra = async function (paths) {
    var itens = (state.items || []).filter(function (x) { return x.chaveAntiga && x.tdId && paths.indexOf(x.path) >= 0; }).map(function (x) {
      var dd = typeof discoDoCaminho === 'function' ? discoDoCaminho(x.path) : null;
      return { disco: dd ? dd.id : '', id: x.tdId };
    });
    if (!itens.length) { toast(tx('Nada para atualizar: esses ficheiros já estão com a chave atual.')); return; }
    if (!confirm(tx('Voltar a cifrar {} ficheiro(s) com a chave atual?\n\nCada um é descarregado e enviado de novo; o original só é apagado depois de a cópia nova estar no canal. Corre em segundo plano (acompanha em Definições → Encriptação).', itens.length))) return;
    try {
      var r = await pedir('/_api/cifra/atualizar', { itens: itens });
      toast(tx('A atualizar {} ficheiro(s) para a chave atual, em segundo plano.{}', r.ficheiros, (r.jaAtuais ? tx(' {} já estavam.', r.jaAtuais) : '')), 5000);
    } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
  };

  async function formChave(tipo, id, box) {
    box.innerHTML = `<div class="cifra-form cifra-sub">${txH('A ver se este disco já tem cópia da chave…')}</div>`;
    var copia;
    try { copia = await pedir('/_api/cifra/copia', { id: id, outros: tipo === 'ligar' }); }
    catch (e) { box.innerHTML = '<div class="cifra-form cifra-aviso">' + esc(e.message) + '</div>'; return; }
    var h = '<div class="cifra-form">';
    var nova = tipo === 'ligar' && !copia.existe;
    if (tipo === 'restaurar' && !copia.existe) {
      formRecuperar(id, box, tx('Este disco não tem cópia da chave no Telegram. Restaura a partir do disco onde o TeleDrive a guardou, ou liga "Cifrar envios" para criar uma.'));
      return;
    }
    if (nova) {
      h += `<b>${txH('Criar a frase de recuperação deste disco')}</b><div class="cifra-sub">${txH('O Teldra guarda no canal uma cópia da chave protegida por esta frase (teledrive.keybackup), como o TeleDrive. Usa uma frase longa que não esqueças: no mínimo 8 caracteres.')}</div><input type="password" id="cifraFrase" placeholder="${txH('Frase de recuperação')}" autocomplete="new-password"><input type="password" id="cifraFrase2" placeholder="${txH('Repete a frase')}" autocomplete="new-password"><input type="text" id="cifraDica" maxlength="${(cifraEstado.maxDica || 128)}" placeholder="${txH('Dica (opcional, fica visível no canal)')}">`;
    } else {
      h += `<b>${(tipo === 'ligar' ? tx('Este disco já tem cópia da chave') : tx('Restaurar a chave deste disco'))}</b><div class="cifra-sub">${txH('Escreve a frase de recuperação que usaste no TeleDrive (ou no Teldra) para este disco.{}', (copia.dica ? ` ${txH('Dica:')} <b>${esc(copia.dica)}</b>` : ''))}</div><input type="password" id="cifraFrase" placeholder="${txH('Frase de recuperação')}" autocomplete="current-password">`;
    }
    h += `<label id="cifraTrocaLbl" style="display:none;gap:8px;align-items:flex-start;font-size:12px"><input type="checkbox" id="cifraTroca"> <span class="cifra-aviso">${txH('Trocar a chave deste Teldra pela deste disco. Os ficheiros que cifraste com a chave atual deixam de abrir aqui.')}</span></label><div style="display:flex;gap:6px"><button class="btn sm primary" id="cifraOk">${(nova ? tx('Criar cópia e cifrar envios') : (tipo === 'ligar' ? tx('Abrir e cifrar envios') : tx('Restaurar chave')))}</button>${(nova ? '' : `<button class="btn sm" id="cifraEsqueci">${txH('Esqueci a frase')}</button>`)}<button class="btn sm" id="cifraCancelar">${txH('Cancelar')}</button></div><div id="cifraErro" class="cifra-aviso"></div></div>`;
    box.innerHTML = h;
    if (!nova) document.getElementById('cifraEsqueci').onclick = function () { formRecuperar(id, box, ''); };
    if (nova && copia.dicaSugerida && document.getElementById('cifraDica')) document.getElementById('cifraDica').value = copia.dicaSugerida;
    document.getElementById('cifraCancelar').onclick = function () { box.innerHTML = ''; };
    document.getElementById('cifraOk').onclick = async function () {
      var erro = document.getElementById('cifraErro');
      var frase = document.getElementById('cifraFrase').value;
      if (nova) {
        if (Array.from(frase).length < 8) { erro.textContent = tx('A frase tem de ter pelo menos 8 caracteres.'); return; }
        if (frase !== document.getElementById('cifraFrase2').value) { erro.textContent = tx('As duas frases não são iguais.'); return; }
      } else if (!frase) { erro.textContent = tx('Escreve a frase.'); return; }
      var body = { id: id, frase: frase, substituir: document.getElementById('cifraTroca').checked };
      if (nova) body.dica = document.getElementById('cifraDica').value;
      this.disabled = true; erro.textContent = tx('A verificar a frase… (demora uns segundos)');
      try {
        var r = await pedir(tipo === 'ligar' ? '/_api/cifra/ligar' : '/_api/cifra/restaurar', body);
        cifraEstado = r;
        guardarCodigoDe(r);
        var m = tipo === 'ligar' ? (r.criouCopia ? tx('Cópia da chave guardada no canal e envios cifrados ligados.') : tx('Chave aberta e envios cifrados ligados.')) : tx('Chave restaurada.');
        if (r.discoCopia) m += tx(' A frase abriu a cópia da chave do disco "{}".', r.discoCopia);
        if (r.variante) m += tx(' A frase só abriu depois de acertar espaços, maiúsculas ou acentos: no telemóvel deve estar escrita de outra forma.');
        if (r.lidos) m += tx(' {} ficheiro(s) cifrado(s) passaram a aparecer.', r.lidos);
        desenhar(m);
        if (typeof window.refresh === 'function') try { window.refresh(); } catch (e) {}
        ficaramFechados(id);
      } catch (e) {
        this.disabled = false;
        erro.textContent = e.message;
        if (e.code === 'ECONFLICT') document.getElementById('cifraTrocaLbl').style.display = 'flex';
        else if (!nova && (e.code === 'EACCES' || e.code === 'ENOENT')) formRecuperar(id, box, e.message);
      }
    };
  }

  window.carregarCifra = carregar;

  /**
   * Disco que já usa encriptação e ainda sem escolha neste PC (por exemplo depois de instalar): a cifra
   * vem ligada por omissão e o Teldra pede a frase. Pergunta uma vez por disco cada vez que o painel abre.
   */
  var perguntados = {};
  async function verificarCifraPorOmissao() {
    try {
      var aberta = document.querySelector('.modal-bg.show');
      if (!document.hidden && !aberta) {
        var s = await pedir('/_api/cifra');
        var d = (s.discos || []).filter(function (x) { return x.pedirFrase && !perguntados[x.id]; })[0];
        if (d && typeof janelaEscolha === 'function') {
          perguntados[d.id] = true;
          var nome = esc(d.nome || d.title);
          var r = await janelaEscolha({
            titulo: tx('🔒 O disco {} usa encriptação', (d.nome || d.title)),
            texto: `${txH('Este disco já tem ficheiros cifrados ou uma cópia da chave no Telegram, por isso os envios para')} <b>${nome}</b> ${txH('vão cifrados por omissão. Falta só a tua frase de recuperação (a que usaste no TeleDrive ou no Teldra).')}<br><br>${txH('Se não quiseres cifra neste disco, escolhe')} <b>${txH('Enviar sem cifra')}</b>${txH('. Podes mudar isto quando quiseres em Definições → Encriptação.')}`,
            botoes: [{ id: 'sem', texto: tx('Enviar sem cifra') }, { id: 'frase', texto: tx('Escrever a frase'), principal: true }],
          });
          if (r.escolha === 'frase' && typeof window.abrirCifraPara === 'function') await window.abrirCifraPara(d.id, 'ligar');
          else if (r.escolha === 'sem') await pedir('/_api/cifra/desligar', { id: d.id });
        }
      }
    } catch (e) {}
    setTimeout(verificarCifraPorOmissao, 60000);
  }
  setTimeout(verificarCifraPorOmissao, 4000);
  /** Abre a Encriptação já com o formulário de um disco (depois de o criar no Novo disco). */
  window.abrirCifraPara = async function (id, tipo) {
    if (typeof openSettings === 'function') openSettings('cifra');
    await carregar();
    acao(tipo, String(id), null);
  };
})();
