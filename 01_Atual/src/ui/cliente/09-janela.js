// ==================== JANELA DO PAINEL: LIGAÇÃO VIVA, ESC, REINICIAR E SAIR ====================
// O servidor sabe que o painel está aberto por esta ligação (EventSource). Quando
// a última janela fecha, fica na bandeja ou sai, conforme as Definições.
var _ligacaoJanela = null;
var _aReiniciar = false;

function mostrarAvisoServidor(ico, titulo, texto) {
  document.getElementById('avisoServidorIco').textContent = ico;
  document.getElementById('avisoServidorTit').textContent = titulo;
  document.getElementById('avisoServidorTxt').textContent = texto;
  document.getElementById('avisoServidor').classList.add('show');
}

function ligarJanelaViva() {
  if (document.body.classList.contains('standalone-win') || typeof EventSource === 'undefined') return;
  try {
    _ligacaoJanela = new EventSource('/_api/janela/vivo');
    _ligacaoJanela.addEventListener('focar', function () { try { window.focus(); } catch {} });
    _ligacaoJanela.addEventListener('reiniciar', function () {
      if (!_aReiniciar) { _aReiniciar = true; esperarServidorEVoltar(); }
    });
    _ligacaoJanela.addEventListener('sair', function () {
      mostrarAvisoServidor('⏻', tx('O Teldra foi desligado'), tx('Os discos virtuais foram desmontados. Pode fechar esta janela.'));
      try { _ligacaoJanela.close(); } catch {}
      // O servidor fecha a janela pelo perfil do navegador. Se o painel abriu noutro navegador (ex.: o
      // padrão do sistema, no Linux sem Chromium), tenta fechar-se ele próprio; se o navegador recusar, fica o aviso.
      setTimeout(function () { try { window.close(); } catch {} }, 800);
    });
  } catch {}
}

// Depois de reiniciar: espera que o servidor responda outra vez e recarrega a página.
async function esperarServidorEVoltar() {
  mostrarAvisoServidor('⟳', tx('A reiniciar o servidor…'), tx('A desmontar e voltar a montar os discos. O painel volta sozinho dentro de segundos.'));
  try { if (_ligacaoJanela) _ligacaoJanela.close(); } catch {}
  // O servidor antigo continua a responder enquanto desmonta os discos (num PC ocupado, vários segundos).
  // Recarregar nessa altura dava «127.0.0.1 recusou-se a ligar» quando ele fechava: só se recarrega
  // quando responder o servidor NOVO (outro «arranque»).
  let antigo = null, respondeu = false, caiu = false;
  try { const r0 = await fetch('/_api/status', { cache: 'no-store' }); if (r0.ok) { respondeu = true; antigo = (await r0.json()).arranque || null; } } catch {}
  await new Promise(function (r) { setTimeout(r, 1500); });
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch('/_api/status', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json().catch(function () { return {}; });
        // Sem «arranque» (versão antiga ainda a correr): espera que o antigo caia pelo menos uma vez
        if (antigo ? (d.arranque && d.arranque !== antigo) : (!respondeu || caiu)) { location.reload(); return; }
      } else caiu = true;
    } catch { caiu = true; }
    await new Promise(function (r) { setTimeout(r, 1000); });
  }
  mostrarAvisoServidor('⚠️', tx('O servidor não voltou'), tx('Abra o Teldra pelo atalho Iniciar-Teldra. Os detalhes ficam em dados/servidor-err.log.'));
}

async function reiniciarTeldra() {
  if (!confirm(tx('Reiniciar o servidor Teldra?\n\nOs discos virtuais são desmontados e voltam a montar. Transferências a decorrer são interrompidas.'))) return;
  _aReiniciar = true;
  try { await api('/_api/servidor/reiniciar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
  catch (e) { _aReiniciar = false; toast(tx('Erro: {}', tx(e.message)), 6000); return; }
  esperarServidorEVoltar();
}

async function sairDaTeldra() {
  if (!confirm(tx('Sair do Teldra?\n\nOs discos virtuais são desmontados, o painel fecha e o servidor desliga-se. Para voltar, use o atalho Iniciar-Teldra.'))) return;
  mostrarAvisoServidor('⏻', tx('A sair do Teldra…'), tx('A desmontar os discos virtuais e a desligar o servidor.'));
  try { await api('/_api/servidor/sair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origem: tx('botão ⏻ do painel') }) }); }
  catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
}

// Esc sem nada aberto: fecha o painel. Numa janela solta (editor/visualizador) fecha só essa.
async function fecharPainel() {
  if (document.body.classList.contains('standalone-win')) { window.close(); return; }
  try { await api('/_api/janela/fechar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch {}
  // Se o painel estiver num separador normal do navegador (sem janela própria), tenta fechá-lo.
  setTimeout(function () { try { window.close(); } catch {} }, 1500);
}

ligarJanelaViva();
