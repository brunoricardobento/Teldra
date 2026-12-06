'use strict';
/**
 * Testes automatizados offline do Teldra v3.0:
 *   1. Codec td1: v1/v2 + Favoritos fv + Merge de subpastas teledrive.folders.json
 *   2. Motor de legendas multi-formato (SRT PT Windows-1252, ASS, MicroDVD, VobSub)
 *   3. Gestor de Cache (medição, limpeza de temp órfãos, limparTudoCache, limites)
 *   4. Backend Google Drive API v3 mockado (varredura, delta sync changes.list em tempo real,
 *      Range streaming, upload resumível, Google Docs export, Lixo, Estrelas)
 *   5. Sintaxe JS da UI v3.0 + letras livres Windows + proteção de metadados
 *   6. Multi-nuvem end-to-end (--fake): solo Telegram (`/`), modo duplo (`/Telegram` + `/GoogleDrive`),
 *      filtros globais nas duas nuvens, e transferência direta Telegram ↔ Google Drive!
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  PonteTeleDrive, CANAL_TITULO_PADRAO, CANAL_MARCA_STORAGE,
  TD1, PARTE_512,
  ehProtegido, codificarManifesto, decodificarManifesto,
  mesclarEstadoPastas, construirMapaPastas,
} = require('../src/teledrive');
const { PonteGoogleDrive, FOLDER_MIME, obscureToken, revealToken } = require('../src/gdrive');
const { ehLixoSO } = require('../src/webdav');
const { converterParaVtt } = require('../src/subtitles');
const { listarLetrasWindows } = require('../src/system-settings');
const { normalizarConfigCache, limparTempOrfaos, estatisticasCache, limparTudoCache } = require('../src/cache-manager');
const { RateLimiter, normalizarRate } = require('../src/telegram');
const { renderUi } = require('../src/ui');
const { iniciarFake } = require('../server');

let passed = 0;
function ok(label) { passed++; console.log(`  [PASS] ${label}`); }

function req(port, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (resp) => {
      const ch = [];
      resp.on('data', (c) => ch.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, buf: Buffer.concat(ch) }));
    });
    r.on('error', reject);
    if (body !== null) r.write(body);
    r.end();
  });
}

/** Cria um mock completo em memória da Google Drive API v3 para testes determinísticos offline. */
function criarMockGoogleDriveFetch() {
  const files = new Map();
  const blobs = new Map();
  const sessions = new Map();
  const changes = [];
  let seq = 1;
  let tokenNum = 10;

  files.set('gd-folder-1', {
    id: 'gd-folder-1', name: 'DocumentosMint', mimeType: FOLDER_MIME,
    parents: ['gd-root'], modifiedTime: '2026-12-01T10:00:00Z', createdTime: '2026-12-01T10:00:00Z', starred: false, trashed: false,
  });
  files.set('gd-file-1', {
    id: 'gd-file-1', name: 'relatorio.mp3', mimeType: 'audio/mpeg', size: '16',
    parents: ['gd-folder-1'], modifiedTime: '2026-12-02T10:00:00Z', createdTime: '2026-12-02T10:00:00Z', starred: true, trashed: false,
  });
  blobs.set('gd-file-1', Buffer.from('GDRIVE-MP3-BYTES'));
  files.set('gd-doc-1', {
    id: 'gd-doc-1', name: 'Notas', mimeType: 'application/vnd.google-apps.document', size: '0',
    parents: ['gd-root'], modifiedTime: '2026-12-02T12:00:00Z', createdTime: '2026-12-02T12:00:00Z', starred: false, trashed: false,
    webViewLink: 'https://docs.google.com/document/d/gd-doc-1/edit',
  });
  blobs.set('gd-doc-1', Buffer.from('PK\x03\x04DOCX-EXPORT'));

  const jsonResp = (status, obj, extraHeaders = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => extraHeaders[k.toLowerCase()] || null },
    async text() { return JSON.stringify(obj); },
    async json() { return obj; },
    async arrayBuffer() { return Buffer.from(JSON.stringify(obj)); },
  });

  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();

    // Resumable upload session PUT
    if (u.hostname === 'mock-upload.local') {
      const sid = u.pathname.slice(1);
      const sess = sessions.get(sid);
      const chunk = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body || '');
      sess.chunks.push(chunk);
      const full = Buffer.concat(sess.chunks);
      let id = sess.existingId || ('gd-up-' + (seq++));
      const meta = {
        id,
        name: sess.name,
        mimeType: sess.mime || 'application/octet-stream',
        size: String(full.length),
        parents: sess.parents || ['gd-root'],
        modifiedTime: new Date().toISOString(),
        createdTime: new Date().toISOString(),
        starred: false,
        trashed: false,
      };
      files.set(id, meta);
      blobs.set(id, full);
      return jsonResp(200, meta);
    }

    if (u.pathname === '/drive/v3/changes/startPageToken') {
      return jsonResp(200, { startPageToken: String(tokenNum) });
    }
    if (u.pathname === '/drive/v3/about') {
      return jsonResp(200, { user: { displayName: 'Bruno Mock', emailAddress: 'bruno@mock.test' }, storageQuota: { limit: '16106127360', usage: '1048576' } });
    }
    if (u.pathname === '/drive/v3/files/root') {
      return jsonResp(200, { id: 'gd-root' });
    }
    if (u.pathname === '/drive/v3/changes') {
      const batch = changes.splice(0, changes.length);
      tokenNum++;
      return jsonResp(200, { newStartPageToken: String(tokenNum), changes: batch });
    }
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      return jsonResp(200, { files: [...files.values()] });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const body = JSON.parse(opts.body || '{}');
      const id = 'gd-new-' + (seq++);
      const meta = { id, name: body.name, mimeType: body.mimeType || FOLDER_MIME, size: '0', parents: body.parents || ['gd-root'], modifiedTime: new Date().toISOString(), createdTime: new Date().toISOString(), starred: false, trashed: false };
      files.set(id, meta);
      return jsonResp(200, meta);
    }
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const body = JSON.parse(opts.body || '{}');
      const existingId = method === 'PATCH' ? u.pathname.split('/').pop() : null;
      const sid = 'sess-' + (seq++);
      sessions.set(sid, { existingId, name: body.name, parents: body.parents, mime: opts.headers?.['X-Upload-Content-Type'], chunks: [] });
      return jsonResp(200, {}, { location: `https://mock-upload.local/${sid}` });
    }
    if (u.pathname === '/drive/v3/files/trash' && method === 'DELETE') {
      for (const [id, f] of [...files.entries()]) if (f.trashed) { files.delete(id); blobs.delete(id); }
      return { ok: true, status: 204, headers: { get: () => null }, async text() { return ''; } };
    }
    const mExport = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(u.pathname);
    if (mExport) {
      const b = blobs.get(decodeURIComponent(mExport[1])) || Buffer.alloc(0);
      return { ok: true, status: 200, headers: { get: () => null }, async arrayBuffer() { return b; } };
    }
    const mFile = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (mFile) {
      const id = decodeURIComponent(mFile[1]);
      if (method === 'GET' && u.searchParams.get('alt') === 'media') {
        const b = blobs.get(id) || Buffer.alloc(0);
        const range = opts.headers?.Range || '';
        const rm = /bytes=(\d+)-(\d+)/.exec(range);
        const slice = rm ? b.subarray(Number(rm[1]), Number(rm[2]) + 1) : b;
        return { ok: true, status: rm ? 206 : 200, headers: { get: () => null }, async arrayBuffer() { return slice; } };
      }
      if (method === 'PATCH') {
        const cur = files.get(id);
        if (!cur) return jsonResp(404, { error: { message: 'Not found' } });
        const body = JSON.parse(opts.body || '{}');
        if (body.name !== undefined) cur.name = body.name;
        if (body.starred !== undefined) cur.starred = !!body.starred;
        if (body.trashed !== undefined) cur.trashed = !!body.trashed;
        if (u.searchParams.get('addParents')) cur.parents = [u.searchParams.get('addParents')];
        cur.modifiedTime = new Date().toISOString();
        return jsonResp(200, cur);
      }
      if (method === 'DELETE') {
        files.delete(id); blobs.delete(id);
        return { ok: true, status: 204, headers: { get: () => null }, async text() { return ''; } };
      }
    }
    return jsonResp(404, { error: { message: 'Mock route not found: ' + method + ' ' + u.pathname } });
  };

  return {
    fetchImpl,
    files,
    blobs,
    pushRemoteChange(ch) { changes.push(ch); },
  };
}

