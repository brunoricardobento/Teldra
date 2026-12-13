/* Versões novas do Teldra (servidor: src/atualizacoes.js).
 * O servidor pergunta ao GitHub no arranque e uma vez por dia; o painel lê o resultado em
 * /_api/atualizacoes. Com versão nova: um selo discreto ao lado de «Sobre» e, no Sobre, o botão
 * «Descarregar», que abre a página da release no navegador (o Teldra não instala nada sozinho). */

const atualizacoesEstado = { url: 'https://github.com/brunoricardobento/Teldra/releases/latest', ultima: '' };

function desenharAtualizacoes(e) {
  if (!e) return;
  if (e.url) atualizacoesEstado.url = e.url;
  atualizacoesEstado.ultima = e.ultima || '';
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
  if (!txt) return;
  if (e.aVerificar) txt.textContent = 'A procurar…';
  else if (nova) txt.textContent = 'Versão nova disponível: ' + e.ultima + ' (tens a ' + e.versaoAtual + ').';
  else if (e.erro && e.verificadoEm) txt.textContent = 'Não consegui contactar o GitHub. Tenta mais tarde.';
  else if (e.verificadoEm) txt.textContent = 'O Teldra está atualizado (versão ' + e.versaoAtual + ').';
  else txt.textContent = 'Ainda não procurei versões novas.';
}

async function lerAtualizacoes() {
  try { desenharAtualizacoes(await api('/_api/atualizacoes')); } catch (_) { /* servidor a reiniciar */ }
}

async function procurarAtualizacoes() {
  desenharAtualizacoes({ aVerificar: true });
  try {
    desenharAtualizacoes(await api('/_api/atualizacoes/procurar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  } catch (e) {
    desenharAtualizacoes({ erro: e.message, verificadoEm: Date.now() });
  }
}

function descarregarVersaoNova() {
  window.open(atualizacoesEstado.url, '_blank', 'noopener');
}

async function guardarAtualizacoesAuto(ligar) {
  try {
    await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ atualizacoesAuto: !!ligar }) });
    toast(ligar ? 'Avisos de versões novas ligados.' : 'Avisos de versões novas desligados.');
    if (ligar) setTimeout(lerAtualizacoes, 5000);
  } catch (e) { toast('Erro: ' + e.message, 5000); }
}

// O servidor faz a 1.ª consulta 20 s depois de arrancar; o painel lê o resultado e volta a ler de hora a hora.
if (!new URLSearchParams(location.search).get('popup')) {
  setTimeout(lerAtualizacoes, 25000);
  setInterval(lerAtualizacoes, 60 * 60 * 1000);
}

/** Selo «Versão nova disponível»: abre o Sobre, onde estão «Descarregar» e «Procurar atualizações». */
function abrirSobreAtualizacoes() { openAbout(); }
