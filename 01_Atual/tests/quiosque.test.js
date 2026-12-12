'use strict';
// Teldra Live (modo quiosque): leitura das redes do nmcli e o painel com Wi-Fi e Desligar o PC.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const q = require('../src/quiosque');
const { renderUi } = require('../src/ui');

let falhas = 0;
function caso(nome, fn) {
  try { fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message); }
}

caso('Só liga com TELDRA_QUIOSQUE=1', () => {
  assert.strictEqual(q.emQuiosque({}), false);
  assert.strictEqual(q.emQuiosque({ TELDRA_QUIOSQUE: '0' }), false);
  assert.strictEqual(q.emQuiosque({ TELDRA_QUIOSQUE: '1' }), true);
});

caso('nmcli -t: «\\:» e «\\\\» dentro do nome da rede', () => {
  assert.deepStrictEqual(q.camposNmcli('*:Casa\\:5G:80:WPA2'), ['*', 'Casa:5G', '80', 'WPA2']);
  assert.deepStrictEqual(q.camposNmcli(':A\\\\B:10:--'), ['', 'A\\B', '10', '--']);
});

caso('Redes: uma por nome, escondidas fora, a ligada primeiro e depois por sinal', () => {
  const r = q.lerRedes(':Vizinho:40:WPA2\n*:Casa:30:WPA2\n:Vizinho:70:WPA2\n::90:WPA2\n:Café:55:--\n');
  assert.deepStrictEqual(r.map((w) => w.ssid), ['Casa', 'Vizinho', 'Café']);
  assert.strictEqual(r[0].ligada, true);
  assert.strictEqual(r[1].sinal, 70);
  assert.strictEqual(r[2].segura, false);
});

caso('Ligar a uma rede sem nome é recusado antes de chamar o nmcli', async () => {
  await assert.rejects(q.ligarWifi({ ssid: '' }), /Escolha uma rede/);
});

caso('Energia só aceita desligar ou reiniciar', async () => {
  await assert.rejects(q.energia('rm -rf'), /inválida/);
});

caso('Servidor: rotas do quiosque, sem bandeja nem gestor de ficheiros no Teldra Live', () => {
  const web = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
  for (const r of ['/_api/quiosque/wifi', '/_api/quiosque/wifi/ligar', '/_api/quiosque/energia']) assert.ok(web.includes(`'${r}'`), r);
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/bandeja = quiosque\.emQuiosque\(\) \? null : iniciarBandeja/.test(srv));
  assert.ok(srv.includes('quiosque: quiosque.emQuiosque()'));
  assert.ok((srv.match(/if \(!quiosque\.emQuiosque\(\)\) throw/g) || []).length === 3, 'as três ações recusam fora do quiosque');
});

caso('Painel: janela «Rede e energia» e o ⏻ passa a abri-la', () => {
  const html = renderUi();
  assert.ok(html.includes('id="quiosqueModal"') && html.includes('id="quiosqueRedes"'));
  assert.ok(html.includes("energiaDoPc('desligar')") && html.includes("energiaDoPc('reiniciar')"));
  assert.ok(html.includes('b.onclick = abrirQuiosque'));
});

setTimeout(() => {
  if (falhas) { console.log(`\n${falhas} falha(s).`); process.exit(1); }
  console.log('\nQuiosque: tudo certo.');
}, 50);
