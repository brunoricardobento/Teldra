'use strict';
// Primeira leitura de um disco grande: não pode prender as operações dos outros discos (caso real de 26/12:
// numa instalação nova, desmontar um disco esperou 2 min 42 s pela leitura do «NAS Drive»).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { FilaDiscos, PrimeiraLeitura } = require('../src/fila-discos');
const { PonteTeleDrive } = require('../src/teledrive');
const { lerAoAbrir } = require('../src/releitura');
const { TX_PT } = require('./textos-visiveis.test.js');

const RAIZ = path.join(__dirname, '..');
const casos = [];
const t = (nome, fn) => casos.push([nome, fn]);
const passo = () => new Promise((r) => setTimeout(r, 15));

/** Telegram falso em que a leitura completa de um canal para a meio até se chamar soltar(id). */
function telegramFalso() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-fila-discos-'));
  const c = { total: {}, desde: {} };
  const portas = {};
  const storage = {
    async canalExiste() { return true; },
    async mensagensPorIds() { return []; },
    async procurarNoCanal() { return []; },
    async *varrerCanal(ref, minId) {
      const k = minId ? c.desde : c.total;
      k[ref.id] = (k[ref.id] || 0) + 1;
      if (minId) return;
      for (let i = 6; i > 3; i--) yield { msg: { id: i, message: '' }, info: { name: 'f' + i + '.bin', size: 1 } };
      await new Promise((r, j) => { portas[ref.id] = { r, j }; });
      for (let i = 3; i > 0; i--) yield { msg: { id: i, message: '' }, info: { name: 'f' + i + '.bin', size: 1 } };
    },
  };
  const criar = (d) => new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal: d, log: () => {} });
  return { dir, c, criar, soltar: (id) => portas[id].r(), falhar: (id) => portas[id].j(new Error('sem rede')), fim: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const NAS = { id: '101', hash: '1', title: 'TeleDrive NAS', nome: 'NAS' };
const IMG = { id: '102', hash: '1', title: 'TeleDrive Imagens', nome: 'Imagens' };

t('Desmontar e montar outros discos não esperam pela primeira leitura de um canal grande', async () => {
  const tg = telegramFalso(), fila = new FilaDiscos(), pl = new PrimeiraLeitura({ criar: tg.criar });
  const feito = [];
  const painel = fila.correr(async () => { feito.push('painel NAS'); }, () => pl.ler(NAS));
  await passo();
  await Promise.race([
    fila.correr(async () => { feito.push('desmontar T:'); }),
    new Promise((r, j) => setTimeout(() => j(new Error('o desmontar ficou preso atrás da leitura')), 1000)),
  ]);
  assert.deepStrictEqual(feito, ['desmontar T:']);
  assert.deepStrictEqual(pl.resumo(), [{ id: '101', nome: 'NAS', lidas: 3 }], 'o painel sabe o que está a ser lido e quanto já leu');
  // Um disco mais pequeno também não espera pelo grande.
  const outro = fila.correr(async () => { feito.push('painel Imagens'); }, () => pl.ler(IMG));
  await passo(); tg.soltar('102'); await outro;
  assert.deepStrictEqual(feito, ['desmontar T:', 'painel Imagens']);
  tg.soltar('101'); await painel;
  assert.deepStrictEqual(feito, ['desmontar T:', 'painel Imagens', 'painel NAS']);
  assert.deepStrictEqual(pl.resumo(), [], 'o aviso sai no fim');
  tg.fim();
});

t('Vários pedidos para o mesmo disco fazem uma só leitura, e abri-lo a seguir lê só as novidades', async () => {
  const tg = telegramFalso(), pl = new PrimeiraLeitura({ criar: tg.criar });
  const a = pl.ler(NAS), b = pl.ler(NAS);
  assert.strictEqual(a, b);
  await passo(); tg.soltar('101'); await a;
  assert.strictEqual(tg.c.total['101'], 1);
  assert.strictEqual(pl.ler(NAS), null, 'com índice guardado não volta a ler');
  assert.strictEqual(await lerAoAbrir(tg.criar(NAS), {}), 'novidades');
  assert.strictEqual(tg.c.total['101'], 1, 'dentro da fila nunca há leitura completa');
  tg.fim();
});

t('Leitura que falha: o erro chega a quem pediu, a fila continua e pode tentar-se outra vez', async () => {
  const tg = telegramFalso(), fila = new FilaDiscos(), pl = new PrimeiraLeitura({ criar: tg.criar });
  let correu = false;
  const p = fila.correr(async () => { correu = true; }, () => pl.ler(NAS));
  await passo(); tg.falhar('101');
  await assert.rejects(p, /sem rede/);
  assert.ok(!correu && !pl.resumo().length);
  assert.strictEqual(await fila.correr(async () => 'ok'), 'ok');
  const q = pl.ler(NAS); assert.ok(q, 'sem índice completo volta a ler');
  await passo(); tg.soltar('101'); await q;
  tg.fim();
});

t('As operações continuam uma de cada vez', async () => {
  const fila = new FilaDiscos(); const ordem = [];
  await Promise.all([1, 2, 3].map((n) => fila.correr(async () => { ordem.push('i' + n); await passo(); ordem.push('f' + n); if (n === 2) throw new Error('x'); }).catch(() => {})));
  assert.deepStrictEqual(ordem, ['i1', 'f1', 'i2', 'f2', 'i3', 'f3']);
});

t('Servidor: um pedido contrário durante a leitura ganha, e um disco apagado não deixa índice', async () => {
  const s = fs.readFileSync(path.join(RAIZ, 'server.js'), 'utf8');
  const ini = s.indexOf('  const anulacoes = new Map();'), fim = s.indexOf('\n  }\n', s.indexOf('function lerDiscoNovo')) + 4;
  assert.ok(ini > 0 && fim > ini);
  const apagados = [];
  let soltar;
  const ctx = {
    tg: {}, listaCanais: { discos: [NAS, IMG] }, idAtivo: () => '9', painel: new Map(), extras: new Map(), DIR: 'D', fs: { rmSync: (f) => apagados.push(f) },
    PonteTeleDrive: { arquivoDoCanal: (d, id) => d + '/' + id }, erroCanal: (m, code) => Object.assign(new Error(m), { code }),
    primeiraLeitura: { ler: () => new Promise((r) => { soltar = r; }) },
  };
  vm.createContext(ctx);
  vm.runInContext(s.slice(ini, fim) + '\nthis.ler = lerDiscoNovo; this.anular = anularPedido; this.ativar = (id) => { ultimoAtivar = id; };', ctx);
  let p = ctx.ler('101', 'painel'); soltar(); await p;
  p = ctx.ler('101', 'painel'); ctx.anular('montar', '101'); soltar(); await p; // outra ação não anula esta
  p = ctx.ler('101', 'painel'); ctx.anular('painel', '101'); soltar();
  await assert.rejects(p, (e) => e.code === 'ECANCELED');
  ctx.ativar('101'); p = ctx.ler('101', 'ativar'); ctx.ativar('102'); soltar();
  await assert.rejects(p, (e) => e.code === 'ECANCELED', 'o último disco escolhido é que fica como destino');
  p = ctx.ler('101', 'montar'); ctx.listaCanais.discos = [IMG]; soltar();
  await assert.rejects(p, (e) => e.code === 'ENOENT');
  assert.deepStrictEqual(apagados, ['D/101']);
  ctx.painel.set('102', {});
  assert.strictEqual(ctx.ler('102', 'painel'), null, 'disco já aberto não se lê outra vez');
  // Quem pode abrir um disco nunca lido lê-o antes de entrar na fila.
  for (const m of ['canalAtivar', 'canalPainel', 'canalMontar', 'canalApagar']) {
    const i = s.indexOf('    ' + m + '(body = {})');
    assert.ok(s.slice(i, s.indexOf('); },', i)).includes('lerDiscoNovo('), m + ' tem de ler o disco fora da fila');
  }
});

t('Painel: um aviso por disco, com o andamento, que sai quando a leitura acaba', () => {
  const src = fs.readFileSync(path.join(RAIZ, 'src', 'ui', 'cliente', '13-transferencias.js'), 'utf8');
  const i = src.indexOf('const avisosLeituraDisco');
  const vivos = new Map(); let n = 0;
  const ctx = { avisoEspera: (m) => { const id = ++n; vivos.set(id, m); return { texto: (x) => vivos.set(id, x), fim: () => vivos.delete(id) }; } };
  vm.createContext(ctx);
  vm.runInContext(TX_PT + '\n' + src.slice(i, src.indexOf('let vigiaTransf')) + '\nthis.m = mostrarLeiturasDiscos;', ctx);
  ctx.m([{ id: '1', nome: 'NAS', lidas: 0 }]);
  ctx.m([{ id: '1', nome: 'NAS', lidas: 5400 }, { id: '2', nome: 'Imagens', lidas: 10 }]);
  assert.strictEqual(vivos.size, 2);
  assert.ok(vivos.get(1).includes('«NAS»') && vivos.get(1).includes('5400'));
  ctx.m([{ id: '2', nome: 'Imagens', lidas: 20 }]);
  assert.strictEqual(vivos.size, 1);
  ctx.m(undefined);
  assert.strictEqual(vivos.size, 0);
});

(async () => {
  let falhas = 0;
  for (const [nome, fn] of casos) {
    try { await fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + (e && e.stack || e)); }
  }
  if (falhas) process.exit(1);
  console.log('✓ Fila dos discos e primeira leitura OK');
  process.exit(0);
})();
