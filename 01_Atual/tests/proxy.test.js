// Proxy do Telegram (Definições > Telegram > Proxy), igual à app Android: links, validação,
// opções do gramJS, túnel HTTP, teste sem chave e ligação ao servidor e ao painel.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const px = require('../src/proxy');

const raiz = path.join(__dirname, '..');
const ler = (f) => fs.readFileSync(path.join(raiz, f), 'utf8');
const HEX = '0123456789abcdef0123456789abcdef';

(async () => {
  // ---- Links partilhados ----
  assert.deepStrictEqual(px.lerLinkProxy(`tg://proxy?server=1.2.3.4&port=443&secret=${HEX}`),
    { tipo: 'mtproto', host: '1.2.3.4', porta: 443, segredo: HEX });
  assert.deepStrictEqual(px.lerLinkProxy(`https://t.me/proxy?server=px.exemplo.com&port=8443&secret=dd${HEX}`),
    { tipo: 'mtproto', host: 'px.exemplo.com', porta: 8443, segredo: 'dd' + HEX });
  assert.deepStrictEqual(px.lerLinkProxy('tg://socks?server=10.0.0.1&port=1080&user=ana&pass=a%20b%2Bc'),
    { tipo: 'socks5', host: '10.0.0.1', porta: 1080, utilizador: 'ana', senha: 'a b+c' });
  assert.deepStrictEqual(px.lerLinkProxy('  https://t.me/socks?server=s&port=1080  '),
    { tipo: 'socks5', host: 's', porta: 1080, utilizador: '', senha: '' });
  assert.strictEqual(px.lerLinkProxy('https://t.me/proxy?server=1.2.3.4&port=443'), null, 'MTProto sem segredo');
  assert.strictEqual(px.lerLinkProxy('tg://proxy?server=1.2.3.4&port=70000&secret=' + HEX), null, 'porta fora');
  assert.strictEqual(px.lerLinkProxy('https://exemplo.com/proxy?server=a&port=1'), null, 'outro site');
  assert.strictEqual(px.lerLinkProxy('não é um link'), null);
  assert.strictEqual(px.lerLinkProxy('tg://resolve?domain=x'), null);

  // ---- Segredos MTProto: hex, base64url, dd; ee (fake TLS) recusado com explicação ----
  assert.strictEqual(px.segredoHex(HEX.toUpperCase()), HEX);
  assert.strictEqual(px.segredoHex(Buffer.from(HEX, 'hex').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')), HEX);
  assert.strictEqual(px.segredoHex('dd' + HEX), 'dd' + HEX);
  assert.throws(() => px.segredoHex('ee' + HEX + '676f6f676c652e636f6d'), /fake TLS/);
  assert.throws(() => px.segredoHex('abc'), /não é válido/);
  assert.throws(() => px.segredoHex(''), /Falta o segredo/);

  // ---- Servidores e configuração ----
  const s1 = px.normalizarServidor({ tipo: 'socks5', host: ' 10.0.0.1 ', porta: '1080', nome: 'Casa' });
  assert.ok(s1.id && s1.host === '10.0.0.1' && s1.porta === 1080 && s1.utilizador === '' && !('segredo' in s1));
  assert.throws(() => px.normalizarServidor({ tipo: 'ftp', host: 'a', porta: 1 }), /Tipo de proxy/);
  assert.throws(() => px.normalizarServidor({ tipo: 'socks5', host: '', porta: 1 }), /endereço/);
  assert.throws(() => px.normalizarServidor({ tipo: 'http', host: 'a', porta: 0 }), /1 a 65535/);
  const id1 = px.normalizarServidor({ ...s1 }).id;
  assert.strictEqual(id1, s1.id, 'editar mantém o id');

  assert.deepStrictEqual(px.normalizarConfigProxy(undefined), { ligado: false, ativo: '', servidores: [] });
  assert.deepStrictEqual(px.normalizarConfigProxy({ ligado: true, servidores: [] }), { ligado: false, ativo: '', servidores: [] }, 'sem servidores não liga');
  const cfg = px.normalizarConfigProxy({ ligado: true, ativo: 'nao-existe', servidores: [s1, { tipo: 'mau' }] });
  assert.strictEqual(cfg.servidores.length, 1, 'entradas estragadas saem');
  assert.strictEqual(cfg.ativo, s1.id, 'ativo inválido passa para o primeiro');
  assert.strictEqual(px.proxyAtivo(cfg).id, s1.id);
  assert.strictEqual(px.proxyAtivo({ ...cfg, ligado: false }), null, 'desligado = direto');

  // ---- Opções do gramJS ----
  assert.deepStrictEqual(px.opcoesGramjs(null), {});
  assert.deepStrictEqual(px.opcoesGramjs(s1), { proxy: { ip: '10.0.0.1', port: 1080, timeout: 10, socksType: 5, username: undefined, password: undefined } });
  const mt = px.opcoesGramjs(px.normalizarServidor({ tipo: 'mtproto', host: 'm', porta: 443, segredo: 'dd' + HEX }));
  assert.ok(mt.proxy.MTProxy === true && mt.proxy.secret === 'dd' + HEX && !mt.networkSocket);
  const ht = px.opcoesGramjs(px.normalizarServidor({ tipo: 'http', host: 'h', porta: 3128, utilizador: 'u', senha: 'p' }));
  assert.ok(ht.proxy.http && ht.proxy.socksType === 5 && ht.networkSocket === px.SocketsProxyHttp);
  // O gramJS aceita estas opções (o construtor valida o proxy MTProto e troca a ligação).
  const { TelegramStorage } = require('../src/telegram');
  const stMt = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '', proxy: px.normalizarServidor({ tipo: 'mtproto', host: 'm', porta: 443, segredo: HEX }) });
  assert.ok(stMt.client._proxy && stMt.client._proxy.MTProxy, 'MTProto passado ao cliente');
  assert.ok(/MTProxy/.test(stMt.client._connection.name), 'ligação MTProxy');
  const stDir = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '' });
  assert.strictEqual(stDir.client._proxy, undefined, 'sem proxy = direto');
  assert.strictEqual(typeof stDir.aplicarProxy, 'function');

  // ---- Túnel HTTP CONNECT com um proxy falso local ----
  const pedidos = [];
  const eco = net.createServer((c) => c.on('data', (d) => c.write(d)));
  await new Promise((r) => eco.listen(0, '127.0.0.1', r));
  const proxyHttp = net.createServer((c) => {
    let b = '';
    c.on('data', function aoDados(d) {
      b += d.toString('latin1');
      if (!b.includes('\r\n\r\n')) return;
      c.removeListener('data', aoDados);
      pedidos.push(b);
      const porta = Number(/CONNECT [^:]+:(\d+)/.exec(b)[1]);
      if (!/Proxy-Authorization: Basic dTpw/.test(b)) { c.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
      const alvo = net.connect(porta, '127.0.0.1', () => { c.write('HTTP/1.1 200 Connection established\r\n\r\n'); c.pipe(alvo); alvo.pipe(c); });
    });
  });
  await new Promise((r) => proxyHttp.listen(0, '127.0.0.1', r));
  const pHttp = { ip: '127.0.0.1', port: proxyHttp.address().port, username: 'u', password: 'p', http: true, socksType: 5 };
  const sock = new px.SocketsProxyHttp(pHttp);
  await sock.connect(eco.address().port, '127.0.0.1');
  sock.write(Buffer.from('olá'));
  assert.strictEqual((await sock.readExactly(Buffer.byteLength('olá'))).toString(), 'olá', 'dados passam pelo túnel');
  await sock.close();
  assert.ok(pedidos[0].startsWith(`CONNECT 127.0.0.1:${eco.address().port} HTTP/1.1`));
  await assert.rejects(() => px.abrirTunelHttp({ ...pHttp, password: 'errada' }, '127.0.0.1', eco.address().port), /407/);

  // ---- Teste sem chave (sondagem) ----
  const socks = net.createServer((c) => {
    c.once('data', () => {
      c.write(Buffer.from([5, 0]));
      c.once('data', () => c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])));
    });
  });
  await new Promise((r) => socks.listen(0, '127.0.0.1', r));
  assert.strictEqual(await px.sondarProxy({ tipo: 'socks5', host: '127.0.0.1', porta: socks.address().port }, 2000), 'respondeu');
  const fechado = net.createServer(); await new Promise((r) => fechado.listen(0, '127.0.0.1', r));
  const portaLivre = fechado.address().port; await new Promise((r) => fechado.close(r));
  assert.strictEqual(await px.sondarProxy({ tipo: 'socks5', host: '127.0.0.1', porta: portaLivre }, 2000), 'sem-resposta');
  assert.strictEqual(await px.testarProxy({ tipo: 'socks5', host: '127.0.0.1', porta: socks.address().port }), 'respondeu', 'sem chave: só sondagem');
  for (const s of [eco, proxyHttp, socks]) s.close();

  // ---- Servidor, rota e painel ----
  const server = ler('server.js');
  assert.ok(/proxy: proxyTg\.proxyAtivo\(cfg\.proxy\)/.test(server), 'novoStorage usa o proxy (login incluído)');
  assert.ok(server.includes('async proxyAcao(') && server.includes('proxy: estadoProxy()'), 'ações e estado no servidor');
  assert.ok(server.includes('t.aplicarProxy(novo)'), 'aplica sem reiniciar');
  assert.ok(ler('src/webdav.js').includes("p === '/_api/proxy'"), 'rota /_api/proxy');
  assert.ok(!/proxy/i.test(ler('src/gdrive.js') || ''), 'o Google Drive não usa o proxy');
  const pagina = ler('src/ui/pagina.html');
  for (const id of ['cardProxy', 'chkProxyLigado', 'listaProxies', 'proxyForm', 'proxyLinkCaixa']) assert.ok(pagina.includes(`id="${id}"`), id);
  assert.ok(pagina.indexOf('id="cardProxy"') < pagina.indexOf('id="loginCard"'), 'antes do login (para entrar já pelo proxy)');
  assert.ok(ler('src/ui/cliente/03-definicoes.js').includes('desenharProxy(s.proxy)'));
  const cli = ler('src/ui/cliente/20-proxy.js');
  for (const f of ['proxyLigar', 'proxyEscolher', 'proxyApagar', 'proxyTestar', 'proxyImportar', 'proxyGuardarForm', 'proxyTestarForm']) assert.ok(cli.includes('function ' + f), f);

  // ---- 8 línguas ----
  const textos = ['Encaminhar por um proxy', 'Servidores guardados', '➕ Adicionar proxy', '🔗 Colar link', 'Esse link não é um link de proxy válido', 'Guardado: {}'];
  for (const l of ['en', 'es', 'it', 'id', 'ru', 'zh']) {
    const d = JSON.parse(ler(`src/ui/idiomas/${l}.json`));
    for (const t of textos) assert.ok(d[t], `${l}: ${t}`);
  }
  const br = JSON.parse(ler('src/ui/idiomas/pt-BR.json'));
  assert.strictEqual(br['Encaminhar por um proxy'], 'Rotear por meio de um proxy');

  console.log('proxy: OK');
})().catch((e) => { console.error(e); process.exit(1); });
