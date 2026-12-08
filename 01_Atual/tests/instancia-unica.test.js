// Um só servidor e um só painel: trinco do servidor e guarda contra o duplo clique na bandeja.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { obterTrinco } = require('../src/instancia-unica');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-trinco-'));
const arq = path.join(dir, 'servidor.lock');

// O primeiro fica com o trinco; um segundo Teldra vivo é recusado e fica a saber quem o tem.
const a = obterTrinco(arq, { pid: 100, vivo: () => true, teldra: () => true });
assert.ok(a.ok);
assert.strictEqual(fs.readFileSync(arq, 'utf8'), '100');
const b = obterTrinco(arq, { pid: 200, vivo: () => true, teldra: () => true });
assert.deepStrictEqual(b, { ok: false, pid: 100 });

// Trinco de um processo morto, ou de um PID que agora é outro programa: é tomado.
assert.ok(obterTrinco(arq, { pid: 300, vivo: () => false, teldra: () => true }).ok);
assert.strictEqual(fs.readFileSync(arq, 'utf8'), '300');
assert.ok(obterTrinco(arq, { pid: 400, vivo: () => true, teldra: () => false }).ok);
assert.strictEqual(fs.readFileSync(arq, 'utf8'), '400');

// Libertar só apaga o trinco se ainda for seu.
const c = obterTrinco(path.join(dir, 'x.lock'), { pid: 500 });
c.libertar();
assert.ok(!fs.existsSync(path.join(dir, 'x.lock')));
fs.rmSync(dir, { recursive: true, force: true });

// O servidor pede o trinco antes de ligar o Telegram e abre o painel uma só vez enquanto ele arranca.
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const iTrinco = server.indexOf("obterTrinco(path.join(DIR, 'servidor.lock'))");
assert.ok(iTrinco > 0 && iTrinco < server.indexOf('ligarSessaoTelegram(null, { arranque: true })'), 'trinco antes da sessão do Telegram');
assert.ok(/janelaAbrirAte = Date\.now\(\) \+ 20000/.test(server), 'guarda de 20 s ao abrir o painel');
assert.ok(/if \(n > 0\) janelaAbrirAte = 0;/.test(server), 'a guarda acaba quando a página liga');
assert.strictEqual((server.match(/abrirJanelaPainel\(urlPainel\(\), DIR\)/g) || []).length, 1, 'todas as aberturas passam por abrirPainelUmaVez');

// A bandeja ignora os cliques repetidos de um duplo clique.
const scripts = path.join(__dirname, '..', 'scripts');
assert.ok(/_ultimo_abrir\[0\] < 2\.0/.test(fs.readFileSync(path.join(scripts, 'bandeja-linux.py'), 'utf8')), 'bandeja Linux com debounce');
assert.ok(/UltimoAbrir\)\.TotalSeconds -lt 2/.test(fs.readFileSync(path.join(scripts, 'bandeja-windows.ps1'), 'utf8')), 'bandeja Windows com debounce');

console.log('instancia-unica: OK');
