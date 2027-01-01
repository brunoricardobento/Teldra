// ==================== DEFINIÇÕES, MONTAGEM, ARRANQUE E AUTH TELEGRAM ====================
async function openSettings(tab = 'drive') {
  document.getElementById('settingsModal').classList.add('show');
  switchSettingsTab(tab);
  await refreshSettings();
}
function closeSettings() {
  // Login QR já aprovado (a preparar o canal): continua a vigiar para abrir o Meu Drive quando acabar.
  if (!state.qrPreparando) stopQrPolling();
  document.getElementById('settingsModal').classList.remove('show');
}
// ---------- Discos do Telegram (canais ao estilo do TeleDrive) ----------
const canaisUi = { dados: null, adotar: null, apagar: null };
function escH(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}
async function carregarCanais() {
  const box = document.getElementById('canaisLista');
  if (box && !canaisUi.dados) box.textContent = tx('A carregar…');
  try {
    desenharCanais(await api('/_api/canais'));
  } catch (e) {
    if (box) box.textContent = tx('Não consegui ler os discos: {}', tx(e.message));
  }
}
function desenharCanais(d) {
  canaisUi.dados = d;
  const box = document.getElementById('canaisLista');
  const out = document.getElementById('canaisOutros');
  if (!box) return;
  if (!d.ligado) { box.textContent = tx('Liga primeiro a conta Telegram (separador ✈️ Telegram).'); if (out) out.innerHTML = ''; return; }
  if (!d.discos.length) box.textContent = tx('Ainda não há discos nesta conta.');
  else box.innerHTML = d.discos.map(function (c) {
    const id = escH(c.id);
    const etiquetas = (c.ativo ? `<span style="color:var(--accent);font-weight:600">${txH('● ativo nesta janela')}</span> · ` : '')
      + (c.compativel ? tx('compatível com TeleDrive') : `<span style="color:#fbbf24">${txH('só Teldra')}</span>`)
      + (c.montado ? ` ${txH('· montado em')} <b>${escH(c.ponto)}</b>` : '')
      + (typeof c.ficheiros === 'number' ? tx(' · {} ficheiro(s)', c.ficheiros) : '');
    return `<div style="border:1px solid var(--border);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px${(c.ativo ? ';border-color:var(--accent)' : '')}"><div><b>${escH(c.nome)}</b></div><div style="font-size:12px;color:var(--muted)">${etiquetas}</div><div style="display:flex;gap:6px;flex-wrap:wrap">${(c.ativo ? '' : `<button class="btn sm primary" onclick="acaoCanal('ativar','${id}')">${txH('Abrir nesta janela')}</button>`)}${(c.montado
        ? `<button class="btn sm" onclick="acaoCanal('desmontar','${id}')">${txH('Desmontar {}', escH(c.ponto))}</button>`
        : `${seletorLetraCanal(d, c)}<button class="btn sm" onclick="montarCanalUi('${id}')">${txH('Montar como disco')}</button>`)}<button class="btn sm" onclick="renomearCanalUi('${id}')">${txH('Renomear')}</button><button class="btn sm" onclick="acaoCanal('reconstruir','${id}')" title="${txH('Volta a ler todas as mensagens do canal')}">${txH('Reconstruir índice')}</button>${(c.compativel ? '' : `<button class="btn sm" onclick="acaoCanal('compativel','${id}')" title="${txH('Junta o prefixo TeleDrive e a marca #teledrive-storage')}">${txH('Tornar compatível com TeleDrive')}</button>`)}<button class="btn sm danger" onclick="abrirFormatarCanal('${id}')" title="${txH('Apaga todos os ficheiros e fica o disco vazio')}">${txH('Formatar…')}</button><button class="btn sm danger" onclick="abrirApagarCanal('${id}')">${txH('Apagar…')}</button></div></div>`;
  }).join('');
  if (out) {
    const outros = d.outros || [];
    out.innerHTML = outros.length ? outros.map(function (c) {
      return `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;font-size:13px"><span>${escH(c.tituloVisivel || c.title)}${(c.adotavel ? '' : ' <span style="font-size:12px;color:var(--muted)">— ' + escH(c.motivo) + '</span>')}</span><button class="btn sm"${(c.adotavel ? ' onclick="abrirAdotarCanal(\'' + escH(c.id) + '\')"' : ' disabled')}>${txH('Usar como disco')}</button></div>`;
    }).join('') : `<div style="font-size:12px;color:var(--muted)">${txH('Não há outros canais.')}</div>`;
  }
}
function discoPorId(id) { return ((canaisUi.dados && canaisUi.dados.discos) || []).find(function (c) { return c.id === id; }); }
// O aviso «… Aguarde…» fica até o servidor acabar (montar espera pela letra/pasta aparecer no sistema).
// Um segundo clique na mesma ação do mesmo disco, enquanto a primeira corre, não a repete.
async function acaoCanal(acao, id, extra) {
  const disco = discoPorId(id) || (state.discos || []).find(function (x) { return x.id === id; });
  const nome = disco ? (disco.nome || disco.title || '') : '';
  const emCursoTxt = { ativar: tx('A abrir o disco'), desmontar: tx('A desmontar o disco'), montar: tx('A montar o disco'), reconstruir: tx('A reconstruir o índice do disco'), compativel: tx('A tornar compatível o disco'), renomear: tx('A renomear o disco') };
  const feitoTxt = { ativar: tx('Disco aberto'), desmontar: tx('Disco desmontado'), montar: tx('Disco montado'), reconstruir: tx('Índice reconstruído'), compativel: tx('Disco compatível com o TeleDrive'), renomear: tx('Disco renomeado') };
  const base = emCursoTxt[acao] || 'A trabalhar';
  return emCurso(nome ? base + ' «' + nome + '»…' : base + '…', async function () {
    try {
      const body = Object.assign({ id: id }, extra || {});
      const r = await api('/_api/canais/' + acao, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      desenharCanais(r);
      if (acao === 'ativar' || acao === 'reconstruir') { try { await go('/'); } catch (e) {} }
      try { await loadStatus(); } catch (e) {}
      const ponto = acao === 'montar' ? (r.point || ((r.discos || []).find(function (x) { return x.id === id; }) || {}).ponto || '') : '';
      if (ponto) toast(nome ? tx('Disco «{}» montado em {}.', nome, ponto) : tx('Disco montado em {}.', ponto));
      else if (feitoTxt[acao]) toast(nome ? feitoTxt[acao] + ': «' + nome + '».' : feitoTxt[acao] + '.');
      else toast(tx('Feito.'));
    } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
  }, 'canal:' + acao + ':' + id);
}
// Letra livre para este disco: as livres e, no disco ativo desmontado, a letra que ele guarda.
function letraLivrePara(l, c) { return l.livre || (!!l.reservadaAtivo && !!c.ativo); }
function seletorLetraCanal(d, c, idSel) {
  const letras = d.letras || [];
  if (!letras.length) return '';
  const guardada = String(c.pontoGuardado || '').toUpperCase();
  const g = letras.find(function (l) { return l.letter === guardada && letraLivrePara(l, c); });
  const escolhida = g ? g.letter : ((letras.find(function (l) { return letraLivrePara(l, c); }) || {}).letter || '');
  return `<select id="${(idSel || ('canalLetra_' + escH(c.id)))}" title="${txH('Letra da unidade no Windows')}" style="background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:4px 8px;color:inherit">${letras.map(function (l) {
      const livre = letraLivrePara(l, c);
      const rotulo = livre ? (l.letter === guardada ? tx(' (última usada)') : tx(' (livre)')) : (l.usadoPor === 'sistema' ? tx(' (ocupada)') : tx(' (usada por {})', escH(l.usadoPor)));
      return '<option value="' + l.letter + '"' + (livre ? '' : ' disabled') + (l.letter === escolhida ? ' selected' : '') + '>' + l.letter + rotulo + '</option>';
    }).join('')}</select>`;
}
// ---------- Alterar a letra de um disco (clique direito no disco da lateral) ----------
async function abrirAlterarLetra(id) {
  let d;
  try { d = await api('/_api/canais'); desenharCanais(d); } catch (e) { toast(tx('Não consegui ler os discos: {}', tx(e.message)), 6000); return; }
  const c = (d.discos || []).find(function (x) { return x.id === id; });
  if (!c) { toast(tx('Disco não encontrado.')); return; }
  if (!(d.letras || []).length) { toast(tx('No Linux o disco é uma pasta; muda-a em Definições → Discos Telegram.'), 6000); return; }
  canaisUi.letra = c;
  document.getElementById('letraTitulo').textContent = c.ponto ? tx('Alterar letra da unidade {}', c.ponto) : tx('Letra de «{}»', c.nome);
  document.getElementById('letraTexto').innerHTML = c.ponto
    ? `${txH('O disco')} <b>${escH(c.nome)}</b> ${txH('está em')} <b>${escH(c.ponto)}</b>${txH('. Vai ser desmontado e montado na nova letra; fecha antes os ficheiros que tenhas abertos nele.')}`
    : `${txH('Escolhe a letra para o disco')} <b>${escH(c.nome)}</b>${txH('. Fica gravada e é usada quando o montares (e no arranque, se estiver marcado).')}`;
  document.getElementById('letraSeletor').innerHTML = seletorLetraCanal(d, c, 'letraNova');
  document.getElementById('btnLetraOk').textContent = c.ponto ? tx('Mudar letra') : tx('Gravar letra');
  document.getElementById('letraModal').classList.add('show');
}
/** O mesmo, para o disco do Google Drive (letras vindas das Definições). */
async function abrirAlterarLetraGdrive() {
  let s;
  try { s = await api('/_api/settings'); state.settings = s; } catch (e) { toast(tx('Não consegui ler as letras livres: {}', tx(e.message)), 6000); return; }
  const m = (s.mounts && s.mounts.gdrive) || {};
  const atual = m.active ? m.point : '';
  const guardada = String(m.configuredPoint || '').toUpperCase();
  const letras = (s.freeLettersGdrive || s.freeLetters || []);
  if (!letras.length) { toast(tx('Não há letras livres.'), 5000); return; }
  canaisUi.letra = { gdrive: true, ponto: atual, nome: 'Google Drive' };
  document.getElementById('letraTitulo').textContent = atual ? tx('Alterar letra da unidade {}', atual) : tx('Letra de «Google Drive»');
  document.getElementById('letraTexto').innerHTML = atual
    ? `${txH('O disco')} <b>Google Drive</b> ${txH('está em')} <b>${escH(atual)}</b>${txH('. Vai ser desmontado e montado na nova letra; fecha antes os ficheiros que tenhas abertos nele. Os ficheiros ficam em')} <b>${txH('<letra>:\\O meu disco')}</b>.`
    : `${txH('Escolhe a letra para o disco')} <b>Google Drive</b>${txH('. Fica gravada e é usada quando o montares. Os ficheiros ficam em')} <b>${txH('<letra>:\\O meu disco')}</b>.`;
  document.getElementById('letraSeletor').innerHTML = `<select id="letraNova" title="${txH('Letra da unidade no Windows')}" style="background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:4px 8px;color:inherit">${letras.map(function (l) {
      const sel = (atual ? l.letter === atual : l.letter === guardada) ? ' selected' : '';
      return '<option value="' + escH(l.letter) + '"' + sel + '>' + escH(l.letter) + (l.current ? tx(' (atual)') : tx(' (livre)')) + '</option>';
    }).join('')}</select>`;
  document.getElementById('btnLetraOk').textContent = atual ? tx('Mudar letra') : tx('Gravar letra');
  document.getElementById('letraModal').classList.add('show');
}
async function submeterAlterarLetra() {
  const c = canaisUi.letra;
  const sel = document.getElementById('letraNova');
  if (!c || !sel) return;
  if (c.gdrive) {
    if (!sel.value) { toast(tx('Não há letras livres.'), 5000); return; }
    closeModal('letraModal');
    if (sel.value === c.ponto) return;
    await emCurso(c.ponto ? tx('A mudar o Google Drive para {}…', sel.value) : tx('A gravar a letra do Google Drive…'), async function () {
      try {
        // Montado: desmonta e monta na nova letra. Desmontado: só grava a letra (usada ao montar).
        await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mountPointGdrive: sel.value }) });
        const msg = c.ponto ? tx('Google Drive em {}\\O meu disco', sel.value) : tx('Google Drive: {} gravada para quando o montares.', sel.value);
        try { await loadStatus(); } catch (e) {}
        toast(msg);
      } catch (e) { toast(tx('Erro ao mudar a letra do Google Drive: {}', tx(e.message)), 6000); try { await loadStatus(); } catch (x) {} }
    }, 'montagem:gdrive');
    return;
  }
  if (!sel.value) { toast(tx('Não há letras livres.'), 5000); return; }
  if (sel.value === c.ponto) { closeModal('letraModal'); return; }
  closeModal('letraModal');
  await gravarLetraDisco(c.id, sel.value, c.nome);
}
function montarCanalUi(id) {
  const c = discoPorId(id);
  const sel = document.getElementById('canalLetra_' + id);
  if (sel) {
    if (!sel.value) { toast(tx('Não há letras livres.'), 5000); return; }
    acaoCanal('montar', id, { point: sel.value });
    return;
  }
  const sugestao = (c && c.pontoGuardado) || 'auto';
  const p = prompt(tx('Pasta onde montar "{}". Deixa "auto" para usar a pasta predefinida.', (c ? c.nome : id)), sugestao);
  if (p === null) return;
  acaoCanal('montar', id, { point: p.trim() || 'auto' });
}
// O sufixo vem do servidor, na língua do Teldra (src/canais.js LINGUAS)
function sufixoCanal() { return (canaisUi.dados && canaisUi.dados.sufixo) || tx(' (NÃO APAGAR NO TELEGRAM)'); }
function limiteNome(compat) {
  const d = canaisUi.dados || {};
  return compat ? (d.maxNomeCompat || 93) : (d.maxNomeLivre || 103);
}
/** Mesma regra do servidor (src/canais.js tituloDeNome), só para pré-visualizar. */
function tituloTelegram(nome, compat) {
  const n = String(nome || '').replace(/\s+/g, ' ').trim();
  let base = n;
  if (compat) base = !n ? 'TeleDrive' : (n.indexOf('TeleDrive') === 0 ? n : 'TeleDrive ' + n);
  return base ? base + sufixoCanal() : '';
}
function prepararCampoNome(input, conta, compat) {
  const max = limiteNome(compat);
  input.maxLength = max;
  if (input.value.length > max) input.value = input.value.slice(0, max);
  conta.textContent = input.value.length + ' / ' + max;
}
function renomearCanalUi(id) {
  const c = discoPorId(id);
  if (!c) return;
  canaisUi.renomear = c;
  const input = document.getElementById('canalRenomearNome');
  input.value = c.nome === 'TeleDrive' && c.compativel ? '' : c.nome;
  atualizarPreviaRenomear();
  document.getElementById('canalRenomearModal').classList.add('show');
  setTimeout(function () { input.focus(); input.select(); }, 50);
}
function atualizarPreviaRenomear() {
  const c = canaisUi.renomear;
  if (!c) return;
  const input = document.getElementById('canalRenomearNome');
  prepararCampoNome(input, document.getElementById('canalRenomearConta'), c.compativel);
  const t = tituloTelegram(input.value, c.compativel);
  document.getElementById('canalRenomearPrevia').textContent = t || tx('(escreve um nome)');
  document.getElementById('btnCanalRenomear').disabled = !t;
}
async function submeterRenomearCanal() {
  const c = canaisUi.renomear;
  if (!c) return;
  closeModal('canalRenomearModal');
  await acaoCanal('renomear', c.id, { nome: document.getElementById('canalRenomearNome').value.trim() });
}
function abrirCriarCanal() {
  document.getElementById('canalCriarNome').value = '';
  document.getElementById('canalCriarCompat').checked = true;
  atualizarPreviaCanal();
  document.getElementById('canalCriarModal').classList.add('show');
  setTimeout(function () { document.getElementById('canalCriarNome').focus(); }, 50);
}
function atualizarPreviaCanal() {
  const input = document.getElementById('canalCriarNome');
  const compat = document.getElementById('canalCriarCompat').checked;
  prepararCampoNome(input, document.getElementById('canalCriarConta'), compat);
  const t = tituloTelegram(input.value, compat);
  document.getElementById('canalCriarPrevia').textContent = t || tx('(escreve um nome)');
  document.getElementById('btnCanalCriar').disabled = !t;
}
async function submeterCriarCanal() {
  const nome = document.getElementById('canalCriarNome').value;
  const compativel = document.getElementById('canalCriarCompat').checked;
  const b = document.getElementById('btnCanalCriar');
  b.disabled = true;
  try {
    const r = await api('/_api/canais/criar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome: nome, compativel: compativel }) });
    closeModal('canalCriarModal');
    desenharCanais(r);
    toast(tx('Disco "{}" criado.', r.disco.title));
    const cifraEsc = (document.querySelector('input[name="canalCriarCifra"]:checked') || {}).value || 'nao';
    if (cifraEsc !== 'nao' && typeof window.abrirCifraPara === 'function') window.abrirCifraPara(r.disco.id, cifraEsc === 'teldra' ? 'separar' : 'ligar');
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
  finally { b.disabled = false; }
}
function abrirAdotarCanal(id) {
  const c = ((canaisUi.dados && canaisUi.dados.outros) || []).find(function (x) { return x.id === id; });
  if (!c) return;
  canaisUi.adotar = c;
  document.getElementById('canalAdotarTitulo').textContent = '"' + (c.tituloVisivel || c.title) + '"';
  document.getElementById('canalAdotarCompat').checked = true;
  atualizarAvisoAdotar();
  document.getElementById('canalAdotarModal').classList.add('show');
}
function atualizarAvisoAdotar() {
  const c = canaisUi.adotar;
  if (!c) return;
  const compat = document.getElementById('canalAdotarCompat').checked;
  let t = `${txH('No Telegram o canal passa a chamar-se')} <b>${escH(compat ? c.tituloNovo : c.tituloNovoSoTeldra)}</b>${txH('{}. O aviso no fim do nome não aparece no Teldra.', (compat && c.mudaTitulo ? tx(', para as apps TeleDrive o reconhecerem') : ''))} `;
  t += compat ? `${txH('É acrescentada a marca')} <code>#teledrive-storage</code> ${txH('e um aviso à descrição.')} ` : `${txH('É acrescentada a marca')} <code>#teldra-storage</code> ${txH('e um aviso à descrição; o disco só funciona no Teldra.')} `;
  t += tx('Também fica fixada no canal uma mensagem a explicar que é um disco. Os ficheiros que já estiverem no canal podem aparecer no disco.');
  document.getElementById('canalAdotarAviso').innerHTML = t;
}
async function submeterAdotarCanal() {
  const c = canaisUi.adotar;
  if (!c) return;
  const compativel = document.getElementById('canalAdotarCompat').checked;
  try {
    const r = await api('/_api/canais/marcar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id, compativel: compativel }) });
    closeModal('canalAdotarModal');
    desenharCanais(r);
    toast(tx('"{}" passou a ser um disco.', r.disco.title));
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
}
function abrirApagarCanal(id) {
  const c = discoPorId(id);
  if (!c) return;
  canaisUi.apagar = c;
  document.getElementById('canalApagarTitulo').textContent = '"' + c.nome + '"';
  document.getElementById('canalApagarConfirm').value = '';
  document.getElementById('btnCanalApagar').disabled = true;
  document.getElementById('canalApagarModal').classList.add('show');
}
async function submeterApagarCanal() {
  const c = canaisUi.apagar;
  const conf = document.getElementById('canalApagarConfirm').value.trim();
  if (!c || conf !== 'APAGAR') return;
  const b = document.getElementById('btnCanalApagar');
  b.disabled = true;
  try {
    const r = await api('/_api/canais/apagar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id, confirmacao: conf }) });
    closeModal('canalApagarModal');
    desenharCanais(r);
    toast(tx('Disco "{}" apagado no Telegram.', c.nome));
    try { await go('/'); } catch (e) {}
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); b.disabled = false; }
}

// ---------- Formatar um disco (apaga os ficheiros, fica o canal) ----------
function tamanhoLegivel(b) {
  b = Number(b) || 0;
  if (b >= 1073741824) return (b / 1073741824).toFixed(2).replace('.', ',') + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1).replace('.', ',') + ' MB';
  return Math.round(b / 1024) + ' KB';
}
async function abrirFormatarCanal(id) {
  try { desenharCanais(await api('/_api/canais')); } catch (e) {}
  const c = discoPorId(id);
  if (!c) { toast(tx('Disco não encontrado.')); return; }
  canaisUi.formatar = c;
  document.getElementById('canalFormatarTitulo').textContent = '«' + c.nome + '»';
  document.getElementById('canalFormatarNome').textContent = c.nome;
  document.getElementById('canalFormatarQuanto').textContent = typeof c.ficheiros === 'number'
    ? tx('{} e todas as pastas', ((c.ficheiros === 1 ? tx('1 ficheiro') : tx('{} ficheiros', c.ficheiros)) + (typeof c.bytes === 'number' ? ' (' + tamanhoLegivel(c.bytes) + ')' : '')))
    : tx('todos os ficheiros e pastas');
  document.getElementById('canalFormatarChave').checked = false;
  document.getElementById('canalFormatarConfirm').value = '';
  document.getElementById('btnCanalFormatar').disabled = true;
  document.getElementById('canalFormatarModal').classList.add('show');
  setTimeout(function () { document.getElementById('canalFormatarConfirm').focus(); }, 50);
}
function atualizarFormatar() {
  const c = canaisUi.formatar;
  document.getElementById('btnCanalFormatar').disabled = !c || document.getElementById('canalFormatarConfirm').value.trim() !== String(c.nome).trim();
}
async function submeterFormatarCanal() {
  const c = canaisUi.formatar;
  const conf = document.getElementById('canalFormatarConfirm').value.trim();
  if (!c || conf !== String(c.nome).trim()) return;
  const b = document.getElementById('btnCanalFormatar');
  b.disabled = true;
  const aviso = avisoEspera(tx('A formatar o disco "{}" (pode demorar)…', c.nome));
  try {
    const r = await api('/_api/canais/formatar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id, confirmacao: conf, apagarCopiaChave: document.getElementById('canalFormatarChave').checked }) });
    closeModal('canalFormatarModal');
    desenharCanais(r);
    const f = r.formatado || {};
    try { await loadStatus(); } catch (e) {}
    try { await loadList(); } catch (e) {}
    aviso.fim();
    toast(tx('Disco "{}" formatado: {} mensagem(ns) apagada(s).{}', c.nome, (f.apagadas || 0), (f.copiasChaveMantidas ? tx(' A cópia da chave ficou.') : '')), 7000);
  } catch (e) { aviso.fim(); toast(tx('Erro: {}', tx(e.message)), 7000); b.disabled = false; }
}

// ---------- Vários discos Telegram no painel ----------
function discosSecundariosNoPainel() {
  return (state.discos || []).filter(function (d) { return d.noPainel && !d.ativo; });
}
function prefixoDisco(id) { return '/_disco/' + id; }
function discoDoCaminho(p) {
  p = String(p || '');
  if (p.indexOf('/_disco/') !== 0) return null;
  const resto = p.slice(8);
  const i = resto.indexOf('/');
  const id = i < 0 ? resto : resto.slice(0, i);
  if (!id || isNaN(Number(id))) return null;
  return { id: id, rel: i < 0 ? '/' : resto.slice(i) };
}
/** Junta à lista os ficheiros dos outros discos Telegram ativos no painel, cada um com a etiqueta do seu disco. */
async function juntarDiscosSecundarios(data, qs) {
  state.multiDisco = false;
  if (data.isTrash) return;
  if ((data.activeSources || []).indexOf('telegram') < 0) return;
  const sec = discosSecundariosNoPainel();
  if (!sec.length) return;
  state.multiDisco = true;
  const principal = discoAtivoAtual();
  const nomeP = principal ? principal.nome : 'Telegram';
  const items = data.items || [];
  items.forEach(function (it) { if (it.origem !== 'gdrive' && it.backend !== 'gdrive' && !it.merged) it.disco = nomeP; });
  const q2 = new URLSearchParams(qs.toString());
  q2.set('path', data.path);
  q2.set('sources', 'telegram');
  q2.set('manter', '1');
  const respostas = await Promise.all(sec.map(function (d) {
    return api(prefixoDisco(d.id) + '/_api/list?' + q2.toString())
      .then(function (r) { return { d: d, r: r }; })
      .catch(function () { return null; });
  }));
  const pastas = new Map();
  if (!data.isSpecial && !data.globalFilter && !state.search) {
    items.forEach(function (it) { if (it.type === 'dir') pastas.set(String(it.name).toLowerCase(), it); });
  }
  respostas.forEach(function (x) {
    if (!x || !x.r) return;
    (x.r.items || []).forEach(function (it) {
      const vp = it.vpath || it.path;
      const novo = Object.assign({}, it, { path: prefixoDisco(x.d.id) + it.path, vpath: vp, disco: x.d.nome, discoId: x.d.id });
      if (it.type === 'dir' && !data.isSpecial && !data.globalFilter && !state.search) {
        const prev = pastas.get(String(it.name).toLowerCase());
        if (prev) {
          if (prev.disco && prev.disco.indexOf(x.d.nome) < 0) prev.disco = prev.disco + ' + ' + x.d.nome;
          prev.mtime = Math.max(prev.mtime || 0, it.mtime || 0);
          return;
        }
        pastas.set(String(it.name).toLowerCase(), novo);
      }
      items.push(novo);
    });
  });
  const dirOrd = !data.isSpecial && !data.globalFilter;
  const sentido = state.sortDir === 'desc' ? -1 : 1;
  items.sort(function (a, b) {
    if (dirOrd && a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    if (state.sort === 'size') return ((a.size || 0) - (b.size || 0)) * sentido;
    if (state.sort === 'mtime') return ((a.mtime || 0) - (b.mtime || 0)) * sentido;
    return String(a.name).localeCompare(String(b.name), 'pt') * sentido;
  });
  data.items = items;
}
async function painelDisco(id, ligar) {
  const d = (state.discos || []).find(function (x) { return x.id === id; });
  const nome = d ? d.nome : '';
  return emCurso(ligar ? tx('A pôr o disco «{}» no painel…', nome) : tx('A tirar o disco «{}» do painel…', nome), async function () {
    await api('/_api/canais/painel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, ligar: !!ligar }) });
    await loadStatus();
    await loadList();
  }, 'painel:' + (ligar ? 'por:' : 'tirar:') + id);
}

// ---------- Barra lateral: todos os discos do Telegram ----------
function discoAtivoAtual() { return (state.discos || []).find(function (d) { return d.ativo; }) || null; }
function tituloDiscoAtivo() {
  const d = discoAtivoAtual();
  if (!d) return '';
  const pt = state.status && state.status.mounts ? state.status.mounts.telegram : '';
  return d.nome + (pt ? ' (' + pt + ')' : '');
}
/** Com 2 ou mais discos Telegram no painel, o topo diz o que se vê (os nomes, ou «N discos Telegram»)
 *  em vez de só o disco de destino, que enganava. Devolve '' com um só disco. */
function tituloVariosDiscos() {
  const d = discoAtivoAtual();
  const outros = discosSecundariosNoPainel();
  if (!d || !outros.length) return '';
  const nomes = [d.nome].concat(outros.map(function (x) { return x.nome; }));
  const juntos = nomes.join(' + ');
  return (nomes.length <= 3 && juntos.length <= 48) ? juntos : tx('{} discos Telegram', nomes.length);
}
/** Nome da raiz: "Meu Drive" na vista fundida; o nome e a letra do disco quando só se vê o Telegram. */
function nomeRaizDrive() {
  const eff = new Set(state.activeSources && state.activeSources.length ? state.activeSources : effectiveSources());
  if (eff.has('telegram') && !eff.has('gdrive')) {
    const varios = tituloVariosDiscos();
    if (varios) return tx('Meu Drive') + ' · ' + varios;
    return tituloDiscoAtivo() || tx('Meu Drive');
  }
  return tx('Meu Drive');
}
function telegramNoPainel() {
  return !!(state.status && state.status.telegramLoggedIn) && effectiveSources().indexOf('telegram') >= 0;
}
function desenharDiscosLaterais() {
  const box = document.getElementById('mountRowsExtra');
  if (!box) return;
  const outros = (state.discos || []).filter(function (d) { return !d.ativo; });
  box.innerHTML = outros.map(function (d) {
    const id = escH(d.id);
    const vis = d.noPainel && telegramNoPainel();
    return '<div class="mount-row' + (vis ? ' no-painel' : '') + '" data-disco="' + id + '" title="' + escH(tx('{} · clique direito para mais opções', (d.nome + (d.ponto ? ' (' + d.ponto + ')' : tx(' (não montado)')) + (vis ? tx(' · está no painel · clica no nome para o tirar do painel') : tx(' · clica no nome para o mostrar no painel'))))) + '">'
      + '<span class="m-lbl" style="cursor:pointer" onclick="mostrarDiscoLateral(\'' + id + '\')">'
      + '<span class="dot' + (d.ponto ? '' : ' off') + '"></span>' + (vis ? `<span class="selo-painel">${txH('Painel')}</span>` : '') + '<b>✈️ ' + (d.ponto ? escH(d.ponto) + ' ' : '') + escH(d.nome) + (d.ponto ? '' : ': OFF') + '</b></span>'
      + '<button class="btn sm" onclick="ligarDiscoLateral(\'' + id + '\',' + (d.ponto ? 'false' : 'true') + ')">' + (d.ponto ? tx('Desligar') : tx('Ligar')) + '</button>'
      + '</div>';
  }).join('');
}
/** Põe o disco no painel sem mudar o disco de destino (o mesmo que «Ativar no painel»). */
async function discoParaPainel(d) {
  if (!new Set(effectiveSources()).has('telegram')) {
    // Com o Telegram escondido, este disco passa a ser o único (e o de destino) no painel.
    if (!d.ativo) await acaoCanal('ativar', d.id);
    await toggleUiSource('telegram');
  } else {
    await painelDisco(d.id, true);
  }
  await loadStatus();
}
/** Tira o disco do painel (o mesmo que «Desativar no painel»). Se era o de destino, o destino passa ao seguinte. */
async function discoForaDoPainel(d) {
  if (d.ativo && !discosSecundariosNoPainel().length) {
    if (new Set(effectiveSources()).has('telegram')) await toggleUiSource('telegram');
  } else {
    await painelDisco(d.id, false);
  }
  await loadStatus();
}
/** Clique no nome de um disco na barra lateral: só o põe ou tira do painel. O destino muda-se no clique direito. */
async function mostrarDiscoLateral(id) {
  const d = (state.discos || []).find(function (x) { return x.id === id; });
  if (!d) return;
  const noPainel = telegramNoPainel() && (d.ativo || d.noPainel);
  try {
    if (noPainel) await discoForaDoPainel(d); else await discoParaPainel(d);
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
}
/** Clique no nome do disco da linha de cima (o de destino): também só o põe ou tira do painel. */
function clicarDiscoPrincipal() {
  const d = discoAtivoAtual();
  if (d) return mostrarDiscoLateral(d.id);
}
async function ligarDiscoLateral(id, ligar) {
  const d = (state.discos || []).find(function (x) { return x.id === id; });
  await acaoCanal(ligar ? 'montar' : 'desmontar', id, ligar ? { point: (d && d.pontoGuardado) || 'auto' } : {});
  try { await loadStatus(); } catch (e) {}
}
// ---------- Menu do clique direito próprio (nunca o do navegador) ----------
function ctxMostrar(ev, itens) {
  ev.preventDefault(); ev.stopPropagation();
  const m = document.getElementById('ctxMenu');
  m.innerHTML = '';
  let ultimoSep = true;
  itens.filter(Boolean).forEach(function (it) {
    if (it === '-') {
      if (ultimoSep) return;
      const s = document.createElement('div'); s.className = 'ctx-sep'; m.appendChild(s); ultimoSep = true; return;
    }
    const b = document.createElement('button');
    b.className = 'dd-item';
    if (it.perigo) b.style.color = '#fca5a5';
    if (it.desativado) { b.disabled = true; b.style.opacity = '.45'; }
    b.innerHTML = '<span>' + (it.icone || '') + '</span><span>' + (it.negrito ? '<b>' + escH(it.texto) + '</b>' : escH(it.texto)) + '</span>'
      + (it.atalho ? '<span class="dd-atalho">' + escH(it.atalho) + '</span>' : '');
    b.onclick = function (e) { e.stopPropagation(); closeCtx(); Promise.resolve().then(it.fn).catch(function (err) { toast(tx('Erro: {}', tx(err.message)), 6000); }); };
    m.appendChild(b);
    ultimoSep = false;
  });
  if (m.lastChild && m.lastChild.className === 'ctx-sep') m.removeChild(m.lastChild);
  m.classList.add('show');
  m.style.left = Math.max(8, Math.min(ev.clientX, window.innerWidth - 240)) + 'px';
  m.style.top = Math.max(8, Math.min(ev.clientY, window.innerHeight - m.offsetHeight - 12)) + 'px';
}
async function copiarTexto(txt) {
  try { await navigator.clipboard.writeText(String(txt)); toast(tx('Copiado: {}', txt)); }
  catch (e) { toast(tx('Não consegui copiar.')); }
}
/** «Copiar caminho»: o caminho no disco montado (letra no Windows, ponto de montagem no Linux). */
async function copiarCaminho(p) {
  try {
    const r = await api('/_api/caminho-sistema', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caminho: encodeURIComponent(p || '/') }),
    });
    if (r && r.montado && r.caminho) return copiarTexto(r.caminho);
    await copiarTexto(p || '/');
    toast(tx('O disco não está montado, por isso copiei o caminho do painel: {}', (p || '/')), 6000);
  } catch (e) {
    return copiarTexto(p || '/');
  }
}
async function abrirNoExplorador(ponto) {
  if (!ponto) { toast(tx('Este disco não está montado.')); return; }
  await api('/_api/abrir-explorador', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ponto: ponto }) });
}
function ctxItensComuns() {
  // Triagem de 05/12: Atualizar, Sincronizar, Sobre e Discos Telegram ficam nos botões do painel.
  return [
    { icone: '⚙️', texto: tx('Definições'), fn: function () { return openSettings('drive'); } },
  ];
}
function ctxTexto(ev, el) {
  const temSel = el.selectionStart !== el.selectionEnd;
  const soLeitura = el.readOnly || el.disabled;
  ctxMostrar(ev, [
    { icone: '✂', texto: tx('Cortar'), desativado: !temSel || soLeitura, fn: function () { el.focus(); document.execCommand('cut'); } },
    { icone: '📋', texto: tx('Copiar'), desativado: !temSel, fn: function () { el.focus(); document.execCommand('copy'); } },
    { icone: '📥', texto: tx('Colar'), desativado: soLeitura, fn: async function () {
      const txt = await navigator.clipboard.readText();
      el.focus();
      const a = el.selectionStart, b = el.selectionEnd;
      el.value = el.value.slice(0, a) + txt + el.value.slice(b);
      el.selectionStart = el.selectionEnd = a + txt.length;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } },
    '-',
    { icone: '⬚', texto: tx('Selecionar tudo'), fn: function () { el.focus(); el.select(); } },
  ]);
}
function ctxAreaVazia(ev) {
  const especial = state.isSpecial || state.isTrash;
  ctxMostrar(ev, [
    state.isTrash ? { icone: '🗑', texto: tx('Esvaziar reciclagem'), perigo: true, fn: function () { return confirmEmptyTrash(); } } : null,
    !especial ? { icone: '📁', texto: tx('Nova pasta'), fn: function () { return openMkdir(); } } : null,
    !especial ? { icone: '📃', texto: tx('Novo ficheiro de texto'), fn: function () { return novoFicheiroTexto(); } } : null,
    !especial ? { icone: '⬆', texto: tx('Carregar ficheiros'), fn: function () { pickUpload(); } } : null,
    !especial ? { icone: '📂', texto: tx('Carregar pasta'), fn: function () { pickFolderUpload(); } } : null,
    '-',
    state.selected.size ? { icone: '✂️', texto: tx('Cortar seleção ({})', state.selected.size), atalho: 'Ctrl+X', fn: function () { return cortarSelecao(); } } : null,
    state.selected.size ? { icone: '⧉', texto: tx('Copiar seleção ({})', state.selected.size), atalho: 'Ctrl+C', fn: function () { return copiarSelecao(); } } : null,
    !especial ? { icone: '📥', texto: tx('Colar'), atalho: 'Ctrl+V', fn: function () { return colar(null); } } : null,
    { icone: '⬚', texto: tx('Selecionar tudo'), atalho: 'Ctrl+T', fn: function () { return selectAll(); } },
  ].concat([
    '-',
    !especial ? { icone: 'ⓘ', texto: tx('Detalhes desta pasta'), fn: function () { toggleDetails(true); return loadDetails(state.path); } } : null,
    !especial ? { icone: '📋', texto: tx('Copiar caminho'), fn: function () { return copiarCaminho(state.path); } } : null,
    '-',
  ], ctxItensComuns()));
}
function ctxDiscoTelegram(ev, d, linhaAtiva) {
  const s = state.status || {};
  const eff = new Set(effectiveSources());
  const tgVisivel = eff.has('telegram');
  const noPainel = tgVisivel && (d.ativo || d.noPainel);
  const outrosNoPainel = discosSecundariosNoPainel().filter(function (x) { return x.id !== d.id; }).length;
  ctxMostrar(ev, [
    { icone: '👁', texto: tx('Ativar no painel'), negrito: !noPainel, desativado: noPainel, fn: function () { return discoParaPainel(d); } },
    { icone: '🚫', texto: tx('Desativar no painel'), desativado: !noPainel, fn: function () { return discoForaDoPainel(d); } },
    (noPainel && !d.ativo)
      ? { icone: '🎯', texto: tx('Usar como destino'), fn: async function () { await acaoCanal('ativar', d.id, { manterAnterior: true }); await loadStatus(); await loadList(); } }
      : (d.ativo && noPainel && outrosNoPainel ? { icone: '🎯', texto: tx('É o disco de destino'), desativado: true, fn: function () {} } : null),
    '-',
    { icone: '🪟', texto: tx('Abrir {} no Explorador', (d.ponto || '')), desativado: !d.ponto, fn: function () { return abrirNoExplorador(d.ponto); } },
    d.ponto
      ? { icone: '⏏', texto: tx('Desmontar {}', d.ponto), fn: async function () { if (linhaAtiva) await quickToggleMount('telegram'); else await acaoCanal('desmontar', d.id); await loadStatus(); } }
      : { icone: '💽', texto: tx('Montar como disco'), fn: async function () { if (linhaAtiva) await quickToggleMount('telegram'); else await acaoCanal('montar', d.id, { point: d.pontoGuardado || 'auto' }); await loadStatus(); } },
    ((canaisUi.dados && canaisUi.dados.plataforma) || (state.status && state.status.platform) || '') !== 'win32' && !/^[A-Za-z]:$/.test(d.ponto || d.pontoGuardado || '') ? null
      : { icone: '🔤', texto: d.ponto ? tx('Alterar letra da unidade {}', d.ponto) : tx('Escolher letra da unidade'), fn: function () { return abrirAlterarLetra(d.id); } },
    itemArranqueDisco(d),
    '-',
    { icone: '✎', texto: tx('Renomear disco'), fn: async function () { await carregarCanais(); renomearCanalUi(d.id); } },
    { icone: '↻', texto: tx('Reconstruir índice'), fn: async function () { await acaoCanal('reconstruir', d.id); await loadStatus(); } },
    { icone: '🧹', texto: tx('Formatar disco…'), perigo: true, fn: function () { return abrirFormatarCanal(d.id); } },
    { icone: '⚙️', texto: tx('Definições dos discos'), fn: function () { return openSettings('canais'); } },
  ]);
}
/** «Montar no arranque» (☑/☐) no clique direito do disco: o mesmo que a caixa nas Definições. */
function itemMontarNoArranque(target, desativado) {
  const am = (state.status && state.status.autoMount) || null;
  if (!am) return null;
  const ligado = !!am[target];
  return { icone: ligado ? '☑' : '☐', texto: tx('Montar no arranque'), desativado: !!desativado, fn: async function () {
    await saveAutoMount(target, !ligado);
    const chk = document.getElementById(target === 'gdrive' ? 'chkAutoMountGd' : 'chkAutoMountTg');
    if (chk) chk.checked = !ligado;
    await loadStatus();
  } };
}
/** «Montar no arranque» de um disco do Telegram (qualquer um, montado ou não). */
function itemArranqueDisco(d) {
  if (typeof d.arranque !== 'boolean') return null;
  return { icone: d.arranque ? '☑' : '☐', texto: tx('Montar no arranque'), fn: function () { return guardarArranqueDisco(d.id, !d.arranque); } };
}
async function guardarArranqueDisco(id, ligar) {
  const d = discoPorId(id) || (state.discos || []).find(function (x) { return x.id === id; }) || {};
  const nome = d.nome || d.title || 'Telegram';
  try {
    await api('/_api/canais/arranque', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, ligar: !!ligar }) });
    toast('«' + nome + '»: ' + (ligar ? tx('monta no próximo arranque.') : tx('fica desligado no próximo arranque.')));
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
  try { await loadStatus(); } catch (e) {}
  if (document.getElementById('settingsModal').classList.contains('show')) { try { await refreshSettings(); } catch (e) {} }
}

