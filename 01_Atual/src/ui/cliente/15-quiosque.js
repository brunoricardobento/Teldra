// ==================== TELDRA LIVE (MODO QUIOSQUE): REDE WI-FI E ENERGIA DO PC ====================
// No Teldra Live o PC só mostra o painel, sem ambiente de trabalho. O botão ⏻ abre esta janela,
// com a rede Wi-Fi e Desligar/Reiniciar o PC, em vez de sair do Teldra.
var _emQuiosque = false;
var _redesWifi = [];

async function iniciarQuiosque() {
  if (document.body.classList.contains('standalone-win')) return;
  let s;
  try { s = await api('/_api/settings'); } catch { return; }
  if (!s || !s.quiosque) return;
  _emQuiosque = true;
  document.body.classList.add('quiosque');
  const b = document.getElementById('btnSair');
  if (b) {
    b.onclick = abrirQuiosque;
    b.title = 'Rede Wi-Fi e desligar o PC';
    b.setAttribute('aria-label', 'Rede Wi-Fi e desligar o PC');
  }
  // Sem internet: abre logo a escolha da rede
  try {
    const r = await api('/_api/quiosque/wifi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ procurar: false }) });
    if (!r.internet) abrirQuiosque();
  } catch {}
}

function abrirQuiosque() {
  document.getElementById('quiosqueModal').classList.add('show');
  procurarRedesWifi();
}
function fecharQuiosque() {
  document.getElementById('quiosqueModal').classList.remove('show');
}

async function procurarRedesWifi() {
  const lista = document.getElementById('quiosqueRedes');
  const est = document.getElementById('quiosqueEstado');
  lista.innerHTML = '<div class="quiosque-vazio">A procurar redes… <b>Aguarde…</b></div>';
  let r;
  try {
    r = await api('/_api/quiosque/wifi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  } catch (e) {
    lista.innerHTML = '<div class="quiosque-vazio">Não consegui ler as redes: ' + esc(e.message) + '</div>';
    return;
  }
  est.textContent = r.internet ? 'Ligado à internet.' : 'Sem ligação à internet.';
  est.classList.toggle('ok', !!r.internet);
  _redesWifi = r.redes || [];
  if (!r.wifiLigado) { lista.innerHTML = '<div class="quiosque-vazio">O Wi-Fi deste PC está desligado.</div>'; return; }
  if (!_redesWifi.length) { lista.innerHTML = '<div class="quiosque-vazio">Não encontrei redes Wi-Fi. Com cabo de rede não é preciso escolher nada.</div>'; return; }
  lista.innerHTML = _redesWifi.map(function (w, i) {
    return '<button class="quiosque-rede' + (w.ligada ? ' ligada' : '') + '" onclick="escolherRedeWifi(' + i + ')">'
      + '<span class="quiosque-sinal">' + (w.sinal >= 67 ? '▂▄▆█' : w.sinal >= 34 ? '▂▄▆' : '▂▄') + '</span>'
      + '<span class="quiosque-nome" translate="no">' + esc(w.ssid) + '</span>'
      + '<span class="quiosque-info">' + (w.ligada ? 'Rede ligada' : (w.segura ? '🔒' : 'Rede aberta')) + '</span></button>';
  }).join('');
}

async function escolherRedeWifi(i) {
  const w = _redesWifi[i];
  if (!w || w.ligada) return;
  let senha = '';
  if (w.segura) {
    senha = prompt('Palavra-passe da rede «' + w.ssid + '»:');
    if (senha === null) return;
  }
  try {
    await emCurso('A ligar à rede «' + w.ssid + '»…', function () {
      return api('/_api/quiosque/wifi/ligar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ssid: w.ssid, senha: senha }) });
    }, 'quiosque-wifi');
    toast('Ligado à rede «' + w.ssid + '».', 4000);
  } catch (e) {
    toast('Erro: ' + e.message, 7000);
  }
  procurarRedesWifi();
}

async function energiaDoPc(acao) {
  const reiniciar = acao === 'reiniciar';
  if (!confirm(reiniciar
    ? 'Reiniciar o PC?\n\nTransferências a decorrer são interrompidas.'
    : 'Desligar o PC?\n\nTransferências a decorrer são interrompidas.')) return;
  mostrarAvisoServidor('⏻', reiniciar ? 'A reiniciar o PC…' : 'A desligar o PC…', 'A desmontar os discos virtuais.');
  try { await api('/_api/quiosque/energia', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: reiniciar ? 'reiniciar' : 'desligar' }) }); }
  catch (e) { document.getElementById('avisoServidor').classList.remove('show'); toast('Erro: ' + e.message, 7000); }
}

iniciarQuiosque();
