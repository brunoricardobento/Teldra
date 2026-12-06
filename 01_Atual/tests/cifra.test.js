'use strict';
/**
 * Encriptação compatível com o TeleDrive v1.6.0.
 *   1. Vetores gerados pelo próprio código do TeleDrive (StreamCrypto, KeyBackupCodec): o Teldra lê-os.
 *   2. Ida e volta de partes de vários tamanhos e leitura de intervalos (como o disco e os vídeos fazem).
 *   3. Ponte com um canal falso: ficheiro cifrado à espera da chave, restaurar, ler por Range no
 *      servidor, enviar cifrado, renomear, mover para a Reciclagem e restaurar sem perder a cifra.
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const cifra = require('../src/cifra');
const { PonteTeleDrive, codificarManifesto } = require('../src/teledrive');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const { MotorCifra } = require('../src/motor-cifra');

let passed = 0;
function ok(label) { passed++; console.log(`  [PASS] ${label}`); }

function get(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers }, (r) => {
      const ch = [];
      r.on('data', (c) => ch.push(c));
      r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(ch) }));
    }).on('error', reject);
  });
}

async function lerIntervalo(chave, guardado, inicio, fim, pedaco = 200000) {
  const out = [];
  for await (const b of cifra.decifrarIntervalo({
    chave, guardado: guardado.length, inicio, fim,
    lerGuardado: async function* (s, e) { for (let o = s; o <= e; o += pedaco) yield guardado.subarray(o, Math.min(e + 1, o + pedaco)); },
  })) out.push(b);
  return Buffer.concat(out);
}

async function cifrarBuffer(chave, buf, dir) {
  const a = path.join(dir, 'c-in'), b = path.join(dir, 'c-out');
  fs.writeFileSync(a, buf);
  await cifra.cifrarFicheiro(chave, a, b);
  return fs.readFileSync(b);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-cifra-'));
  console.log('Encriptação compatível com o TeleDrive');

  // ---------- 1. Vetores do TeleDrive ----------
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'teledrive-cifra-vetores.json'), 'utf8'));
  const chaveTd = Buffer.from(v.chave, 'hex');
  const copiaTd = Buffer.from(v.copia, 'base64');
  assert.strictEqual(cifra.lerCopia(copiaTd).dica, v.dica);
  assert.strictEqual(cifra.lerCopia(copiaTd).iteracoes, 310000);
  assert.ok((await cifra.decodificarCopia(copiaTd, v.frase)).equals(chaveTd));
  assert.strictEqual(await cifra.decodificarCopia(copiaTd, v.frase + 'x'), null);
  ok('lê a cópia da chave (teledrive.keybackup) feita pelo TeleDrive, com frase UTF-8 e dica');
  assert.strictEqual(cifra.decifrarLegenda(chaveTd, v.legenda), v.json);
  ok('decifra a legenda tde1: feita pelo TeleDrive');
  assert.ok(cifra.decifrarTudo(chaveTd, Buffer.from(v.parteCifrada, 'base64')).equals(Buffer.from(v.parteClaro, 'base64')));
  ok('decifra uma parte TDE1 feita pelo TeleDrive');

  // ---------- 2. Ida e volta ----------
  const chave = crypto.randomBytes(32);
  for (const n of [0, 1, 1048575, 1048576, 1048577, 2 * 1048576 + 777]) {
    const claro = crypto.randomBytes(n);
    const g = await cifrarBuffer(chave, claro, tmp);
    assert.strictEqual(g.length, cifra.tamanhoCifrado(n), 'tamanho ' + n);
    assert.strictEqual(cifra.tamanhoClaro(g.length), n, 'tamanhoClaro ' + n);
    assert.ok(cifra.decifrarTudo(chave, g).equals(claro), 'tudo ' + n);
    if (n > 5) {
      for (const [a, b] of [[0, n - 1], [1, 2], [n - 3, n - 1], [Math.floor(n / 2), Math.min(n - 1, Math.floor(n / 2) + 1048576)]]) {
        assert.ok((await lerIntervalo(chave, g, a, b)).equals(claro.subarray(a, b + 1)), `intervalo ${n} ${a}-${b}`);
      }
    }
  }
  ok('partes de 0 B a 2 MiB: tamanhos iguais ao TeleDrive e leitura de qualquer intervalo');
  const adulterado = await cifrarBuffer(chave, crypto.randomBytes(5000), tmp);
  adulterado[100] ^= 1;
  assert.throws(() => cifra.decifrarTudo(chave, adulterado));
  const umX = await cifrarBuffer(chave, Buffer.from('x'), tmp);
  assert.throws(() => cifra.decifrarTudo(crypto.randomBytes(32), umX));
  ok('recusa dados alterados e chave errada');
  {
    // Várias chaves (auditoria N1): a primeira que abrir serve, seja qual for a ordem.
    const outra = crypto.randomBytes(32), mais = crypto.randomBytes(32);
    const claro = crypto.randomBytes(2 * 1048576 + 99);
    const g = await cifrarBuffer(chave, claro, tmp);
    assert.ok(cifra.decifrarTudo([outra, mais, chave], g).equals(claro));
    assert.throws(() => cifra.decifrarTudo([outra, mais], g));
    const ler = async (opts, a, b) => {
      const out = [];
      for await (const x of cifra.decifrarIntervalo({ guardado: g.length, inicio: a, fim: b, lerGuardado: async function* (s, e) { yield g.subarray(s, e + 1); }, ...opts })) out.push(x);
      return Buffer.concat(out);
    };
    const cacheChave = new Map();
    assert.ok((await ler({ chave: outra, chaves: [mais, chave], chaveCache: 'p1', cacheChave }, 1048570, 1048600)).equals(claro.subarray(1048570, 1048601)));
    assert.ok(cacheChave.get('p1').equals(chave), 'guarda a chave que serviu');
    assert.ok((await ler({ chaves: [outra, mais], chaveCache: 'p1', cacheChave }, 5, 10)).equals(claro.subarray(5, 11)), 'usa a chave guardada');
    await assert.rejects(ler({ chaves: [outra, mais] }, 0, 10));
    ok('várias chaves: decifra com a que servir, lembra-se dela e recusa quando nenhuma serve');
  }
  const copia = await cifra.codificarCopia(chave, 'frase de teste longa', 'a dica');
  assert.ok((await cifra.decodificarCopia(copia, 'frase de teste longa')).equals(chave));
  ok('cria cópias da chave que voltam a abrir com a frase');
  // Frase escrita no telemóvel com maiúscula automática e espaço no fim; no PC sem nada disso.
  const copiaTel = await cifra.codificarCopia(chave, 'Cavalo azul ção ', '');
  const rTel = await cifra.abrirCopia(copiaTel, 'cavalo azul ção');
  assert.ok(rTel && rTel.chave.equals(chave) && rTel.variante > 0);
  const copiaNfd = await cifra.codificarCopia(chave, 'cão'.normalize('NFD'), '');
  assert.ok((await cifra.abrirCopia(copiaNfd, 'cão'.normalize('NFC'))).chave.equals(chave));
  assert.strictEqual((await cifra.abrirCopia(copia, 'frase de teste longa')).variante, 0);
  assert.strictEqual(await cifra.abrirCopia(copia, 'outra frase'), null);
  ok('abre a cópia mesmo com maiúscula automática, espaços a mais ou acentos compostos de outra forma');

  {
    // Canal novo: a pesquisa do Telegram ainda não indexou a cópia da chave acabada de enviar.
    const { TelegramStorage } = require('../src/telegram');
    const { Api } = require('telegram');
    const doc = (id, nome, legenda) => ({ id, message: legenda, media: { document: { size: 10, mimeType: 'application/octet-stream', attributes: [new Api.DocumentAttributeFilename({ fileName: nome })] } } });
    const historico = [doc(9, 'x.0.part', 'tde1:abc'), doc(5, 'teledrive.keybackup', '#teledrive-keybackup'), doc(3, 'foto.jpg', '')];
    const pedidos = [];
    const tgFalso = Object.create(TelegramStorage.prototype);
    tgFalso.client = {
      async getMessages(peer, o) { pedidos.push(o.search ? 'pesquisa' : 'ids'); if (o.search) return []; return historico.filter((m) => o.ids.includes(m.id)); },
      async *iterMessages() { pedidos.push('historico'); for (const m of historico) yield m; },
    };
    const ref = { type: 'channel', id: '1', hash: '1' };
    assert.deepStrictEqual((await tgFalso.procurarCopiasChave(ref, { ids: [5] })).map((m) => m.id), [5]);
    assert.deepStrictEqual(pedidos, ['pesquisa', 'ids'], 'com o id conhecido não precisa do histórico');
    pedidos.length = 0;
    assert.deepStrictEqual((await tgFalso.procurarCopiasChave(ref)).map((m) => m.id), [5]);
    assert.deepStrictEqual(pedidos, ['pesquisa', 'historico']);
    ok('encontra a cópia da chave num canal novo, mesmo quando a pesquisa do Telegram ainda não a vê');
    // Cópia da Chave Teldra em mensagem de texto (invisível no TeleDrive): envia, encontra e lê.
    const blobT = await cifra.codificarCopia(crypto.randomBytes(32), 'frase longa de teste', 'dica');
    const canalTxt = [];
    const tgTxt = Object.create(TelegramStorage.prototype);
    tgTxt.client = {
      async sendMessage(peer, o) { const m = { id: 40 + canalTxt.length, message: o.message }; canalTxt.push(m); return m; },
      async getMessages(peer, o) { if (o.search) return canalTxt.filter((m) => m.message.includes(o.search)); return canalTxt.filter((m) => o.ids.includes(m.id)); },
      async *iterMessages() { for (const m of canalTxt) yield m; },
    };
    const { msgId } = await tgTxt.enviarCopiaChaveTexto(ref, blobT, cifra.MARCA_COPIA_TELDRA);
    assert.ok(canalTxt[0].message.startsWith('#teldra-keybackup\n') && !canalTxt[0].media, 'mensagem de texto, sem ficheiro');
    const achadasT = await tgTxt.procurarCopiasChave(ref, { teldra: true });
    assert.deepStrictEqual(achadasT.map((m) => m.id), [msgId]);
    assert.deepStrictEqual(await tgTxt.procurarCopiasChave(ref), [], 'não se confunde com a cópia do TeleDrive');
    assert.ok((await tgTxt.lerCopiaChave(achadasT[0])).equals(blobT));
    assert.strictEqual(cifra.lerCopia(await tgTxt.lerCopiaChave(achadasT[0])).dica, 'dica');
    canalTxt.unshift(doc(7, 'teldra.keybackup', '#teldra-keybackup'));
    assert.deepStrictEqual((await tgTxt.procurarCopiasChave(ref, { teldra: true, ids: [msgId] })).map((m) => m.id), [msgId], 'só conta as cópias em texto');
    ok('cópia da Chave Teldra em mensagem de texto: enviada, encontrada e lida (o TeleDrive não lista texto)');
  }

  // ---------- 3. Ponte com canal falso ----------
  const msgs = new Map();
  let proximo = 1;
  const enviados = [];
  const storage = {
    async uploadFile(local, nome, legenda) { const id = proximo++; msgs.set(id, { buf: fs.readFileSync(local), name: nome, caption: legenda }); enviados.push(id); return { msgId: id, size: msgs.get(id).buf.length }; },
    async uploadBuffer(buf, nome, legenda) { const id = proximo++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) { const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) msgs.delete(id); },
    async *varrerCanal(ref, minId) { for (const [id, r] of msgs) if (id > (minId || 0)) yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } }; },
    async *readRange(part, s, e) { const r = msgs.get(part.msgId); yield r.buf.subarray(s, e + 1); },
    async canalExiste() { return true; },
    async mensagensExistem(ref, ids) { return ids.map((id) => msgs.has(id)); },
    async descricaoCanal() { return '#teledrive-storage'; },
  };
  const dados = path.join(tmp, 'dados');
  fs.mkdirSync(dados, { recursive: true });
  const ponte = new PonteTeleDrive({ storage, dadosDir: dados, tmpDir: path.join(tmp, 't'), canal: { id: '777', hash: '1', title: 'TeleDrive' } });
  ponte.estado.canal = { type: 'channel', id: '777', hash: '1', title: 'TeleDrive' };

  // Um ficheiro cifrado "pelo telemóvel" (chave do TeleDrive) e a cópia da chave no canal.
  const video = crypto.randomBytes(3 * 1048576 + 1234);
  const gVideo = await cifrarBuffer(chaveTd, video, tmp);
  const mfVideo = JSON.parse(codificarManifesto({ id: 'uuid-video', name: 'Férias.mp4', folderPath: '', size: video.length, createdAt: 1, modifiedAt: 2 }).slice(4));
  mfVideo.e = true; mfVideo.h = 'hash-qualquer';
  msgs.set(proximo++, { buf: gVideo, name: 'uuid-video.0.part', caption: cifra.cifrarLegenda(chaveTd, JSON.stringify(mfVideo)) });
  msgs.set(proximo++, { buf: copiaTd, name: 'teledrive.keybackup', caption: '#teledrive-keybackup' });
  const r1 = await ponte.varreduraTotal();
  assert.strictEqual(r1.contagem.cifrado, 1);
  assert.strictEqual(Object.keys(ponte.estado.ficheiros).length, 0);
  assert.strictEqual(ponte.contarCifradosPendentes(), 1);
  assert.strictEqual(ponte.estado.copiaChaveMsgId, 2);
  ok('sem chave: o ficheiro cifrado fica à espera e não aparece; a cópia da chave é reconhecida');

  // Restaurar a chave a partir da cópia (o que o servidor faz em /_api/cifra/restaurar).
  ponte.chaveiro.definir(await cifra.decodificarCopia(copiaTd, v.frase));
  assert.deepStrictEqual(ponte.reprocessarCifrados(), { lidos: 1, pendentes: 0 });
  const fV = ponte.estado.ficheiros['uuid-video'];
  assert.ok(fV && fV.e && fV.n === 'Férias.mp4' && fV.partes[0].size === video.length && fV.partes[0].guardado === gVideo.length);
  ok('com a chave: o ficheiro aparece com o nome e o tamanho reais, sem voltar a varrer o canal');

  const index = new IndexStore(path.join(tmp, 'indice.json'));
  ponte.aplicar(index, '/');
  const nd = index.get('/Férias.mp4');
  assert.ok(nd && nd.cifrado && nd.size === video.length && nd.parts[0].enc && nd.parts[0].guardado === gVideo.length);
  const srv = new DriveServer({ index, storage, ponte, gdrive: null, tmpDir: path.join(tmp, 'srv') });
  const port = await srv.listen(0);
  const url = '/' + encodeURIComponent('Férias.mp4');
  const inteiro = await get(port, url);
  assert.strictEqual(inteiro.status, 200);
  assert.ok(inteiro.body.equals(video));
  const pedaco = await get(port, url, { Range: 'bytes=1048000-2100000' });
  assert.strictEqual(pedaco.status, 206);
  assert.ok(pedaco.body.equals(video.subarray(1048000, 2100001)));
  ok('o disco lê o ficheiro cifrado inteiro e por intervalos (Range), já decifrado');
  const bilhete = srv.criarBilhete('/Férias.mp4');
  assert.ok(bilhete && bilhete.startsWith(`http://127.0.0.1:${port}/_abrir/`) && bilhete.endsWith('/' + encodeURIComponent('Férias.mp4')));
  const viaBilhete = await get(port, new URL(bilhete).pathname, { Range: 'bytes=1048000-2100000' });
  assert.strictEqual(viaBilhete.status, 206);
  assert.ok(viaBilhete.body.equals(video.subarray(1048000, 2100001)));
  assert.strictEqual(srv.criarBilhete('/nao-existe.mp4'), null);
  ok('endereço para o VLC (/_abrir/<bilhete>/): dá o ficheiro cifrado já decifrado, com Range');

  // Enviar cifrado.
  ponte.chaveiro.definirCifrarEnvios('777', true);
  assert.ok(ponte.cifrarEnviosAtivo());
  const local = path.join(tmp, 'relatório.pdf');
  const conteudo = crypto.randomBytes(1048576 + 99);
  fs.writeFileSync(local, conteudo);
  const up = await ponte.uploadArquivo({ caminhoLocal: local, caminhoDrive: '/Docs/relatório.pdf', index });
  const msgUp = msgs.get(enviados[enviados.length - 1]);
  assert.strictEqual(msgUp.name, `${up.id}.0.part`);
  assert.ok(msgUp.caption.startsWith('tde1:'));
  assert.ok(!msgUp.caption.includes('relat'));
  const mfUp = JSON.parse(cifra.decifrarLegenda(chaveTd, msgUp.caption));
  assert.strictEqual(mfUp.n, 'relatório.pdf'); assert.strictEqual(mfUp.e, true); assert.strictEqual(mfUp.s, conteudo.length); assert.strictEqual(mfUp.p, 'Docs');
  assert.ok(cifra.decifrarTudo(chaveTd, msgUp.buf).equals(conteudo));
  const lidoUp = await get(port, '/Docs/' + encodeURIComponent('relatório.pdf'));
  assert.ok(lidoUp.body.equals(conteudo));
  ok('envio cifrado: "<uuid>.0.part", legenda tde1: com "e": true, conteúdo que o TeleDrive decifra');

  // Renomear/mover e Reciclagem mantêm a cifra.
  await ponte.mover('/Docs/relatório.pdf', '/Docs/final.pdf', { index });
  const capMov = msgs.get(enviados[enviados.length - 1]).caption;
  assert.ok(capMov.startsWith('tde1:'));
  const mfMov = JSON.parse(cifra.decifrarLegenda(chaveTd, capMov));
  assert.strictEqual(mfMov.n, 'final.pdf'); assert.strictEqual(mfMov.e, true);
  await ponte.apagar('/Docs/final.pdf', { lixo: true, index });
  const mfLixo = JSON.parse(cifra.decifrarLegenda(chaveTd, msgs.get(enviados[enviados.length - 1]).caption));
  assert.ok(mfLixo.tr > 0 && mfLixo.e === true);
  await ponte.restaurarDoLixo(up.id, 'file', index);
  const mfRest = JSON.parse(cifra.decifrarLegenda(chaveTd, msgs.get(enviados[enviados.length - 1]).caption));
  assert.ok(!mfRest.tr && mfRest.e === true && mfRest.n === 'final.pdf');
  ok('renomear, Reciclagem e restaurar reescrevem a legenda sempre cifrada');

  // Com os envios desligados volta ao td1: normal.
  ponte.chaveiro.definirCifrarEnvios('777', false);
  await ponte.uploadArquivo({ caminhoLocal: local, caminhoDrive: '/aberto.pdf', index });
  const msgAberto = msgs.get(enviados[enviados.length - 1]);
  assert.ok(msgAberto.caption.startsWith('td1:') && msgAberto.name === 'aberto.pdf');
  ok('com "Cifrar envios" desligado, envia no td1: normal');

  // A chave fica guardada em dados/cifra.json e volta a carregar.
  const c2 = new cifra.Chaveiro(dados);
  assert.ok(c2.chave().equals(chaveTd));
  ok('a chave fica em dados/cifra.json');

  // Trocar de chave guarda a anterior; um cifra.json estragado é guardado antes de nascer outra chave.
  {
    const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-chaveiro-'));
    const c3 = new cifra.Chaveiro(d3);
    const k1 = c3.obterOuCriar();
    c3.definir(crypto.randomBytes(32));
    const lido = JSON.parse(fs.readFileSync(path.join(d3, 'cifra.json'), 'utf8'));
    assert.ok(lido.chavesAntigas.some((a) => Buffer.from(a.chave, 'base64').equals(k1)), 'chave anterior guardada');
    fs.writeFileSync(path.join(d3, 'cifra.json'), '{ estragado');
    const c4 = new cifra.Chaveiro(d3);
    assert.ok(!c4.temChave());
    assert.ok(fs.readdirSync(d3).some((n) => n.startsWith('cifra.json.estragado-')), 'cópia do ficheiro estragado');
    fs.rmSync(d3, { recursive: true, force: true });
    ok('trocar de chave guarda a anterior; cifra.json estragado fica guardado');
  }

  // Cifra por omissão: até o utilizador escolher, o disco conta como "sem escolha"; apagar a chave volta a perguntar.
  {
    const d5 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-omissao-'));
    const c5 = new cifra.Chaveiro(d5);
    c5.obterOuCriar();
    assert.ok(!c5.decidiuCifra('10') && !c5.decidiuCifra('11'));
    c5.definirCifrarEnvios('10', true);
    c5.definirCifrarEnvios('11', false);
    assert.ok(c5.decidiuCifra('10') && c5.decidiuCifra('11'));
    const c6 = new cifra.Chaveiro(d5);
    assert.ok(c6.decidiuCifra('10') && c6.decidiuCifra('11') && c6.cifrarEnvios('10') && !c6.cifrarEnvios('11'), 'escolha guardada');
    c6.apagar();
    assert.ok(!c6.decidiuCifra('10'), 'disco que estava cifrado volta a perguntar depois de apagar a chave');
    assert.ok(c6.decidiuCifra('11'), 'quem escolheu sem cifra não volta a ser perguntado');
    fs.rmSync(d5, { recursive: true, force: true });
    ok('cifra por omissão: a escolha de cada disco fica guardada; apagar a chave volta a perguntar');
  }

  // Apagar a chave deste PC: os cifrados saem do índice e voltam a ficar à espera; a cópia no canal fica.
  ponte.chaveiro.apagar();
  assert.ok(!ponte.chaveiro.temChave() && !ponte.cifrarEnviosAtivo());
  assert.strictEqual(ponte.esquecerCifrados(), 2);
  assert.ok(ponte.precisaVarreduraTotal());
  await ponte.varreduraTotal();
  assert.strictEqual(ponte.contarCifradosPendentes(), 2);
  assert.ok([...msgs.values()].some((m) => m.name === 'teledrive.keybackup'));
  assert.ok(!new cifra.Chaveiro(dados).temChave());
  ok('apagar a chave: os cifrados deixam de aparecer e ficam à espera; a cópia no canal fica');


  // ---------- 4. Várias chaves, trocar chave e tirar a cifra (motor de segundo plano) ----------
  ponte.chaveiro.definir(chaveTd);
  assert.strictEqual(ponte.reprocessarCifrados().lidos, 2);
  const k2 = crypto.randomBytes(32);
  ponte.chaveiro.definir(k2); // a do TeleDrive passa a "antiga"
  index._reset(); ponte.aplicar(index, '/');
  assert.ok((await get(port, url)).body.equals(video));
  assert.strictEqual(ponte.estado.ficheiros['uuid-video'].kid, cifra.idChave(chaveTd));
  ok('com uma chave nova, os ficheiros da chave antiga continuam a abrir');
  {
    // Índice de antes das várias chaves (sem kid) ou com o kid errado: experimenta as outras chaves.
    const fv = ponte.estado.ficheiros['uuid-video'];
    const kidCerto = fv.kid;
    delete fv.kid;
    index._reset(); ponte.aplicar(index, '/');
    assert.ok((await get(port, url)).body.equals(video), 'sem kid');
    fv.kid = cifra.idChave(k2);
    ponte.chaveiro.cacheChave.clear(); ponte.chaveiro.cacheSal.clear();
    index._reset(); ponte.aplicar(index, '/');
    assert.ok((await get(port, url)).body.equals(video), 'kid errado');
    assert.strictEqual(fv.kid, kidCerto, 'o índice fica com a chave que abriu');
    fv.kid = cifra.idChave(k2);
    index._reset(); ponte.aplicar(index, '/');
    assert.ok((await get(port, url, { Range: 'bytes=10-20' })).body.equals(video.subarray(10, 21)), 'kid errado, com Range');
    const dest = path.join(tmp, 'claro-kid-errado');
    await ponte._descarregarClaro(fv, dest);
    assert.ok(fs.readFileSync(dest).equals(video), 'descarregar sem a chave do kid');
    fv.kid = kidCerto;
    index._reset(); ponte.aplicar(index, '/');
    ok('ficheiro sem kid ou com o kid errado abre com a chave antiga que servir');
  }

  const reaplicar = () => { index._reset(); ponte.aplicar(index, '/'); };
  const concluidas = [];
  const motor = new MotorCifra({ dadosDir: dados, chaveiro: ponte.chaveiro, obterPonte: async () => ({ ponte, reaplicar }), aoConcluir: async (t) => { concluidas.push(t.tipo); } });
  const kid2 = cifra.idChave(k2);
  const antigosVideo = ponte.listarCifrados().find((f) => f.nome === 'Férias.mp4').msgIds;
  const itensT = ponte.listarCifrados().filter((f) => f.kid !== kid2).map((f) => ({ disco: '777', ...f }));
  assert.strictEqual(itensT.length, 2);
  motor.iniciar({ tipo: 'trocar', itens: itensT, extra: { kidNova: kid2 } });
  await motor.esperar();
  const eT = motor.estado();
  assert.strictEqual(eT.estado, 'concluida'); assert.strictEqual(eT.feitos, 2); assert.strictEqual(eT.bytesFeitos, eT.bytesTotal);
  assert.deepStrictEqual(concluidas, ['trocar']);
  const cifradosT = ponte.listarCifrados();
  assert.ok(cifradosT.length === 2 && cifradosT.every((f) => f.kid === kid2));
  assert.ok(antigosVideo.every((m) => !msgs.has(m)), 'originais apagados');
  const fT = Object.values(ponte.estado.ficheiros).find((f) => f.n === 'Férias.mp4');
  const msgT = msgs.get(fT.partes[0].msgId);
  assert.ok(msgT.name.endsWith('.0.part') && msgT.caption.startsWith('tde1:'));
  assert.ok(cifra.decifrarTudo(k2, msgT.buf).equals(video), 'parte nova no formato do TeleDrive');
  assert.strictEqual(JSON.parse(cifra.decifrarLegenda(k2, msgT.caption)).n, 'Férias.mp4');
  assert.ok((await get(port, url)).body.equals(video));
  const fLixo = Object.values(ponte.estado.lixoFicheiros || {}).concat(Object.values(ponte.estado.ficheiros)).find((f) => f.n === 'final.pdf');
  assert.ok(fLixo && fLixo.e && fLixo.kid === kid2);
  ok('trocar chave: tudo reenviado com a chave nova (que o TeleDrive lê), originais apagados só depois');

  // Uma nova varredura do canal lê o que ficou (sem duplicados).
  const antesVarrer = Object.keys(ponte.estado.ficheiros).length;
  await ponte.varreduraTotal();
  assert.strictEqual(Object.keys(ponte.estado.ficheiros).length, antesVarrer);
  assert.strictEqual(ponte.contarCifradosPendentes(), 0);
  ok('depois da troca, varrer o canal de novo dá o mesmo índice');

  // Chave antiga: selo na lista, contagem e «Atualizar cifra» de um ficheiro escolhido.
  {
    const k3 = crypto.randomBytes(32);
    ponte.chaveiro.definir(k3); // tudo o que estava na k2 passa a "chave antiga"
    const kid3 = cifra.idChave(k3);
    reaplicar();
    assert.strictEqual(ponte.contarChaveAntiga(kid3), 2);
    const lista = async () => JSON.parse((await get(port, '/_api/list?path=%2F&sources=telegram')).body.toString()).items;
    const itV = (await lista()).find((x) => x.name === 'Férias.mp4');
    assert.ok(itV && itV.cifrado && itV.chaveAntiga === true && itV.tdId, 'selo chave antiga na lista');
    assert.ok((await get(port, url)).body.equals(video), 'abre na mesma com a chave antiga');
    motor.limpar();
    const escolhido = ponte.listarCifrados().filter((f) => f.id === itV.tdId).map((f) => ({ disco: '777', ...f }));
    motor.iniciar({ tipo: 'atualizar', itens: escolhido, extra: { kidNova: kid3 } });
    await motor.esperar();
    assert.strictEqual(motor.estado().estado, 'concluida');
    assert.strictEqual(ponte.contarChaveAntiga(kid3), 1, 'só o escolhido foi atualizado');
    const fA = Object.values(ponte.estado.ficheiros).find((f) => f.n === 'Férias.mp4');
    assert.strictEqual(fA.kid, kid3);
    assert.ok(cifra.decifrarTudo(k3, msgs.get(fA.partes[0].msgId).buf).equals(video), 'parte nova só com a chave atual (a que o TeleDrive tem)');
    assert.strictEqual(JSON.parse(cifra.decifrarLegenda(k3, msgs.get(fA.partes[0].msgId).caption)).n, 'Férias.mp4');
    assert.ok(!(await lista()).find((x) => x.name === 'Férias.mp4').chaveAntiga, 'o selo sai depois de atualizar');
    assert.ok((await get(port, url)).body.equals(video));
    ok('chave antiga: selo na lista, contagem, e «Atualizar cifra» reenvia só o escolhido com a chave atual');
  }

  // Chave Teldra (chave própria do disco): separar, passar um ficheiro, voltar à Chave TeleDrive.
  {
    const kShared = ponte.chaveiro.chave();
    const kidShared = cifra.idChave(kShared);
    // Pôr os dois ficheiros na Chave TeleDrive atual (o resto da secção conta com isso).
    motor.limpar();
    const retirados = ponte.listarCifrados().filter((f) => f.kid !== kidShared).map((f) => ({ disco: '777', ...f, kidNova: kidShared }));
    if (retirados.length) { motor.iniciar({ tipo: 'atualizar', itens: retirados }); await motor.esperar(); }
    assert.deepStrictEqual(ponte.contarPorChave(), { teledrive: 2, teldra: 0, retirada: 0, desconhecida: 0 });

    const kP = crypto.randomBytes(32);
    const kidP = cifra.idChave(kP);
    ponte.chaveiro.definirPropria('777', kP);
    assert.ok(ponte.chaveiro.temChavePropria('777') && ponte.chaveDeEnvio().equals(kP), 'envios novos com a Chave Teldra');
    assert.ok(ponte.chaveiro.chave().equals(kShared), 'a Chave TeleDrive não muda');
    assert.strictEqual(ponte.chaveiro.tipoChave(kidShared, '777'), 'teledrive');
    assert.strictEqual(ponte.chaveiro.tipoChave(kidP, '777'), 'teldra');
    assert.strictEqual(ponte.chaveiro.tipoChave(kidP, '999'), 'retirada', 'noutro disco a Chave Teldra não é a dele');
    assert.ok(ponte.cifrarEnviosAtivo() === ponte.chaveiro.cifrarEnvios('777'));
    ok('separar: o disco passa a cifrar com a Chave Teldra e os ficheiros que lá estavam ficam na Chave TeleDrive');

    // «Passar para a Chave Teldra» um ficheiro (a tarefa leva a chave de cada item).
    motor.limpar();
    const pdf = ponte.listarCifrados().find((f) => f.nome === 'final.pdf');
    motor.iniciar({ tipo: 'atualizar', itens: [{ disco: '777', ...pdf, kidNova: kidP }] });
    await motor.esperar();
    assert.strictEqual(motor.estado().estado, 'concluida');
    assert.deepStrictEqual(ponte.contarPorChave(), { teledrive: 1, teldra: 1, retirada: 0, desconhecida: 0 });
    reaplicar();
    const itens = JSON.parse((await get(port, '/_api/list?path=%2F&sources=telegram')).body.toString()).items;
    assert.strictEqual(itens.find((x) => x.name === 'Férias.mp4').chaveTipo, 'teledrive');
    const pdfNovo = Object.values(ponte.estado.ficheiros).concat(Object.values(ponte.estado.lixoFicheiros || {})).find((f) => f.n === 'final.pdf');
    assert.strictEqual(pdfNovo.kid, kidP);
    assert.ok(cifra.decifrarTudo(kP, msgs.get(pdfNovo.partes[0].msgId).buf).length > 0, 'parte cifrada com a Chave Teldra');
    assert.throws(() => cifra.decifrarTudo(kShared, msgs.get(pdfNovo.partes[0].msgId).buf), 'a Chave TeleDrive não a abre');
    ok('selos: Chave TeleDrive e Chave Teldra na lista; a parte nova só abre com a Chave Teldra');

    // A cópia da Chave Teldra no canal é interna (não aparece como ficheiro) e fica registada.
    const blobT = await cifra.codificarCopia(kP, 'frase do disco teste', '');
    const idT = proximo++;
    msgs.set(idT, { buf: blobT, name: cifra.ARQ_COPIA_TELDRA, caption: cifra.MARCA_COPIA_TELDRA });
    assert.strictEqual(ponte.processarMensagem({ id: idT, legenda: cifra.MARCA_COPIA_TELDRA, info: { name: cifra.ARQ_COPIA_TELDRA, size: blobT.length } }), 'interno');
    assert.strictEqual(ponte.estado.copiaTeldraMsgId, idT);
    assert.ok((await cifra.abrirCopia(blobT, 'frase do disco teste')).chave.equals(kP));
    ok('cópia da Chave Teldra: teldra.keybackup é interna, registada à parte, e abre com a frase do disco');

    // Voltar à Chave TeleDrive: a Chave Teldra fica retirada e os ficheiros dela voltam à partilhada.
    ponte.chaveiro.removerPropria('777');
    assert.ok(!ponte.chaveiro.temChavePropria('777') && ponte.chaveDeEnvio().equals(kShared));
    assert.strictEqual(ponte.chaveiro.tipoChave(kidP, '777'), 'retirada');
    assert.strictEqual(ponte.contarChaveAntiga(), 1);
    reaplicar();
    assert.ok((await get(port, url)).body.equals(video), 'tudo continua a abrir');
    motor.limpar();
    const deP = ponte.listarCifrados().filter((f) => f.kid === kidP).map((f) => ({ disco: '777', ...f, kidNova: kidShared }));
    motor.iniciar({ tipo: 'atualizar', itens: deP });
    await motor.esperar();
    assert.deepStrictEqual(ponte.contarPorChave(), { teledrive: 2, teldra: 0, retirada: 0, desconhecida: 0 });
    ok('voltar à Chave TeleDrive: a Chave Teldra fica retirada e os ficheiros dela voltam à partilhada');

    // Apagar a Chave TeleDrive deixa as Chaves Teldra dos outros discos.
    const d5 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-chaveiro-'));
    const c5 = new cifra.Chaveiro(d5);
    c5.obterOuCriar();
    const kOutro = crypto.randomBytes(32);
    c5.definirPropria('888', kOutro); c5.definirCifrarEnvios('888', true); c5.definirCifrarEnvios('111', true);
    c5.apagar();
    const c6 = new cifra.Chaveiro(d5);
    assert.ok(!c6.temChave() && c6.temChavePropria('888') && c6.chavePropria('888').equals(kOutro));
    assert.ok(c6.cifrarEnvios('888') && !c6.cifrarEnvios('111'));
    fs.rmSync(d5, { recursive: true, force: true });
    ok('apagar a Chave TeleDrive mantém as Chaves Teldra (e os envios cifrados desses discos)');
  }

  // Tirar a cifra, com pausa a meio e "reinício" do Teldra.
  motor.limpar();
  ponte.chaveiro.definirCifrarEnvios('777', false);
  const itensTirar = ponte.listarCifrados().map((f) => ({ disco: '777', ...f }));
  // Um resto de uma tarefa interrompida: cópia nova já registada, original já fora do índice, mensagem antiga por apagar.
  const resto = proximo++;
  msgs.set(resto, { buf: Buffer.from('velho'), name: 'velho.0.part', caption: 'tde1:xx' });
  itensTirar.push({ disco: '777', id: 'ja-nao-existe', nome: 'resto', bytes: 5, msgIds: [resto] });
  motor.iniciar({ tipo: 'tirar', disco: '777', itens: itensTirar });
  motor.pausar();
  await motor.esperar();
  motor.tarefa.itens[2].novoId = motor.tarefa.itens[0].novoId; // aponta para a cópia nova, que existe
  motor._gravar();
  const eP = motor.estado();
  assert.strictEqual(eP.estado, 'pausada'); assert.strictEqual(eP.feitos, 1);
  const motor2 = new MotorCifra({ dadosDir: dados, chaveiro: ponte.chaveiro, obterPonte: async () => ({ ponte, reaplicar }) });
  assert.strictEqual(motor2.estado().estado, 'pausada');
  motor2.retomar();
  await motor2.esperar();
  assert.strictEqual(motor2.estado().estado, 'concluida');
  assert.strictEqual(ponte.listarCifrados().length, 0);
  assert.ok(!msgs.has(resto), 'resto da tarefa interrompida apagado');
  const fClaro = Object.values(ponte.estado.ficheiros).find((f) => f.n === 'Férias.mp4');
  const msgClaro = msgs.get(fClaro.partes[0].msgId);
  assert.ok(msgClaro.caption.startsWith('td1:') && msgClaro.name === 'Férias.mp4' && msgClaro.buf.equals(video));
  reaplicar();
  assert.ok((await get(port, url)).body.equals(video));
  ok('tirar a cifra: pausa entre ficheiros, continua depois de reiniciar, fica td1: normal');

  // A frase nova (Mudar frase) gera uma cópia que abre com a nova e não com a antiga.
  const copiaNova = await cifra.codificarCopia(k2, 'outra frase comprida', 'nova');
  assert.ok((await cifra.decodificarCopia(copiaNova, 'outra frase comprida')).equals(k2));
  assert.strictEqual(await cifra.decodificarCopia(copiaNova, v.frase), null);
  ok('mudar frase: a cópia nova abre só com a frase nova');

  // Trocar de raiz: a chave antiga sai deste PC, mas nunca a atual nem uma Chave Teldra em uso.
  {
    const dk = fs.mkdtempSync(path.join(os.tmpdir(), 'esq-'));
    const ch = new cifra.Chaveiro(dk);
    const kA = crypto.randomBytes(32), kB = crypto.randomBytes(32), kT = crypto.randomBytes(32);
    ch.definir(kA); ch.definir(kB); ch.definirPropria('9', kT);
    assert.strictEqual(ch.tipoChave(cifra.idChave(kA), '9'), 'retirada');
    assert.strictEqual(ch.esquecerRetirada(cifra.idChave(kB)), false, 'a atual não se esquece');
    assert.strictEqual(ch.esquecerRetirada(cifra.idChave(kT)), false, 'a Chave Teldra em uso não se esquece');
    assert.strictEqual(ch.esquecerRetirada(cifra.idChave(kA)), true);
    assert.strictEqual(ch.tipoChave(cifra.idChave(kA), '9'), null);
    assert.strictEqual(new cifra.Chaveiro(dk).chaves().length, 2, 'fica gravado');
    fs.rmSync(dk, { recursive: true, force: true });
    ok('trocar de raiz: a chave antiga é esquecida neste PC, a atual e a Chave Teldra ficam');
  }

  await srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} verificações passaram.`);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
