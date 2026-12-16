/* Definições > Telegram > Proxy — igual à app Android: servidores guardados, colar um link
 * (tg://proxy, t.me/socks…), escolher um e ligar «Encaminhar por um proxy».
 * O servidor (src/proxy.js) religa o Telegram logo, sem reiniciar o Teldra. Só o Telegram usa o proxy. */

const proxyUi = { estado: null, editarId: '', testes: {} };

const PROXY_TIPO_NOME = { socks5: 'SOCKS5', mtproto: 'MTProto', http: 'HTTP' };
const PROXY_TESTE_TXT = {
  'a-testar': '⏳ A testar…',
  respondeu: '✅ O Telegram respondeu',
  acessivel: '⚠️ Servidor acessível, mas o Telegram não respondeu por ele',
  'acessivel-sem-chave': '⚠️ Servidor acessível; guarda a chave da API para um teste completo',
  'sem-resposta': '❌ Sem resposta deste servidor',
};

function desenharProxy(p) {
  if (!p) return;
  proxyUi.estado = p;
  const chk = document.getElementById('chkProxyLigado');
  if (!chk) return;
  chk.checked = !!p.ligado;
  const txt = document.getElementById('txtProxyLigado');
  txt.textContent = !p.servidores.length
    ? 'Guarda um servidor abaixo para ligar esta opção'
    : p.ligado ? 'O Telegram liga-se pelo servidor escolhido' : 'O Telegram liga-se diretamente';
  const lista = document.getElementById('listaProxies');
  if (!p.servidores.length) {
    lista.innerHTML = '<div style="font-size:12.5px"><b>Nenhum proxy guardado</b><div style="color:var(--muted)">Adiciona um ou cola o link que partilharam contigo</div></div>';
    return;
  }
  lista.innerHTML = p.servidores.map((s) => {
    const nome = s.nome || (s.host + ':' + s.porta);
    const teste = proxyUi.testes[s.id] ? '<div style="font-size:11.5px;color:var(--muted)">' + esc(PROXY_TESTE_TXT[proxyUi.testes[s.id]] || '') + '</div>' : '';
    return '<div style="display:flex;gap:8px;align-items:center;border:1px solid var(--border);border-radius:8px;padding:7px 9px">'
      + '<input type="radio" name="proxyAtivo" style="accent-color:var(--accent)" ' + (s.id === p.ativo ? 'checked ' : '')
      + 'onchange="proxyEscolher(\'' + esc(s.id) + '\')" title="Usar este servidor">'
      + '<div style="flex:1;min-width:0"><div translate="no" style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><b>' + esc(nome) + '</b></div>'
      + '<div translate="no" style="font-size:11.5px;color:var(--muted)">' + esc(PROXY_TIPO_NOME[s.tipo] || s.tipo) + ' · ' + esc(s.host) + ':' + s.porta + '</div>' + teste + '</div>'
      + '<button class="btn sm" onclick="proxyTestar(\'' + esc(s.id) + '\')">Testar</button>'
      + '<button class="btn sm" onclick="proxyAbrirForm(\'' + esc(s.id) + '\')">Editar</button>'
      + '<button class="btn sm danger" onclick="proxyApagar(\'' + esc(s.id) + '\')">Eliminar</button>'
      + '</div>';
  }).join('');
}