// ---------- Definições > Discos & Arranque: um cartão por disco, todos feitos pelo mesmo código ----------
const cartoesDiscos = {};
/**
 * Cartão de um disco (Telegram ativo, outros discos do Telegram e Google Drive):
 * estado + Ligar/Desligar, letra (Windows) ou pasta (Linux) com Aplicar, e «Montar no arranque».
 * Aplicar com o disco desmontado só grava a escolha; montado, volta a montá-lo na nova letra.
 */
function cartaoDiscoHtml(c) {
  const ids = c.ids;
  const k = escH(c.chave);
  let campo;
  if (c.win) {
    const temGuardada = c.letras.some(function (l) { return l.letter === c.escolhida; });
    const opcoes = (temGuardada ? '' : `<option value="auto" selected>${txH('Automática (primeira letra livre)')}</option>`)
      + c.letras.map(function (l) {
        return '<option value="' + escH(l.letter) + '"' + (l.letter === c.escolhida ? ' selected' : '') + '>' + escH(l.letter) + (l.current ? tx(' (atual)') : tx(' (livre)')) + '</option>';
      }).join('');
    campo = `<div class="field"><label>${txH('Letra da unidade no Windows')}</label><div style="display:flex;gap:8px"><select id="${ids.sel}" style="flex:1">${opcoes}</select><button class="btn primary sm" data-dsk="${k}" data-dsk-acao="aplicar">${txH('Aplicar')}</button></div></div>`;
  } else {
    campo = `<div class="field"><label>${txH('Pasta de montagem no Linux')}</label><div style="display:flex;gap:8px"><input id="${ids.inp}" value="${escH(c.pastaLinux || '')}" placeholder="${escH(c.placeholderLinux || 'auto')}"><button class="btn primary sm" data-dsk="${k}" data-dsk-acao="aplicar">${txH('Aplicar')}</button></div></div>`;
  }
  const titulo = c.montado ? tx('🟢 {} montado em {}', c.nome, c.ponto) : '⚪ ' + c.nome + ' desligado';
  return `<div class="set-card"><div class="set-row"><div><b id="${ids.titulo}">${escH(titulo)}</b><div style="font-size:12px;color:var(--muted)" id="${ids.sub}">${escH(c.sub)}</div></div><div style="display:flex;gap:6px"><button class="btn ok sm" id="${ids.on}" data-dsk="${k}" data-dsk-acao="ligar"${(c.montado || !c.disponivel ? ' disabled' : '')}>${txH('▶ Ligar')}</button><button class="btn danger sm" id="${ids.off}" data-dsk="${k}" data-dsk-acao="desligar"${(c.montado ? '' : ' disabled')}>${txH('■ Desligar')}</button></div></div>${campo}<label class="switch"><input type="checkbox" id="${ids.chk}" data-dsk="${k}" data-dsk-acao="arranque"${(c.arranque ? ' checked' : '')}><span>${txH('Montar «{}» automaticamente no arranque', escH(c.nome))}</span></label></div>`;
}
function valorPontoCartao(chave) {
  const c = cartoesDiscos[chave];
  if (!c) return '';
  const el = document.getElementById(c.win ? c.ids.sel : c.ids.inp);
  return el ? String(el.value || '').trim() : '';
}
function desenharCartoesDiscos(s) {
  const box = document.getElementById('cartoesDiscos');
  if (!box) return;
  const win = s.platform === 'win32';
  const mTg = s.mounts?.telegram || s.mount || {};
  const mGd = s.mounts?.gdrive || {};
  const ativo = ((state.status && state.status.discos) || state.discos || []).find(function (d) { return d.ativo; });
  const lista = [];
  for (const k of Object.keys(cartoesDiscos)) delete cartoesDiscos[k];
  // Telegram: o disco ativo (ids antigos, usados por mountAction/applyMountPoint)
  lista.push({
    chave: 'tg', icone: '✈️', win: win, nome: ativo ? (ativo.nome || ativo.title) : 'Telegram',
    ids: { titulo: 'setMountStatusTg', sub: 'setMountSubTg', on: 'btnMountOnTg', off: 'btnMountOffTg', sel: 'winLetterSelTg', inp: 'linuxMountInpTg', chk: 'chkAutoMountTg' },
    montado: !!mTg.active, ponto: mTg.point || '', disponivel: !!mTg.available, arranque: !!mTg.autoMount,
    sub: mTg.active ? tx('Disco do Telegram montado no sistema (é o disco de destino).') : (mTg.available ? tx('Ligue para montar este disco do Telegram.') : tx('Ligue primeiro a conta Telegram na aba Telegram.')),
    letras: s.freeLettersTelegram || s.freeLetters || [], escolhida: mTg.configuredPoint || '',
    pastaLinux: mTg.configuredPoint || 'auto', placeholderLinux: tx('auto (pasta com o nome do disco)'),
    ligar: function () { return mountAction('telegram', true); },
    desligar: function () { return mountAction('telegram', false); },
    aplicar: function () { return applyMountPoint('telegram'); },
    guardarArranque: async function (v) { await saveAutoMount('telegram', v); try { await loadStatus(); } catch (e) {} },
  });
  // Os outros discos do Telegram
  (s.discosTelegram || []).forEach(function (d, n) {
    const p = 'dsk' + n;
    lista.push({
      chave: 'c' + d.id, icone: '✈️', win: win, nome: d.nome || 'Telegram',
      ids: { titulo: p + 'Titulo', sub: p + 'Sub', on: p + 'On', off: p + 'Off', sel: p + 'Sel', inp: p + 'Inp', chk: p + 'Chk' },
      montado: !!d.ponto, ponto: d.ponto || '', disponivel: true, arranque: !!d.arranque,
      sub: d.ponto ? tx('Disco do Telegram montado no sistema.') : tx('Ligue para montar este disco do Telegram.'),
      letras: d.letras || [], escolhida: String(d.pontoGuardado || '').toUpperCase(),
      pastaLinux: d.pontoGuardado || 'auto', placeholderLinux: tx('auto (pasta com o nome do disco)'),
      ligar: async function () { await acaoCanal('montar', d.id, { point: valorPontoCartao('c' + d.id) || 'auto' }); try { await refreshSettings(); } catch (e) {} },
      desligar: async function () { await acaoCanal('desmontar', d.id); try { await refreshSettings(); } catch (e) {} },
      aplicar: function () { return gravarLetraDisco(d.id, valorPontoCartao('c' + d.id), d.nome); },
      guardarArranque: function (v) { return guardarArranqueDisco(d.id, v); },
    });
  });
  // Google Drive (ids antigos)
  lista.push({
    chave: 'gd', icone: '☁️', win: win, nome: 'Google Drive',
    ids: { titulo: 'setMountStatusGd', sub: 'setMountSubGd', on: 'btnMountOnGd', off: 'btnMountOffGd', sel: 'winLetterSelGd', inp: 'linuxMountInpGd', chk: 'chkAutoMountGd' },
    montado: !!mGd.active, ponto: mGd.point || '', disponivel: !!mGd.available, arranque: !!mGd.autoMount,
    sub: mGd.active ? tx('Google Drive montado no sistema (API v3 em tempo real).') : (mGd.available ? tx('Ligue para montar o Google Drive.') : tx('Ligue primeiro a conta Google Drive na aba Google Drive.')),
    letras: s.freeLettersGdrive || s.freeLetters || [], escolhida: mGd.configuredPoint || '',
    pastaLinux: mGd.configuredPoint || '~/Google Drive', placeholderLinux: '~/Google Drive',
    ligar: function () { return mountAction('gdrive', true); },
    desligar: function () { return mountAction('gdrive', false); },
    aplicar: function () { return applyMountPoint('gdrive'); },
    guardarArranque: async function (v) { await saveAutoMount('gdrive', v); try { await loadStatus(); } catch (e) {} },
  });
  lista.forEach(function (c) { cartoesDiscos[c.chave] = c; });
  box.innerHTML = lista.map(cartaoDiscoHtml).join('');
  if (!box.dataset.ligado) {
    box.dataset.ligado = '1';
    box.addEventListener('click', function (e) {
      const b = e.target.closest('button[data-dsk]');
      if (!b) return;
      const c = cartoesDiscos[b.dataset.dsk];
      const fn = c && c[b.dataset.dskAcao];
      if (fn) Promise.resolve().then(fn).catch(function (err) { toast(tx('Erro: {}', tx(err.message)), 6000); });
    });
    box.addEventListener('change', function (e) {
      const el = e.target.closest('input[data-dsk-acao="arranque"]');
      const c = el && cartoesDiscos[el.dataset.dsk];
      if (c) Promise.resolve(c.guardarArranque(el.checked)).catch(function (err) { toast(tx('Erro: {}', tx(err.message)), 6000); });
    });
  }
}
/** Grava a letra/pasta de um disco do Telegram; desmontado, só fica guardada para quando for montado. */
async function gravarLetraDisco(id, ponto, nome) {
  if (!ponto) { toast(tx('Escolhe uma letra.')); return; }
  const d = (state.discos || []).find(function (x) { return x.id === id; }) || {};
  const montado = !!d.ponto;
  return emCurso(montado ? tx('A mudar «{}»…', nome || tx('disco')) : tx('A gravar a letra de «{}»…', nome || tx('disco')), async function () {
    try {
      await api('/_api/canais/letra', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, ponto: ponto }) });
      toast(montado ? tx('«{}» montado em {}.', (nome || 'Disco'), ponto) : tx('«{}»: {} gravada para quando o montares.', (nome || 'Disco'), (ponto === 'auto' ? tx('letra automática') : ponto)));
    } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
    try { await loadStatus(); } catch (e) {}
    if (document.getElementById('settingsModal').classList.contains('show')) { try { await refreshSettings(); } catch (e) {} }
  }, 'montagem:' + id);
}

