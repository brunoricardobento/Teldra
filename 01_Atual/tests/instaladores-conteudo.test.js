'use strict';
// O que entra nos instaladores do Windows e do Linux e no portátil (03_Instaladores).
// O _postinstall.js do es5-ext não pode voltar: o Dr.Web marcou o .deb 3.16.0 por causa dele (JS.Siggen5.44590).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const INSTALADORES = path.join(__dirname, '..', '..', '03_Instaladores');
if (!fs.existsSync(path.join(INSTALADORES, 'construir.js'))) {
  // Na versão portátil os testes vão sem a pasta dos instaladores
  console.log('instaladores-conteudo: sem a pasta 03_Instaladores, nada a testar.');
  process.exit(0);
}
const { ficheirosDaApp, unusedFile } = require(path.join(INSTALADORES, 'construir.js'));
const POSTINSTALL = 'node_modules/es5-ext/_postinstall.js';
const SISTEMAS = ['linux', 'windows'];
const listar = (sistema, app) => ficheirosDaApp(sistema, app).map((f) => f.split(path.sep).join('/'));

// 1) Árvore de exemplo: sai só esse ficheiro, também se o es5-ext vier dentro de outra dependência
const app = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-instaladores-'));
try {
  const aninhado = 'node_modules/websocket/' + POSTINSTALL;
  const ficam = ['server.js', 'node_modules/es5-ext/package.json', 'node_modules/es5-ext/global.js', 'node_modules/outra/_postinstall.js'];
  for (const f of [...ficam, POSTINSTALL, aninhado, 'src/chave-api.dat']) {
    fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true });
    fs.writeFileSync(path.join(app, f), '');
  }
  for (const s of SISTEMAS) assert.deepStrictEqual(listar(s, app).sort(), [...ficam].sort(), s);
} finally { fs.rmSync(app, { recursive: true, force: true }); }

// 2) A app verdadeira, com as dependências instaladas
for (const s of SISTEMAS) {
  const lista = listar(s);
  assert.ok(lista.includes('server.js') && lista.includes('node_modules/es5-ext/package.json'), `${s}: faltam ficheiros da app`);
  assert.deepStrictEqual(lista.filter((f) => /es5-ext\/_postinstall/.test(f)), [], `${s}: o _postinstall.js voltou a entrar`);
}

// 3) Nada do que é empacotado precisa dele
const dir = path.join(__dirname, '..', 'node_modules');
for (const f of listar('linux').filter((x) => /^node_modules\/.*\.(js|cjs|mjs)$/.test(x))) {
  assert.ok(!/(require\(|from\s*)['"][^'"]*es5-ext\/_postinstall/.test(fs.readFileSync(path.join(dir, '..', f), 'utf8')), `${f} usa o _postinstall.js`);
}

// 4) O portátil também o deixa de fora
const portatil = fs.readFileSync(path.join(INSTALADORES, 'Portatil', 'fazer-portatil.js'), 'utf8');
assert.ok(portatil.includes('POSTINSTALL_ES5EXT.test(rel)'), 'o portátil leva o _postinstall.js');

// 5) Os dois construtores usam a mesma lista, e o Windows apaga-o ao atualizar por cima de uma versão anterior
const fonte = fs.readFileSync(path.join(INSTALADORES, 'construir.js'), 'utf8');
for (const s of SISTEMAS) assert.ok(fonte.includes(`of ficheirosDaApp('${s}')`), `${s}: o construtor não usa ficheirosDaApp`);
const iss = fs.readFileSync(path.join(INSTALADORES, 'teldra.iss'), 'utf8');
assert.ok(iss.includes('Type: files; Name: "{app}\\node_modules\\es5-ext\\_postinstall.js"'), 'teldra.iss não apaga o _postinstall.js antigo');

// 6) The unused dependency files stay out, and nothing that is packaged loads one of them
const Module = require('module');
const appDir = path.join(__dirname, '..');
for (const s of SISTEMAS) {
  const files = listar(s);
  for (const f of ['node_modules/xlsx/xlsx.js', 'node_modules/xlsx/dist/cpexcel.js', 'node_modules/mammoth/lib/index.js', 'node_modules/xlsx/LICENSE',
    `node_modules/bufferutil/prebuilds/${s === 'linux' ? 'linux-x64' : 'win32-x64'}/bufferutil.node`]) assert.ok(files.includes(f), `${s}: ${f} is missing`);
  assert.deepStrictEqual(files.filter((f) => /\.(map|d\.ts)$/.test(f) && f.startsWith('node_modules/')), [], s);
}
const problems = [];
const lists = SISTEMAS.map((s) => [s, new Set(listar(s))]);
for (const f of new Set(lists.flatMap(([, l]) => [...l]))) {
  if (!/\.(js|cjs|mjs)$/.test(f)) continue;
  const abs = path.join(appDir, f);
  const req = Module.createRequire(abs);
  for (const m of fs.readFileSync(abs, 'utf8').matchAll(/(?:require\(|import\(|\bfrom|\bimport)\s*['"]([^'"]+)['"]/g)) {
    if (Module.isBuiltin(m[1])) continue;
    let target; try { target = req.resolve(m[1]); } catch { continue; } // optional
    const rel = path.relative(appDir, target);
    for (const [s, l] of lists) if (l.has(f) && unusedFile(rel, s)) problems.push(`${s}: ${f} -> ${m[1]}`);
  }
}
assert.deepStrictEqual(problems, [], 'packaged code loads a file left out');

console.log('instaladores-conteudo: OK');