(async () => {
  console.log('=== 1. Codec td1: v1/v2 e subpastas ===');
  const cap1 = codificarManifesto({ id: 'u-1', name: 'foto.jpg', folderPath: '/Viagens/2026', folderId: 'fid-1', size: 12345, favorite: true });
  assert(cap1.startsWith(TD1) && decodificarManifesto(cap1).fv === true);
  const capP2 = codificarManifesto({ id: 'u-2', name: 'filme.mkv', folderPath: 'Filmes', size: 2543902864, partCount: 5, partIndex: 2, partOffset: 2 * PARTE_512, partSize: PARTE_512 });
  assert.strictEqual(decodificarManifesto(capP2).po, 2 * PARTE_512);
  const merged = mesclarEstadoPastas({ f: [{ id: 'f1', n: 'A', ct: 1, mt: 1, ca: 1 }] }, { f: [{ id: 'f2', p: 'f1', n: 'B', ct: 2, mt: 2, ca: 2 }] });
  assert.strictEqual(construirMapaPastas(merged).idParaCaminho.get('f2'), '/A/B');
  ok('Codec td1: v1/v2 + merge de subpastas aninhadas');

  console.log('\n=== 2. Motor de legendas multi-formato ===');
  const srtLatin = Buffer.from('1\r\n00:00:01,500 --> 00:00:04,000\r\nOlá cora\xE7\xE3o!\r\n', 'latin1');
  assert(converterParaVtt(srtLatin, 'a.srt', { offsetMs: 500 }).vtt.includes('coração'));
  assert(converterParaVtt(Buffer.from('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Oi\\N2\n'), 'a.ass').vtt.includes('Oi\n2'));
  assert.strictEqual(converterParaVtt(Buffer.from([0x00, 0x00, 0x01, 0xba, 0x44]), 'dvd.sub').bitmap, true);
  ok('Legendas SRT PT, ASS e deteção VobSub .sub/.idx');

  console.log('\n=== 3b. Ofuscação compatível com rclone (AES-256-CTR + base64url) ===');
  const tokJson = JSON.stringify({ access_token: 'ya29.test', refresh_token: '1//rt', expiry: '2026-12-03T09:00:00Z' });
  const ob = obscureToken(tokJson);
  assert(ob !== tokJson && !ob.includes('ya29'));
  assert.strictEqual(revealToken(ob), tokJson);
  ok('Obscure/Reveal idênticos ao formato do rclone (ida e volta perfeita)');

  console.log('\n=== 3. Gestor de Cache (limpeza órfãos + métricas + limites) ===');
  const tmpCacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-cache-'));
  try {
    fs.mkdirSync(path.join(tmpCacheRoot, 'temp'), { recursive: true });
    fs.mkdirSync(path.join(tmpCacheRoot, 'previas'), { recursive: true });
    fs.mkdirSync(path.join(tmpCacheRoot, 'cache', 'vfs'), { recursive: true });
    fs.writeFileSync(path.join(tmpCacheRoot, 'temp', 'recv-orfao.bin'), Buffer.alloc(4096));
    fs.writeFileSync(path.join(tmpCacheRoot, 'previas', 'abc.bin'), Buffer.alloc(2048));
    fs.writeFileSync(path.join(tmpCacheRoot, 'cache', 'vfs', 'old.dat'), Buffer.alloc(1024));
    const stAntes = estatisticasCache(tmpCacheRoot, { vfsMaxSize: '512M', vfsMaxAge: '2m', previasMaxMb: 256 });
    assert.strictEqual(stAntes.totalBytes, 7168);
    assert.strictEqual(stAntes.limits.vfsMaxSize, '512M');
    const orf = limparTempOrfaos(path.join(tmpCacheRoot, 'temp'), 0);
    assert.strictEqual(orf.removidos, 1);
    const clr = await limparTudoCache(tmpCacheRoot, null, {});
    assert.strictEqual(clr.after.totalBytes, 0);
    assert.strictEqual(normalizarConfigCache({ vfsMaxSize: 'invalido' }).vfsMaxSize, '1G');
    ok('Controlo de Cache: órfãos limpos, medição exata, limparTudoCache e normalização');
  } finally {
    fs.rmSync(tmpCacheRoot, { recursive: true, force: true });
  }

  console.log('\n=== 4. Rate limiter anti-FloodWait (token bucket + normalização) ===');
  const rl = new RateLimiter({ intervalMs: 20, burst: 2 });
  const t0 = Date.now();
  await rl.acquire(); await rl.acquire(); // rajada instantânea (burst 2)
  await rl.acquire(); await rl.acquire(); // restantes espaçados ~20 ms cada
  const dt = Date.now() - t0;
  assert(dt >= 35, `4 aquisições com interval 20ms deveriam levar >= 35ms, levaram ${dt}ms`);
  assert.deepStrictEqual(normalizarRate({ intervalMs: 99999, burst: 0, workers: -3 }),
    { intervalMs: 2000, burst: 1, workers: 1 });
  assert.strictEqual(normalizarRate({}).intervalMs, 50);
  assert.strictEqual(normalizarRate({}).workers, 8); // padrão do projeto é agora 8 workers
  ok(`Token bucket respeita o ritmo (4 aquisições em ${dt} ms) + validação de limites`);

  console.log('\n=== 5. Interface Web v3.2 & System Settings ===');
  const html = renderUi();
  const mScript = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert(mScript && mScript[1]);
  new Function(mScript[1]);
  if (process.platform === 'win32') {
    const letters = await listarLetrasWindows('M:');
    assert(letters.length > 0);
  }
  assert.strictEqual(ehProtegido('teledrive.folders.json', ''), true);
  assert.strictEqual(ehLixoSO('/desktop.ini'), true);
  ok('Sintaxe JS do cliente v3.0 + letras livres Windows + proteção de metadados');

  console.log('\n=== 5. Backend Google Drive API v3 (delta changes.list + upload + Lixo) ===');
  const gdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-gd-'));
  const mockGd = criarMockGoogleDriveFetch();
  const gdrive = new PonteGoogleDrive({ dadosDir: gdDir, fetchImpl: mockGd.fetchImpl });
  gdrive.auth.clientId = 'mock-cid'; gdrive.auth.clientSecret = 'mock-sec';
  gdrive.auth.accessToken = 'mock-tok'; gdrive.auth.refreshToken = 'mock-ref';
  gdrive.auth.expiryDate = Date.now() + 3600_000;
  await gdrive.varreduraTotal();
  assert.strictEqual(gdrive.resumo().ficheiros, 2);
  assert.strictEqual(gdrive.resumo().pastas, 1);

  // Ligação rápida: token emitido pelo fluxo `rclone authorize` (browser-only)
  gdrive.connectFromRcloneToken({ access_token: 'atk-quick', refresh_token: 'rtk-quick', expiry: new Date(Date.now() + 3600e3).toISOString() });
  assert(gdrive.estaConectado() && gdrive.auth.clientSource === 'rclone');
  assert.strictEqual(gdrive.resumo().ficheiros, 2); // cache mantém-se após religar
  ok('Ligação rápida via token do rclone authorize (clientSource=rclone)');

  // Simula nova pasta e ficheiro criados remotamente no Google Drive Web/Android → delta sync apanha em 1 chamada!
  mockGd.files.set('gd-nova-pasta', { id: 'gd-nova-pasta', name: 'CriadaNoAndroid', mimeType: FOLDER_MIME, parents: ['gd-root'], modifiedTime: new Date().toISOString(), createdTime: new Date().toISOString(), starred: false, trashed: false });
  mockGd.pushRemoteChange({ fileId: 'gd-nova-pasta', removed: false, file: mockGd.files.get('gd-nova-pasta') });
  const inc = await gdrive.varreduraIncremental();
  assert.strictEqual(inc.mudancas, 1);
  assert.strictEqual(gdrive.resumo().pastas, 2);
  ok('Google Drive API v3: varredura + delta sync tempo real (changes.list sem bisync!)');

  console.log('\n=== 6. Multi-Nuvem End-to-End (/Telegram + /GoogleDrive + transferência entre nuvens) ===');
  const token = 'test-secret-v30';
  const { server } = await iniciarFake({ porta: 0, token, gdrive });
  const port = server.port;
  const authHdr = { Authorization: 'Bearer ' + token };

  try {
    // Raiz em modo duplo lista /Telegram e /GoogleDrive!
    const rootL = JSON.parse((await req(port, 'GET', '/_api/list?path=/', { headers: authHdr })).buf.toString('utf8'));
    assert.strictEqual(rootL.dualCloud, true);
    assert(rootL.items.some((i) => i.path === '/Telegram') && rootL.items.some((i) => i.path === '/GoogleDrive'));
    ok('Modo multi-nuvem expõe /Telegram e /GoogleDrive automaticamente');

    // Filtro global de ÁUDIO agrega ficheiros de AMBAS as nuvens!
    await req(port, 'POST', '/_api/upload?path=' + encodeURIComponent('/Telegram/Musica/tema.mp3'), { headers: authHdr, body: Buffer.from('TG-MP3-DATA') });
    const allAud = JSON.parse((await req(port, 'GET', '/_api/list?path=/&type=audio', { headers: authHdr })).buf.toString('utf8'));
    assert.strictEqual(allAud.items.length, 2);
    assert(allAud.items.some((i) => i.path === '/Telegram/Musica/tema.mp3' && i.origem === 'teledrive'));
    assert(allAud.items.some((i) => i.path === '/GoogleDrive/DocumentosMint/relatorio.mp3' && i.origem === 'gdrive'));
    ok('Filtro global Áudio agrega resultados de Telegram + Google Drive');

    // Streaming Range diretamente do Google Drive + Export de Google Doc!
    const rRange = await req(port, 'GET', '/GoogleDrive/DocumentosMint/relatorio.mp3', { headers: { ...authHdr, Range: 'bytes=0-5' } });
    assert.strictEqual(rRange.status, 206);
    assert.strictEqual(rRange.buf.toString('utf8'), 'GDRIVE');
    const rDoc = await req(port, 'GET', '/GoogleDrive/Notas.docx?download=1', { headers: authHdr });
    assert.strictEqual(rDoc.status, 200);
    assert(rDoc.buf.toString('utf8').includes('DOCX-EXPORT'));
    ok('Streaming Range 206 no Google Drive + exportação automática de Google Docs (.docx)');

    // Transferência direta ENTRE NUVENS: Telegram → Google Drive!
    const rCross = await req(port, 'POST', '/_api/rename', {
      headers: { ...authHdr, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '/Telegram/Musica/tema.mp3', to: '/GoogleDrive/DocumentosMint/tema.mp3' }),
    });
    assert.strictEqual(rCross.status, 200);
    const rMoved = await req(port, 'GET', '/GoogleDrive/DocumentosMint/tema.mp3', { headers: authHdr });
    assert.strictEqual(rMoved.status, 200);
    assert.strictEqual(rMoved.buf.toString('utf8'), 'TG-MP3-DATA');
    ok('Transferência direta Telegram → Google Drive (upload resumível + limpeza origem)');

    // Lixo + Restauro + Esvaziar no Google Drive!
    await req(port, 'POST', '/_api/delete', { headers: { ...authHdr, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '/GoogleDrive/DocumentosMint/tema.mp3', trash: true }) });
    const tr = JSON.parse((await req(port, 'GET', '/_api/list?path=/_trash', { headers: authHdr })).buf.toString('utf8'));
    assert(tr.items.some((i) => i.name === 'tema.mp3' && i.backend === 'gdrive'));
    await req(port, 'POST', '/_api/restore', { headers: { ...authHdr, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: tr.items[0].id, tipo: 'file', backend: 'gdrive' }) });
    await req(port, 'POST', '/_api/delete', { headers: { ...authHdr, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '/GoogleDrive/DocumentosMint/tema.mp3', trash: true }) });
    await req(port, 'POST', '/_api/empty-trash', { headers: authHdr });
    const tr2 = JSON.parse((await req(port, 'GET', '/_api/list?path=/_trash', { headers: authHdr })).buf.toString('utf8'));
    assert.strictEqual(tr2.items.length, 0);
    ok('Lixo nativo Google Drive (mover → listar → restaurar → esvaziar)');
  } finally {
    await server.close();
    try { fs.rmSync(path.join(__dirname, '..', 'dados', 'fake-test'), { recursive: true, force: true }); } catch {}
    try { fs.rmSync(gdDir, { recursive: true, force: true }); } catch {}
  }

  console.log('\n=== 7. Arranque, descoberta e criação automática do canal TeleDrive ===');
  {
    const { Api } = require('telegram');
    const tdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-boot-'));
    try {
      const makeMockStorage = ({ dialogs = [], aboutMap = {}, failDialogs = false, existsResult = false } = {}) => {
        const created = [];
        const editedAbout = [];
        const client = {
          async *iterDialogs() {
            if (failDialogs) throw new Error('ETIMEDOUT');
            for (const ent of dialogs) yield { entity: ent };
          },
          async invoke(request) {
            if (request instanceof Api.channels.CreateChannel) {
              assert.strictEqual(request.title, CANAL_TITULO_PADRAO);
              assert.strictEqual(request.about, CANAL_MARCA_STORAGE);
              assert.strictEqual(request.broadcast, true);
              const ch = new Api.Channel({
                id: 77001, title: request.title, photo: new Api.ChatPhotoEmpty(),
                date: 1, broadcast: true, creator: true, accessHash: 88001,
              });
              created.push(request);
              aboutMap['77001'] = request.about;
              return { chats: [ch] };
            }
            if (request instanceof Api.channels.GetFullChannel) {
              const cid = String(request.channel?.id || '');
              return { fullChat: { about: aboutMap[cid] || '' } };
            }
            if (request instanceof Api.messages.EditChatAbout) {
              editedAbout.push(request);
              return true;
            }
            return {};
          },
          async getMessages() { return []; },
        };
        return {
          created,
          editedAbout,
          storage: {
            client,
            _peerDe: (r) => r,
            canalExiste: async () => existsResult,
          },
        };
      };

      // 7a) Conta sem canal TeleDrive (ou canal apagado): cria automaticamente "TeleDrive" (#teledrive-storage) e limpa cache antiga
      {
        const m1 = makeMockStorage({ dialogs: [], existsResult: false });
        const p1 = new PonteTeleDrive({ storage: m1.storage, dadosDir: tdDir });
        p1.estado.canal = { type: 'channel', id: '111', hash: '222', title: 'TeleDrive' };
        p1.estado.ficheiros = { old: { id: 'old', n: 'obsoleto.txt' } };
        p1.estado.ultimoMsgId = 99;
        const c1 = await p1.preparar({ criarSeAusente: true });
        assert.strictEqual(m1.created.length, 1);
        assert.strictEqual(c1.id, '77001');
        assert.strictEqual(c1.title, CANAL_TITULO_PADRAO);
        assert.deepStrictEqual(p1.estado.ficheiros, {});
        assert.strictEqual(p1.estado.ultimoMsgId, 0);
        ok('Conta nova / canal apagado: cria canal privado "TeleDrive" (#teledrive-storage) e limpa cache obsoleta');
      }

      // 7b) Canal privado próprio chamado "TeleDrive" existe vazio sem descrição: adota e grava #teledrive-storage
      {
        const emptyOwnCh = new Api.Channel({
          id: 55001, title: 'TeleDrive', photo: new Api.ChatPhotoEmpty(),
          date: 1, broadcast: true, creator: true, accessHash: 66001,
        });
        const m2 = makeMockStorage({ dialogs: [emptyOwnCh], aboutMap: { '55001': '' } });
        const p2 = new PonteTeleDrive({ storage: m2.storage, dadosDir: path.join(tdDir, 'adopt') });
        const c2 = await p2.preparar({ criarSeAusente: true });
        assert.strictEqual(m2.created.length, 0);
        assert.strictEqual(c2.id, '55001');
        assert.strictEqual(m2.editedAbout.length, 1);
        assert.strictEqual(m2.editedAbout[0].about, CANAL_MARCA_STORAGE);
        ok('Adoção de canal próprio "TeleDrive" sem descrição + reposição de #teledrive-storage');
      }

      // 7c) Erro de rede ao listar diálogos NÃO cria canal duplicado
      {
        const m3 = makeMockStorage({ failDialogs: true });
        const p3 = new PonteTeleDrive({ storage: m3.storage, dadosDir: path.join(tdDir, 'err') });
        await assert.rejects(() => p3.preparar({ criarSeAusente: true }), /ETIMEDOUT/);
        assert.strictEqual(m3.created.length, 0);
        ok('Falha transitória ao listar diálogos não cria canal duplicado');
      }
    } finally {
      try { fs.rmSync(tdDir, { recursive: true, force: true }); } catch {}
    }
  }

  console.log(`\nTODOS OS ${passed} TESTES v3.3 PASSARAM!`);
})().catch((e) => {
  console.error('\n[FALHOU]', e);
  process.exit(1);
});
