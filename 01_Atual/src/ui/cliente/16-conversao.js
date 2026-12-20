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
  document.getElementById('conversaoMotivo').textContent = motivoVideo(p.motivo || '');
  document.getElementById('conversaoTamanho').textContent = p.tamanho ? bytesLegiveis(p.tamanho) : '';
  linhasFormatoConversao(p);
  document.getElementById('conversaoTodos').checked = false;
  document.getElementById('conversaoLembrar').checked = false;
  document.getElementById('conversaoGuardar').checked = !!p.guardar;
  document.getElementById('conversaoPasta').textContent = p.pastaMp4 || '';
  modal.classList.add('show');
}

/** Motivo do servidor (ex.: «H.264 nível 5.2», «contentor .avi», «HEVC (H.265), …») na língua do painel.
 * Só frases inteiras e moldes: os nomes de codecs ficam como estão. */
function motivoVideo(motivo) {
  return String(motivo || '').split(', ').map(function (x) { return I18N.traduzir(x, false); }).join(', ');
}

/** Nota quando o MP4 fica maior do que o original. */
function notaMaiorConversao(est) {
  if (!est || !est.maior) return '';
  return est.comprimeMelhor
    ? tx('O MP4 fica maior: o codec original comprime melhor do que o H.264, que é o que o Chromecast lê. Para o PC e o telemóvel, o original serve.')
    : tx('O MP4 fica maior do que o original: o H.264 precisa de mais espaço para a mesma qualidade.');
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
  if (p.formato) linha(tx('Codec exato'), p.formato);
  if (p.estimativa && p.estimativa.bytes) linha(tx('MP4 estimado'), '≈ ' + bytesLegiveis(p.estimativa.bytes));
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
    if (lembrar) toast(escolha === 'converter' ? tx('Daqui em diante, estes vídeos são convertidos para MP4 antes de enviar (muda nas Definições).') : tx('Daqui em diante, estes vídeos são enviados como estão (muda nas Definições).'), 6000);
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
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
        if (e.formato) detalhe += tx('\n\nCodec exato: {}', e.formato);
        if (e.estimativa && e.estimativa.bytes) detalhe += tx('\nMP4 estimado: ≈ {} (original: {})', bytesLegiveis(e.estimativa.bytes), bytesLegiveis(e.tamanho || 0));
        const nota = notaMaiorConversao(e.estimativa);
        if (nota) detalhe += '\n' + nota;
        if (e.compativel) detalhe += tx('\nEste vídeo já passa no Chromecast e nas TVs; converter não é preciso.');
      }
    } catch (err) {}
  }
  const ok = confirm(tx('{}\n\nO Teldra baixa o vídeo, converte-o neste PC para H.264 (a TV, o Chromecast e os telemóveis passam a mostrar a imagem) e envia o MP4 para a mesma pasta. O original vai para a Reciclagem.\n\n{}\n\nPode demorar (minutos por vídeo, conforme o PC) e usa muito o processador.', ((n === 1 ? tx('Converter «{}» para MP4?', paths[0].split('/').pop()) : tx('Converter {} vídeos para MP4?', n)) + detalhe), (g.modo === 'pasta' ? tx('Fica também uma cópia do MP4 neste PC, em {}.', g.pasta || '') : tx('O MP4 não fica neste PC (para ficar com uma cópia, muda nas Definições > Cache).'))));
  if (!ok) return;
  try {
    await api('/_api/conversao/converter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }) });
    toast(n === 1 ? tx('A converter para MP4… (acompanha na caixa das transferências)') : tx('A converter {} vídeos para MP4… (acompanha na caixa das transferências)', n), 6000);
  } catch (e) { toast(tx('Erro: {}', tx(e.message)), 5000); }
}