async function proxyPedir(corpo) {
  const pedir = () => api('/_api/proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  // Mudar o proxy religa o Telegram: o aviso «Aguarde…» fica até o servidor acabar.
  const r = corpo.acao === 'testar' ? await pedir() : await emCurso('A aplicar o proxy…', pedir, 'proxy');
  desenharProxy(r);
  if (r.religado === 'ok') toast(r.ligado ? 'O Telegram já está ligado pelo proxy.' : 'O Telegram já está ligado diretamente.');
  else if (r.religado === 'a-tentar') toast('⚠️ O Telegram ainda não respondeu por este caminho; o Teldra continua a tentar.', 6000);
  else if (r.religado === 'erro') toast('⚠️ Não foi possível religar o Telegram: ' + (r.erroReligar || ''), 6000);
  return r;
}

async function proxyLigar(ligado) {
  try {
    await proxyPedir({ acao: 'ligar', ligado });
  } catch (e) {
    document.getElementById('chkProxyLigado').checked = false;
    toast('⚠️ ' + e.message);
  }
}

async function proxyEscolher(id) {
  try {
    await proxyPedir({ acao: 'escolher', id });
  } catch (e) { toast('⚠️ ' + e.message); }
}

async function proxyApagar(id) {
  const s = (proxyUi.estado?.servidores || []).find((x) => x.id === id);
  if (!s) return;
  if (!confirm('Eliminar este proxy?\n' + (s.nome || (s.host + ':' + s.porta)) + ' sai da lista.')) return;
  try { await proxyPedir({ acao: 'apagar', id }); } catch (e) { toast('⚠️ ' + e.message); }
}

async function proxyTestar(id) {
  proxyUi.testes[id] = 'a-testar';
  desenharProxy(proxyUi.estado);
  try {
    const r = await proxyPedir({ acao: 'testar', id });
    proxyUi.testes[id] = r.teste;
  } catch (e) { delete proxyUi.testes[id]; toast('⚠️ ' + e.message); }
  desenharProxy(proxyUi.estado);
}

function proxyFecharCaixas() {
  document.getElementById('proxyForm').style.display = 'none';
  document.getElementById('proxyLinkCaixa').style.display = 'none';
  document.getElementById('txtProxyTesteForm').textContent = '';
  proxyUi.editarId = '';
}

function proxyAbrirLink() {
  proxyFecharCaixas();
  document.getElementById('proxyLinkCaixa').style.display = 'flex';
  const inp = document.getElementById('inpProxyLink');
  inp.value = '';
  inp.focus();
}

async function proxyImportar() {
  const link = document.getElementById('inpProxyLink').value.trim();
  if (!link) return;
  try {
    const r = await proxyPedir({ acao: 'importar', link });
    proxyFecharCaixas();
    toast('Guardado: ' + r.guardado);
  } catch (e) { toast('⚠️ ' + e.message); }
}

function proxyTipoMudou() {
  const mt = document.getElementById('selProxyTipo').value === 'mtproto';
  document.getElementById('proxyCampoSegredo').style.display = mt ? '' : 'none';
  document.getElementById('proxyCamposLogin').style.display = mt ? 'none' : 'flex';
}

function proxyAbrirForm(id) {
  proxyFecharCaixas();
  const s = id ? (proxyUi.estado?.servidores || []).find((x) => x.id === id) : null;
  proxyUi.editarId = s ? s.id : '';
  document.getElementById('selProxyTipo').value = s ? s.tipo : 'socks5';
  document.getElementById('inpProxyNome').value = s ? s.nome || '' : '';
  document.getElementById('inpProxyHost').value = s ? s.host : '';
  document.getElementById('inpProxyPorta').value = s ? s.porta : '';
  document.getElementById('inpProxyUtil').value = s ? s.utilizador || '' : '';
  document.getElementById('inpProxySenha').value = s ? s.senha || '' : '';
  document.getElementById('inpProxySegredo').value = s ? s.segredo || '' : '';
  proxyTipoMudou();
  document.getElementById('proxyForm').style.display = 'flex';
  document.getElementById('inpProxyHost').focus();
}

function proxyLerForm() {
  return {
    id: proxyUi.editarId || undefined,
    tipo: document.getElementById('selProxyTipo').value,
    nome: document.getElementById('inpProxyNome').value,
    host: document.getElementById('inpProxyHost').value,
    porta: Number(document.getElementById('inpProxyPorta').value),
    utilizador: document.getElementById('inpProxyUtil').value,
    senha: document.getElementById('inpProxySenha').value,
    segredo: document.getElementById('inpProxySegredo').value,
  };
}

async function proxyGuardarForm() {
  try {
    await proxyPedir({ acao: 'guardar', servidor: proxyLerForm() });
    proxyFecharCaixas();
  } catch (e) { toast('⚠️ ' + e.message); }
}

async function proxyTestarForm() {
  const lbl = document.getElementById('txtProxyTesteForm');
  lbl.textContent = PROXY_TESTE_TXT['a-testar'];
  try {
    const r = await proxyPedir({ acao: 'testar', servidor: proxyLerForm() });
    lbl.textContent = PROXY_TESTE_TXT[r.teste] || '';
  } catch (e) { lbl.textContent = '⚠️ ' + e.message; }
}
