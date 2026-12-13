'use strict';
// Guarda das pastas do Telegram (13/12): o PC mostrava «Music» (nome antigo) e escondia as pastas vazias
// porque a descarga do teledrive.folders.json falhou a meio de uma releitura completa (FloodWait) e o
// Teldra ficou sem árvore de pastas. Estes testes simulam essa falha num Telegram falso e confirmam que:
//  - a árvore anterior nunca se perde e o folders.json fica marcado para voltar a ler;
//  - enquanto estiver por ler, gravar pastas fica bloqueado (não publica nem apaga nada no canal);
//  - a leitura seguinte recupera a árvore do telemóvel (nomes novos e pastas vazias);
//  - um índice que já ficou sem árvore encontra o folders.json com uma pesquisa, sem reler o canal.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PonteTeleDrive, codificarManifesto } = require('../src/teledrive');
const { IndexStore } = require('../src/index-store');
const crypto = require('crypto');
const cifra = require('../src/cifra');
const selar = (k, obj) => Buffer.concat([Buffer.from('TDFS', 'latin1'), cifra.cifrarBytes(k, Buffer.from(JSON.stringify(obj)))]);

const testes = [];
const t = (nome, fn) => testes.push([nome, fn]);

// Árvore que o telemóvel publicou depois de mudar «Music» para «Música».
const ARVORE_TELEMOVEL = {
  f: [
    { id: 'F-MUS', n: 'Música', ct: 1, mt: 2000, ca: 2000 },
    { id: 'F-ANJOS', n: 'Anjos', p: 'F-MUS', ct: 1, mt: 1, ca: 1 },
    { id: 'F-VID', n: 'Vídeos', ct: 1, mt: 1, ca: 1 },
    { id: 'F-VAZIA', n: '12 Years a Slave', p: 'F-VID', ct: 1, mt: 1, ca: 1 },
  ],
};

function discoFalso({ chaveTelemovel = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-pastas-'));
  const msgs = new Map();
  let prox = 1;
  const add = (r) => { const id = prox++; msgs.set(id, r); return id; };
  // Ficheiro com a legenda antiga (p = Music/Anjos) mas com o fid da pasta, como faz o TeleDrive.
  add({ buf: Buffer.from('mp3'), name: 'anjos.mp3', caption: codificarManifesto({ id: 'a1', name: 'anjos.mp3', folderPath: 'Music/Anjos', folderId: 'F-ANJOS', size: 3 }) });
  // Com a encriptação ligada, o telemóvel sela o folders.json ("TDFS" + AES-GCM), como no NAS Drive do Bruno.
  const conteudo = chaveTelemovel ? selar(chaveTelemovel, ARVORE_TELEMOVEL) : Buffer.from(JSON.stringify(ARVORE_TELEMOVEL));
  const pastasId = add({ buf: conteudo, name: 'teledrive.folders.json', caption: '#teledrive-folders' });
  const c = { descargas: 0, falhasDescarga: 0, pesquisas: 0, envios: 0, apagamentos: 0, varrerTotal: 0 };
  const estado = { falhar: 0 }; // n.º de descargas do folders.json que ainda vão falhar
  const info = (r) => ({ name: r.name, size: r.buf.length });
  const storage = {
    async uploadBuffer(buf, nome, legenda) { c.envios++; return { msgId: add({ buf: Buffer.from(buf), name: nome, caption: legenda }), size: buf.length }; },
    async uploadFile(local, nome, legenda) { c.envios++; return { msgId: add({ buf: fs.readFileSync(local), name: nome, caption: legenda }), size: 1 }; },
    async editCaption(id, legenda) { const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) {
      c.descargas++;
      const r = msgs.get(m.id);
      if (r && r.name === 'teledrive.folders.json' && estado.falhar > 0) {
        estado.falhar--; c.falhasDescarga++;
        throw new Error(''); // como no log do Bruno: erro sem mensagem
      }
      return r ? r.buf : Buffer.alloc(0);
    },
    async deleteMessages(ids) { c.apagamentos++; for (const id of ids) msgs.delete(id); },
    async mensagensPorIds(ids) { return ids.filter((id) => msgs.has(id)).map((id) => ({ msg: { id, message: msgs.get(id).caption }, info: info(msgs.get(id)) })); },
    async procurarNoCanal(ref, texto) {
      c.pesquisas++;
      return [...msgs].filter(([, r]) => r.caption.includes(texto) || r.name.includes(texto)).map(([id, r]) => ({ msg: { id, message: r.caption }, info: info(r) }));
    },
    async *varrerCanal(ref, minId) {
      if (!minId) c.varrerTotal++;
      for (const [id, r] of [...msgs]) if (id > (minId || 0)) yield { msg: { id, message: r.caption }, info: info(r) };
    },
    async canalExiste() { return true; },
  };
  const logs = [];
  const p = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal: { id: '88', hash: '1', title: 'TeleDrive Pastas' }, log: (...m) => logs.push(m.join(' ')) });
  p.estado.canal = { type: 'channel', id: '88', hash: '1', title: 'TeleDrive Pastas' };
  p._esperaPastasMs = 0; // sem esperas reais entre tentativas
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  const pastasNoCanal = () => [...msgs.values()].filter((m) => m.name === 'teledrive.folders.json');
  return { p, idx, c, estado, msgs, logs, pastasId, pastasNoCanal, apagarDir: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const ve = (d, caminho) => { d.p.aplicar(d.idx, '/'); return !!d.idx.get(caminho); };
const arvoreCerta = (d) => {
  assert.ok(ve(d, '/Música/Anjos/anjos.mp3'), 'o ficheiro aparece na pasta com o nome novo (Música)');
  assert.ok(ve(d, '/Vídeos/12 Years a Slave'), 'a pasta vazia aparece');
  assert.ok(!ve(d, '/Music'), 'o nome antigo (Music) não aparece');
};

t('Leitura normal: nomes novos pelo fid e pastas vazias', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  arvoreCerta(d);
  d.apagarDir();
});

