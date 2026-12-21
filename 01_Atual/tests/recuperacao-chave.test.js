'use strict';
/**
 * Forgotten passphrase (20/12, asked by Bruno): recovery code, one-time code to pass the key to another
 * device, and the panel buttons. The copies are text messages that the original TeleDrive app never lists,
 * and they must never be mistaken for the key copies (#teledrive-keybackup / #teldra-keybackup).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cifra = require('../src/cifra');
const { TelegramStorage } = require('../src/telegram');

let passed = 0;
function ok(label) { passed++; console.log(`  [PASS] ${label}`); }

(async () => {
  console.log('Recuperação da chave sem a frase');

  // Codes: Crockford Base32, typed with dashes, spaces, lower case, O for 0 and I/L for 1.
  const rec = cifra.gerarCodigo(cifra.TAM_CODIGO_RECUPERACAO);
  assert.strictEqual(rec.length, 24);
  assert.ok(/^[0-9A-HJKMNP-TV-Z]+$/.test(rec), 'sem I, L, O nem U');
  const mostrado = cifra.mostrarCodigo(rec);
  assert.strictEqual(mostrado.split('-').length, 6);
  assert.strictEqual(cifra.normalizarCodigo(mostrado.toLowerCase().replace(/-/g, ' ')), rec);
  assert.strictEqual(cifra.normalizarCodigo('ab-cd ol i1'), 'ABCD0111');
  assert.strictEqual(cifra.tipoDeCodigo(mostrado), 'recuperacao');
  assert.strictEqual(cifra.tipoDeCodigo('7KQ2-M9XA'), 'transferencia');
  assert.strictEqual(cifra.tipoDeCodigo('123'), null);
  ok('códigos fáceis de escrever: traços, espaços, minúsculas e O/I/L trocados não contam');

  // The copy is the same TDKB format, with the code in place of the passphrase.
  const chave = crypto.randomBytes(32);
  const blob = await cifra.codificarCopia(chave, rec, '');
  assert.ok((await cifra.decodificarCopia(blob, cifra.normalizarCodigo(mostrado))).equals(chave));
  assert.strictEqual(await cifra.decodificarCopia(blob, cifra.gerarCodigo(24)), null);
  const expira = Date.now() + cifra.VALIDADE_TRANSFERENCIA;
  const txt = cifra.textoCopiaEspecial(cifra.MARCA_TRANSFERENCIA, 'teldra', blob, expira);
  assert.ok(txt.startsWith(`#teldra-keytransfer teldra ${Math.floor(expira)}\n`));
  const lida = cifra.lerCopiaEspecial(txt);
  assert.deepStrictEqual([lida.marca, lida.ambito, lida.expira], [cifra.MARCA_TRANSFERENCIA, 'teldra', Math.floor(expira)]);
  assert.ok(lida.blob.equals(blob));
  const r2 = cifra.lerCopiaEspecial(cifra.textoCopiaEspecial(cifra.MARCA_RECUPERACAO, 'teledrive', blob));
  assert.deepStrictEqual([r2.marca, r2.ambito, r2.expira], [cifra.MARCA_RECUPERACAO, 'teledrive', null]);
  assert.strictEqual(cifra.lerCopiaEspecial(`#teldra-keybackup\n${blob.toString('base64')}`), null, 'a cópia da frase não é um código');
  ok('cópia protegida pelo código: abre só com o código, e a primeira linha diz o âmbito e a validade');

  // Channel: the server writes them with enviarCopiaChaveTexto and finds them with procurarTextosChave.
  const canal = [];
  const pedidos = [];
  const tg = Object.create(TelegramStorage.prototype);
  tg.client = {
    async sendMessage(peer, o) { const m = { id: 100 + canal.length, message: o.message }; canal.push(m); return m; },
    // Telegram search lags: a message just sent is not found yet.
    async getMessages(peer, o) { pedidos.push(o.search ? 'pesquisa' : 'ids'); if (o.search) return []; return canal.filter((m) => o.ids.includes(m.id)); },
    async *iterMessages(peer, o) { pedidos.push('recentes:' + o.limit); for (const m of [...canal].reverse().slice(0, o.limit)) yield m; },
  };
  const ref = { type: 'channel', id: '1', hash: '1' };
  await tg.enviarCopiaChaveTexto(ref, await cifra.codificarCopia(chave, 'frase longa de teste', ''), cifra.MARCA_COPIA_TELDRA);
  const { msgId: idRec } = await tg.enviarCopiaChaveTexto(ref, blob, `${cifra.MARCA_RECUPERACAO} teldra`);
  const { msgId: idTr } = await tg.enviarCopiaChaveTexto(ref, blob, `${cifra.MARCA_TRANSFERENCIA} teledrive ${expira}`);
  assert.strictEqual(cifra.lerCopiaEspecial(canal[1].message).ambito, 'teldra', 'o servidor escreve no mesmo formato que textoCopiaEspecial');
  const tr = await tg.procurarTextosChave(ref, cifra.MARCA_TRANSFERENCIA, { recentes: 300 });
  assert.deepStrictEqual(tr.map((m) => m.id), [idTr], 'outro aparelho encontra o código acabado de enviar sem saber o id');
  assert.ok(pedidos.includes('recentes:300'));
  pedidos.length = 0;
  assert.deepStrictEqual((await tg.procurarTextosChave(ref, cifra.MARCA_RECUPERACAO, { ids: [idRec], recentes: 0 })).map((m) => m.id), [idRec]);
  assert.deepStrictEqual(pedidos, ['pesquisa', 'ids'], 'com o id conhecido não lê o histórico');
  const copiasTeldra = await tg.procurarCopiasChave(ref, { teldra: true });
  assert.deepStrictEqual(copiasTeldra.map((m) => m.id), [100], 'os códigos não contam como cópias da frase');
  assert.deepStrictEqual(await tg.procurarCopiasChave(ref), [], 'nem como cópia da Chave TeleDrive');
  ok('canal: o código vai em texto, é encontrado logo pelo outro aparelho e não se confunde com as cópias da frase');

  // The disk scan never takes them for files nor for key copies.
  const tgScan = Object.create(TelegramStorage.prototype);
  tgScan.client = { async *iterMessages() { for (const m of canal) yield m; } };
  const vistos = [];
  for await (const x of tgScan.varrerCanal(ref, 0, 0)) vistos.push(x.msg.id);
  assert.deepStrictEqual(vistos, [100], 'a varredura só passa a cópia #teldra-keybackup');
  ok('a varredura do disco ignora os códigos');

  // Panel: buttons, forms and routes.
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '10-encriptacao.js'), 'utf8');
  for (const x of ['data-cifra="recuperacao"', 'data-cifra="passar"', 'data-cifra="recuperar"', "b('d-recuperar'", "b('d-recuperacao'", "b('d-passar'", "b('d-passar-tudo'", 'id="fs-esqueci"', 'id="cifraEsqueci"',
    '/_api/cifra/pedido/criar', '/_api/cifra/pedido/estado', '/_api/cifra/pedido/responder', 'mostrarPedidosChave', 'ficaramFechados(id)',
    '/_api/cifra/recuperacao/criar', '/_api/cifra/passar/criar', '/_api/cifra/passar/cancelar', '/_api/cifra/codigo/usar',
    'Frase atual (se a esqueceste, deixa vazio)', 'guardarCodigoDe(r)']) assert.ok(ui.includes(x), 'falta no painel: ' + x);
  const webdav = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  // «Passar tudo para a Chave Teldra» and «Passar para outro aparelho» are two different actions (20/12).
  assert.ok(!/b\('d-passar', tx\('Passar tudo/.test(ui), 'Passar tudo tem a sua própria ação');
  assert.ok(ui.includes("if (tipo === 'd-passar-tudo') return formSimples("));
  for (const [rota, metodo] of [['recuperacao/criar', 'cifraRecuperacaoCriar'], ['passar/criar', 'cifraPassarCriar'], ['passar/cancelar', 'cifraPassarCancelar'], ['codigo/usar', 'cifraCodigoUsar'],
    ['pedido/criar', 'cifraPedidoCriar'], ['pedido/estado', 'cifraPedidoEstado'], ['pedido/cancelar', 'cifraPedidoCancelar'], ['pedido/responder', 'cifraPedidoResponder']]) {
    assert.ok(webdav.includes(`'/_api/cifra/${rota}': '${metodo}'`), rota);
    assert.ok(server.includes(`async ${metodo}(`), metodo);
  }
  // A new key always comes with its recovery code; «Mudar frase» works without the current passphrase.
  assert.strictEqual((server.match(/codigoAoCriarChave\(/g) || []).length >= 5, true, 'código ao ligar, separar e trocar');
  assert.ok(server.includes('podeApagarCopiasSemFrase(a.disco)') && server.includes('podeApagarCopiasSemFrase(d)'));
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'idiomas', 'en.json'), 'utf8'));
  for (const k of ['Código de recuperação', 'Passar para outro aparelho', 'Recuperar sem a frase', 'Esqueci a frase', 'Pedir a outro aparelho', 'Frase atual (se a esqueceste, deixa vazio)',
    'Este código não abre nenhuma chave dos teus discos. Confirma-o e tenta outra vez.']) assert.ok(en[k], 'tradução: ' + k);
  assert.ok(webdav.includes('pedidosChave: this.ctrl && this.ctrl.pedidosChave'), 'o painel vê os pedidos a cada 1,5 s');
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'pagina.html'), 'utf8').includes('id="pedidoChaveModal"'));
  ok('painel: botões, formulários, rotas e traduções');

  // «Pedir a outro aparelho»: request with a fresh public key, answer sealed for it (ECDH P-256 + AES-GCM).
  const pedido = cifra.novoPedido();
  const expP = Date.now() + cifra.VALIDADE_PEDIDO;
  const textoP = cifra.textoPedido('android', expP, pedido.pub);
  assert.ok(textoP.startsWith(`#teldra-keyrequest android ${Math.floor(expP)}\n`));
  const lidoP = cifra.lerPedido(textoP);
  assert.deepStrictEqual([lidoP.aparelho, lidoP.expira], ['android', Math.floor(expP)]);
  assert.ok(lidoP.pub.equals(pedido.pub));
  assert.ok(/^\d{4}$/.test(cifra.codigoDoPedido(pedido.pub)));
  assert.strictEqual(cifra.lerPedido('#teldra-keyrequest pc 1\nAAAA'), null, 'chave pública estragada');
  const k1 = crypto.randomBytes(32), k2 = crypto.randomBytes(32);
  const selada = cifra.selarResposta(lidoP.pub, [{ ambito: 'teldra', chave: k1 }, { ambito: 'teledrive', chave: k2 }]);
  const resp = cifra.lerResposta(cifra.textoResposta(77, selada));
  assert.deepStrictEqual([resp.pedidoId, resp.aceite], [77, true]);
  const abertas = cifra.abrirResposta(pedido.ecdh, resp.blob);
  assert.deepStrictEqual(abertas.map((x) => x.ambito), ['teldra', 'teledrive']);
  assert.ok(abertas[0].chave.equals(k1) && abertas[1].chave.equals(k2));
  assert.throws(() => cifra.abrirResposta(cifra.novoPedido().ecdh, resp.blob), 'outro aparelho não abre a resposta');
  assert.deepStrictEqual(cifra.lerResposta('#teldra-keyreply 77 no'), { pedidoId: 77, aceite: false, blob: null });
  assert.ok(!textoP.startsWith('#teldra-keybackup') && !textoP.startsWith(cifra.MARCA_RECUPERACAO) && !textoP.startsWith(cifra.MARCA_TRANSFERENCIA), 'nunca se confunde com cópias da chave');
  // Same vector as the Android app (KeyRequestPcTest): this reply was sealed by the PC for a fixed key pair.
  const vetor = {"priv": "1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f", "pub": "BGv4XV/oRZixDKYZnsCczX013NcZX90dx3N6DGcAbvJRuVLyXuwd7tH8oZGDiZBGY1fTFK37fpdguNmvyPOala0=", "codigo": "7087", "reply": "#teldra-keyreply 123 ok\nBIHu/mP/8KkGRfsJFnT/QU3xNKlWgYU08QHv7DldHCxqJowDYiJW0tqj8GveIB01JBTdDm1HACaLeNCkZEFeRfFl/moK/0oSe/BkkiGCwYimDUgTi+1HucUztVkcesm0YsXk4JVRyZltRRQDGrbzn89mdrFMTK8ie8XeP6kBvPtdSUBacob1pod55miArweYy/Z1WNtza63V8CZ0Y73/0tBaU7CAhcgsksEC6rOL7RSvKjgGBF7omBL1fdxQV2CUCH7HL13eQgWIgSaL7216PpFnbvZtOgkUzLrf3jjO4HAX+Ig+nnp2VuniFAzVURkI9A=="};
  const fixo = crypto.createECDH('prime256v1'); fixo.setPrivateKey(Buffer.from(vetor.priv, 'hex'));
  assert.strictEqual(fixo.getPublicKey(null, 'uncompressed').toString('base64'), vetor.pub);
  assert.strictEqual(cifra.codigoDoPedido(Buffer.from(vetor.pub, 'base64')), vetor.codigo);
  const doVetor = cifra.abrirResposta(fixo, cifra.lerResposta(vetor.reply).blob);
  assert.ok(doVetor[0].chave.equals(Buffer.alloc(32, 7)) && doVetor[1].chave.equals(Buffer.alloc(32, 9)));
  ok('pedir a chave a outro aparelho: só quem pediu abre a resposta; o mesmo formato no Android');


  console.log(`\n${passed} verificações passaram.`);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
