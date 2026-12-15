'use strict';
// Sincronizar pastas com vários discos Telegram no painel (13/12): o destino fica preso ao disco onde foi criado.
// Caso real: o disco ativo mudou e «/Telegram/Vídeos» passou a apontar para outro disco (comparação queria reenviar 3 TB).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IndexStore } = require('../src/index-store');
const { Sincronizacao } = require('../src/sincronizacao');

function disco(dir, nome) {
  const index = new IndexStore(path.join(dir, nome + '.json'));
  index.mkdirp('/Telegram');
  const b = { async uploadArquivo() {}, async criarPasta(p, idx) { idx.mkdirp(p); }, async apagar() {} };
  return { index, storage: {}, _backendDe: (p) => (p.startsWith('/Telegram') ? { kind: 'teledrive', b } : null), _track: () => ({}), _untrack() {}, onActivity() {} };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-discos-'));
const pc = path.join(dir, 'pc');
fs.mkdirSync(path.join(pc, 'Filme'), { recursive: true });
fs.writeFileSync(path.join(pc, 'Filme', 'a.mkv'), 'aaaa');
const srvs = { NAS: disco(dir, 'nas'), EMU: disco(dir, 'emu') };
srvs.NAS.index.mkdirp('/Telegram/Vídeos/Filme');
srvs.NAS.index.putFile('/Telegram/Vídeos/Filme/a.mkv', { size: 4, parts: [{}], mtime: Date.now() });
let ativo = 'NAS';
const s = new Sincronizacao({
  ficheiro: path.join(dir, 's.json'),
  servidorDe: (c, id) => { const d = id || ativo; return srvs[d] ? { srv: srvs[d], caminho: c, discoId: d, discoNome: 'Disco ' + d } : null; },
  discosAbertos: () => Object.keys(srvs),
});

// 1. Criada com o NAS ativo: fica presa ao NAS, mesmo depois de o ativo mudar.
const par = s.guardarPar({ nome: 'V', local: pc, destino: '/Telegram/Vídeos', modo: 'atualizar' });
assert.strictEqual(par.discoId, 'NAS');
ativo = 'EMU';
let pl = s.comparar(par.id);
assert.strictEqual(pl.enviar.length, 0, 'compara com o NAS, onde já está tudo');
assert.strictEqual(pl.discoNome, 'Disco NAS');
// Editar sem mudar o destino não troca de disco.
assert.strictEqual(s.guardarPar({ ...par, nome: 'V2' }).discoId, 'NAS');

// 2. Sincronização antiga sem discoId: descobre o disco onde a pasta já existe.
delete s.dados.pares[0].discoId;
pl = s.comparar(par.id);
assert.strictEqual(s.dados.pares[0].discoId, 'NAS');
assert.strictEqual(pl.enviar.length, 0);

// 3. Pasta nova que não existe em nenhum disco: fica no disco ativo.
const novo = s.guardarPar({ nome: 'N', local: pc, destino: '/Telegram/Novo', modo: 'atualizar' });
assert.strictEqual(novo.discoId, 'EMU');

// 3b. Disco escolhido no formulário: fica nesse disco, mesmo que não seja o ativo.
const esc = s.guardarPar({ nome: 'E', local: pc, destino: '/Telegram/Vídeos', modo: 'atualizar', discoId: 'NAS' });
assert.strictEqual(esc.discoId, 'NAS');
assert.strictEqual(s.comparar(esc.id).enviar.length, 0);

// 4. Disco fechado no painel: erro claro em vez de enviar para outro disco.
delete srvs.NAS;
assert.throws(() => s.comparar(par.id), /não está aberto no painel/);
console.log('✓ sincronização com vários discos: o destino segue sempre o mesmo disco!');