t('Descarga que falha 2 vezes e depois funciona: a mesma leitura recupera (novas tentativas)', async () => {
  const d = discoFalso();
  d.estado.falhar = 2;
  await d.p.varreduraTotal();
  assert.strictEqual(d.c.falhasDescarga, 2);
  arvoreCerta(d);
  assert.deepStrictEqual(d.p.estado.pastasPorLer || [], []);
  d.apagarDir();
});

t('Falha a sério numa releitura completa: a árvore anterior fica, gravar pastas fica bloqueado, a leitura seguinte recupera', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal(); // 1.ª leitura com sucesso
  arvoreCerta(d);
  d.estado.falhar = 99; // agora o Telegram falha sempre
  await d.p.varreduraTotal();
  arvoreCerta(d); // nunca fica sem árvore (antes ficava com «Music» e sem as vazias)
  assert.deepStrictEqual(d.p.estado.pastasPorLer, [d.pastasId], 'o folders.json fica marcado para voltar a ler');
  assert.ok(d.logs.some((l) => l.includes('Não li teledrive.folders.json') && l.includes('Error')), 'o log diz o erro mesmo quando vem sem mensagem');

  const envios = d.c.envios, apag = d.c.apagamentos;
  await assert.rejects(() => d.p.criarPasta('/Nova', d.idx), (e) => e.code === 'EAGAIN', 'gravar pastas fica bloqueado');
  assert.strictEqual(d.c.envios, envios, 'não publicou nenhum folders.json');
  assert.strictEqual(d.c.apagamentos, apag, 'não apagou o folders.json do telemóvel');
  assert.strictEqual(d.pastasNoCanal().length, 1);

  d.estado.falhar = 0; // o Telegram volta ao normal
  const totalAntes = d.c.varrerTotal;
  await d.p.varreduraIncremental();
  assert.strictEqual(d.c.varrerTotal, totalAntes, 'recupera sem reler o canal inteiro');
  assert.deepStrictEqual(d.p.estado.pastasPorLer, []);
  arvoreCerta(d);
  await d.p.criarPasta('/Nova', d.idx); // já pode gravar
  assert.ok(ve(d, '/Nova') && ve(d, '/Vídeos/12 Years a Slave'));
  d.apagarDir();
});

