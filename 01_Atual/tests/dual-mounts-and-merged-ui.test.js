'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { iniciarFake } = require('../server');
const { PonteGoogleDrive, FOLDER_MIME } = require('../src/gdrive');
const { limparCacheRclone } = require('../src/cache-manager');
const { renderUi } = require('../src/ui');

function makeFakeGdrive(dir) {
  const store = new Map();
  let nextId = 1;
  store.set('gd-root', { id: 'gd-root', name: 'My Drive', mimeType: FOLDER_MIME, parents: [], size: '0', modifiedTime: new Date().toISOString() });
  store.set('gd-q1', { id: 'gd-q1', name: 'Inquérito', mimeType: 'application/vnd.google-apps.form', parents: ['gd-root'], modifiedTime: new Date().toISOString(), webViewLink: 'https://docs.google.com/forms/d/gd-q1/edit' });
  store.set('gd-x1', { id: 'gd-x1', name: 'Coisa nova', mimeType: 'application/vnd.google-apps.tipo-que-ainda-nao-existe', parents: ['gd-root'], modifiedTime: new Date().toISOString() });
  store.set('gd-s1', { id: 'gd-s1', name: 'Orçamento', mimeType: 'application/vnd.google-apps.spreadsheet', parents: ['gd-root'], modifiedTime: new Date().toISOString(), webViewLink: 'https://docs.google.com/spreadsheets/d/gd-s1/edit' });
  store.set('gd-f1', { id: 'gd-f1', name: 'notas-google.txt', mimeType: 'text/plain', parents: ['gd-root'], size: '17', modifiedTime: new Date().toISOString(), content: Buffer.from('Ola Google Drive!') });
  store.set('gd-dir-comum', { id: 'gd-dir-comum', name: 'Comum', mimeType: FOLDER_MIME, parents: ['gd-root'], size: '0', modifiedTime: new Date().toISOString() });
  store.set('gd-f2', { id: 'gd-f2', name: 'do-google.txt', mimeType: 'text/plain', parents: ['gd-dir-comum'], size: '10', modifiedTime: new Date().toISOString(), content: Buffer.from('0123456789') });

  const uploadSessions = new Map();
  const fakeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const okJson = (obj, status = 200, headers = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
      text: async () => JSON.stringify(obj),
      json: async () => obj,
    });

    if (u.pathname.endsWith('/changes/startPageToken')) return okJson({ startPageToken: '10' });
    if (u.pathname.endsWith('/about')) {
      return okJson({
        user: { displayName: 'Teste GD', emailAddress: 'teste@gmail.com' },
        storageQuota: { limit: String(15 * 1024 ** 3), usage: String(2 * 1024 ** 3) },
      });
    }
    if (u.pathname.endsWith('/files/root')) return okJson({ id: 'gd-root' });
    if (u.pathname.endsWith('/upload/drive/v3/files') && method === 'POST') {
      const meta = JSON.parse(opts.body);
      const sessId = 'sess-' + (nextId++);
      uploadSessions.set(sessId, { meta, chunks: [] });
      return okJson({}, 200, { location: `https://www.googleapis.com/upload/session/${sessId}` });
    }
    if (u.pathname.startsWith('/upload/session/') && method === 'PUT') {
      const sessId = u.pathname.split('/').pop();
      const s = uploadSessions.get(sessId);
      const buf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body || '');
      s.chunks.push(buf);
      const full = Buffer.concat(s.chunks);
      const id = 'gd-up-' + (nextId++);
      const rec = {
        id,
        name: s.meta.name,
        mimeType: 'text/plain',
        parents: s.meta.parents || ['gd-root'],
        size: String(full.length),
        modifiedTime: new Date().toISOString(),
        content: full,
      };
      store.set(id, rec);
      return okJson(rec, 200);
    }
    if (u.pathname.endsWith('/files') && method === 'GET') {
      const files = [...store.values()].filter((x) => x.id !== 'gd-root').map(({ content, ...rest }) => rest);
      return okJson({ files });
    }
    if (u.pathname.endsWith('/files') && method === 'POST') {
      const meta = JSON.parse(opts.body);
      const id = 'gd-dir-' + (nextId++);
      const rec = { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents || ['gd-root'], size: '0', modifiedTime: new Date().toISOString() };
      store.set(id, rec);
      return okJson(rec);
    }
    const mFile = /\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (mFile) {
      const id = decodeURIComponent(mFile[1]);
      const rec = store.get(id);
      if (!rec) return okJson({ error: { message: 'Not found' } }, 404);
      if (method === 'GET' && u.searchParams.get('alt') === 'media') {
        const buf = rec.content || Buffer.alloc(0);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        };
      }
      if (method === 'PATCH') {
        const patch = JSON.parse(opts.body || '{}');
        if (patch.name) rec.name = patch.name;
        if (patch.trashed !== undefined) rec.trashed = !!patch.trashed;
        if (u.searchParams.get('addParents')) rec.parents = [u.searchParams.get('addParents')];
        const { content, ...rest } = rec;
        return okJson(rest);
      }
      if (method === 'DELETE') {
        store.delete(id);
        return { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
      }
    }
    return okJson({ error: { message: 'Unhandled ' + method + ' ' + url } }, 500);
  };

  const gd = new PonteGoogleDrive({ dadosDir: dir, fetchImpl: fakeFetch });
  gd.connectFromRcloneToken({ access_token: 'tok-gd', refresh_token: 'ref-gd', expiry: new Date(Date.now() + 3600000).toISOString() });
  return gd;
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-dual-test-'));
  let srv = null;
  try {
    const gd = makeFakeGdrive(tmpDir);
    await gd.varreduraTotal();

    const token = 'test-dual-token';
    const ctx = await iniciarFake({ gdrive: gd, token, porta: 0 });
    srv = ctx.server;
    const base = `http://127.0.0.1:${srv.port}`;
    const hdr = { Authorization: `Bearer ${token}` };

    // Cria pasta "Comum" e ficheiro também no Telegram para testar fusão!
    await ctx.ponte.criarPasta('/Telegram/Comum', ctx.index);
    const tmpUpload = path.join(tmpDir, 'tg-comum.txt');
    fs.writeFileSync(tmpUpload, 'Do Telegram!');
    await ctx.ponte.uploadArquivo({ caminhoLocal: tmpUpload, caminhoDrive: '/Telegram/Comum/do-telegram.txt', index: ctx.index });

    // 1. WebDAV dedicado Telegram (/_dav/telegram)
    {
      const r = await fetch(`${base}/_dav/telegram/`, { method: 'PROPFIND', headers: { ...hdr, Depth: '1' } });
      assert.strictEqual(r.status, 207);
      const xml = await r.text();
      assert.ok(xml.includes('/_dav/telegram/ola.txt'), 'Telegram WebDAV deve expor ola.txt na raiz');
      assert.ok(xml.includes('/_dav/telegram/Comum/'), 'Telegram WebDAV deve expor Comum/');
      assert.ok(!xml.includes('notas-google.txt'), 'Telegram WebDAV não deve vazar ficheiros Google Drive');

      const rGet = await fetch(`${base}/_dav/telegram/ola.txt`, { headers: hdr });
      assert.strictEqual(rGet.status, 200);
      assert.strictEqual(await rGet.text(), 'Conteudo de teste raiz TeleDrive');
    }

    // 1b. Ficheiro novo vazio (0 bytes) no disco Telegram tem de se deixar renomear (bug do Explorador 0x8007045D)
    {
      const rPut = await fetch(`${base}/_dav/telegram/Novo Documento.txt`, { method: 'PUT', headers: { ...hdr, 'Content-Length': '0' }, body: '' });
      assert.ok(rPut.status === 201 || rPut.status === 204, 'PUT vazio aceite');
      const rMv = await fetch(`${base}/_dav/telegram/Novo Documento.txt`, {
        method: 'MOVE',
        headers: { ...hdr, Destination: `${base}/_dav/telegram/Notas.txt` },
      });
      assert.ok(rMv.status === 201 || rMv.status === 204, 'MOVE de ficheiro vazio deve funcionar (recebido ' + rMv.status + ')');
      const xml = await (await fetch(`${base}/_dav/telegram/`, { method: 'PROPFIND', headers: { ...hdr, Depth: '1' } })).text();
      assert.ok(xml.includes('/_dav/telegram/Notas.txt'), 'nome novo visível');
      assert.ok(!xml.includes('Novo%20Documento.txt') && !xml.includes('Novo Documento.txt'), 'nome antigo desapareceu');
      const rPut2 = await fetch(`${base}/_dav/telegram/Notas.txt`, { method: 'PUT', headers: hdr, body: 'agora com texto' });
      assert.ok(rPut2.status === 201 || rPut2.status === 204);
      const rGet = await fetch(`${base}/_dav/telegram/Notas.txt`, { headers: hdr });
      assert.strictEqual(await rGet.text(), 'agora com texto');
      const rMv2 = await fetch(`${base}/_dav/telegram/Notas.txt`, { method: 'MOVE', headers: { ...hdr, Destination: `${base}/_dav/telegram/Comum/Notas.txt` } });
      assert.ok(rMv2.status === 201 || rMv2.status === 204, 'ficheiro com conteúdo continua a mover-se');
      await fetch(`${base}/_dav/telegram/Comum/Notas.txt`, { method: 'DELETE', headers: hdr });
    }

    // 2. WebDAV dedicado Google Drive (/_dav/gdrive): PROPFIND + quota real + MKCOL + PUT + MOVE + GET
    {
      // A raiz do disco só tem «O meu disco» (como G:\O meu disco no Google Drive da Google).
      const r0 = await fetch(`${base}/_dav/gdrive/`, { method: 'PROPFIND', headers: { ...hdr, Depth: '1' } });
      assert.strictEqual(r0.status, 207);
      const xml0 = await r0.text();
      assert.ok(xml0.includes('/_dav/gdrive/O%20meu%20disco/'), 'a raiz do disco mostra «O meu disco»');
      assert.ok(!xml0.includes('notas-google.txt'), 'os ficheiros não ficam na raiz do disco');
      assert.ok(xml0.includes(`<D:quota-used-bytes>${2 * 1024 ** 3}</D:quota-used-bytes>`), 'a raiz reporta a quota do Google Drive');
      const rRaizPut = await fetch(`${base}/_dav/gdrive/desktop.ini`, { method: 'PUT', headers: hdr, body: 'x' });
      assert.strictEqual(rRaizPut.status, 403, 'não se criam ficheiros ao lado de «O meu disco»');
      const rRaizDel = await fetch(`${base}/_dav/gdrive/O%20meu%20disco`, { method: 'DELETE', headers: hdr });
      assert.strictEqual(rRaizDel.status, 403, '«O meu disco» não se apaga');

      const r = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/`, { method: 'PROPFIND', headers: { ...hdr, Depth: '1' } });
      assert.strictEqual(r.status, 207);
      const xml = await r.text();
      assert.ok(xml.includes('/_dav/gdrive/O%20meu%20disco/notas-google.txt'), 'Google Drive WebDAV deve expor notas-google.txt em «O meu disco»');
      // Documentos da Google: ficheiro pequeno «.gsheet»/«.gform»… como na app oficial, nunca o «ficheiro» falso (que travava o Nemo).
      const atalho = `${base}/_dav/gdrive/O%20meu%20disco/Or%C3%A7amento.gsheet`;
      assert.ok(xml.includes('/_dav/gdrive/O%20meu%20disco/Or%C3%A7amento.gsheet<'), 'a folha da Google aparece como .gsheet');
      assert.ok(xml.includes('/_dav/gdrive/O%20meu%20disco/Inqu%C3%A9rito.gform<'), 'o formulário aparece como .gform');
      assert.ok(xml.includes('/_dav/gdrive/O%20meu%20disco/Coisa%20nova.glink<'), 'um tipo da Google desconhecido aparece como .glink');
      const rLink = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/Coisa%20nova.glink`, { headers: hdr });
      assert.ok((await rLink.text()).includes('"url":"https://drive.google.com/open?id=gd-x1'), 'o .glink abre a página do ficheiro no Drive');
      assert.ok(!xml.includes('Or%C3%A7amento.xlsx'), 'o nome falso .xlsx não aparece no disco');
      const rAt = await fetch(atalho, { headers: hdr });
      assert.strictEqual(rAt.status, 200);
      const txtAt = await rAt.text();
      const jAt = JSON.parse(txtAt);
      assert.ok(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/gd-s1\/edit(\?authuser=[^&]+)?$/.test(jAt.url), 'o .gsheet leva ao Google Sheets');
      assert.strictEqual(jAt.doc_id, 'gd-s1', 'tem o doc_id, como os da app oficial');
      assert.strictEqual(Number(rAt.headers.get('content-length')), Buffer.byteLength(txtAt), 'tamanho certo, sem descarregar nada da Google');
      const rFalso = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/Or%C3%A7amento.xlsx`, { headers: hdr });
      assert.strictEqual(rFalso.status, 404, 'o .xlsx falso fica escondido no disco');
      const rPutAt = await fetch(atalho, { method: 'PUT', headers: hdr, body: 'estragar' });
      assert.strictEqual(rPutAt.status, 403, 'não se grava por cima de um documento da Google');
      const rMvAt = await fetch(atalho, { method: 'MOVE', headers: { ...hdr, Destination: `${base}/_dav/gdrive/O%20meu%20disco/Contas.gsheet` } });
      assert.ok(rMvAt.status === 201 || rMvAt.status === 204, 'renomear o atalho renomeia o documento');
      assert.ok(ctx.index.get('/GoogleDrive/Contas.xlsx'), 'no índice fica «Contas.xlsx» (documento da Google)');
      assert.ok(!xml.includes('ola.txt'), 'Google Drive WebDAV não deve vazar ficheiros Telegram');
      assert.ok(xml.includes(`<D:quota-used-bytes>${2 * 1024 ** 3}</D:quota-used-bytes>`), 'Deve reportar quota usada real do Google Drive');

      const rMk = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/PastaNova`, { method: 'MKCOL', headers: hdr });
      assert.strictEqual(rMk.status, 201);

      const rPut = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/PastaNova/teste.txt`, { method: 'PUT', headers: hdr, body: 'conteudo-gdrive' });
      assert.strictEqual(rPut.status, 201);

      const rMv = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/PastaNova/teste.txt`, {
        method: 'MOVE',
        headers: { ...hdr, Destination: `${base}/_dav/gdrive/O%20meu%20disco/PastaNova/renomeado.txt` },
      });
      assert.ok(rMv.status === 201 || rMv.status === 204);

      const rGet = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/PastaNova/renomeado.txt`, { headers: hdr });
      assert.strictEqual(rGet.status, 200);
      assert.strictEqual(await rGet.text(), 'conteudo-gdrive');
    }

    // 2b. Apagar pelo disco montado vai para a Reciclagem (Google e Teldra); só temporários vão de vez
    {
      const rDel = await fetch(`${base}/_dav/gdrive/O%20meu%20disco/PastaNova/renomeado.txt`, { method: 'DELETE', headers: hdr });
      assert.strictEqual(rDel.status, 204);
      const lixoGd = gd.listarLixo();
      assert.ok(lixoGd.some((i) => /renomeado\.txt$/.test(i.name || i.path || '')), 'Google Drive: apagado pelo disco fica na Reciclagem do Google');

      await fetch(`${base}/_dav/telegram/Rascunho.txt`, { method: 'PUT', headers: hdr, body: 'nao perder' });
      const rDelTd = await fetch(`${base}/_dav/telegram/Rascunho.txt`, { method: 'DELETE', headers: hdr });
      assert.strictEqual(rDelTd.status, 204);
      const lixoTd = ctx.ponte.listarLixo();
      assert.ok(lixoTd.some((i) => /Rascunho\.txt$/.test(i.name || i.path || '')), 'Telegram: apagado pelo disco fica na Reciclagem do Teldra');
      const xml = await (await fetch(`${base}/_dav/telegram/`, { method: 'PROPFIND', headers: { ...hdr, Depth: '1' } })).text();
      assert.ok(!xml.includes('Rascunho.txt'), 'Telegram: deixa de aparecer no disco');

      await fetch(`${base}/_dav/telegram/gravar~123.tmp`, { method: 'PUT', headers: hdr, body: 'temporario' });
      await fetch(`${base}/_dav/telegram/gravar~123.tmp`, { method: 'DELETE', headers: hdr });
      assert.ok(!ctx.ponte.listarLixo().some((i) => /\.tmp$/.test(i.name || i.path || '')), 'temporários de programas não enchem a Reciclagem');
      console.log('  [PASS] Apagar pelo disco vai para a Reciclagem (Google e Teldra); temporários vão de vez');
    }

    // 3. UI Toggle: só Telegram
    {
      const data = await (await fetch(`${base}/_api/list?path=/&sources=telegram`, { headers: hdr })).json();
      assert.strictEqual(data.mergedMode, false);
      assert.deepStrictEqual(data.activeSources, ['telegram']);
      assert.ok(data.items.some((i) => i.name === 'ola.txt' && i.origem === 'teledrive'));
      assert.ok(!data.items.some((i) => i.name === 'notas-google.txt'));
      assert.strictEqual(data.writeTargets.length, 1);
      assert.strictEqual(data.writeTargets[0].kind, 'teledrive');
    }

    // 4. UI Toggle: só Google Drive
    {
      const data = await (await fetch(`${base}/_api/list?path=/&sources=gdrive`, { headers: hdr })).json();
      assert.strictEqual(data.mergedMode, false);
      assert.deepStrictEqual(data.activeSources, ['gdrive']);
      assert.ok(data.items.some((i) => i.name === 'notas-google.txt' && i.origem === 'gdrive'));
      assert.ok(!data.items.some((i) => i.name === 'ola.txt'));
      assert.strictEqual(data.writeTargets.length, 1);
      assert.strictEqual(data.writeTargets[0].kind, 'gdrive');
    }

    // 5. UI Toggle: AMBOS LIGADOS -> MODO FUNDIDO!
    {
      const data = await (await fetch(`${base}/_api/list?path=/&sources=telegram,gdrive`, { headers: hdr })).json();
      assert.strictEqual(data.mergedMode, true);
      assert.deepStrictEqual(data.activeSources, ['telegram', 'gdrive']);
      assert.ok(data.items.some((i) => i.name === 'ola.txt' && i.origem === 'teledrive'), 'Ficheiro Telegram deve aparecer na raiz fundida');
      assert.ok(data.items.some((i) => i.name === 'notas-google.txt' && i.origem === 'gdrive'), 'Ficheiro Google Drive deve aparecer na raiz fundida');
      const comum = data.items.find((i) => i.name === 'Comum');
      assert.ok(comum && comum.merged === true && comum.origem === 'both', 'Pastas homónimas devem ser fundidas');
      assert.strictEqual(comum.paths.length, 2);
      assert.strictEqual(data.writeTargets.length, 2);

      // Entrar na pasta fundida /Comum mostra ficheiros das duas nuvens juntos!
      const sub = await (await fetch(`${base}/_api/list?path=/Comum&sources=telegram,gdrive`, { headers: hdr })).json();
      assert.ok(sub.items.some((i) => i.name === 'do-telegram.txt' && i.origem === 'teledrive'));
      assert.ok(sub.items.some((i) => i.name === 'do-google.txt' && i.origem === 'gdrive'));
    }

    // 6. /_api/info resolve caminhos corretos nos 2 discos virtuais (M: e G:)
    {
      const infoTd = await (await fetch(`${base}/_api/info?path=/Telegram/ola.txt`, { headers: hdr })).json();
      const infoGd = await (await fetch(`${base}/_api/info?path=/GoogleDrive/notas-google.txt`, { headers: hdr })).json();
      assert.ok(infoTd.mountPath.includes('M:') && infoTd.mountPath.includes('ola.txt'));
      assert.ok(infoGd.mountPath.includes('G:') && infoGd.mountPath.includes('notas-google.txt'));
    }

    // 7. Cache manager limpa subpastas cache/telegram e cache/gdrive
    {
      const cDir = path.join(tmpDir, 'cache-test');
      fs.mkdirSync(path.join(cDir, 'telegram', 'vfs'), { recursive: true });
      fs.mkdirSync(path.join(cDir, 'gdrive', 'vfs'), { recursive: true });
      fs.writeFileSync(path.join(cDir, 'telegram', 'vfs', 'a.bin'), Buffer.alloc(100));
      fs.writeFileSync(path.join(cDir, 'gdrive', 'vfs', 'b.bin'), Buffer.alloc(200));
      const cl = limparCacheRclone(cDir);
      assert.strictEqual(cl.removidos, 2);
      assert.strictEqual(cl.bytes, 300);
    }

    // 8. UI HTML contém os 2 toggles da UI, os 2 controlos de disco virtual e JS válido
    {
      const html = renderUi();
      assert.ok(html.includes('id="btnUiTg"') && html.includes('id="btnUiGd"'));
      assert.ok(html.includes('id="quickMountTgBtn"') && html.includes('id="quickMountGdBtn"'));
      // Os cartões dos discos são feitos pelo mesmo código (desenharCartoesDiscos), com os ids antigos.
      assert.ok(html.includes('id="cartoesDiscos"') && html.includes('function cartaoDiscoHtml'));
      assert.ok(html.includes("on: 'btnMountOnTg'") && html.includes("on: 'btnMountOnGd'"));
      assert.ok(html.includes("inp: 'linuxMountInpTg'") && html.includes("inp: 'linuxMountInpGd'"));
      const m = /<script>([\s\S]*?)<\/script>/.exec(html);
      assert.ok(m, 'Tag <script> presente');
      new Function(m[1]); // valida sintaxe JS cliente
      // Interface montada a partir de src/ui sem marcadores por trocar
      assert.ok(!/\{\{APP_[A-Z_]+\}\}/.test(html), 'Marcadores {{APP_*}} todos trocados');
      // Lateral modular: 4 secções recolhíveis, divisor de largura e botão para esconder
      for (const sec of ['drive', 'subpastas', 'definicoes', 'discos']) assert.ok(html.includes('id="latSec_' + sec + '"'), 'Secção ' + sec);
      assert.ok(html.includes('id="latDivisor"') && html.includes('id="btnEsconderLateral"') && html.includes('id="btnMostrarLateral"'));
      // Novo na barra dos filtros, já não na lateral
      const fb = html.indexOf('id="filterBar"'), nv = html.indexOf('id="btnNewMenu"'), fimLat = html.indexOf('</aside>');
      assert.ok(nv > fb && nv > fimLat, 'Botão Novo dentro da barra dos filtros');
      // Três vistas e colunas da vista Detalhes, sem botões de ação por linha
      for (const v of ['detalhes', 'miniaturas', 'icones']) assert.ok(html.includes('data-vista="' + v + '"'), 'Vista ' + v);
      // Sem vista escolhida abre em Detalhes (pedido do Bruno, 26/12); a que já foi escolhida mantém-se
      const nv0 = /function normalizarVista[\s\S]*?\n}\n/.exec(m[1]);
      const vistaInicial = /view: (normalizarVista\(.*\)),\n/.exec(m[1]);
      assert.ok(nv0 && vistaInicial, 'Vista inicial do painel');
      const abrirCom = (guardada) => new Function('localStorage', nv0[0] + 'return ' + vistaInicial[1] + ';')({ getItem: (k) => (k === 'tdd_view' ? guardada : null) });
      for (const [guardada, abre] of [[null, 'detalhes'], ['', 'detalhes'], ['xpto', 'detalhes'], ['miniaturas', 'miniaturas'], ['icones', 'icones'], ['detalhes', 'detalhes'], ['grid', 'miniaturas'], ['list', 'detalhes']]) assert.strictEqual(abrirCom(guardada), abre, 'Vista guardada ' + guardada);
      const det = /function renderDetalhes[\s\S]*?\n}\n/.exec(m[1]);
      const cols = /function colunasDetalhes[\s\S]*?\n}\n/.exec(m[1]);
      assert.ok(det && cols && ['Nome', 'Data de modificação', 'Tipo', 'Tamanho'].every(t => cols[0].includes("'" + t + "'")), 'Colunas da vista Detalhes');
      assert.ok(!/openMoveModal|openRename|openDelete/.test(det[0]), 'Linhas da vista Detalhes sem Mover/Renomear/Apagar');
      // As linhas só ocupam as colunas até Tamanho: à direita é fundo da pasta (menu do espaço vazio, seleção por retângulo)
      assert.ok(det[0].includes('larguraTabelaDetalhes(cols)') && !det[0].includes("'<td></td></tr>'") && !det[0].includes("'<th></th></tr>"), 'Detalhes sem coluna de enchimento à direita');
      assert.ok(m[1].includes("if (t.closest('#content')) return ctxAreaVazia(ev);"), 'Clique direito no fundo da lista dá o menu do espaço vazio');
      assert.ok(!/table\.list\.detalhes\{[^}]*width:100%/.test(html), 'Tabela de detalhes não estica até à direita');
      // Reiniciar e Sair discretos; um só botão Sobre (o da lateral, com a versão)
      assert.ok(html.includes('id="btnReiniciar"') && html.includes('id="btnSair"') && !html.includes('id="btnAbout"'));
      assert.strictEqual((html.match(/onclick="openAbout\(\)"/g) || []).length, 1, 'Só um botão Sobre');
      // Janelas de diálogo só fecham por ✕, Fechar ou Esc (clicar fora não fecha)
      assert.ok(!/class="modal-bg"[^>]*onclick="if\(event\.target===this\)/.test(html), 'Diálogos não fecham ao clicar fora');
      // Clique direito: Novo ficheiro de texto; envio numa só linha da bandeja de transferências
      assert.ok(m[1].includes("texto: tx('Novo ficheiro de texto')") && m[1].includes('function novoFicheiroTexto') && m[1].includes('function cancelarEnvio'));
      assert.ok(m[1].includes('fecharPainel()') && m[1].includes("'/_api/janela/vivo'") && html.includes('id="cardAoFechar"'));
      // Janela própria: perfil dados/janela, que o Parar-Teldra também fecha
      const { argumentosJanela } = require('../src/janela');
      const aj = argumentosJanela('http://127.0.0.1:1/', '/x/dados/janela');
      assert.ok(aj.includes('--app=http://127.0.0.1:1/') && aj.includes('--user-data-dir=/x/dados/janela'));
      const pararWin = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'parar-windows.ps1'), 'utf8');
      const pararMint = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'parar-mint.sh'), 'utf8');
      assert.ok(pararWin.includes("dados\\janela") && pararWin.includes('bandeja-windows.ps1'), 'Parar (Windows) fecha janela e bandeja');
      assert.ok(pararMint.includes('dados/janela') && pararMint.includes('bandeja-linux.py'), 'Parar (Mint) fecha janela e bandeja');
      const bandejaPs = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'bandeja-windows.ps1'));
      assert.ok(bandejaPs.every(b => b < 128), 'bandeja-windows.ps1 só ASCII (PowerShell 5.1)');
      assert.ok(bandejaPs.toString().includes('-and $ficaAqui') && bandejaPs.toString().includes('$e.aSair'), 'a bandeja não avisa «continua aqui» ao sair (Desligar/Sair)');
      const srvJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      assert.ok(srvJs.includes('aSair: aSair || reiniciando') && srvJs.includes("ficaNaBandeja: cfg.aoFecharJanela !== 'sair'"), 'o estado da janela diz quando o Teldra está a sair');
    }

    // 9. Scripts Linux na raiz e em scripts/ têm finais de linha LF e configuração correta
    const rootSh = ['Instalar-Linux.sh', 'Criar-Atalho-Linux.sh', 'Iniciar-Teldra-Linux.sh', 'Parar-Teldra-Linux.sh'];
    for (const sh of rootSh) {
      const p = path.join(__dirname, '..', sh);
      assert.ok(fs.existsSync(p), `Script raiz Linux ${sh} deve existir`);
      const raw = fs.readFileSync(p, 'utf8');
      assert.ok(!raw.includes('\r'), `Script raiz Linux ${sh} deve usar apenas LF`);
    }
    for (const sh of ['parar-mint.sh', 'desmontar.sh', 'iniciar-mint.sh', 'instalar-mint.sh', 'criar-atalho-linux.sh']) {
      const p = path.join(__dirname, '..', 'scripts', sh);
      assert.ok(fs.existsSync(p), `Script Linux scripts/${sh} deve existir`);
      const raw = fs.readFileSync(p, 'utf8');
      assert.ok(!raw.includes('\r'), `Script Linux scripts/${sh} deve usar apenas LF`);
    }
    const instSh = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'instalar-mint.sh'), 'utf8');
    assert.ok(instSh.includes('ffmpeg') && !instSh.includes('login --qr'), 'instalar-mint.sh deve incluir ffmpeg e não obrigar login --qr no terminal');
    // O empacotador portátil vive em 03_Instaladores (fora de 01_Atual): só se verifica quando existe
    const packPath = path.join(__dirname, '..', '..', '03_Instaladores', 'Portatil', 'fazer-portatil.js');
    if (fs.existsSync(packPath)) {
      const packJs = fs.readFileSync(packPath, 'utf8');
      assert.ok(rootSh.every(sh => packJs.includes(sh)), 'fazer-portatil.js deve incluir os .sh da raiz');
    }

    // 10. Sem WinFsp no Windows a montagem explica o que falta em vez de um erro do rclone (auditoria M5)
    {
      const { faltaWinFsp } = require('../src/rclone-mount');
      const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF' };
      assert.strictEqual(faltaWinFsp({ platform: 'linux', existe: () => false }), null, 'Linux não precisa de WinFsp');
      assert.strictEqual(faltaWinFsp({ platform: 'win32', env, existe: (p) => /WinFsp/.test(p) && /PF86/.test(p) }), null, 'WinFsp instalado');
      const comMsi = faltaWinFsp({ platform: 'win32', env, appDir: 'C:\\App', existe: (p) => p.endsWith('winfsp.msi') });
      assert.ok(comMsi && comMsi.includes('winfsp.msi'), 'aponta para o winfsp.msi em vendor');
      const semMsi = faltaWinFsp({ platform: 'win32', env, existe: () => false });
      assert.ok(semMsi && semMsi.includes('winfsp.dev'), 'sem msi, aponta para o site oficial');
      const ps1 = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'iniciar-windows.ps1'), 'utf8');
      assert.ok(ps1.includes('winfsp.msi'), 'iniciar-windows.ps1 oferece instalar o WinFsp');
      assert.ok(/^[\x00-\x7F]*$/.test(ps1), 'iniciar-windows.ps1 só ASCII (PowerShell 5.1)');
    }

    console.log('✓ Todos os 9 testes de 2 unidades virtuais + UI fundida + Linux passaram!');
  } finally {
    if (srv) await srv.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
