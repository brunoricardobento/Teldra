'use strict';
// Avisos de tarefas em curso: ficam no ecrã («… Aguarde…») até a tarefa acabar, e a lateral dos discos
// segue o sistema (operações de discos em fila, montagens que terminam e órfãs de sessões anteriores).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { TX_PT } = require('./textos-visiveis.test.js');

const RAIZ = path.join(__dirname, '..');
const CLIENTE = path.join(RAIZ, 'src', 'ui', 'cliente');
let falhas = 0;
const pendentes = [];
function caso(nome, fn) {
  const p = Promise.resolve().then(fn).then(
    () => console.log('  [PASS] ' + nome),
    (e) => { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + (e && e.stack || e)); });
  pendentes.push(p);
  return p;
}

function base() {
  const els = {};
  const el = (id) => els[id] || (els[id] = { id, innerHTML: '', textContent: '', _cls: new Set(), classList: {
    add(c) { this._o._cls.add(c); }, remove(c) { this._o._cls.delete(c); }, contains(c) { return this._o._cls.has(c); },
    toggle(c, v) { if (v) this._o._cls.add(c); else this._o._cls.delete(c); },
  } });
  const ctx = { document: { getElementById: (id) => { const e = el(id); e.classList._o = e; return e; } }, setTimeout, clearTimeout, console };
  vm.createContext(ctx);
  vm.runInContext(TX_PT, ctx);
  const src = fs.readFileSync(path.join(CLIENTE, '01-base.js'), 'utf8');
  const ini = src.indexOf('const esc = ');
  const fim = src.indexOf('function rotaDisco');
  vm.runInContext(src.slice(ini, src.indexOf('\n', ini)) + '\n' + src.slice(src.indexOf('function toast('), fim)
    + '\nthis.emCurso = emCurso; this.avisoEspera = avisoEspera; this.toast = toast;', ctx);
  return { ctx, els };
}

caso('emCurso: o aviso «Aguarde…» fica até a tarefa acabar e sai depois, com êxito ou erro', async () => {
  const { ctx, els } = base();
  let acabar;
  const pr = ctx.emCurso('A abrir o disco «NAS Drive»…', () => new Promise((r) => { acabar = r; }));
  await new Promise((r) => setTimeout(r, 30));
  const t = els.toastTarefas;
  assert.ok(t.classList.contains('show'), 'O aviso tem de estar visível enquanto a tarefa corre');
  assert.ok(t.innerHTML.includes('A abrir o disco «NAS Drive»…') && t.innerHTML.includes('Aguarde…'));
  acabar(7);
  assert.strictEqual(await pr, 7);
  assert.ok(!t.classList.contains('show'), 'O aviso sai quando a tarefa acaba');
  await assert.rejects(ctx.emCurso('A montar…', async () => { throw new Error('falhou'); }), /falhou/);
  assert.ok(!t.classList.contains('show'), 'O aviso sai também quando a tarefa falha');
});

caso('emCurso com chave: um segundo clique enquanto a primeira corre não repete a tarefa', async () => {
  const { ctx } = base();
  let vezes = 0, acabar;
  const fn = () => { vezes++; return new Promise((r) => { acabar = r; }); };
  const a = ctx.emCurso('A montar o disco…', fn, 'canal:montar:1');
  const b = ctx.emCurso('A montar o disco…', fn, 'canal:montar:1');
  acabar('ok');
  assert.deepStrictEqual([await a, await b], ['ok', 'ok']);
  assert.strictEqual(vezes, 1);
  await ctx.emCurso('A montar o disco…', async () => { vezes++; }, 'canal:montar:1');
  assert.strictEqual(vezes, 2, 'Depois de acabar, pode voltar a correr');
});

caso('Nenhum aviso de ação em curso («A …» com reticências) desaparece sozinho num toast', () => {
  const maus = [];
  for (const f of fs.readdirSync(CLIENTE).filter((x) => x.endsWith('.js'))) {
    fs.readFileSync(path.join(CLIENTE, f), 'utf8').split('\n').forEach((l, i) => {
      if (/\btoast\(\s*\(?\s*['"](A |Abre-se )[^'"]*/.test(l) && /(…|\.\.\.)/.test(l) && !/em segundo plano|acompanha na caixa das transferências/.test(l) && !/'A abrir no /.test(l)) maus.push(f + ':' + (i + 1) + ': ' + l.trim());
    });
  }
  assert.deepStrictEqual(maus, [], 'Usar emCurso()/avisoEspera() em vez de toast()');
});

caso('Servidor: as operações de discos correm em fila e o mesmo disco nunca fica em duas letras', () => {
  const s = fs.readFileSync(path.join(RAIZ, 'server.js'), 'utf8');
  for (const m of ['canalCriar', 'canalAtivar', 'canalPainel', 'canalApagar', 'canalMontar', 'canalDesmontar', 'mountStart', 'mountStop']) {
    assert.ok(new RegExp('\\b' + m + '\\([^)]*\\) \\{ return naFilaDiscos\\(').test(s), m + ' tem de passar por naFilaDiscos');
  }
  assert.ok(/aoTerminarMontagem\(m, /.test(s) && /aoTerminarMontagem\(x\.mount, /.test(s), 'As montagens que terminam saem do estado');
  assert.ok(/limparMontagensOrfas\(DIR, log\)/.test(s), 'Arranque limpa as montagens órfãs');
});

caso('Montagens órfãs: pids mortos ou que já não são rclone são esquecidos sem matar nada', () => {
  const { limparMontagensOrfas, lerPids } = require('../src/rclone-mount');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-orfas-'));
  fs.writeFileSync(path.join(dir, 'montagens-rclone.json'), JSON.stringify([{ pid: 999999, ponto: 'N:' }, { pid: process.pid, ponto: 'T:' }]));
  const limpos = limparMontagensOrfas(dir, () => {});
  assert.deepStrictEqual(limpos, [], 'Nem um pid inexistente nem este node (não é rclone) contam');
  assert.deepStrictEqual(lerPids(dir), []);
  assert.ok(!fs.existsSync(path.join(dir, 'montagens-rclone.json')));
  fs.rmSync(dir, { recursive: true, force: true });
});

Promise.all(pendentes).then(() => {
  console.log(falhas ? `\n${falhas} falha(s).` : '\nAvisos de tarefas: tudo certo.');
  process.exit(falhas ? 1 : 0);
});
