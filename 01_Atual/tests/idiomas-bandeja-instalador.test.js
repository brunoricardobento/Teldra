'use strict';
// Bandeja (scripts/bandeja-*.py/.ps1) e instalador Windows (03_Instaladores/teldra.iss) nas 8 línguas.
// Os dois já usam chaves: a bandeja, txt('PT', 'EN', 'ZH') + _TX/$TX[frase inglesa][es|it|id|ru];
// o instalador, {cm:Nome} / CustomMessage('Nome') com pt./en./zh./br./es./it./id./ru.Nome em [CustomMessages].
// Guarda: texto novo num deles => tradução em todas as línguas.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let falhas = 0;
const caso = (nome, fn) => { try { fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message.split('\n').join('\n    ')); } };
const SCRIPTS = path.join(__dirname, '..', 'scripts');
const OUTRAS = ['es', 'it', 'id', 'ru'];

caso('Bandeja Linux: cada txt() tem PT, EN e ZH, e as outras línguas em _TX', () => {
  const py = fs.readFileSync(path.join(SCRIPTS, 'bandeja-linux.py'), 'utf8');
  const tx = py.slice(py.indexOf('_TX = {'), py.indexOf('\ndef txt('));
  const chaves = new Map([...tx.matchAll(/^ {4}"((?:[^"\\]|\\.)*)": \{([\s\S]*?)^ {4}\}/gm)].map((m) => [m[1], m[2]]));
  const chamadas = [...py.matchAll(/\btxt\(\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1\s*,\s*(['"])((?:(?!\3)[^\\]|\\.)*)\3\s*(,\s*['"])?/g)];
  assert.ok(chamadas.length >= 4, 'txt() não encontrado');
  const faltas = [];
  for (const m of chamadas) {
    const en = m[4];
    if (!m[5]) faltas.push('sem chinês: ' + en);
    const corpo = chaves.get(en);
    for (const l of OUTRAS) if (!corpo || !new RegExp('"' + l + '":').test(corpo)) faltas.push(l + ': ' + en);
  }
  assert.deepStrictEqual(faltas, []);
});

caso('Bandeja Windows: cada Txt tem PT, EN e ZH, e as outras línguas em $TX (ficheiro só ASCII)', () => {
  const ps = fs.readFileSync(path.join(SCRIPTS, 'bandeja-windows.ps1'), 'utf8');
  assert.ok(!/[^\x00-\x7f]/.test(ps), 'O .ps1 fica em ASCII (texto não ASCII em \\uXXXX)');
  const linhasTx = new Map([...ps.matchAll(/^ {2}'((?:[^']|'')*)' = @\{(.*)\}\s*$/gm)].map((m) => [m[1], m[2]]));
  const chamadas = [...ps.matchAll(/\(Txt\s+(?:'(?:[^']|'')*'|\([^)]*\))\s+'((?:[^']|'')*)'\s*('[^']*')?/g)];
  assert.ok(chamadas.length >= 6, 'Txt não encontrado');
  const faltas = [];
  for (const m of chamadas) {
    if (!m[2]) faltas.push('sem chinês: ' + m[1]);
    const corpo = linhasTx.get(m[1]);
    for (const l of OUTRAS) if (!corpo || !corpo.includes("'" + l + "' = ")) faltas.push(l + ': ' + m[1]);
  }
  assert.deepStrictEqual(faltas, []);
});

caso('Instalador: cada mensagem existe nas 8 línguas e todo o texto visível passa por {cm:…}', () => {
  const iss = fs.readFileSync(path.join(__dirname, '..', '..', '03_Instaladores', 'teldra.iss'), 'utf8');
  const linguas = [...iss.matchAll(/^Name: "(\w+)"; MessagesFile:/gm)].map((m) => m[1]);
  assert.deepStrictEqual(linguas.sort(), ['br', 'en', 'es', 'id', 'it', 'pt', 'ru', 'zh']);
  const sec = iss.slice(iss.indexOf('[CustomMessages]'));
  const def = new Map();
  for (const m of sec.matchAll(/^(\w+)\.(\w+)=(.*)$/gm)) {
    if (!def.has(m[2])) def.set(m[2], new Set());
    if (m[3].trim()) def.get(m[2]).add(m[1]);
  }
  const faltas = [];
  for (const [nome, ls] of def) for (const l of linguas) if (!ls.has(l)) faltas.push(l + '.' + nome);
  for (const m of iss.matchAll(/\{cm:(\w+)[},]|CustomMessage\('(\w+)'\)/g)) if (!def.has(m[1] || m[2])) faltas.push('não definida: ' + (m[1] || m[2]));
  for (const m of iss.matchAll(/\b(?:Description|StatusMsg|GroupDescription|Comment): "([^"{][^"]*)"/g)) faltas.push('texto fixo: ' + m[1]);
  assert.deepStrictEqual([...new Set(faltas)], []);
});

if (falhas) { console.log(`✗ ${falhas} verificação(ões) da bandeja/instalador falharam.`); process.exit(1); }
console.log('✓ Bandeja e instalador: todos os textos nas 8 línguas!');
