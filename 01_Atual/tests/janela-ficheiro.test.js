'use strict';
/** Abrir um ficheiro numa janela própria não pode mostrar primeiro o painel completo (26/12, visto pelo Bruno). */
const assert = require('assert');
const vm = require('vm');
const { renderUi } = require('../src/ui');
const html = renderUi();
const m = /<script id="janela-arranque">([\s\S]*?)<\/script>/.exec(html);
assert.ok(m && m.index < html.indexOf('<div class="app">'), 'corre antes de o painel ser desenhado');
assert.ok(/html\.janela-ficheiro \.app[^{]*\{display:none !important\}/.test(html), 'o painel fica escondido');
assert.ok(!/<div class="app">[\s\S]*id="standaloneViewer"[\s\S]*<\/aside>/.test(html), 'o visor está fora do painel');
const classes = (search) => { const l = []; vm.runInNewContext(m[1], { URLSearchParams, location: { search }, document: { documentElement: { classList: { add: (c) => l.push(c) } } } }); return l; };
assert.deepStrictEqual(classes('?popup=viewer&path=%2Fa.pdf'), ['janela-ficheiro']);
for (const s of ['', '?popup=viewer', '?path=%2Fa.pdf', '?popup=&path=']) assert.deepStrictEqual(classes(s), [], 'o painel normal aparece: ' + s);
console.log('  [PASS] Janela de um ficheiro: abre sem mostrar o painel');
