'use strict';
// Links externos e login Google: no navegador do sistema (perfil principal), nunca na janela do painel.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { ehEnderecoWeb, abrirNoNavegadorPadrao } = require('../src/navegador');
const ler = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

(async () => {
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=a&redirect_uri=http%3A%2F%2F127.0.0.1%3A8388%2Fx&state=1';
  assert.ok(ehEnderecoWeb(url));
  for (const mau of ['', 'http://x.com/', 'file:///etc/passwd', 'javascript:alert(1)', '--help', 'https://x.com/" --y', "https://x.com/'", 'https://u:p@x.com/', 'https://x.com/a b']) {
    assert.ok(!ehEnderecoWeb(mau), mau);
    await assert.rejects(abrirNoNavegadorPadrao(mau, { spawnImpl: () => { throw new Error('não devia lançar'); } }), /Endereço inválido/);
  }

  const chamadas = [];
  const falso = (fim) => (cmd, args) => {
    chamadas.push([cmd, args]);
    const f = new EventEmitter(); f.unref = () => {};
    if (fim) setImmediate(() => f.emit(...fim));
    return f;
  };
  const abrir = (plataforma, fim) => abrirNoNavegadorPadrao(url, { plataforma, spawnImpl: falso(fim), esperaMs: 30 });
  assert.strictEqual((await abrir('linux', ['exit', 0])).ok, true);
  assert.deepStrictEqual(chamadas[0], ['xdg-open', [url]]); // sem --user-data-dir nem --app: é o perfil principal
  assert.strictEqual((await abrir('win32', ['exit', 1])).ok, true);
  assert.deepStrictEqual(chamadas[1], ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]);
  assert.strictEqual((await abrir('linux', null)).ok, true, 'xdg-open que fica vivo com o navegador = aberto');
  assert.strictEqual((await abrir('linux', ['exit', 3])).ok, false, 'sem navegador: o painel abre');
  assert.strictEqual((await abrir('linux', ['error', new Error('ENOENT')])).ok, false);

  // O painel: só window.open de páginas do próprio Teldra, ou como último recurso.
  const defs = ler('src', 'ui', 'cliente', '03-definicoes.js');
  assert.ok(/if \(!r\.aberta\) janela = window\.open\(r\.url/.test(defs));
  assert.strictEqual((defs.match(/window\.open\(/g) || []).length, 1);
  assert.ok(!/window\.open\(/.test(ler('src', 'ui', 'cliente', '19-atualizacoes.js')));
  assert.ok(/'\/_api\/abrir-link': 'abrirLink'/.test(ler('src', 'webdav.js')));

  // Qualquer <a> para outro endereço é apanhado; os do próprio painel não.
  const corpo = /function apanharLinkExterno\(ev\) \{[\s\S]*?\n\}/.exec(ler('src', 'ui', 'cliente', '04-selecao-menus.js'))[0];
  const abertos = [];
  const apanhar = new Function('location', 'abrirFora', corpo + '; return apanharLinkExterno;')({ origin: 'http://127.0.0.1:8388' }, (u) => abertos.push(u));
  const clicar = (href, extra) => {
    const u = new URL(href); let travado = false;
    apanhar({ type: 'click', button: 0, target: { closest: () => ({ href, protocol: u.protocol, origin: u.origin }) }, preventDefault() { travado = true; }, ...extra });
    return travado;
  };
  assert.strictEqual(clicar('https://ko-fi.com/brunoricardobento'), true);
  assert.strictEqual(clicar('https://my.telegram.org/', { type: 'auxclick', button: 1 }), true);
  assert.strictEqual(clicar('https://my.telegram.org/', { type: 'auxclick', button: 2 }), false);
  assert.strictEqual(clicar('http://127.0.0.1:8388/a.pdf?download=1'), false);
  assert.deepStrictEqual(abertos, ['https://ko-fi.com/brunoricardobento', 'https://my.telegram.org/']);

  console.log('✓ Todos os testes navegador passaram!');
})().catch((e) => { console.error(e); process.exit(1); });
