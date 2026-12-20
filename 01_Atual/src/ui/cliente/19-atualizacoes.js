/* Versões novas do Teldra (servidor: src/atualizacoes.js).
 * O servidor pergunta ao GitHub só no arranque; o painel lê o resultado em /_api/atualizacoes.
 * Com versão nova: pergunta (uma vez por arranque) se quer atualizar, com «Atualizar agora», «Mais tarde»
 * e «Ignorar esta versão»; fica também o selo ao lado de «Sobre» e o botão «Atualizar» no Sobre.
 * «Atualizar agora» descarrega o instalador certo e abre-o (Teldra instalado no Windows ou no Linux);
 * no modo portátil abre a página da versão no navegador. */

const atualizacoesEstado = { url: 'https://github.com/brunoricardobento/Teldra/releases/latest', ultima: '', ultimoEstado: null };
let _atualizarVigia = null;

/** Notas da release (Markdown do GitHub) em HTML simples e seguro: títulos, listas, negrito, código e
 * links (só para o GitHub). Tudo é escapado primeiro; nada do texto vira HTML por si. */
function notasVersaoHtml(t) {
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const linha = (x) => esc(x)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/!?\[([^\]]*)\]\((https:\/\/github\.com\/[^)\s"]*)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
  const out = [];
  let lista = false;
  for (const l of String(t || '').replace(/\r/g, '').split('\n')) {
    const m = /^\s*[-*+]\s+(.*)$/.exec(l);
    if (m) { if (!lista) { out.push('<ul>'); lista = true; } out.push('<li>' + linha(m[1]) + '</li>'); continue; }
    if (lista) { out.push('</ul>'); lista = false; }
    const h = /^#{1,6}\s*(.*)$/.exec(l);
    if (h) out.push('<h4>' + linha(h[1]) + '</h4>');
    else if (l.trim()) out.push('<p>' + linha(l) + '</p>');
  }
  if (lista) out.push('</ul>');
  return out.join('');
}

function mbAtual(b) {
  const n = Math.max(0, Number(b) || 0) / 1048576;
  try { return n.toLocaleString(typeof LOCALE === 'string' ? LOCALE : undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
  catch (_) { return n.toFixed(1); }
}

function desenharAtualizacoes(e) {
  if (!e) return;
  if (e.url) atualizacoesEstado.url = e.url;
  atualizacoesEstado.ultima = e.ultima || '';
  if (e.versaoAtual) atualizacoesEstado.ultimoEstado = e;
  const nova = !!e.novaDisponivel;
  const selo = document.getElementById('avisoVersao');
  if (selo) selo.hidden = !nova;
  const caixa = document.getElementById('sobreAtual');
  if (caixa) caixa.classList.toggle('nova', nova);
  const btnD = document.getElementById('btnDescarregarVersao');
  if (btnD) btnD.hidden = !nova;
  const btnP = document.getElementById('btnProcurarAtual');
  if (btnP) btnP.disabled = !!e.aVerificar;
  const txt = document.getElementById('sobreAtualTxt');
  if (txt) {
    if (e.aVerificar) txt.textContent = tx('A procurar…');
    else if (nova) txt.textContent = tx('Versão nova disponível: {} (tens a {}).', e.ultima, e.versaoAtual);
    else if (e.erro && e.verificadoEm) txt.textContent = tx('Não consegui contactar o GitHub. Tenta mais tarde.');
    else if (e.verificadoEm) txt.textContent = tx('O Teldra está atualizado (versão {}).', e.versaoAtual);
    else txt.textContent = tx('Ainda não procurei versões novas.');
  }
  const m = document.getElementById('atualizarModal');
  if (m && m.classList.contains('show')) desenharPerguntaAtualizar(e);
}

/** Conteúdo da janela «Versão nova»: pergunta, notas da versão e, depois de aceitar, o progresso. */
function desenharPerguntaAtualizar(e) {
  if (!e || !e.versaoAtual) return;
  const d = e.descarga || {};
  const fase = d.fase || '';
  const ocupado = fase === 'descarregar' || fase === 'instalar';
  const windows = e.plataforma === 'win32';
  // Como o aviso do TeleDrive: «Atualizar para X», instalada vs disponível, «Novidades» com as notas da release
  document.getElementById('atualizarTitulo').textContent = tx('Atualizar para {}', e.ultima);
  document.getElementById('atualizarTxt').textContent = tx('Instalada a {}, disponível a {}', e.versaoAtual, e.ultima);
  const notas = document.getElementById('atualizarNotas');
  notas.innerHTML = notasVersaoHtml(e.notas);
  notas.hidden = !e.notas || (!!fase && fase !== 'pronto');
  document.getElementById('atualizarNovidadesTit').hidden = notas.hidden;
  const como = document.getElementById('atualizarComo');
  if (!e.podeInstalar) como.textContent = tx('Vou abrir a página da versão nova no navegador, para descarregares o instalador.');
  else if (windows) como.textContent = tx('O Teldra descarrega o instalador e abre-o. O Windows pede autorização; durante a instalação o Teldra fecha-se e volta a abrir sozinho no fim.');
  else como.textContent = tx('O Teldra descarrega o pacote e instala-o. O sistema pede a palavra-passe de administrador; durante a instalação o Teldra fecha-se e volta a abrir sozinho no fim.');
  como.hidden = !!fase;
  const auto = document.getElementById('lblAtualizarAuto');
  auto.hidden = !e.podeInstalar || (!!fase && fase !== 'pronto');
  document.getElementById('chkAtualizarAuto').checked = !!e.descarregarAuto;
  if (fase === 'pronto') como.hidden = true;
  const prog = document.getElementById('atualizarProg');
  const ptxt = document.getElementById('atualizarProgTxt');
  const barra = document.getElementById('atualizarBarra');
  prog.hidden = !fase;
  if (fase === 'descarregar') {
    const pc = d.total ? Math.min(100, Math.round(d.recebidos * 100 / d.total)) : 0;
    barra.style.width = pc + '%';
    ptxt.textContent = tx('A descarregar: {} de {} MB ({}%)', mbAtual(d.recebidos), mbAtual(d.total), pc);
  } else if (fase === 'instalar') {
    barra.style.width = '100%';
    ptxt.textContent = windows
      ? tx('Instalador aberto. Aceita o pedido do Windows; o Teldra fecha-se e volta a abrir no fim da instalação.')
      : tx('A instalar. Escreve a palavra-passe de administrador na janela do sistema; o Teldra fecha-se e volta a abrir no fim.');
  } else if (fase === 'pronto') {
    barra.style.width = '100%';
    ptxt.textContent = tx('Já descarregada e verificada. Instala agora, ou fica para quando saíres do Teldra.');
  } else if (fase === 'aberto') {
    barra.style.width = '100%';
    ptxt.textContent = tx('O pacote abriu no instalador do sistema. Instala-o aí e depois volta a abrir o Teldra.');
  } else if (fase === 'erro') {
    barra.style.width = '0%';
    ptxt.textContent = tx('A atualização não foi feita: {}', (d.erro || tx('erro desconhecido')));
  }
  const sim = document.getElementById('btnAtualizarSim');
  // No Windows o instalador corre à parte: se for fechado sem instalar, pode abrir-se outra vez
  sim.hidden = fase === 'descarregar' || (fase === 'instalar' && !windows) || fase === 'aberto';
  sim.textContent = fase === 'erro' || fase === 'instalar' ? tx('Tentar outra vez') : (fase === 'pronto' ? tx('Instalar agora') : tx('Atualizar agora'));
  document.getElementById('btnAtualizarIgnorar').hidden = !!fase && fase !== 'pronto';
  const depois = document.getElementById('btnAtualizarDepois');
  depois.hidden = fase === 'descarregar';
  depois.textContent = fase === 'pronto' ? tx('Instalar ao sair') : (fase ? tx('Fechar') : tx('Mais tarde'));
  depois.title = fase === 'pronto' ? tx('Instala quando saíres do Teldra (com os discos já desmontados)') : tx('Volta a perguntar no próximo arranque');
  document.getElementById('btnAtualizarCancelar').hidden = fase !== 'descarregar';
  vigiarAtualizacao(ocupado);
}

/** Enquanto descarrega ou instala, o painel lê o progresso de segundo a segundo. */
function vigiarAtualizacao(ligar) {
  if (ligar && !_atualizarVigia) _atualizarVigia = setInterval(lerAtualizacoes, 1000);
  if (!ligar && _atualizarVigia) { clearInterval(_atualizarVigia); _atualizarVigia = null; }
}

function abrirPerguntaAtualizar() {
  const e = atualizacoesEstado.ultimoEstado;
  if (!e || !e.novaDisponivel) { openAbout(); return; }
  document.getElementById('atualizarModal').classList.add('show');
  desenharPerguntaAtualizar(e);
}

function fecharPerguntaAtualizar() {
  document.getElementById('atualizarModal').classList.remove('show');
  vigiarAtualizacao(false);
}

async function responderAtualizar(acao) {
  const e = atualizacoesEstado.ultimoEstado || {};
  const fase = (e.descarga && e.descarga.fase) || '';
  // Depois de aceitar, «Fechar»/✕ só esconde a janela (a descarga continua e o selo leva de volta a ela)
  if (acao !== 'atualizar' && fase && fase !== 'pronto') { fecharPerguntaAtualizar(); return; }
  if (acao === 'atualizar' && !e.podeInstalar) {
    // Portátil: não há instalador a correr, só a página da versão
    window.open(atualizacoesEstado.url, '_blank', 'noopener');
    fecharPerguntaAtualizar();
    acao = 'depois';
  } else if (acao !== 'atualizar') {
    fecharPerguntaAtualizar();
  }
  try {
    const r = await api('/_api/atualizacoes/responder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao }) });
    desenharAtualizacoes(r);
    if (acao === 'ignorar') toast(tx('Não volto a perguntar pela versão {}.', (r.ultima || e.ultima)));
    else if (acao === 'depois' && fase === 'pronto') toast(tx('A versão {} instala-se quando saíres do Teldra.', (r.ultima || e.ultima)), 5000);
    if (acao === 'atualizar') vigiarAtualizacao(true);
  } catch (err) { toast(tx('Erro: {}', tx(err.message)), 5000); }
}

async function cancelarAtualizar() {
  try { desenharAtualizacoes(await api('/_api/atualizacoes/cancelar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })); }
  catch (err) { toast(tx('Erro: {}', tx(err.message)), 5000); }
}

async function lerAtualizacoes() {
  try {
    const e = await api('/_api/atualizacoes');
    desenharAtualizacoes(e);
    return e;
  } catch (_) { return null; /* servidor a reiniciar (ou fechado pela instalação) */ }
}

async function procurarAtualizacoes() {
  desenharAtualizacoes({ aVerificar: true });
  try {
    desenharAtualizacoes(await api('/_api/atualizacoes/procurar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  } catch (e) {
    desenharAtualizacoes({ erro: e.message, verificadoEm: Date.now() });
  }
}

/** Sobre → «Atualizar»: a mesma janela da pergunta do arranque. */
function descarregarVersaoNova() { abrirPerguntaAtualizar(); }

/** «Descarregar atualizações automaticamente» (janela da versão nova e Definições: as duas caixas andam juntas). */
async function guardarDescarregarAuto(ligar) {
  for (const id of ['chkAtualizarAuto', 'chkAtualizacoesDescarregar']) { const c = document.getElementById(id); if (c) c.checked = !!ligar; }
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ atualizacoesDescarregar: !!ligar }) });
    toast(ligar ? tx('As versões novas passam a descarregar-se sozinhas; instalar continua a ser contigo.') : tx('As versões novas deixam de se descarregar sozinhas.'), 5000);
    lerAtualizacoes();
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
}

async function guardarAtualizacoesAuto(ligar) {
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ atualizacoesAuto: !!ligar }) });
    toast(ligar ? tx('Avisos de versões novas ligados.') : tx('Avisos de versões novas desligados.'));
    if (ligar) setTimeout(lerAtualizacoes, 5000);
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
}

// Só no arranque: o servidor pergunta ao GitHub uns segundos depois de abrir; o painel espera pelo resultado
// (no máximo 3 min) e, havendo versão nova ainda não respondida nem ignorada, pergunta se quer atualizar.
if (!new URLSearchParams(location.search).get('popup')) {
  let tentativas = 0;
  const esperarResultado = async () => {
    tentativas++;
    const e = await lerAtualizacoes();
    // Com a descarga automática em curso, espera que fique pronta (no máximo ~30 min) para perguntar
    const aDescarregar = e && e.descarga && e.descarga.auto && e.descarga.fase === 'descarregar';
    if (e && e.verificadoEm && !e.aVerificar && !aDescarregar) {
      if (e.perguntar) abrirPerguntaAtualizar();
      return;
    }
    if (tentativas < (aDescarregar ? 400 : 36)) setTimeout(esperarResultado, 5000);
  };
  setTimeout(esperarResultado, 4000);
}

/** Selo «Versão nova disponível»: abre a pergunta (ou o Sobre, se já não houver versão nova). */
function abrirSobreAtualizacoes() { abrirPerguntaAtualizar(); }