function ctxDiscoGdrive(ev) {
  const s = state.status || {};
  const eff = new Set(effectiveSources());
  const pt = s.mounts && s.mounts.gdrive;
  ctxMostrar(ev, [
    { icone: '👁', texto: tx('Ativar no painel'), negrito: !eff.has('gdrive'), desativado: !s.gdriveLoggedIn || eff.has('gdrive'), fn: async function () { await toggleUiSource('gdrive'); await loadStatus(); } },
    { icone: '🚫', texto: tx('Desativar no painel'), desativado: !eff.has('gdrive'), fn: async function () { await toggleUiSource('gdrive'); await loadStatus(); } },
    '-',
    { icone: '🪟', texto: tx('Abrir {} no Explorador', (pt || '')), desativado: !pt, fn: function () { return abrirNoExplorador(pt); } },
    { icone: pt ? '⏏' : '💽', texto: pt ? tx('Desmontar {}', pt) : tx('Montar como disco'), desativado: !s.gdriveLoggedIn, fn: async function () { await quickToggleMount('gdrive'); await loadStatus(); } },
    (s.platform || '') !== 'win32' ? null
      : { icone: '🔤', texto: pt ? tx('Alterar letra da unidade {}', pt) : tx('Escolher letra da unidade'), desativado: !s.gdriveLoggedIn, fn: function () { return abrirAlterarLetraGdrive(); } },
    itemMontarNoArranque('gdrive', !s.gdriveLoggedIn),
    googlePausado()
      ? { icone: '▶', texto: tx('Reativar o Google Drive'), negrito: true, fn: function () { return pausarGoogle(false); } }
      : { icone: '⏸', texto: tx('Desativar temporariamente'), desativado: !s.gdriveLoggedIn, fn: function () { return pausarGoogle(true); } },
    googleRecusado() ? { icone: '🔑', texto: tx('Ligar novamente'), negrito: true, fn: function () { return religarGoogle(); } } : null,
    { icone: '⇅', texto: tx('Sincronizar Google Drive'), desativado: !s.gdriveLoggedIn, fn: async function () {
      await api('/_api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sources: ['gdrive'] }) });
      toast(tx('Google Drive sincronizado.')); await loadList();
    } },
    { icone: '⚙️', texto: tx('Definições do Google Drive'), fn: function () { return openSettings('gdrive'); } },
  ]);
}
document.addEventListener('contextmenu', function (ev) {
  if (ev.defaultPrevented) return;
  const t = ev.target;
  const campo = t.closest && t.closest('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea');
  if (campo) return ctxTexto(ev, campo);
  if (t.closest('.modal-bg.show .modal')) { ev.preventDefault(); return; }
  const discoEl = t.closest('[data-disco]');
  if (discoEl) {
    const d = (state.discos || []).find(function (x) { return x.id === discoEl.dataset.disco; });
    if (d) return ctxDiscoTelegram(ev, d, false);
  }
  if (t.closest('#mountRowTg')) {
    const d = (state.discos || []).find(function (x) { return x.ativo; });
    if (d) return ctxDiscoTelegram(ev, d, true);
    return ctxMostrar(ev, [{ icone: '💽', texto: tx('Montar / desmontar Telegram'), fn: function () { return quickToggleMount('telegram'); } }].concat(['-'], ctxItensComuns()));
  }
  if (t.closest('#mountRowGd')) return ctxDiscoGdrive(ev);
  const pasta = t.closest('#folderTree [data-path]');
  if (pasta) {
    const p = pasta.dataset.path;
    return ctxMostrar(ev, [
      { icone: '📂', texto: tx('Abrir'), negrito: true, fn: function () { return go(p); } },
      { icone: '📁', texto: tx('Nova subpasta aqui'), fn: async function () { await go(p); openMkdir(); } },
      { icone: '📋', texto: tx('Copiar caminho'), fn: function () { return copiarCaminho(p); } },
    ]);
  }
  if (t.closest('#navTrash')) {
    return ctxMostrar(ev, [
      { icone: '♻️', texto: tx('Abrir reciclagem'), negrito: true, fn: function () { return go('/_trash'); } },
      { icone: '🗑', texto: tx('Esvaziar reciclagem'), perigo: true, fn: async function () { await go('/_trash'); return confirmEmptyTrash(); } },
    ]);
  }
  const nav = t.closest('#navRoot, #navRecent, #navStarred');
  if (nav) {
    const destino = { navRoot: '/', navRecent: '/_recent', navStarred: '/_starred' }[nav.id];
    return ctxMostrar(ev, [{ icone: '📂', texto: tx('Abrir'), negrito: true, fn: function () { return go(destino); } }, '-'].concat(ctxItensComuns()));
  }
  const crumb = t.closest('#crumbs .crumb[data-path]');
  if (crumb) {
    const p = crumb.dataset.path;
    return ctxMostrar(ev, [
      { icone: '📂', texto: tx('Abrir'), negrito: true, fn: function () { return go(p); } },
      { icone: '📋', texto: tx('Copiar caminho'), fn: function () { return copiarCaminho(p); } },
    ]);
  }
  if (t.closest('#content')) return ctxAreaVazia(ev);
  return ctxMostrar(ev, ctxItensComuns());
});
document.addEventListener('click', function (e) {
  const m = document.getElementById('ctxMenu');
  if (m && m.classList.contains('show') && !m.contains(e.target)) closeCtx();
});
function switchSettingsTab(tab) {
  const map = { drive: ['tabDriveBtn', 'tabDrive'], cache: ['tabCacheBtn', 'tabCache'], account: ['tabAcctBtn', 'tabAccount'], gdrive: ['tabGdBtn', 'tabGdrive'], canais: ['tabCanaisBtn', 'tabCanais'], cifra: ['tabCifraBtn', 'tabCifra'] };
  if (tab === 'canais') carregarCanais();
  if (tab === 'cifra') carregarCifra();
  for (const [k, [bId, pId]] of Object.entries(map)) {
    document.getElementById(bId)?.classList.toggle('active', k === tab);
    const pane = document.getElementById(pId);
    if (pane) pane.style.display = k === tab ? 'flex' : 'none';
  }
}

async function refreshSettings() {
  try {
    const s = await api('/_api/settings');
    state.settings = s;
    // Aba 1: 2 Discos Virtuais Independentes & Arranque
    const mTg = s.mounts?.telegram || s.mount || {};
    const mGd = s.mounts?.gdrive || {};

    desenharCartoesDiscos(s);

    document.getElementById('chkAutoStart').checked = !!s.autoStart;
    { const c = document.getElementById('chkAtualizacoes'); if (c) c.checked = s.atualizacoesAuto !== false; }
    {
      // «Descarregar atualizações automaticamente»: só no Teldra instalado (o portátil atualiza-se à mão)
      const c = document.getElementById('chkAtualizacoesDescarregar');
      if (c) c.checked = s.atualizacoesDescarregar === true;
      for (const id of ['lblAtualizacoesDescarregar', 'txtAtualizacoesDescarregar']) { const el = document.getElementById(id); if (el) el.hidden = !s.atualizacoesPodeInstalar; }
    }
    document.getElementById(s.aoFecharJanela === 'sair' ? 'radFecharSair' : 'radFecharBandeja').checked = true;
    const cmv = document.getElementById('chkMiniVideo');
    if (cmv) { cmv.checked = s.miniaturasVideo !== false; cmv.disabled = !(s.componentes && s.componentes.ffmpeg); }
    const scv = document.getElementById('selConversaoVideo');
    if (scv) { scv.value = s.conversaoVideo || 'perguntar'; scv.disabled = !(s.componentes && s.componentes.ffmpeg); }
    const scg = document.getElementById('selConversaoGuardar');
    if (scg) {
      const g = s.conversaoGuardar || {};
      scg.value = g.modo === 'pasta' ? 'pasta' : 'apagar';
      scg.disabled = !(s.componentes && s.componentes.ffmpeg);
      const tp = document.getElementById('txtConversaoPasta');
      if (tp && document.activeElement !== tp) tp.value = g.pasta || '';
      document.getElementById('conversaoPastaBox').style.display = scg.value === 'pasta' ? 'flex' : 'none';
    }
    document.getElementById('aoFecharHint').textContent = s.bandejaAtiva
      ? tx('Na bandeja, clique no ícone para voltar a abrir o painel; o clique direito tem Abrir, Fechar painel, Reiniciar e Sair.')
      : tx('Neste sistema não há ícone na bandeja: com «Minimizar», a {} continua a funcionar e volta a abrir pelo atalho Iniciar-Teldra.', document.title);

    if (s.platform === 'win32') {
      document.getElementById('lblAutoStart').textContent = tx('Iniciar automaticamente com o Windows (em segundo plano, sem janela preta)');
    } else {
      document.getElementById('lblAutoStart').textContent = tx('Iniciar automaticamente com o Linux (~/.config/autostart)');
    }

    // Componentes opcionais (escolhidos no instalador)
    const comp = s.componentes || {};
    const linhaComp = (ok, nome, semEle) => (ok ? '✅ ' : '⚪ ') + '<b>' + nome + '</b>' + (ok ? '' : ' <span style="color:var(--muted)">— ' + semEle + '</span>');
    const linhasComp = [
      linhaComp(comp.ffmpeg, 'FFmpeg', tx('não está: sem legendas embutidas, sem troca de áudio e sem adaptação de vídeos que o navegador não lê.')),
    ];
    if (comp.winfsp !== null && comp.winfsp !== undefined) linhasComp.push(linhaComp(comp.winfsp, 'WinFsp', tx('não está: não há discos no Explorador, só o painel.')));
    document.getElementById('listaComponentes').innerHTML = linhasComp.join('<br>');
    document.getElementById('selVideoNaoLido').value = prefVideoNaoLido();
    document.getElementById('selAbrirTd').value = prefAbrir('td');
    document.getElementById('selAbrirGd').value = prefAbrir('gd');
    document.getElementById('lblVlc').innerHTML = comp.vlc
      ? `✅ <b>${esc(comp.vlc)}</b> ${txH('encontrado: "Abrir no programa do sistema" abre os vídeos e as músicas nele, sem precisar do disco montado.')}`
      : tx('⚪ VLC não encontrado: "Abrir no programa do sistema" usa o disco montado e o programa que o sistema tem para cada tipo de ficheiro. Se instalares o VLC, o Teldra passa a usá-lo sozinho.');

    // Aba Telegram
    document.getElementById('setAcctTitle').textContent = s.telegramLoggedIn ? (tx('✓ Conectado como {}', (s.account || 'Telegram'))) : tx('Não autenticado no Telegram');
    document.getElementById('setAcctSub').textContent = s.telegramLoggedIn
      ? (s.channel ? (tx('Canal ativo: {} (id {})', s.channel.title, s.channel.id)) : tx('Sessão ativa'))
      : (s.hasKey ? tx('Inicia sessão por QR Code ou telefone abaixo.') : tx('Primeiro guarda a tua chave da API (passos abaixo), depois inicia sessão.'));
    document.getElementById('btnLogout').style.display = s.telegramLoggedIn ? '' : 'none';
    const origemChave = { dados: tx('guardada na pasta de dados'), ambiente: tx('definida por variáveis de ambiente'), embutida: tx('ficheiro antigo da versão portátil') };
    document.getElementById('apiModeLbl').textContent = s.hasKey
      ? (tx('✓ Chave configurada (API ID: {}, {}).', s.apiIdMasked, (origemChave[s.keySource] || s.keySource)))
      : tx('⚠️ Ainda não há chave neste PC. Sem ela não é possível ligar o Telegram (o Google Drive funciona na mesma). Segue os passos abaixo.');
    document.getElementById('lblPastaChave').textContent = (s.dataDir || 'dados') + (s.platform === 'win32' ? '\\' : '/') + 'config.json';
    document.getElementById('btnRemoverChave').style.display = s.keySource === 'dados' ? '' : 'none';
    const cardChave = document.getElementById('cardChaveApi');
    cardChave.style.borderColor = s.hasKey ? '' : '#e0a100';
    if (!s.hasKey) {
      document.getElementById('passosChaveApi').open = true;
      // Sem chave, o cartão da chave sobe para o topo da aba Telegram: é o primeiro passo
      const aba = document.getElementById('tabAccount');
      if (aba.firstElementChild !== cardChave) aba.insertBefore(cardChave, aba.firstElementChild);
    }

    // Limites de Taxa (anti-FloodWait)
    if (s.telegramRate) {
      const tr = s.telegramRate;
      document.getElementById('inpRateMs').value = tr.intervalMs;
      document.getElementById('inpRateBurst').value = tr.burst;
      document.getElementById('inpRateWorkers').value = tr.workers;
      markRatePresetByValues(tr);
      const fl = tr.flood || {};
      const floodTxt = fl.cooldownRemainingSec > 0
        ? tx(' ⏳ Pausa pedida pelo Telegram: {}s · FloodWaits: {}', fl.cooldownRemainingSec, (fl.count || 0))
        : fl.recuperando
          ? tx(' ⓘ Ritmo reduzido depois de um FloodWait: {} de {} workers · FloodWaits: {}', fl.recuperando.workers, fl.recuperando.max, (fl.count || 0))
          : tx(' · FloodWaits recebidos: {}', (fl.count || 0));
      const premTxt = fl.limitadoPremium ? tx(' ⓘ Velocidade limitada pelo Telegram (conta sem Premium).') : '';
      document.getElementById('tgRateStatus').textContent = tx('Ativo: {} ms entre pedidos · burst {} · workers {} (efetivos {}).{}{}', tr.intervalMs, tr.burst, tr.workers, tr.workersEffective, floodTxt, premTxt);
      // Últimas ocorrências (desde que o Teldra arrancou), com o que foi ajustado.
      const hist = document.getElementById('tgRateHistorico');
      if (hist) {
        const h = fl.historico || [];
        hist.style.display = h.length ? '' : 'none';
        hist.innerHTML = h.length ? `<div>${txH('Últimos FloodWaits:')}</div>${h.map(u => '<div>• ' + esc(detalheFlood(u)) + '</div>').join('')}` : '';
      }
    }

    // Proxy (cliente/20-proxy.js)
    if (typeof desenharProxy === 'function') desenharProxy(s.proxy);

    // Aba Cache
    if (s.cache) {
      desenharCartoesCache(s.cache);
      desenharPastaCache(s.cache.pasta);
      if (s.cache.limits) {
        document.getElementById('selVfsSize').value = s.cache.limits.vfsMaxSize || '1G';
        document.getElementById('selVfsAge').value = s.cache.limits.vfsMaxAge || '5m';
        document.getElementById('selPrevMb').value = String(s.cache.limits.previasMaxMb || 512);
        document.getElementById('selMiniMb').value = String(s.cache.limits.miniaturasMaxMb || 0);
      }
      document.getElementById('miniTotalLbl').textContent = tx('🖼️ Miniaturas guardadas: {}', fmtBytes(s.cache.miniaturasBytes || 0));
    }

    // Aba Google Drive
    if (s.gdrive) {
      document.getElementById('gdRedirectUri').value = s.gdriveRedirectUri || '';
      const lig = s.gdrive.ligacao || {};
      const semLig = lig.estado === 'recusado', pausadoGd = lig.estado === 'pausado';
      const contaGd = s.gdrive.email || s.gdrive.userName || 'Google Drive';
      document.getElementById('gdStatusTitle').textContent = semLig ? tx('⚠️ Sem ligação: {}', contaGd)
        : pausadoGd ? tx('⏸ Desativado temporariamente: {}', contaGd)
        : s.gdrive.connected
        ? (tx('✓ Conectado: {}', (s.gdrive.email || s.gdrive.userName || 'Google Drive')))
        : tx('Google Drive não ligado');
      const qStr = s.gdrive.quota && s.gdrive.quota.limit
        ? (tx(' · Usado: {} / {}', fmtBytes(s.gdrive.quota.usage), fmtBytes(s.gdrive.quota.limit)))
        : '';
      const gdSyncLbl = s.gdrive.clientSource === 'rclone' ? tx('60 s · rclone partilhado') : tx('15 s · quota exclusiva');
      document.getElementById('gdStatusSub').textContent = semLig ? motivoGoogle(lig) + ' ' + (lig.motivo === 'chave' ? tx('Guarde a chave nova abaixo e carregue em «Entrar com Google».') : tx('Carregue em «Entrar com Google» para ligar outra vez.'))
        : pausadoGd ? tx('Os ficheiros não aparecem no painel nem no explorador. A conta continua guardada.')
        : s.gdrive.connected
        ? (tx('Sincronização delta em tempo real (changes.list {}) ativa em {}{}', gdSyncLbl, s.gdrive.subRaiz, qStr))
        : tx('Sincronização em tempo real via API v3 (changes.list) — sem bisync nem ficheiros duplicados!');
      const errBox = document.getElementById('gdLastErrBox');
      if (errBox) {
        if (semLig || (pausadoGd && lig.motivo)) {
          errBox.style.display = '';
          errBox.textContent = tx('Resposta da Google: {}', lig.detalhe);
        } else if (s.gdrive.lastError) {
          errBox.style.display = '';
          errBox.textContent = tx('⚠️ Última sincronização: {}', s.gdrive.lastError);
        } else {
          errBox.style.display = 'none';
          errBox.textContent = '';
        }
      }
      document.getElementById('btnGdLogout').style.display = s.gdrive.connected ? '' : 'none';
      const btnPausa = document.getElementById('btnGdPausar');
      btnPausa.style.display = s.gdrive.connected ? '' : 'none';
      btnPausa.textContent = pausadoGd ? tx('Reativar') : tx('Desativar temporariamente');
      document.getElementById('btnGdConnect').disabled = !s.gdrive.configured;
      const passosGd = document.getElementById('passosGdOAuth');
      if (passosGd && !passosGd.dataset.visto) { passosGd.open = !s.gdrive.configured; passosGd.dataset.visto = '1'; }
      if (s.gdrive.configured) {
        document.getElementById('gdCredInfo').textContent = tx('✓ Credenciais OAuth próprias guardadas (Client ID: {}). Clique em "Entrar com Google" para usar quota exclusiva.', s.gdrive.clientIdMasked);
      }
    }
  } catch (e) { toast(tx('Erro ao ler definições: {}', tx(e.message))); }
}

// Cache tab: reading cache (copies, with limits) apart from the uploads on their way (Bruno, 18/12).
function desenharCartoesCache(c) {
  const lim = c.limits || {};
  const limVfs = { '256M': 256 * 1048576, '512M': 512 * 1048576, '1G': 1073741824, '2G': 2147483648, '4G': 4294967296, '8G': 8589934592, '16G': 17179869184 }[lim.vfsMaxSize || '1G'] || 1073741824;
  document.getElementById('cacheLeituraLbl').textContent = tx('📥 Cache de leitura: {}', fmtBytes(c.leituraBytes || 0));
  atualizarEspacoOffline();
  document.getElementById('cacheLeituraDet').textContent = tx('Disco virtual: {} de {} · Prévias: {} de {}', fmtBytes(c.leituraVfsBytes || 0), fmtBytes(limVfs), fmtBytes(c.previasBytes || 0), fmtBytes((lim.previasMaxMb || 512) * 1048576));
  document.getElementById('cacheEnviosLbl').textContent = tx('📤 Envios em curso: {}', fmtBytes(c.enviosBytes || 0));
  document.getElementById('cacheEnviosDet').textContent = tx('Pelo disco virtual: {} · Pelo painel: {}', fmtBytes(c.vfsPorEnviarBytes || 0), fmtBytes(c.tempBytes || 0));
  const box = document.getElementById('cacheEnviosPendentes');
  const pend = c.pendentes || [];
  if (state) state.pendentesRclone = pend;
  box.innerHTML = pend.map(function (x) {
    return `<div class="set-row" style="gap:8px"><div style="font-size:12px">${esc(tx('⏸ {} por enviar de uma sessão anterior («{}»)', fmtBytes(x.bytes), x.nome))}</div><span style="display:flex;gap:6px">${(x.podeEnviar ? `<button class="btn sm" data-sub="${esc(x.sub)}" onclick="enviarPendentesRclone(this.dataset.sub).then(refreshSettings)">${txH('Enviar agora')}</button>` : '')}<button class="btn danger sm" data-sub="${esc(x.sub)}" onclick="descartarPendentesRclone(this.dataset.sub).then(refreshSettings)">${txH('Descartar')}</button></span></div>`;
  }).join('');
}
// Pasta da cache (src/pasta-cache.js): a troca só vale depois de reiniciar o Teldra.
function desenharPastaCache(p) {
  const cartao = document.getElementById('cartaoPastaCache');
  cartao.style.display = p ? '' : 'none';
  if (!p) return;
  const atual = document.getElementById('pastaCacheAtual');
  atual.innerHTML = p.livre == null
    ? txH('Em uso: {}', '<b translate="no">' + esc(p.emUso) + '</b>')
    : txH('Em uso: {} ({} livres)', '<b translate="no">' + esc(p.emUso) + '</b>', esc(fmtBytes(p.livre)));
  const aviso = document.getElementById('pastaCacheAviso');
  const nome = '<b translate="no">' + esc(p.escolhida || p.padrao) + '</b>';
  aviso.innerHTML = p.reiniciar ? txH('⟳ Depois de reiniciar o Teldra, passa a usar {}. Os envios por acabar não se perdem: o Teldra pergunta se os envia.', nome)
    : p.falta ? txH('⚠️ Não encontro {}. O Teldra está a usar a pasta do costume. Liga o disco e reinicia o Teldra, ou escolhe outra pasta.', nome) : '';
  aviso.style.display = p.reiniciar || p.falta ? '' : 'none';
  document.getElementById('btnPastaCacheReiniciar').style.display = p.reiniciar || p.falta ? '' : 'none';
  document.getElementById('btnPastaCachePadrao').style.display = p.escolhida ? '' : 'none';
}
async function procurarPastaCache() {
  const btn = document.getElementById('btnPastaCacheProcurar');
  const aviso = avisoEspera(tx('Abre-se uma janela do sistema para escolheres a pasta…'));
  btn.disabled = true;
  try {
    const r = await api('/_api/sincronizar-pastas/escolher-pasta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ para: 'cache' }) });
    if (r.caminho) document.getElementById('txtPastaCache').value = r.caminho;
  } catch (e) { toast(tx('Não deu para abrir a janela de pastas: escreve o caminho à mão.')); }
  finally { aviso.fim(); btn.disabled = false; }
}
async function guardarPastaCache(padrao) {
  const campo = document.getElementById('txtPastaCache');
  const pasta = campo.value.trim();
  if (!padrao && !pasta) { toast(tx('Escolhe primeiro a pasta.')); return; }
  try {
    const r = await api('/_api/cache/pasta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(padrao ? { padrao: true } : { pasta }) });
    campo.value = '';
    desenharPastaCache(r.pasta);
    toast(r.pasta.reiniciar ? tx('Pasta guardada. Reinicia o Teldra para a usar.') : tx('Pasta da cache guardada.'));
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 7000); }
}
function verEnviosDaCache() {
  try { localStorage.setItem('tdd_tray_aberto', '1'); } catch (e) {}
  closeModal('settingsModal');
  renderTray((state.status && state.status.active) || []);
  if (!document.querySelector('#tray.show')) toast(tx('Não há envios em curso.'));
}

async function saveCacheLimits() {
  const vfsMaxSize = document.getElementById('selVfsSize').value;
  const vfsMaxAge = document.getElementById('selVfsAge').value;
  const previasMaxMb = Number(document.getElementById('selPrevMb').value);
  try {
    await api('/_api/cache/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vfsMaxSize, vfsMaxAge, previasMaxMb }) });
    toast(tx('Limites de cache atualizados!'));
    await refreshSettings();
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

// Miniaturas: regras à parte da outra cache (sem limite por omissão; só se apagam aqui).
async function guardarLimiteMiniaturas() {
  const miniaturasMaxMb = Number(document.getElementById('selMiniMb').value);
  if (miniaturasMaxMb > 0 && !confirm(tx('Com este limite, o Teldra apaga sozinho as miniaturas mais antigas quando o passar. Refazê-las obriga a ler outra vez o Telegram, o que é lento. Continuar?'))) { await refreshSettings(); return; }
  try {
    await api('/_api/cache/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ miniaturasMaxMb }) });
    toast(miniaturasMaxMb > 0 ? tx('Limite das miniaturas guardado.') : tx('Miniaturas sem limite: ficam até as apagares.'));
    await refreshSettings();
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); await refreshSettings(); }
}

async function apagarMiniaturas() {
  if (!confirm(tx('Apagar todas as miniaturas guardadas? Para as refazer, o Teldra tem de voltar a ler o Telegram, o que é lento.'))) return;
  try {
    const r = await emCurso(tx('A apagar as miniaturas…'), () => api('/_api/cache/miniaturas/clear', { method: 'POST' }), 'apagar-miniaturas');
    toast(tx('Miniaturas apagadas. Libertados {}.', fmtBytes(r.freedBytes || 0)));
    await refreshSettings();
  } catch (e) { toast(tx('Erro ao apagar as miniaturas: {}', tx(e.message))); }
}

async function clearCacheNow() {
  try {
    const r = await api('/_api/cache/clear', { method: 'POST' });
    toast(tx('Cache de leitura limpa. Libertados {}.', fmtBytes(r.freedBytes || 0)));
    await refreshSettings();
  } catch (e) { toast(tx('Erro ao limpar cache: {}', tx(e.message))); }
}

async function startGdriveQuick() {
  const msg = document.getElementById('gdQuickMsg');
  document.getElementById('btnGdQuickCancel').style.display = '';
  msg.textContent = tx('A abrir o teu browser para autorizar o Google Drive...');
  try {
    await api('/_api/gdrive/auth/quick', { method: 'POST' });
    msg.textContent = tx('À espera da autorização no browser (faz login e clica em Permitir)...');
    let tries = 0;
    if (state.vigiaRapidoGd) state.vigiaRapidoGd.parar();
    state.vigiaRapidoGd = repetirAte(async (t) => {
      tries++;
      if (tries > 300) { t.parar(); return; }
      try {
        const st = await api('/_api/gdrive/auth/quick/status');
        if (!t.vivo) return;
        if (st.state === 'syncing') {
          msg.textContent = tx('Conta autorizada! A sincronizar ficheiros do Google Drive (pode aguardar alguns segundos se a quota partilhada estiver ocupada)...');
        } else if (st.state === 'done') {
          t.parar();
          document.getElementById('btnGdQuickCancel').style.display = 'none';
          msg.textContent = st.warning ? (tx('Conta ligada! Aviso: {}', st.warning)) : '';
          state.uiSources.gdrive = true;
          await aplicarLoginNuvem();
          await avisarLigacao('Google Drive', (state.status && state.status.accountGdrive) || '', st.warning ? tx('a sincronização será retomada em segundo plano.') : '');
        } else if (st.state === 'error') {
          t.parar();
          document.getElementById('btnGdQuickCancel').style.display = 'none';
          msg.textContent = tx('Erro: {}', (st.error || tx('login cancelado.')));
        }
      } catch {}
    }, 2000);
  } catch (e) {
    document.getElementById('btnGdQuickCancel').style.display = 'none';
    msg.textContent = tx('Erro: {}', tx(e.message));
  }
}
async function cancelGdriveQuick() {
  await api('/_api/gdrive/auth/quick/cancel', { method: 'POST' }).catch(() => {});
  document.getElementById('btnGdQuickCancel').style.display = 'none';
  document.getElementById('gdQuickMsg').textContent = '';
}

/** Copia o tutorial da credencial Google em texto simples, com os links por extenso. */
function copiarTutorialGd() {
  const itens = [...document.querySelectorAll('#gdTutorialLista li')];
  const linhas = itens.map((li, n) => {
    const links = [...li.querySelectorAll('a')].map((a) => '   ' + a.textContent.trim() + ': ' + a.href);
    return (n + 1) + '. ' + li.textContent.replace(/\s+/g, ' ').trim() + (links.length ? '\n' + links.join('\n') : '');
  });
  const texto = tx('Teldra: criar a credencial Google (OAuth) própria\n\n{}\n', linhas.join('\n\n'));
  navigator.clipboard?.writeText(texto).then(() => toast(tx('Passos copiados!'))).catch(() => toast(tx('Não foi possível copiar.')));
}

/** Client ID and Client Secret from the text of the JSON downloaded from Google Cloud. */
function credenciaisDoJson(texto) {
  const raw = JSON.parse(texto) || {};
  const cfg = raw.installed || raw.web || raw;
  const clientId = String(cfg.client_id || '').trim();
  const clientSecret = String(cfg.client_secret || '').trim();
  if (!clientId || !clientSecret) throw new Error(tx('JSON não contém client_id e client_secret.'));
  return { clientId, clientSecret };
}

async function guardarJsonGoogle(texto) {
  const c = credenciaisDoJson(texto);
  document.getElementById('inpGdId').value = c.clientId;
  document.getElementById('inpGdSecret').value = c.clientSecret;
  await saveGdriveCreds();
}

/** JSON pasted in the box: saved as soon as it is complete, like an imported file. */
async function colarGdriveJson() {
  const caixa = document.getElementById('inpGdJson'), msg = document.getElementById('gdJsonMsg');
  const texto = caixa.value.trim();
  msg.hidden = true;
  if (!texto) return;
  try { credenciaisDoJson(texto); } catch {
    msg.textContent = tx('Isto não é o JSON completo de um cliente da Google Cloud. Copia o ficheiro inteiro, de { até }.');
    msg.hidden = false;
    return;
  }
  caixa.value = '';
  await guardarJsonGoogle(texto);
}

async function importGdriveJson(file) {
  if (!file) return;
  try {
    await guardarJsonGoogle(await file.text());
  } catch (e) { toast(tx('Ficheiro JSON inválido: {}', tx(e.message)), 5000); }
}

async function saveGdriveCreds() {
  const clientId = document.getElementById('inpGdId').value.trim();
  const clientSecret = document.getElementById('inpGdSecret').value.trim();
  if (!clientId || !clientSecret) { toast(tx('Preencha Client ID e Client Secret.')); return; }
  try {
    const r = await api('/_api/gdrive/credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, clientSecret }) });
    document.getElementById('inpGdId').value = '';
    document.getElementById('inpGdSecret').value = '';
    toast(r.verificacao === 'ligado' ? tx('Credenciais guardadas. A Google aceitou a conta: o Google Drive está ligado.')
      : r.verificacao === 'recusado' ? tx('Credenciais guardadas, mas a conta ainda não está ligada. Carregue em «Entrar com Google».')
      : tx('Credenciais Google guardadas! Clique em "Entrar com Google".'), 7000);
    await refreshSettings();
    await loadStatus();
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
}

/**
 * Caixa por cima de tudo (também das Definições): «Ligado com sucesso a <nuvem>».
 * Devolve uma promessa que acaba quando o utilizador carrega em OK.
 */
function avisarLigacao(nuvem, conta, aviso) {
  return escolher(tx('✓ {} ligado', nuvem),
    tx('Ligado com sucesso ao {}{}. O painel já mostra os ficheiros desta nuvem.{}', nuvem, (conta ? ' (' + conta + ')' : ''), (aviso ? tx(' Aviso: {}', aviso) : '')),
    [{ texto: 'OK', valor: 'ok', principal: true }]);
}

/** Depois de um login numa nuvem: Definições, painel e Meu Drive atualizados, sem reiniciar o Teldra. */
async function aplicarLoginNuvem() {
  if (document.getElementById('settingsModal').classList.contains('show')) { try { await refreshSettings(); } catch {} }
  await loadStatus();
  await go('/');
}

async function startGdriveOAuth() {
  // O login abre no navegador do sistema (perfil principal, com as contas Google já lá), pelo servidor. A janela
  // do painel tem um perfil próprio, sem logins: só serve se não houver navegador (ex.: Teldra Live).
  let janela = null;
  try {
    // Voltar a ligar uma conta que já estava guardada: só conta o login feito a partir de agora (loginEm).
    const loginAntes = (await api('/_api/settings')).gdrive?.loginEm || 0;
    const r = await api('/_api/gdrive/auth/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!r.aberta) janela = window.open(r.url, 'teldraLoginGoogle', 'popup=yes,width=560,height=720');
    // Fica no ecrã («… Aguarde…») até a conta aparecer no painel; sai com aviso se a Google recusar o login.
    if (state.avisoLoginGd) state.avisoLoginGd.fim();
    const aviso = state.avisoLoginGd = avisoEspera(r.aberta
      ? tx('Login da Google aberto no seu navegador (se não o vir, procure-o na barra de tarefas). Entre na conta e autorize o Teldra…')
      : tx('Janela de login da Google aberta. Entre na conta e autorize o Teldra…'));
    if (state.vigiaLoginGd) state.vigiaLoginGd.parar();
    let tries = 0, avisouLeitura = false, fechadaHa = 0;
    state.vigiaLoginGd = repetirAte(async (v) => {
      tries++;
      if (tries > 300) { v.parar(); aviso.fim(); toast(tx('O login da Google não terminou. Tenta outra vez.'), 6000); return; } // 10 min
      fechadaHa = (janela && janela.closed && !avisouLeitura) ? fechadaHa + 1 : 0;
      try {
        // O painel só mostra o Google Drive quando /_api/status diz gdriveLoggedIn (depois da 1.ª leitura).
        // As Definições já dizem «Conectado» antes disso: esperar só por elas deixava o painel em LOGIN.
        const [st, s] = await Promise.all([api('/_api/status'), api('/_api/settings')]);
        if (!v.vivo) return;
        const contaNova = s.gdrive?.connected && s.gdrive.clientSource === 'custom' && (s.gdrive.loginEm || 0) > loginAntes;
        const aLer = !st.gdriveLoggedIn || st.gdriveALer;
        if (contaNova && aLer && !avisouLeitura) {
          avisouLeitura = true;
          aviso.texto(tx('Conta Google autorizada. A ler os ficheiros do Google Drive…'));
        }
        if (!contaNova && st.gdriveLoginErro) {
          v.parar(); aviso.fim();
          toast(tx('Erro OAuth Google: {}', tx(st.gdriveLoginErro)), 8000);
          return;
        }
        if (!contaNova && fechadaHa >= 3) {
          v.parar(); aviso.fim();
          toast(tx('A janela de login da Google foi fechada sem terminar o login.'), 6000);
          return;
        }
        if (contaNova && !aLer) {
          v.parar();
          aviso.fim();
          if (janela) { try { janela.close(); } catch {} }
          try { window.focus(); } catch {}
          state.uiSources.gdrive = true;
          await aplicarLoginNuvem();
          await avisarLigacao('Google Drive', s.gdrive.email || st.accountGdrive || '');
        }
      } catch {}
    }, 2000);
  } catch (e) {
    if (janela) { try { janela.close(); } catch {} }
    if (state.avisoLoginGd) state.avisoLoginGd.fim();
    toast(tx('Erro OAuth Google: {}', tx(e.message)), 5000);
  }
}

async function doGdriveLogout() {
  if (!confirm(tx('Desligar a conta Google Drive?'))) return;
  try {
    await api('/_api/gdrive/logout', { method: 'POST' });
    toast(tx('Google Drive desligado.'));
    await refreshSettings();
    await loadStatus();
    await go('/');
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

async function mountAction(target, turnOn) {
  const lbl = target === 'gdrive' ? 'Google Drive' : 'Telegram';
  return emCurso((turnOn ? tx('A montar unidade ') : tx('A desmontar unidade ')) + lbl + '…', function () { return mountActionFazer(target, turnOn, lbl); }, 'montagem:' + target);
}
async function mountActionFazer(target, turnOn, lbl) {
  let msg = '';
  try {
    if (turnOn) {
      const isWin = (state.settings?.platform || state.status?.platform) === 'win32';
      const elId = target === 'gdrive'
        ? (isWin ? 'winLetterSelGd' : 'linuxMountInpGd')
        : (isWin ? 'winLetterSelTg' : 'linuxMountInpTg');
      const pt = document.getElementById(elId)?.value?.trim();
      const r = await api('/_api/mount/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, point: pt || undefined }),
      });
      msg = tx('Unidade {} montada em {}!', lbl, (r.point || 'sucesso'));
    } else {
      await api('/_api/mount/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      });
      msg = tx('Unidade {} desmontada.', lbl);
    }
    await loadStatus();
    if (document.getElementById('settingsModal').classList.contains('show')) await refreshSettings();
    toast(msg);
  } catch (e) { toast(tx('Erro na montagem ({}): {}', lbl, tx(e.message)), 5000); try { await loadStatus(); } catch (x) {} }
}

async function applyMountPoint(target) {
  const isWin = state.settings?.platform === 'win32';
  const elId = target === 'gdrive'
    ? (isWin ? 'winLetterSelGd' : 'linuxMountInpGd')
    : (isWin ? 'winLetterSelTg' : 'linuxMountInpTg');
  const pt = document.getElementById(elId)?.value?.trim();
  if (!pt) return;
  const lbl = target === 'gdrive' ? 'Google Drive' : 'Telegram';
  return emCurso(tx('A atualizar unidade {} para {}…', lbl, pt), async function () {
    try {
      const payload = target === 'gdrive' ? { mountPointGdrive: pt } : { mountPointTelegram: pt };
      await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      await refreshSettings();
      await loadStatus();
      toast(tx('Unidade {} alterada para {}!', lbl, pt));
    } catch (e) { toast(tx('Erro ao alterar unidade: {}', tx(e.message)), 5000); }
  }, 'montagem:' + target);
}

async function saveAutoMount(target, val) {
  try {
    const payload = target === 'gdrive' ? { autoMountGdrive: val } : { autoMountTelegram: val };
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    toast((target === 'gdrive' ? 'Google Drive: ' : tx('Telegram: ')) + (val ? tx('monta no próximo arranque.') : tx('fica desligado no próximo arranque.')));
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

async function guardarConversaoVideo(val) {
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversaoVideo: val }) });
    toast(val === 'converter' ? tx('Os vídeos que a TV não mostra passam a ser convertidos para MP4 antes de enviar.') : val === 'assim' ? tx('Os vídeos passam a ir como estão, sem perguntar.') : tx('O Teldra pergunta antes de enviar um vídeo que a TV não mostra.'));
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); await refreshSettings(); }
}

async function guardarConversaoGuardar() {
  const modo = document.getElementById('selConversaoGuardar').value;
  const pasta = document.getElementById('txtConversaoPasta').value.trim();
  document.getElementById('conversaoPastaBox').style.display = modo === 'pasta' ? 'flex' : 'none';
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversaoGuardar: { modo, pasta } }) });
    toast(modo === 'pasta' ? tx('Os MP4 convertidos ficam também numa pasta deste PC.') : tx('Os MP4 convertidos são apagados deste PC depois de enviados.'));
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
  await refreshSettings();
}

async function guardarMiniVideo(val) {
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ miniaturasVideo: !!val }) });
    toast(val ? tx('Os vídeos passam a mostrar um fotograma nas Miniaturas.') : tx('Os vídeos voltam a mostrar só o ícone.'));
    try { await loadStatus(); } catch {}
    try { renderItems(); } catch {}
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); await refreshSettings(); }
}

