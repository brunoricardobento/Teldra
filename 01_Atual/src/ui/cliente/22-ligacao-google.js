/* Ligação real à conta Google Drive (servidor: PonteGoogleDrive.estado()).
 * Ter a conta guardada não chega: a Google pode recusar a chave (trocada ou apagada) ou a sessão (terminada,
 * revogada). O painel continuava a mostrar a lista guardada neste PC, como se estivesse ligado. Aqui diz-se
 * claramente que não há ligação, com «Ligar novamente» e «Desativar temporariamente». */

function ligacaoGoogle() { return (state.status && state.status.gdriveLigacao) || { estado: '' }; }
function googleRecusado() { return ligacaoGoogle().estado === 'recusado'; }
function googlePausado() { return ligacaoGoogle().estado === 'pausado'; }

function motivoGoogle(l) {
  return l.motivo === 'chave'
    ? tx('A Google recusou a chave (Client ID ou Client Secret) guardada no Teldra.')
    : tx('A sessão da conta Google terminou ou foi revogada.');
}

/** Faixa por cima da lista: enquanto a Google recusar a conta, e se o Google Drive estiver desativado. */
function desenharAvisoGoogle() {
  const el = document.getElementById('avisoGoogle');
  if (!el) return;
  const l = ligacaoGoogle();
  const recusado = l.estado === 'recusado', pausado = l.estado === 'pausado';
  el.hidden = !recusado && !pausado;
  el.classList.toggle('pausado', pausado);
  if (el.hidden) { el.innerHTML = ''; el.dataset.chave = ''; return; }
  const chave = [l.estado, l.motivo, l.email].join('|');
  if (el.dataset.chave === chave) return; // não refazer os botões debaixo do rato
  el.dataset.chave = chave;
  el.innerHTML = recusado
    ? `<div class="ag-txt"><b>${txH('⚠️ Google Drive sem ligação')}</b><span>${esc(motivoGoogle(l))} ${txH('A lista de ficheiros é a última cópia guardada neste PC: não dá para abrir, enviar nem alterar nada no Google Drive.')}</span></div>`
      + `<div class="ag-bts"><button class="btn primary sm" onclick="religarGoogle()">${txH('Ligar novamente')}</button><button class="btn sm" onclick="pausarGoogle(true)">${txH('Desativar temporariamente')}</button></div>`
    : `<div class="ag-txt"><span>${txH('⏸ Google Drive desativado: os ficheiros não aparecem no painel nem no explorador. A conta continua guardada.')}</span></div>`
      + `<div class="ag-bts"><button class="btn sm" onclick="pausarGoogle(false)">${txH('Reativar')}</button></div>`;
}

/** Chave recusada: é preciso guardar a chave nova antes do login. Sessão terminada: abre logo o login da Google. */
async function religarGoogle() {
  const l = ligacaoGoogle();
  if (l.clientSource !== 'rclone' && l.motivo !== 'chave') return startGdriveOAuth();
  await openSettings('gdrive');
  if (l.clientSource === 'rclone') return startGdriveQuick();
  document.getElementById('inpGdJson')?.focus();
  toast(tx('Importe o JSON novo ou cole o conteúdo dele e carregue em «Entrar com Google».'), 9000);
}

async function pausarGoogle(pausar) {
  try {
    const r = await emCurso(pausar ? tx('A desativar o Google Drive…') : tx('A verificar a ligação ao Google Drive…'), function () {
      return api('/_api/gdrive/pausar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pausar: pausar }) });
    }, 'gdrive-pausa');
    if (!pausar && r.ok) state.uiSources.gdrive = true;
    await loadStatus();
    if (document.getElementById('settingsModal').classList.contains('show')) { try { await refreshSettings(); } catch (e) {} }
    if (!r.ok) {
      const v = await escolher(tx('Google Drive sem ligação'), motivoGoogle(r.ligacao) + ' ' + tx('Continua desativado até ligar a conta outra vez.'),
        [{ texto: tx('Agora não'), valor: '' }, { texto: tx('Ligar novamente'), valor: 'ligar', principal: true }]);
      if (v === 'ligar') await religarGoogle();
      return;
    }
    toast(pausar ? tx('Google Drive desativado.') : tx('Google Drive reativado.'));
    await go('/');
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 6000); }
}

/** Chamado a cada leitura das transferências: o painel muda sozinho quando a ligação cai ou volta. */
async function vigiarLigacaoGoogle(l) {
  if (!l || !state.status) return;
  const antes = ligacaoGoogle();
  if (antes.estado === l.estado && antes.motivo === l.motivo) return;
  state.status.gdriveLigacao = l;
  try { await loadStatus(); } catch (e) {}
  if (document.getElementById('settingsModal')?.classList.contains('show')) { try { await refreshSettings(); } catch (e) {} }
}

/** Linha da caixa de envios: cópias paradas à espera da conta Google. */
function linhaEnviosGoogle(p) {
  const n = googleRecusado() ? (p.fila || []).filter(function (f) { return f.disco === 'Google Drive'; }).length : 0;
  if (!n) return '';
  const txt = n === 1 ? tx('⏸ {} ficheiro parado: o Google Drive está sem ligação', n) : tx('⏸ {} ficheiros parados: o Google Drive está sem ligação', n);
  const det = tx('A cópia fica guardada neste PC e segue sozinha quando a conta voltar a estar ligada.');
  return `<div class="tray-flood ativo tray-pend" title="${esc(det)}"><span class="tray-nome">${esc(txt)}</span><span class="tray-pend-bts"><button class="tray-bt" onclick="event.stopPropagation();religarGoogle()">${txH('Ligar novamente')}</button></span></div>`;
}
