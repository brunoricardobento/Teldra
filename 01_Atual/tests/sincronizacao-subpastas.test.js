'use strict';
// Sincronizar pastas: escolher as subpastas (13/12). As desmarcadas ficam fora do envio e, no Espelho, da Reciclagem.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IndexStore } = require('../src/index-store');
const { Sincronizacao, normPastasExcluidas, listarSubpastas } = require('../src/sincronizacao');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
function escrever(raiz, rel, c) { const f = path.join(raiz, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); }

(async () => {
  assert.deepStrictEqual(normPastasExcluidas(['A\\B', 'a', '/c/', 'a/x', '../z', '', 'c']), ['a', 'c'], 'normaliza, tira repetidos e os que estão dentro de outra');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-subp-'));
  const pc = path.join(dir, 'pc');
  escrever(pc, 'solto.txt', 'x');
  escrever(pc, 'Filmes/f1.txt', 'aaaa');
  escrever(pc, 'Series/Lost/s1.txt', 'bb');
  escrever(pc, 'Series/Outra/o1.txt', 'cc');
  escrever(pc, 'Lixo/l.txt', 'll');
  escrever(pc, '$RECYCLE.BIN/S-1-5-21/$R1.txt', 'apagado');
  escrever(pc, 'System Volume Information/x.dat', 's');
  escrever(pc, 'found.000/f.chk', 'f');
  escrever(pc, 'Filmes/$RECYCLE.BIN/r.txt', 'r');
  escrever(pc, 'pagefile.sys', 'p');
  const sub = listarSubpastas(pc);
  assert.deepStrictEqual(sub.map((x) => x.nome), ['Filmes', 'Lixo', 'Series']);
  assert.deepStrictEqual(sub.find((x) => x.nome === 'Series'), { nome: 'Series', rel: 'Series', ficheiros: 2, bytes: 4, temSubpastas: true, completo: true });
  assert.deepStrictEqual(listarSubpastas(pc, 'Series').map((x) => x.rel), ['Series/Lost', 'Series/Outra']);

  const index = new IndexStore(path.join(dir, 'i.json'));
  index.mkdirp('/Telegram/B/Lixo');
  index.putFile('/Telegram/B/Lixo/antigo.txt', { size: 9, parts: [], mtime: 1 });
  const enviados = [], lixo = [];
  const b = {
    async uploadArquivo({ caminhoLocal, caminhoDrive, index: idx }) { const size = fs.statSync(caminhoLocal).size; idx.mkdirp(path.posix.dirname(caminhoDrive)); idx.putFile(caminhoDrive, { size, parts: [{}], mtime: Date.now() }); enviados.push(caminhoDrive); },
    async criarPasta(p, idx) { idx.mkdirp(p); },
    async apagar(p, { index: idx }) { idx.remove(p); lixo.push(p); },
  };
  const srv = { index, storage: {}, _backendDe: (p) => (p.startsWith('/Telegram') ? { kind: 'teledrive', b } : null), _track: () => ({}), _untrack() {}, onActivity() {} };
  const s = new Sincronizacao({ ficheiro: path.join(dir, 's.json'), servidorDe: (c) => ({ srv, caminho: c }) });
  const par = s.guardarPar({ nome: 'B', local: pc, destino: '/Telegram/B', modo: 'espelho', pastasExcluidas: ['Lixo', 'Series/Lost'] });
  assert.deepStrictEqual(par.pastasExcluidas, ['Lixo', 'Series/Lost']);
  const plano = s.comparar(par.id);
  assert.deepStrictEqual(plano.enviar.map((x) => x.rel).sort(), ['Filmes/f1.txt', 'Series/Outra/o1.txt', 'solto.txt']);
  assert.strictEqual(plano.apagar.length, 0, 'no Espelho, o que está no disco de uma pasta desmarcada não vai para a Reciclagem');
  assert.ok(plano.lidoNoPc.ignorados.some((x) => x.rel === 'Lixo' && x.regra === 'pasta desmarcada'));
  s.iniciar(par.id);
  while (s.tarefa.ativa) await esperar(20);
  assert.strictEqual(enviados.length, 3);
  assert.deepStrictEqual(lixo, []);
  // Editar sem mandar a lista mantém-na; subpasta nova entra por omissão.
  escrever(pc, 'Nova/n.txt', 'n');
  const ed = s.guardarPar({ id: par.id, nome: 'B', local: pc, destino: '/Telegram/B', modo: 'espelho' });
  assert.deepStrictEqual(ed.pastasExcluidas, ['Lixo', 'Series/Lost']);
  assert.deepStrictEqual(s.comparar(par.id).enviar.map((x) => x.rel), ['Nova/n.txt']);
  console.log('✓ sincronização com subpastas escolhidas: todas as verificações passaram!');
})().catch((e) => { console.error('✗', e.stack || e.message); process.exit(1); });
