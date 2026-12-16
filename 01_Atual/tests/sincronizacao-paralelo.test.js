'use strict';
// Várias sincronizações ao mesmo tempo (15/12, pedido do Bruno): pares diferentes correm em paralelo;
// o mesmo par ou a mesma pasta do disco não. Os limites anti-FloodWait são do cliente Telegram, partilhado.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IndexStore } = require('../src/index-store');
const { Sincronizacao } = require('../src/sincronizacao');

const soltar = [];
function disco(dir, nome) {
  const index = new IndexStore(path.join(dir, nome + '.json'));
  index.mkdirp('/Telegram');
  const b = {
    uploadArquivo() { return new Promise((r) => soltar.push(r)); },
    async criarPasta(p, idx) { idx.mkdirp(p); }, async apagar() {},
  };
  return { index, storage: {}, _backendDe: (p) => (p.startsWith('/Telegram') ? { kind: 'teledrive', b } : null), _track: () => ({}), _untrack() {}, onActivity() {} };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-paralelo-'));
  const pcA = path.join(dir, 'musica'); const pcB = path.join(dir, 'fotos');
  fs.mkdirSync(pcA); fs.mkdirSync(pcB);
  fs.writeFileSync(path.join(pcA, 'a.mp3'), 'aaaa');
  fs.writeFileSync(path.join(pcB, 'b.jpg'), 'bbbb');
  const srvs = { NAS: disco(dir, 'nas'), EMU: disco(dir, 'emu') };
  const s = new Sincronizacao({
    ficheiro: path.join(dir, 's.json'),
    servidorDe: (c, id) => { const d = id || 'NAS'; return srvs[d] ? { srv: srvs[d], caminho: c, discoId: d, discoNome: 'Disco ' + d } : null; },
    discosAbertos: () => Object.keys(srvs),
  });
  const A = s.guardarPar({ nome: 'Música', local: pcA, destino: '/Telegram/Music', modo: 'atualizar', discoId: 'NAS' });
  const B = s.guardarPar({ nome: 'Fotos', local: pcB, destino: '/Telegram/Fotos', modo: 'atualizar', discoId: 'EMU' });
  const C = s.guardarPar({ nome: 'Música 2', local: pcB, destino: '/Telegram/Music', modo: 'atualizar', discoId: 'NAS' });

  // 1. Duas sincronizações diferentes ao mesmo tempo.
  const ta = s.iniciar(A.id); const tb = s.iniciar(B.id);
  assert.ok(ta.ativa && tb.ativa);
  assert.strictEqual(s.estadoTarefas().filter((x) => x.ativa).length, 2);
  // 2. A mesma sincronização duas vezes: recusada.
  assert.throws(() => s.iniciar(A.id), (e) => e.code === 'EBUSY');
  // 3. Outra sincronização para a mesma pasta do mesmo disco: recusada.
  assert.throws(() => s.iniciar(C.id), (e) => e.code === 'EBUSY' && /mesma pasta/.test(e.message));
  // 4. Pausar/cancelar uma não mexe na outra.
  s.pausar(true, A.id);
  assert.strictEqual(s.estadoTarefa(A.id).pausada, true);
  assert.strictEqual(s.estadoTarefa(B.id).pausada, false);
  s.pausar(false, A.id);
  // 5. Terminam as duas.
  for (let i = 0; i < 100 && s.estadoTarefas().some((x) => x.ativa); i++) {
    while (soltar.length) soltar.shift()();
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.ok(!s.estadoTarefas().some((x) => x.ativa), 'as duas terminaram');
  // 6. Agenda: arranca todas as que estão em atraso, não só uma.
  s.guardarPar({ ...A, intervaloMin: 1 }); s.guardarPar({ ...B, intervaloMin: 1 });
  for (const p of s.dados.pares) { p.ultimo = null; p.criado = 1; }
  s._verificarAgenda(Date.now());
  assert.strictEqual(s.estadoTarefas().filter((x) => x.ativa).length, 2);
  s.cancelar(true, A.id); s.cancelar(true, B.id);
  while (soltar.length) soltar.shift()();
  console.log('✓ sincronizações em paralelo: pares diferentes ao mesmo tempo, mesmo destino recusado');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