async function guardarAoFechar(val) {
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ aoFecharJanela: val }) });
    toast(val === 'sair' ? tx('Ao fechar o painel, o Teldra sai e desmonta os discos.') : tx('Ao fechar o painel, o Teldra fica na bandeja de notificações.'));
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); await refreshSettings(); }
}

async function saveAutoStart(val) {
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoStart: val }) });
    toast(val ? tx('Arranque automático com o sistema ATIVADO.') : tx('Arranque automático com o sistema DESATIVADO.'));
    await refreshSettings();
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); await refreshSettings(); }
}

function toggleHashVis() {
  const i = document.getElementById('inpApiHash');
  i.type = i.type === 'password' ? 'text' : 'password';
}

async function saveApiCreds(useDefault) {
  const apiId = document.getElementById('inpApiId').value.trim();
  const apiHash = document.getElementById('inpApiHash').value.trim();
  if (!useDefault && (!apiId || !apiHash)) {
    toast(tx('Preencha o API ID e o API Hash.'));
    return;
  }
  const temSessao = !!(state.settings && state.settings.telegramLoggedIn);
  if (useDefault && !confirm(tx('Remover a chave da API deste PC? A sessão do Telegram termina e só volta com uma chave nova.'))) return;
  if (!useDefault && temSessao && !confirm(tx('Guardar esta chave? A sessão atual termina e tens de iniciar sessão outra vez com a chave nova.'))) return;
  try {
    await api('/_api/auth/credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiId, apiHash, useDefault }) });
    document.getElementById('inpApiId').value = '';
    document.getElementById('inpApiHash').value = '';
    toast(useDefault ? tx('Chave removida deste PC.') : tx('Chave guardada! Agora inicia sessão por QR Code ou telefone abaixo.'));
    await refreshSettings();
    await loadStatus();
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
}

/** Mensagem da caixa de login; ok=true mostra-a a verde. */
function msgLogin(texto, ok) {
  const el = document.getElementById('authStatusMsg');
  el.textContent = texto;
  el.style.color = ok ? 'var(--ok)' : '';
  el.style.fontWeight = ok ? '700' : '';
  el.style.fontSize = ok ? '14px' : '';
}

/**
 * Fim do login (QR, telefone ou 2FA): «Login efetuado com sucesso» a verde, fecha as Definições e abre
 * o Meu Drive. Se o canal ainda estiver a ser lido, o Meu Drive mostra «A carregar o disco» e abre-se
 * sozinho quando acabar (vigiarCarregamentoTelegram).
 */
async function loginConcluido() {
  state.qrPreparando = false;
  stopQrPolling();
  document.getElementById('twoFaWrap').style.display = 'none';
  document.getElementById('qrDisplay').style.display = 'none';
  document.getElementById('btnQrCancel').style.display = 'none';
  document.getElementById('phoneCodeWrap').style.display = 'none';
  document.getElementById('inpPhoneCode').value = '';
  msgLogin(tx('✓ Login efetuado com sucesso'), true);
  try { await refreshSettings(); } catch {}
  msgLogin(tx('✓ Login efetuado com sucesso'), true);
  await new Promise(function (r) { setTimeout(r, 1500); });
  closeSettings();
  msgLogin('', false);
  await loadStatus();
  await go('/');
  avisarLigacao('Telegram', (state.status && state.status.accountTelegram) || '');
}

function switchLoginMode(m) {
  document.getElementById('modeQrBtn').classList.toggle('active', m === 'qr');
  document.getElementById('modePhBtn').classList.toggle('active', m === 'phone');
  document.getElementById('loginQrBox').style.display = m === 'qr' ? '' : 'none';
  document.getElementById('loginPhoneBox').style.display = m === 'phone' ? 'flex' : 'none';
}

function stopQrPolling() {
  if (state.qrPollTimer) { state.qrPollTimer.parar(); state.qrPollTimer = null; }
}

async function startQrLogin() {
  stopQrPolling();
  document.getElementById('authStatusMsg').textContent = tx('A gerar QR Code...');
  document.getElementById('twoFaWrap').style.display = 'none';
  try {
    const r = await api('/_api/auth/qr/start', { method: 'POST' });
    updateQrUi(r);
    state.qrPollTimer = repetirAte(async (v) => {
      try {
        const st = await api('/_api/auth/qr/status');
        if (v.vivo) updateQrUi(st);
      } catch {}
    }, 1500);
  } catch (e) {
    document.getElementById('authStatusMsg').textContent = tx('Erro: {}', tx(e.message));
  }
}

async function updateQrUi(st) {
  if (st.state !== 'preparing') state.qrPreparando = false;
  const box = document.getElementById('qrDisplay');
  const cancelBtn = document.getElementById('btnQrCancel');
  if (st.state === 'waiting') {
    cancelBtn.style.display = '';
    if (st.qrDataUrl) {
      document.getElementById('qrImg').src = st.qrDataUrl;
      box.style.display = 'flex';
      document.getElementById('authStatusMsg').textContent = tx('À espera que leia o QR no telemóvel...');
    }
  } else if (st.state === 'preparing') {
    state.qrPreparando = true;
    box.style.display = 'none';
    cancelBtn.style.display = 'none';
    document.getElementById('twoFaWrap').style.display = 'none';
    document.getElementById('authStatusMsg').textContent = tx('Sessão autenticada! A localizar ou criar o canal TeleDrive...');
  } else if (st.state === 'need_password') {
    stopQrPolling();
    box.style.display = 'none';
    cancelBtn.style.display = 'none';
    document.getElementById('twoFaWrap').style.display = '';
    document.getElementById('authStatusMsg').textContent = tx('QR aprovado! Introduza a palavra-passe 2FA do Telegram.');
  } else if (st.state === 'done') {
    stopQrPolling();
    box.style.display = 'none';
    cancelBtn.style.display = 'none';
    document.getElementById('twoFaWrap').style.display = 'none';
    await loginConcluido();
  } else if (st.state === 'error') {
    stopQrPolling();
    box.style.display = 'none';
    cancelBtn.style.display = 'none';
    document.getElementById('authStatusMsg').textContent = tx('Erro no login QR: {}', (st.error || tx('tente novamente')));
  }
}

async function cancelQrLogin() {
  stopQrPolling();
  await api('/_api/auth/qr/cancel', { method: 'POST' }).catch(() => {});
  document.getElementById('qrDisplay').style.display = 'none';
  document.getElementById('btnQrCancel').style.display = 'none';
  document.getElementById('authStatusMsg').textContent = '';
}

async function sendPhoneCode() {
  const phone = document.getElementById('inpPhone').value.trim();
  if (!phone) return;
  document.getElementById('authStatusMsg').textContent = tx('A enviar código...');
  try {
    const r = await api('/_api/auth/phone/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
    document.getElementById('phoneCodeWrap').style.display = '';
    document.getElementById('authStatusMsg').textContent = r.viaApp ? tx('Código enviado na app Telegram.') : tx('Código enviado por SMS.');
  } catch (e) { document.getElementById('authStatusMsg').textContent = tx('Erro: {}', tx(e.message)); }
}

async function confirmPhoneCode() {
  const code = document.getElementById('inpPhoneCode').value.trim();
  if (!code) return;
  document.getElementById('authStatusMsg').textContent = tx('A autenticar e a preparar o canal TeleDrive...');
  try {
    const r = await api('/_api/auth/phone/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    if (r.needPassword) {
      document.getElementById('twoFaWrap').style.display = '';
      document.getElementById('authStatusMsg').textContent = tx('Introduza a palavra-passe 2FA do Telegram.');
    } else {
      await loginConcluido();
    }
  } catch (e) { document.getElementById('authStatusMsg').textContent = tx('Erro: {}', tx(e.message)); }
}

async function submit2Fa() {
  const password = document.getElementById('inp2Fa').value;
  if (!password) return;
  document.getElementById('authStatusMsg').textContent = tx('A validar 2FA e a preparar o canal TeleDrive...');
  try {
    await api('/_api/auth/2fa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    document.getElementById('inp2Fa').value = '';
    document.getElementById('twoFaWrap').style.display = 'none';
    await loginConcluido();
  } catch (e) { document.getElementById('authStatusMsg').textContent = tx('Palavra-passe 2FA incorreta: {}', tx(e.message)); }
}

async function doLogout() {
  if (!confirm(tx('Terminar sessão no Telegram e desmontar o disco virtual?'))) return;
  try {
    await api('/_api/auth/logout', { method: 'POST' });
    toast(tx('Sessão terminada.'));
    await refreshSettings();
    await loadStatus();
    await loadList();
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}

const RATE_PRESETS = {
  padrao: { intervalMs: 50, burst: 10, workers: 8 },
  conservador: { intervalMs: 50, burst: 10, workers: 4 }
};
function applyRatePreset(nome) {
  const p = RATE_PRESETS[nome];
  if (!p) return;
  document.getElementById('inpRateMs').value = p.intervalMs;
  document.getElementById('inpRateBurst').value = p.burst;
  document.getElementById('inpRateWorkers').value = p.workers;
  toast(tx('Pré-definição "{}" aplicada — clica em Guardar para ativar.', (nome === 'padrao' ? tx('Padrão') : tx('Padrão conservador'))), 4200);
}
function onRateInputChanged() {
  document.getElementById('presetPadrao').checked = false;
  document.getElementById('presetConservador').checked = false;
}
function markRatePresetByValues(tr) {
  const iguais = (a, b) => Number(a.intervalMs) === Number(b.intervalMs) && Number(a.burst) === Number(b.burst) && Number(a.workers) === Number(b.workers);
  const pad = iguais(tr, RATE_PRESETS.padrao);
  const con = iguais(tr, RATE_PRESETS.conservador);
  document.getElementById('presetPadrao').checked = pad;
  document.getElementById('presetConservador').checked = !pad && con;
}

async function saveTelegramRate() {
  const telegramRate = {
    intervalMs: Number(document.getElementById('inpRateMs').value),
    burst: Number(document.getElementById('inpRateBurst').value),
    workers: Number(document.getElementById('inpRateWorkers').value),
  };
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telegramRate }) });
    toast(tx('Limites de taxa atualizados e aplicados em tempo real!'));
    await refreshSettings();
  } catch (e) { toast(tx('Erro: {}', tx(e.message))); }
}


// ---- Definições > Limites de Taxa: medir a velocidade de descarga do Telegram com 1, 2, 4 e 8 pedidos ----
