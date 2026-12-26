'use strict';
// Caso real de 22/12: com uma sincronização a correr, o disco passou de «/» para «/Telegram» no índice (acontece ao
// ligar o Google Drive ou ao trocar o disco ativo) e todos os ficheiros seguintes falharam com
// «Escrita permitida apenas dentro de /Telegram». Usa a PonteTeleDrive verdadeira com um Telegram falso.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { iniciarFake } = require('../server');
const { Sincronizacao } = require('../src/sincronizacao');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-raiz-'));
  const { server, ponte, index } = await iniciarFake();
  const mudarRaiz = (r) => { index._reset(); ponte.aplicar(index, r); };
  const s = new Sincronizacao({
    ficheiro: path.join(dir, 's.json'),
    servidorDe: (c) => ({ srv: server, caminho: c, discoId: '999999', discoNome: 'TeleDrive' }),
  });
  const pasta = (nome, n) => {
    const pc = path.join(dir, nome);
    fs.mkdirSync(path.join(pc, 'Season 8'), { recursive: true });
    for (let i = 1; i <= n; i++) fs.writeFileSync(path.join(pc, 'Season 8', `E0${i}.avi`), 'episodio ' + i);
    return pc;
  };
  const acabar = async (id) => {
    for (let i = 0; i < 1000 && s.estadoTarefa(id).ativa; i++) await esperar(10);
    const t = s.estadoTarefa(id);
    assert.ok(!t.ativa, 'terminou');
    return t;
  };
  const upload = ponte.uploadArquivo;

  // 1. A raiz muda entre dois ficheiros (e, no 3.º, enquanto o envio já esperava a vez): sobem todos.
  let n = 0;
  ponte.uploadArquivo = async function (o) {
    n++;
    if (n === 3) mudarRaiz('/Telegram'); // o destino deste envio já estava calculado com a raiz antiga
    return upload.call(this, o);
  };
  const a = s.guardarPar({ nome: 'Series', local: pasta('series', 5), destino: '/Series TV', modo: 'atualizar', discoId: '999999' });
  s.iniciar(a.id);
  let t = await acabar(a.id);
  assert.deepStrictEqual(t.erros, [], 'nenhum «Escrita permitida apenas dentro de…»');
  assert.strictEqual(t.enviados, 5);
  for (let i = 1; i <= 5; i++) assert.ok(index.get(`/Telegram/Series TV/Season 8/E0${i}.avi`), 'E0' + i + ' na pasta certa');
  assert.strictEqual(s.comparar(a.id).enviar.length, 0, 'a comparação seguinte não reenvia nada');

  // 2. O contrário: de «/Telegram» para «/» a meio (Google Drive desligado). Não cria uma pasta «Telegram» no disco.
  n = 0;
  ponte.uploadArquivo = async function (o) {
    const r = await upload.call(this, o);
    if (++n === 2) mudarRaiz('/');
    return r;
  };
  const b = s.guardarPar({ nome: 'Filmes', local: pasta('filmes', 4), destino: '/Telegram/Filmes', modo: 'atualizar', discoId: '999999' });
  s.iniciar(b.id);
  t = await acabar(b.id);
  assert.deepStrictEqual(t.erros, []);
  assert.strictEqual(t.enviados, 4);
  for (let i = 1; i <= 4; i++) assert.ok(index.get(`/Filmes/Season 8/E0${i}.avi`), 'E0' + i + ' na pasta certa');
  assert.ok(!index.get('/Telegram'), 'não ficou uma pasta «Telegram» dentro do disco');
  assert.strictEqual(s.comparar(b.id).enviar.length, 0);

  // 3. Editar o destino a meio não desvia a sincronização que já está a correr.
  n = 0;
  ponte.uploadArquivo = async function (o) {
    if (++n === 2) s.guardarPar({ ...c, destino: '/Outra' });
    return upload.call(this, o);
  };
  const c = s.guardarPar({ nome: 'Edita', local: pasta('edita', 3), destino: '/Edita', modo: 'atualizar', discoId: '999999' });
  s.iniciar(c.id);
  t = await acabar(c.id);
  assert.strictEqual(t.enviados, 3);
  assert.ok(index.get('/Edita/Season 8/E03.avi') && !index.get('/Outra/Season 8/E03.avi'));

  console.log('✓ sincronização: o destino acompanha o disco quando ele muda de sítio a meio!');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
