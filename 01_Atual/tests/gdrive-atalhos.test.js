'use strict';
// Atalhos do Google Drive (pastas partilhadas postas dentro de outras), ficheiros de outros autores
// e endereço dos atalhos .gsheet/.glink com a conta certa.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PonteGoogleDrive } = require('../src/gdrive');
const tiposGoogle = require('../src/tipos-google');

const F = 'application/vnd.google-apps.folder';
const S = 'application/vnd.google-apps.shortcut';
const it = (id, name, mimeType, parents, extra = {}) => ({ id, name, mimeType, parents, size: 1, mtime: 1, ctime: 1, starred: false, trashed: false, webViewLink: '', ...extra });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-gd-atalhos-'));
try {
  const gd = new PonteGoogleDrive({ dadosDir: tmp, fetchImpl: async () => { throw new Error('sem rede'); } });
  gd.cache.rootId = 'R';
  gd.cache.items = Object.fromEntries([
    it('P', 'Partilhada', F, ['R']), // pasta minha, partilhada com outros
    it('a', 'meu.txt', 'text/plain', ['P']),
    it('b', 'do-colega.txt', 'text/plain', ['P'], { deOutro: true }), // outro autor, dentro da minha pasta
    it('X', 'Pasta do colega', F, [], { deOutro: true }), // só em «Partilhados comigo»
    it('x1', 'relatorio.pdf', 'application/pdf', ['X'], { deOutro: true }),
    it('XS', 'Sub', F, ['X'], { deOutro: true }),
    it('x2', 'Folha', 'application/vnd.google-apps.spreadsheet', ['XS'], { deOutro: true }),
    it('solto', 'solto.txt', 'text/plain', [], { deOutro: true }), // partilhado comigo, sem pasta
    it('T', 'Trabalho', F, ['R']),
    it('sc', 'Pasta do colega', S, ['T'], { alvoId: 'X', alvoMime: F }), // atalho para a pasta do colega
    it('sf', 'Atalho folha', S, ['R'], { alvoId: 'x2', alvoMime: 'application/vnd.google-apps.spreadsheet' }),
    it('ciclo', 'volta', S, ['XS'], { alvoId: 'X', alvoMime: F }), // atalho que aponta para um antepassado
  ].map((i) => [i.id, i]));

  const { pastas, ficheiros } = gd._construirArvore();
  const P = pastas.map((p) => p.path);
  const Fi = ficheiros.map((f) => f.path);

  // Ficheiros de outros autores numa pasta minha aparecem (antes só os meus).
  assert.ok(Fi.includes('/Partilhada/meu.txt'));
  assert.ok(Fi.includes('/Partilhada/do-colega.txt'));
  // O que está só em «Partilhados comigo» não vai parar à raiz.
  assert.ok(!P.includes('/Pasta do colega'));
  assert.ok(!Fi.includes('/solto.txt'));
  // O atalho de pasta é uma pasta com o conteúdo do alvo.
  assert.ok(P.includes('/Trabalho/Pasta do colega'));
  assert.ok(P.includes('/Trabalho/Pasta do colega/Sub'));
  assert.ok(Fi.includes('/Trabalho/Pasta do colega/relatorio.pdf'));
  assert.ok(Fi.includes('/Trabalho/Pasta do colega/Sub/Folha.xlsx'));
  assert.ok(!Fi.some((f) => f.includes('/volta')), 'o atalho em ciclo não é ficheiro');
  assert.ok(!P.some((p) => p.includes('/Sub/volta')), 'o atalho em ciclo não se repete sem fim');
  // Escrever lá dentro vai para a pasta alvo; apagar/mover o atalho mexe só no atalho.
  assert.strictEqual(gd._pathToId.get('/trabalho/pasta do colega'), 'X');
  assert.strictEqual(gd._idDoItem('/Trabalho/Pasta do colega'), 'sc');
  assert.strictEqual(gd._idDoItem('/Trabalho/Pasta do colega/relatorio.pdf'), 'x1');
  // O atalho para um ficheiro continua ficheiro.
  assert.ok(Fi.includes('/Atalho folha'));

  // Aplicado ao índice, o atalho para uma folha abre a folha (tipo .gsheet e endereço do alvo).
  const { IndexStore } = require('../src/index-store');
  const index = new IndexStore(path.join(tmp, 'index.json'));
  gd.aplicar(index, '/');
  const nd = index.get('/Atalho folha');
  assert.ok(nd && nd.isGoogleDoc);
  assert.strictEqual(nd.gMime, 'application/vnd.google-apps.spreadsheet');
  assert.strictEqual(tiposGoogle.nomeNoDisco(nd), 'Atalho folha.gsheet');
  assert.ok(nd.webViewLink.includes('x2'));
  assert.ok(index.get('/Trabalho/Pasta do colega/Sub'), 'pasta do atalho existe no índice');

  // Endereço com a conta (authuser) para o navegador abrir na conta certa.
  const j = JSON.parse(tiposGoogle.conteudo({ gdId: 'abc', webViewLink: 'https://docs.google.com/spreadsheets/d/abc/edit?usp=drivesdk' }, 'eu@gmail.com').toString('utf8'));
  assert.strictEqual(j.url, 'https://docs.google.com/spreadsheets/d/abc/edit?usp=drivesdk&authuser=eu%40gmail.com');
  assert.strictEqual(tiposGoogle.urlDoc({ gdId: 'abc' }, ''), 'https://drive.google.com/open?id=abc');
  assert.strictEqual(tiposGoogle.urlDoc({ gdId: 'abc' }, 'eu@gmail.com'), 'https://drive.google.com/open?id=abc&authuser=eu%40gmail.com');

  // Cache antiga (sem atalhos nem outros autores) obriga a uma varredura total.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-gd-v-'));
  const gd0 = new PonteGoogleDrive({ dadosDir: dir2, fetchImpl: async () => { throw new Error('x'); } });
  fs.writeFileSync(gd0.arqCache, JSON.stringify({ rootId: 'R', startPageToken: '123', items: {} }));
  const gd2 = new PonteGoogleDrive({ dadosDir: dir2, fetchImpl: async () => { throw new Error('x'); } });
  assert.strictEqual(gd2.cache.startPageToken, '');
  fs.rmSync(dir2, { recursive: true, force: true });

  // Documentos abertos a partir do painel: no navegador do utilizador (com sessão), nunca na janela do painel.
  const chamadas = [];
  const falso = (cmd, args) => { chamadas.push([cmd, args]); return { on() {}, unref() {} }; };
  const lnk = 'https://docs.google.com/document/d/X/edit';
  tiposGoogle.abrirNoNavegador(lnk, { email: 'eu@gmail.com', appDir: '/app', plataforma: 'linux', spawnImpl: falso });
  assert.strictEqual(chamadas[0][0], 'python3');
  assert.deepStrictEqual(chamadas[0][1].slice(2), ['--url', lnk + '?authuser=eu%40gmail.com', 'eu@gmail.com']);
  assert.ok(/abrir-google\.py$/.test(chamadas[0][1][1]));
  tiposGoogle.abrirNoNavegador(lnk, { plataforma: 'win32', spawnImpl: falso });
  assert.deepStrictEqual(chamadas[1], ['rundll32.exe', ['url.dll,FileProtocolHandler', lnk]]);
  for (const mau of ['http://docs.google.com/x', 'https://evil.com/google.com/', 'file:///etc/passwd', 'https://docs.google.com/x" --y']) {
    assert.throws(() => tiposGoogle.abrirNoNavegador(mau, { plataforma: 'linux', spawnImpl: falso }));
  }
  assert.strictEqual(chamadas.length, 2);
  // O painel já não abre os links do Google na própria janela (perfil sem login).
  const menus = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '04-selecao-menus.js'), 'utf8');
  assert.ok(!/window\.open\(it\.webViewLink/.test(menus), 'webViewLink tem de passar por abrirNoGoogle');
  assert.ok(/'\/_api\/abrir-google': 'abrirNoGoogle'/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8')));

  console.log('✓ Todos os testes gdrive-atalhos passaram!');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
