'use strict';
// Encaminhamento dos discos Telegram secundários ativos no painel (/_disco/<id>/...).
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { DriveServer } = require('../src/webdav');
const { IndexStore } = require('../src/index-store');

function pedir(port, metodo, url, token, corpo) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: metodo, path: url, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject);
    if (corpo) r.write(corpo);
    r.end();
  });
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-painel-'));
  const token = 'tok-' + Date.now();
  const main = new DriveServer({ index: new IndexStore(path.join(dir, 'i.json')), tmpDir: dir, token, log: () => {} });
  const vistos = [];
  const sub = { index: { get: (c) => (c === '/Pasta/v í.mkv' ? { type: 'file', path: c } : null) }, _handle(req, res) { vistos.push(req.url); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ url: req.url })); } };
  main.subServidor = (id) => (id === '123' || id === '-100456' ? sub : null);
  const port = await main.listen(0);
  try {
    // Caminho direto de ficheiro do disco secundário.
    let r = await pedir(port, 'GET', '/_disco/123/Pasta/a%20b.txt?download=1', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(vistos.pop(), '/Pasta/a%20b.txt?download=1');
    // API do próprio disco.
    r = await pedir(port, 'GET', '/_disco/-100456/_api/list?path=%2F', token);
    assert.strictEqual(vistos.pop(), '/_api/list?path=%2F');
    // API principal com ?path=/_disco/<id>/... vai para o disco certo, sem o prefixo.
    r = await pedir(port, 'GET', '/_api/doc/read?path=' + encodeURIComponent('/_disco/123/x/y.txt'), token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(decodeURIComponent(vistos.pop()), '/_api/doc/read?path=/x/y.txt');
    // Misturar discos no mesmo pedido é recusado.
    r = await pedir(port, 'GET', '/_api/move?from=' + encodeURIComponent('/_disco/123/a') + '&to=' + encodeURIComponent('/b'), token);
    assert.strictEqual(r.status, 400);
    r = await pedir(port, 'GET', '/_api/move?from=' + encodeURIComponent('/_disco/123/a') + '&to=' + encodeURIComponent('/_disco/-100456/b'), token);
    assert.strictEqual(r.status, 400);
    // Disco que não está no painel.
    r = await pedir(port, 'GET', '/_disco/999/x', token);
    assert.strictEqual(r.status, 404);
    // Sem autenticação não passa para o disco secundário.
    r = await pedir(port, 'GET', '/_disco/123/x', 'errado');
    assert.strictEqual(r.status, 401);
    assert.strictEqual(vistos.length, 0);
    // Endereço para o VLC: sem token, só aquele ficheiro, também de um disco do painel.
    const bilhete = main.criarBilhete('/_disco/123/Pasta/v í.mkv');
    assert.ok(bilhete);
    r = await pedir(port, 'GET', new URL(bilhete).pathname, 'sem-token');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(decodeURIComponent(vistos.pop()), '/Pasta/v í.mkv');
    r = await pedir(port, 'GET', '/_abrir/' + 'a'.repeat(36) + '/x.mkv', 'sem-token');
    assert.strictEqual(r.status, 404);
    assert.strictEqual(main.criarBilhete('/_disco/123/nao.mkv'), null);
    // O painel só tem o cookie: apagar/mover num disco secundário (POST /_disco/<id>/_api/...) tem de passar.
    const comCookie = (metodo, url, ck) => new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, method: metodo, path: url, headers: { Cookie: 'td_auth=' + ck, 'Content-Type': 'application/json' } }, (res) => {
        let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
      });
      q.on('error', reject); q.end('{}');
    });
    r = await comCookie('POST', '/_disco/123/_api/batch', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(vistos.pop(), '/_api/batch');
    r = await comCookie('POST', '/_disco/123/_api/batch', 'errado');
    assert.strictEqual(r.status, 401);
    // Só a API: escrever diretamente num ficheiro do disco secundário continua a pedir o token.
    r = await comCookie('PUT', '/_disco/123/x.txt', token);
    assert.strictEqual(r.status, 401);
    assert.strictEqual(vistos.length, 0);
    console.log('painel-discos: 13 verificações OK');
  } finally {
    await main.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch((e) => { console.error(e); process.exit(1); });
