'use strict';
// Retomar um envio cortado a meio (PC desligado à força): voltar a enviar o mesmo ficheiro sobe só as
// partes em falta; um ficheiro diferente com o mesmo tamanho sobe inteiro. Canal falso, partes pequenas.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const td = require('../src/teledrive');
const { PonteTeleDrive } = td;
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

let passed = 0;
const ok = (m) => { passed++; console.log('ok - ' + m); };

async function caso(cifrado) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-retomar-'));
  const msgs = new Map(); let proximo = 1; const enviados = [];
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
  const dados = path.join(tmp, 'dados'); fs.mkdirSync(dados, { recursive: true });
  const ponte = new PonteTeleDrive({ storage, dadosDir: dados, tmpDir: path.join(tmp, 't'), canal: { id: '777', hash: '1', title: 'TeleDrive' } });
  ponte.estado.canal = { type: 'channel', id: '777', hash: '1', title: 'TeleDrive' };
  ponte.log = () => {};
  if (cifrado) { ponte.chaveiro.definir(crypto.randomBytes(32)); ponte.chaveiro.definirCifrarEnvios('777', true); }
  const index = new IndexStore(path.join(tmp, 'indice.json'));
  ponte.aplicar(index, '/');
  const nome = cifrado ? 'jogo-cifrado.wux' : 'jogo.wux';
  const local = path.join(tmp, nome);
  const conteudo = crypto.randomBytes(350000);
  fs.writeFileSync(local, conteudo);

  // 1) Envio completo (4 partes) e depois "corte": as partes 3 e 4 desaparecem do canal e do índice.
  const up = await ponte.uploadArquivo({ caminhoLocal: local, caminhoDrive: '/Jogos/' + nome, index });
  const f = ponte.estado.ficheiros[up.id];
  assert.strictEqual(f.pc, 4);
  await storage.deleteMessages([f.partes[2].msgId, f.partes[3].msgId]);
  delete f.partes[2]; delete f.partes[3];
  ponte.aplicar(index);
  assert.ok(index.get('/Jogos/' + nome).incompleto, 'fica marcado como incompleto');
  const srv = new DriveServer({ index, storage, ponte, gdrive: null, tmpDir: path.join(tmp, 'srv') });
  const [cf] = srv._conflitos('/Jogos', [{ rel: nome, tamanho: conteudo.length, mtime: 1 }]);
  assert.ok(cf && cf.igual === false && cf.existente.incompleto && cf.existente.partesVisiveis === 2 && cf.existente.partCount === 4,
    'arrastar para o painel: o incompleto nunca é «igual» (pergunta Substituir em vez de saltar)');

  // 2) Voltar a enviar o mesmo ficheiro: sobem só 2 partes, o id e as 2 primeiras mantêm-se.
  const antes = enviados.length;
  const msgs01 = [f.partes[0].msgId, f.partes[1].msgId];
  const up2 = await ponte.uploadArquivo({ caminhoLocal: local, caminhoDrive: '/Jogos/' + nome, index });
  assert.strictEqual(enviados.length - antes, 2, 'só as partes em falta');
  assert.strictEqual(up2.id, up.id);
  const f2 = ponte.estado.ficheiros[up.id];
  assert.deepStrictEqual([f2.partes[0].msgId, f2.partes[1].msgId], msgs01);
  assert.strictEqual(Object.keys(f2.partes).length, 4);
  assert.strictEqual(Object.keys(ponte.estado.ficheiros).length, 1, 'sem duplicados');
  const nd = index.get('/Jogos/' + nome);
  assert.ok(nd && !nd.incompleto && nd.size === conteudo.length);
  const destino = path.join(tmp, 'lido.bin');
  await ponte._descarregarClaro(f2, destino);
  assert.ok(fs.readFileSync(destino).equals(conteudo), 'o ficheiro remontado é igual ao original');
  ok(`${cifrado ? 'cifrado' : 'sem cifra'}: o mesmo ficheiro retoma e envia só as partes em falta`);

  // 3) Outro conteúdo com o mesmo tamanho: envia tudo e o incompleto antigo sai do canal.
  await storage.deleteMessages([f2.partes[3].msgId]); delete f2.partes[3]; ponte.aplicar(index);
  const outro = crypto.randomBytes(350000); fs.writeFileSync(local, outro);
  const antes3 = enviados.length;
  const up3 = await ponte.uploadArquivo({ caminhoLocal: local, caminhoDrive: '/Jogos/' + nome, index });
  assert.strictEqual(enviados.length - antes3, 4, 'ficheiro diferente sobe inteiro');
  assert.notStrictEqual(up3.id, up.id);
  assert.strictEqual(Object.keys(ponte.estado.ficheiros).length, 1);
  assert.ok(!msgs.has(msgs01[0]), 'as partes do incompleto antigo foram apagadas');
  await ponte._descarregarClaro(ponte.estado.ficheiros[up3.id], destino);
  assert.ok(fs.readFileSync(destino).equals(outro));
  ok(`${cifrado ? 'cifrado' : 'sem cifra'}: ficheiro diferente com o mesmo tamanho é enviado inteiro`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

(async () => {
  td._tamanhosParaTestes(100000, 150000);
  await caso(false);
  await caso(true);
  console.log(`retomar-envio: ${passed} testes ok`);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