t('Índice que já ficou sem árvore (versão antiga): encontra o folders.json com uma pesquisa, sem reler o canal', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  // Estado em que o PC do Bruno ficou: sem árvore nem ids de pastas, e o contador já passou a mensagem.
  d.p.estado.pastaEstado = { f: [] };
  d.p.estado.pastaMsgIds = [];
  delete d.p.estado.pastasPorLer;
  assert.ok(ve(d, '/Music/Anjos/anjos.mp3') && !ve(d, '/Vídeos'), 'reproduz o problema: Music e sem pastas vazias');
  const totalAntes = d.c.varrerTotal;
  await d.p.varreduraIncremental();
  assert.strictEqual(d.c.pesquisas, 1, 'uma só pesquisa');
  assert.strictEqual(d.c.varrerTotal, totalAntes, 'sem releitura completa');
  arvoreCerta(d);
  d.apagarDir();
});

t('folders.json selado pelo telemóvel (TDFS, encriptação ligada): abre com a Chave TeleDrive', async () => {
  const k = crypto.randomBytes(32);
  const d = discoFalso({ chaveTelemovel: k });
  d.p.chaveiro.definir(k);
  await d.p.varreduraTotal();
  arvoreCerta(d);
  assert.deepStrictEqual(d.p.estado.pastasPorLer || [], []);
  d.apagarDir();
});

t('folders.json selado sem a chave certa: não repete a descarga, guarda a árvore, bloqueia gravar pastas e explica', async () => {
  const d = discoFalso({ chaveTelemovel: crypto.randomBytes(32) });
  await d.p.varreduraTotal();
  assert.strictEqual(d.c.descargas, 1, 'sem novas tentativas inúteis (a descarga correu bem)');
  assert.deepStrictEqual(d.p.estado.pastasPorLer, [d.pastasId]);
  assert.ok(d.logs.some((l) => l.includes('TDFS')), 'o log diz que as pastas estão cifradas');
  d.p.aplicar(d.idx, '/');
  await assert.rejects(() => d.p.criarPasta('/Nova', d.idx), (e) => e.code === 'EAGAIN');
  assert.strictEqual(d.pastasNoCanal().length, 1, 'o folders.json do telemóvel continua lá');
  d.apagarDir();
});

t('Com a encriptação ligada, o PC também sela o folders.json que publica (e lê-o de volta)', async () => {
  const k = crypto.randomBytes(32);
  const d = discoFalso({ chaveTelemovel: k });
  d.p.chaveiro.definir(k);
  d.p.chaveiro.definirCifrarEnvios('88', true);
  await d.p.varreduraTotal();
  d.p.aplicar(d.idx, '/');
  await d.p.criarPasta('/Nova', d.idx);
  const [pub] = d.pastasNoCanal();
  assert.strictEqual(pub.buf.subarray(0, 4).toString('latin1'), 'TDFS', 'publicado selado');
  assert.ok(!pub.buf.includes(Buffer.from('Música')), 'os nomes das pastas não vão às claras');
  const lido = JSON.parse(cifra.decifrarBytes(k, pub.buf.subarray(4)).toString('utf8'));
  assert.ok(lido.f.some((e) => e.n === 'Nova') && lido.f.some((e) => e.n === '12 Years a Slave'));
  d.apagarDir();
});

t('Sem falta de pastas, a leitura das novidades não pesquisa nada', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  await d.p.varreduraIncremental();
  await d.p.varreduraIncremental();
  assert.strictEqual(d.c.pesquisas, 0);
  d.apagarDir();
});

(async () => {
  let falhas = 0;
  for (const [nome, fn] of testes) {
    try { await fn(); console.log('ok -', nome); } catch (e) { falhas++; console.error('FALHOU -', nome, '\n', e); }
  }
  if (falhas) { console.error(`${falhas} teste(s) falharam`); process.exit(1); }
  console.log(`pastas-telegram: ${testes.length} testes ok`);
})();
