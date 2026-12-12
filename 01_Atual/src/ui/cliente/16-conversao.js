/* Vídeos que a TV, o Chromecast e os telemóveis não conseguem mostrar (Xvid/DivX em .avi,
 * WMV, MPEG-2…). Ao enviar, o servidor pergunta aqui: converter para MP4 antes de enviar,
 * ou enviar assim. Ver src/conversao-video.js. Também o «Converter para MP4» do menu. */
const conversaoUi = { atual: null, vistos: new Set() };

function mostrarPerguntasConversao(lista) {
  const modal = document.getElementById('conversaoModal');
  if (!modal) return;
  if (!lista.length) {
    if (conversaoUi.atual) { conversaoUi.atual = null; closeModal('conversaoModal'); }
    return;
  }
  const p = lista[0];
  document.getElementById('conversaoTodosBox').style.display = lista.length > 1 ? 'flex' : 'none';
  document.getElementById('conversaoTodosN').textContent = lista.length > 1 ? '(' + lista.length + ')' : '';
  if (conversaoUi.atual && conversaoUi.atual.id === p.id && modal.classList.contains('show')) return;
  conversaoUi.atual = p;
  document.getElementById('conversaoNome').textContent = p.nome;
  document.getElementById('conversaoMotivo').textContent = p.motivo || '';
  document.getElementById('conversaoTamanho').textContent = p.tamanho ? bytesLegiveis(p.tamanho) : '';
  linhasFormatoConversao(p);
  document.getElementById('conversaoTodos').checked = false;
  document.getElementById('conversaoLembrar').checked = false;
  document.getElementById('conversaoGuardar').checked = !!p.guardar;
  document.getElementById('conversaoPasta').textContent = p.pastaMp4 || '';
  modal.classList.add('show');
}

/** Nota quando o MP4 fica maior do que o original. */
function notaMaiorConversao(est) {
  if (!est || !est.maior) return '';
  return est.comprimeMelhor
    ? 'O MP4 fica maior: o codec original comprime melhor do que o H.264, que é o que o Chromecast lê. Para o PC e o telemóvel, o original serve.'
    : 'O MP4 fica maior do que o original: o H.264 precisa de mais espaço para a mesma qualidade.';
}

/** Na pergunta: formato exato (ex.: «HEVC (H.265) · 10 bits · 1080p · MP4»), MP4 estimado e a nota. */
function linhasFormatoConversao(p) {
  const tam = document.getElementById('conversaoTamanho');
  const linhaTam = tam && tam.closest('.conflito-lado');
  if (!linhaTam) return;
  let box = document.getElementById('conversaoExtra');
  if (!box) {
    box = document.createElement('div');
    box.id = 'conversaoExtra';
    linhaTam.insertAdjacentElement('afterend', box);
  }
  box.innerHTML = '';
  const linha = (rotulo, valor) => {
    const d = document.createElement('div');
    d.className = 'conflito-lado';
    const s = document.createElement('span'); s.textContent = rotulo;
    const b = document.createElement('b'); b.textContent = valor; b.setAttribute('translate', 'no');
    d.append(s, b); box.append(d);
  };
  if (p.formato) linha('Codec exato', p.formato);
  if (p.estimativa && p.estimativa.bytes) linha('MP4 estimado', '≈ ' + bytesLegiveis(p.estimativa.bytes));
  const nota = notaMaiorConversao(p.estimativa);
  if (nota) {
    const n = document.createElement('div');
    n.className = 'hint';
    n.style.margin = '6px 0';
    n.textContent = nota;
    box.append(n);
  }
}

async function responderConversao(escolha) {
  const p = conversaoUi.atual;
  if (!p) return closeModal('conversaoModal');
  const todos = document.getElementById('conversaoTodos').checked;
  const lembrar = document.getElementById('conversaoLembrar').checked;
  const guardar = escolha === 'converter' && document.getElementById('conversaoGuardar').checked;
  conversaoUi.atual = null;
  closeModal('conversaoModal');
  try {
    await api('/_api/conversao/responder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id, escolha, todos, lembrar, guardar }) });
    if (lembrar) toast(escolha === 'converter' ? 'Daqui em diante, estes vídeos são convertidos para MP4 antes de enviar (muda nas Definições).' : 'Daqui em diante, estes vídeos são enviados como estão (muda nas Definições).', 6000);
  } catch (e) { toast('Erro: ' + e.message, 5000); }
  try { lerTransferencias(); } catch (e) {}
}

async function converterParaMp4(paths) {
  if (!paths || !paths.length) return;
  const n = paths.length;
  const g = (state.settings && state.settings.conversaoGuardar) || {};
  // Um vídeo: mostra o codec exato e o tamanho estimado do MP4 antes de confirmar.
  let detalhe = '';
  if (n === 1) {
    try {
      const e = await api('/_api/conversao/estimar?path=' + encodeURIComponent(paths[0]));
      if (e && e.ok) {
        if (e.formato) detalhe += '\n\n' + 'Codec exato: {}'.replace('{}', e.formato);
        if (e.estimativa && e.estimativa.bytes) detalhe += '\n' + 'MP4 estimado: ≈ {} (original: {})'.replace('{}', bytesLegiveis(e.estimativa.bytes)).replace('{}', bytesLegiveis(e.tamanho || 0));
        const nota = notaMaiorConversao(e.estimativa);
        if (nota) detalhe += '\n' + nota;
        if (e.compativel) detalhe += '\n' + 'Este vídeo já passa no Chromecast e nas TVs; converter não é preciso.';
      }
    } catch (err) {}
  }
  const ok = confirm((n === 1 ? 'Converter «' + paths[0].split('/').pop() + '» para MP4?' : 'Converter ' + n + ' vídeos para MP4?')
    + detalhe
    + '\n\nO Teldra baixa o vídeo, converte-o neste PC para H.264 (a TV, o Chromecast e os telemóveis passam a mostrar a imagem) e envia o MP4 para a mesma pasta. O original vai para a Reciclagem.'
    + '\n\n' + (g.modo === 'pasta' ? 'Fica também uma cópia do MP4 neste PC, em {}.'.replace('{}', g.pasta || '') : 'O MP4 não fica neste PC (para ficar com uma cópia, muda nas Definições > Cache).')
    + '\n\nPode demorar (minutos por vídeo, conforme o PC) e usa muito o processador.');
  if (!ok) return;
  try {
    await api('/_api/conversao/converter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }) });
    toast(n === 1 ? 'A converter para MP4… (acompanha na caixa das transferências)' : 'A converter ' + n + ' vídeos para MP4… (acompanha na caixa das transferências)', 6000);
  } catch (e) { toast('Erro: ' + e.message, 5000); }
}
