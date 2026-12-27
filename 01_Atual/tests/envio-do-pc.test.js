'use strict';
// Uploads from the panel without a temporary copy (17/12): «Enviar ficheiros/pasta» with the system's own
// window (originals read straight from the disk, upload goes on with the panel closed) and drag and drop
// sent straight to the Telegram as it arrives. Fake channel, small parts.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const td = require('../src/teledrive');
const { PonteTeleDrive } = td;
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const cifra = require('../src/cifra');
const { LeitorFluxo } = require('../src/leitor-fluxo');
const { EnvioDoPc, lerEscolha, scriptWindows } = require('../src/envio-do-pc');
const { Readable } = require('stream');

let passed = 0;
const ok = (m) => { passed++; console.log('ok - ' + m); };
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function montar(cifrado) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-envio-pc-'));
  const msgs = new Map(); let proximo = 1;
  const est = { porFicheiro: 0, porFluxo: 0, apagadas: [] };
  const storage = {
    async uploadFile(local, nome, legenda) { est.porFicheiro++; const id = proximo++; msgs.set(id, { buf: fs.readFileSync(local), name: nome, caption: legenda }); return { msgId: id, size: msgs.get(id).buf.length }; },
    async uploadSequencial(ler, size, nome, legenda, onProgress) {
      est.porFluxo++;
      const bufs = []; let feito = 0;
      while (feito < size) { const b = await ler(Math.min(7777, size - feito)); if (!b.length) throw new Error('curto'); bufs.push(b); feito += b.length; if (onProgress) onProgress(feito / size); }
      const id = proximo++; msgs.set(id, { buf: Buffer.concat(bufs), name: nome, caption: legenda }); return { msgId: id, size };
    },
    async uploadBuffer(buf, nome, legenda) { const id = proximo++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) { const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) { est.apagadas.push(id); msgs.delete(id); } },
    async *varrerCanal(ref, minId) { for (const [id, r] of msgs) if (id > (minId || 0)) yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } }; },
    async *readRange(part, s, e) { const r = msgs.get(part.msgId); yield r.buf.subarray(s, e + 1); },
    async canalExiste() { return true; },
    async mensagensExistem(ref, ids) { return ids.map((id) => msgs.has(id)); },
    async descricaoCanal() { return '#teledrive-storage'; },
  };
  const dados = path.join(tmp, 'dados'); fs.mkdirSync(dados, { recursive: true });
  const ponte = new PonteTeleDrive({ storage, dadosDir: dados, tmpDir: path.join(tmp, 't'), canal: { id: '777', hash: '1', title: 'TeleDrive' } });
  ponte.estado.canal = { type: 'channel', id: '777', hash: '1', title: 'TeleDrive' };
  ponte.log = () => {};
  if (cifrado) { ponte.chaveiro.definir(crypto.randomBytes(32)); ponte.chaveiro.definirCifrarEnvios('777', true); }
  const index = new IndexStore(path.join(tmp, 'indice.json'));
  ponte.aplicar(index, '/');
  const srvTmp = path.join(tmp, 'srv');
  const srv = new DriveServer({ index, storage, ponte, gdrive: null, tmpDir: srvTmp, log: () => {} });
  return { tmp, msgs, est, storage, ponte, index, srv, srvTmp };
}

async function lerNoDisco(ctx, caminho) {
  const f = Object.values(ctx.ponte.estado.ficheiros).find((x) => '/' + [x.p, x.n].filter(Boolean).join('/').replace(/^\/+/, '') === caminho || x.n === caminho.split('/').pop());
  assert.ok(f, 'no índice: ' + caminho);
  const destino = path.join(ctx.tmp, 'lido-' + crypto.randomBytes(3).toString('hex'));
  await ctx.ponte._descarregarClaro(f, destino);
  return fs.readFileSync(destino);
}

function pedir(port, metodo, url, corpo, { cortarAos = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: metodo, path: url, headers: { 'Content-Length': corpo.length } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, body: t }));
    });
    req.on('error', (e) => (cortarAos != null ? resolve({ cortado: true }) : reject(e)));
    if (cortarAos != null) { req.write(corpo.subarray(0, cortarAos)); setTimeout(() => req.destroy(), 150); return; }
    req.end(corpo);
  });
}

(async () => {
  td._tamanhosParaTestes(100000, 120000);
  try {
    // 1. Encryption on the fly gives the same format as the encrypted file on disk.
    {
      const chave = crypto.randomBytes(32);
      const claro = crypto.randomBytes(3 * 1024 * 1024 + 12345);
      const lf = new LeitorFluxo(Readable.from([claro.subarray(0, 1000000), claro.subarray(1000000)]));
      const lerC = cifra.cifradorSequencial(chave, lf.ler, claro.length);
      const partes = []; let n = 0; const alvo = cifra.tamanhoCifrado(claro.length);
      while (n < alvo) { const b = await lerC(Math.min(65536, alvo - n)); partes.push(b); n += b.length; }
      const guardado = Buffer.concat(partes);
      assert.strictEqual(guardado.length, alvo);
      assert.ok(cifra.decifrarTudo(chave, guardado).equals(claro));
      ok('cifra em fluxo: mesmo tamanho e formato que a cifra em ficheiro');
    }

    // 2. Upload straight from a stream: 1 part and several parts, with and without cipher; nothing on disk.
    for (const cifrado of [false, true]) {
      const ctx = montar(cifrado);
      for (const tam of [5000, 350000]) {
        const conteudo = crypto.randomBytes(tam);
        const lf = new LeitorFluxo(Readable.from([conteudo]));
        const r = await ctx.ponte.uploadArquivo({ ler: lf.ler, tamanho: tam, caminhoDrive: `/Fluxo/f${tam}.bin`, index: ctx.index });
        assert.strictEqual(r.size, tam);
        assert.ok((await lerNoDisco(ctx, `/Fluxo/f${tam}.bin`)).equals(conteudo), 'o ficheiro remontado é igual');
      }
      assert.strictEqual(ctx.est.porFicheiro, 0, 'nenhuma parte passou por ficheiro');
      const tmpPonte = path.join(ctx.tmp, 't');
      assert.ok(!fs.existsSync(tmpPonte) || fs.readdirSync(tmpPonte).length === 0, 'sem temporários');
      ok(`${cifrado ? 'cifrado' : 'sem cifra'}: envio em fluxo, 1 parte e várias partes, sem cópia`);
    }

    // 3. Panel upload (drag and drop) over HTTP: straight to the channel; cut midway leaves nothing behind.
    {
      const ctx = montar(false);
      const port = await ctx.srv.listen(0);
      try {
        const conteudo = crypto.randomBytes(260000);
        const r = await pedir(port, 'POST', '/_api/upload?path=' + encodeURIComponent('/Arrastado/a.bin'), conteudo);
        assert.strictEqual(r.status, 201, r.body);
        assert.strictEqual(ctx.est.porFicheiro, 0);
        assert.ok(ctx.est.porFluxo >= 3);
        assert.ok((await lerNoDisco(ctx, '/Arrastado/a.bin')).equals(conteudo));
        assert.ok(!fs.existsSync(ctx.srvTmp) || !fs.readdirSync(ctx.srvTmp).some((n) => n.startsWith('recv-')), 'sem recv-*.bin');
        const antes = Object.keys(ctx.ponte.estado.ficheiros).length;
        const c = await pedir(port, 'POST', '/_api/upload?path=' + encodeURIComponent('/Arrastado/b.bin'), crypto.randomBytes(260000), { cortarAos: 150000 });
        assert.ok(c.cortado || c.status >= 400);
        await esperar(300);
        assert.strictEqual(Object.keys(ctx.ponte.estado.ficheiros).length, antes, 'o envio cortado não fica no índice');
        assert.ok(ctx.est.apagadas.length >= 1, 'as partes que já tinham subido foram apagadas');
        assert.ok(!ctx.index.get('/Arrastado/b.bin') || ctx.index.get('/Arrastado/b.bin').placeholder);
        ok('arrastar para o painel: segue direto para o Telegram; cortado a meio não deixa nada');
      } finally { await ctx.srv.close(); }
    }

    // 4. «Enviar pasta»: the system window gives the path; the originals go up from the disk.
    {
      const ctx = montar(true);
      const raiz = path.join(ctx.tmp, 'PC', 'Fotos');
      fs.mkdirSync(path.join(raiz, 'sub'), { recursive: true });
      fs.mkdirSync(path.join(raiz, 'vazia'));
      fs.mkdirSync(path.join(raiz, '$RECYCLE.BIN'));
      fs.writeFileSync(path.join(raiz, '$RECYCLE.BIN', 'lixo.txt'), 'x');
      const a = crypto.randomBytes(250000); const b2 = crypto.randomBytes(4000); const c = crypto.randomBytes(3000);
      fs.writeFileSync(path.join(raiz, 'a.bin'), a);
      fs.writeFileSync(path.join(raiz, 'sub', 'b.txt'), b2);
      fs.writeFileSync(path.join(raiz, 'sub', 'c.txt'), c);
      const escolha = lerEscolha([raiz], 'pasta');
      assert.deepStrictEqual(escolha.itens.map((x) => x.rel).sort(), ['Fotos/a.bin', 'Fotos/sub/b.txt', 'Fotos/sub/c.txt']);
      assert.deepStrictEqual(escolha.pastasVazias, ['Fotos/vazia']);

      let abriu = null;
      const ep = new EnvioDoPc(ctx.srv, { janela: async (modo, titulo) => { abriu = { modo, titulo }; return [raiz]; } });
      const r = await ep.escolher('pasta', 'Escolher');
      assert.deepStrictEqual(abriu, { modo: 'pasta', titulo: 'Escolher' });
      assert.ok(r.id && r.itens.length === 3 && !JSON.stringify(r).includes(ctx.tmp), 'o painel só recebe nomes e tamanhos, nunca os caminhos');
      const ini = await ep.iniciar(r.id, '/Destino', { 'Fotos/sub/c.txt': 'saltar' });
      assert.deepStrictEqual([ini.total, ini.saltados], [2, 1]);
      await assert.rejects(ep.iniciar(r.id, '/Destino', {}), /expirou/, 'a escolha só serve uma vez');
      for (let i = 0; i < 100 && (ep.aTrabalhar || ep.fila.length); i++) await esperar(30);
      assert.ok((await lerNoDisco(ctx, '/Destino/Fotos/a.bin')).equals(a));
      assert.ok((await lerNoDisco(ctx, '/Destino/Fotos/sub/b.txt')).equals(b2));
      assert.ok(!Object.values(ctx.ponte.estado.ficheiros).some((f) => f.n === 'c.txt'), 'o saltado não sobe');
      assert.ok(ctx.index.get('/Destino/Fotos/vazia'), 'a pasta vazia é criada');
      assert.deepStrictEqual(ep.estado().erros, []);
      assert.strictEqual(ctx.est.porFluxo, 0, 'pela janela do sistema, lê o original (como a sincronização)');

      // Without a system window (Linux without zenity/kdialog) the panel falls back to the browser's picker.
      const sem = new EnvioDoPc(ctx.srv, { janela: async () => null });
      assert.deepStrictEqual(await sem.escolher('ficheiros', 't'), { semJanela: true });
      const cancel = new EnvioDoPc(ctx.srv, { janela: async () => [] });
      assert.deepStrictEqual(await cancel.escolher('ficheiros', 't'), { cancelado: true });
      ep.fechar(); sem.fechar(); cancel.fechar();
      ok('enviar pasta pela janela do sistema: originais lidos do disco, saltar, pastas vazias, $RECYCLE.BIN fora');
    }

    // 5. Cancel from the transfer box stops the rest of that upload.
    {
      const ctx = montar(false);
      const pasta = path.join(ctx.tmp, 'PC2');
      fs.mkdirSync(pasta, { recursive: true });
      const nomes = ['1.bin', '2.bin', '3.bin'].map((n) => { fs.writeFileSync(path.join(pasta, n), crypto.randomBytes(300000)); return path.join(pasta, n); });
      const lento = ctx.storage.uploadFile;
      ctx.storage.uploadFile = async (...a) => { await esperar(40); return lento(...a); };
      const ep = new EnvioDoPc(ctx.srv, { janela: async () => nomes });
      const r = await ep.escolher('ficheiros', 't');
      await ep.iniciar(r.id, '/C', {});
      for (let i = 0; i < 50 && !ctx.srv._activeList().length; i++) await esperar(10);
      const t = [...ctx.srv.active.values()][0];
      assert.ok(t && t._cancel, 'o envio aparece na caixa de transferências com ✕');
      t._cancel();
      for (let i = 0; i < 200 && (ep.aTrabalhar || ep.fila.length); i++) await esperar(20);
      assert.ok(Object.keys(ctx.ponte.estado.ficheiros).length < 3, 'cancelar para o resto');
      ep.fechar();
      ok('cancelar na caixa de transferências para o envio e o resto da fila');
    }

    // 7. TelegramStorage.uploadSequencial: same pieces as gramJS, in order, and the file as a document.
    {
      const { TelegramStorage } = require('../src/telegram');
      const { Api } = require('telegram');
      const st = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '', log: () => {}, rate: { intervalMs: 5, burst: 50, workers: 3 } });
      const pedacos = new Map(); let falhou = false; let enviado = null;
      const sender = { isConnected: () => true, async send(req) { if (req.filePart === 1 && !falhou) { falhou = true; const e = new Error('x'); throw Object.assign(e, { seconds: 0 }); } pedacos.set(req.filePart, req.bytes); } };
      st.client.getSender = async () => sender;
      Object.defineProperty(st.client, 'session', { value: { dcId: 2 }, configurable: true });
      st.client.sendFile = async (peer, o) => { enviado = o; return { id: 99 }; };
      st.peer = 'eu';
      const tam = 11 * 1024 * 1024 + 5;
      const dados = crypto.randomBytes(tam);
      let pos = 0; const lidos = [];
      const ler = async (n) => { lidos.push(pos); const b = dados.subarray(pos, pos + n); pos += b.length; return b; };
      let caiu = 0; sender.isConnected = () => { if (falhou && caiu === 0) { caiu = 1; return false; } return true; }; // 1st failure = dropped connection: repeat the piece
      const r = await st.uploadSequencial(ler, tam, 'filme.mkv', 'legenda', null, null);
      assert.strictEqual(r.msgId, 99);
      assert.ok(enviado.file instanceof Api.InputFileBig && enviado.file.name === 'filme.mkv' && enviado.forceDocument);
      const partSize = 128 * 1024;
      assert.strictEqual(enviado.file.parts, Math.ceil(tam / partSize));
      const junto = Buffer.concat([...pedacos.keys()].sort((x, y) => x - y).map((k) => pedacos.get(k)));
      assert.ok(junto.equals(dados), 'os pedaços remontam o ficheiro');
      assert.deepStrictEqual(lidos, [...lidos].sort((x, y) => x - y), 'lê sempre em frente');
      ok('uploadSequencial: pedaços certos, lidos em ordem, pedaço falhado repetido sem reler');

      // ✕ during a gramJS upload (copy from File Explorer): the panel's onProgress throws; that must cancel
      // the upload, not escape inside gramJS's workers (it brought the Teldra down, 18/12).
      const fich = path.join(os.tmpdir(), 'teldra-up-' + process.pid + '.bin');
      fs.writeFileSync(fich, Buffer.alloc(1000));
      let partesFeitas = 0;
      st.client.sendFile = async (peer, o) => {
        const cb = o.progressCallback;
        for (let k = 1; k <= 10; k++) {
          await esperar(2);
          if (cb.isCanceled) throw new Error('USER_CANCELED');
          partesFeitas++;
          cb(k / 10);
        }
        return { id: 5 };
      };
      let chamadas = 0;
      await assert.rejects(st.uploadFile(fich, 'x.bin', '', () => { if (++chamadas === 3) throw Object.assign(new Error('Envio cancelado'), { code: 'ECANCELED' }); }), (e) => e.code === 'ECANCELED');
      assert.ok(partesFeitas <= 4, 'o gramJS para logo a seguir');
      fs.unlinkSync(fich);
      assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /process\.on\('unhandledRejection', \(e\) => \{\n  if \(e && \(e\.code === 'ECANCELED' \|\| e\.message === 'USER_CANCELED'\)\) return;/);
      ok('cancelar a meio de um envio do gramJS não derruba o Teldra');
    }

    // 8. Cancel (18/12): the browser gets an answer (no silent re-send), parts already sent leave the panel,
    //    and a file whose messages are gone can still be deleted.
    {
      const ctx = montar(false);
      const port = await ctx.srv.listen(0);
      try {
        const corpo = crypto.randomBytes(260000);
        const resp = new Promise((resolve) => {
          const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/_api/upload?path=' + encodeURIComponent('/X/c.bin'), headers: { 'Content-Length': corpo.length } }, (res) => {
            let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, body: t }));
          });
          req.on('error', () => resolve({ erro: true }));
          req.write(corpo.subarray(0, 220000));
        });
        let t = null;
        for (let i = 0; i < 100 && !t; i++) { t = [...ctx.srv.active.values()].find((x) => x.direto); if (!t) await esperar(10); }
        // Wait for the first part to be in the channel, not just started: before that the newest message is
        // folders.json, the ghost below pointed at it, and nothing ever deletes that one (failed 1 in 10).
        const primeira = () => [...ctx.msgs].find(([, m]) => /\.0\.part$/.test(m.name));
        for (let i = 0; i < 500 && !primeira(); i++) await esperar(10);
        assert.ok(primeira(), 'a primeira parte chegou ao canal');
        // The channel scan sees the part that went up as an incomplete file, as in Bruno's «2/6p».
        const idSubido = primeira()[0];
        ctx.ponte.estado.ficheiros.fantasma = { id: 'fantasma', n: 'c.bin', p: 'X', m: 'application/octet-stream', s: 260000, pc: 3, partes: { 0: { msgId: idSubido, size: 100000, offset: 0 } } };
        ctx.ponte.aplicar(ctx.index);
        assert.ok(ctx.index.get('/X/c.bin'));
        t._cancel();
        const r = await resp;
        assert.strictEqual(r.status, 409, 'o navegador recebe resposta: não reenvia o upload');
        assert.ok(/"cancelado":true/.test(r.body));
        for (let i = 0; i < 100 && ctx.srv.active.size; i++) await esperar(10);
        assert.ok(!ctx.ponte.estado.ficheiros.fantasma, 'a parte apagada sai do índice');
        const nd = ctx.index.get('/X/c.bin');
        assert.ok(!nd || nd.placeholder, 'e do painel, sem «Sincronizar agora»');
      } finally { await ctx.srv.close(); }

      // A file whose messages already left the channel goes to the Recycle Bin without MESSAGE_ID_INVALID.
      const ctx2 = montar(false);
      const editar = ctx2.storage.editCaption;
      ctx2.storage.editCaption = async (id, leg) => { if (!ctx2.msgs.has(id)) throw Object.assign(new Error('400: MESSAGE_ID_INVALID (caused by messages.EditMessage)'), { errorMessage: 'MESSAGE_ID_INVALID' }); return editar(id, leg); };
      const local = path.join(ctx2.tmp, 'z.bin'); fs.writeFileSync(local, crypto.randomBytes(5000));
      const up = await ctx2.ponte.uploadArquivo({ caminhoLocal: local, caminhoDrive: '/Z/z.bin', index: ctx2.index });
      ctx2.msgs.delete(ctx2.ponte.estado.ficheiros[up.id].partes[0].msgId);
      await ctx2.ponte.apagar('/Z/z.bin', { lixo: true, index: ctx2.index });
      assert.ok(!ctx2.ponte.estado.ficheiros[up.id] && !(ctx2.ponte.estado.lixoFicheiros || {})[up.id]);
      ok('cancelar: resposta ao navegador, partes apagadas saem do painel, ficheiro sem mensagens apaga-se');
    }

    // 9. Copy in the Explorer (rclone PUT) cancelled with ✕: answer, file deleted from the disk (or rclone
    //    sends it again); bytes waiting in the rclone cache are counted; one-file tray without a repeated line.
    {
      const ctx = montar(false);
      const disco = path.join(ctx.tmp, 'T');
      fs.mkdirSync(path.join(disco, 'X'), { recursive: true });
      fs.writeFileSync(path.join(disco, 'X', 'd.bin'), 'cópia do rclone');
      ctx.srv.metaInfo.mounts = { telegram: disco, gdrive: '' };
      const lento = ctx.storage.uploadFile;
      ctx.storage.uploadFile = async (local, nome, leg, onP, ref) => { for (let i = 0; i < 40; i++) { await esperar(15); if (onP) onP(i / 40); } return lento(local, nome, leg, onP, ref); };
      const port = await ctx.srv.listen(0);
      try {
        const corpo = crypto.randomBytes(5000);
        const resp = new Promise((resolve) => {
          const req = http.request({ host: '127.0.0.1', port, method: 'PUT', path: '/_dav/telegram/X/d.bin', headers: { 'Content-Length': corpo.length } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
          req.on('error', () => resolve('erro'));
          req.end(corpo);
        });
        let t = null;
        for (let i = 0; i < 200 && !t; i++) { t = [...ctx.srv.active.values()].find((x) => /^enviando/.test(x.type)); if (!t) await esperar(10); }
        assert.ok(t && typeof t._cancel === 'function', 'a cópia pelo Explorador tem ✕');
        const r = await (async () => {
          const body = JSON.stringify({ id: t.id });
          return new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/_api/transfer/cancel', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); q.end(body); });
        })();
        assert.strictEqual(r, 200);
        assert.strictEqual(await resp, 409, 'o rclone recebe a resposta');
        for (let i = 0; i < 100 && fs.existsSync(path.join(disco, 'X', 'd.bin')); i++) await esperar(20);
        assert.ok(!fs.existsSync(path.join(disco, 'X', 'd.bin')), 'a cópia sai do disco: o rclone não a volta a enviar');
        assert.strictEqual(Object.keys(ctx.ponte.estado.ficheiros).length, 0);
      } finally { await ctx.srv.close(); }

      const { estatisticasCache } = require('../src/cache-manager');
      const dados = path.join(ctx.tmp, 'dadosCache');
      const meta = path.join(dados, 'cache', 'telegram', 'vfsMeta', 'tdd_telegram');
      fs.mkdirSync(meta, { recursive: true });
      fs.writeFileSync(path.join(meta, 'a.zip'), JSON.stringify({ Size: 2825661183, Dirty: true }));
      fs.writeFileSync(path.join(meta, 'b.mp3'), JSON.stringify({ Size: 1000, Dirty: false }));
      const est = estatisticasCache(dados, {});
      assert.deepStrictEqual([est.vfsPorEnviarBytes, est.vfsPorEnviarFiles], [2825661183, 1]);
      const tray = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '13-transferencias.js'), 'utf8');
      assert.match(tray, /const unico = !p\.terminado && emCurso\.length === 1/);
      assert.match(tray, /active\.find\(t => t\.type === 'recebendo' && t\.name === filaNomes\[0\]\)/);
      assert.match(tray, /if \(jaMostrado && t\.id === jaMostrado\) continue;/);
      ok('cópia pelo Explorador: ✕ cancela e tira do disco; cache «por enviar»; uma só linha para um ficheiro');
    }

    // 5b. Uploads left over from a previous session: listed per disk, discarded from the cache;
    //     the Teldra mounts that disk on start; the panel shows «Enviar agora» / «Descartar».
    {
      const { pendentesRclone, descartarPendentes } = require('../src/cache-manager');
      const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-pend-'));
      const meta = path.join(dados, 'cache', 'telegram-777', 'vfsMeta', 'tdd_tg_777', 'Pasta');
      const vfs = path.join(dados, 'cache', 'telegram-777', 'vfs', 'tdd_tg_777', 'Pasta');
      fs.mkdirSync(meta, { recursive: true }); fs.mkdirSync(vfs, { recursive: true });
      fs.writeFileSync(path.join(meta, 'z.zip'), JSON.stringify({ Size: 3000, Dirty: true }));
      fs.writeFileSync(path.join(vfs, 'z.zip'), Buffer.alloc(3000));
      fs.writeFileSync(path.join(meta, 'ok.mp3'), JSON.stringify({ Size: 10, Dirty: false }));
      fs.mkdirSync(path.join(dados, 'cache', 'previas', 'vfsMeta', 'x'), { recursive: true });
      const l = pendentesRclone(dados);
      assert.strictEqual(l.length, 1);
      assert.deepStrictEqual([l[0].sub, l[0].bytes, l[0].ficheiros.map((f) => f.rel)], ['telegram-777', 3000, ['/Pasta/z.zip']]);
      assert.strictEqual(descartarPendentes(l[0].ficheiros), 3000);
      assert.ok(!fs.existsSync(path.join(vfs, 'z.zip')) && !fs.existsSync(path.join(meta, 'z.zip')));
      assert.ok(fs.existsSync(path.join(meta, 'ok.mp3')), 'o que já subiu fica');
      assert.strictEqual(pendentesRclone(dados).length, 0);

      // On mounting: left-over uploads are moved aside (rclone does not send them by itself) and stay listed.
      const { reterPendentes } = require('../src/cache-manager');
      const cdir = path.join(dados, 'cache', 'telegram');
      const m2 = path.join(cdir, 'vfsMeta', 'tdd_telegram'); const v2 = path.join(cdir, 'vfs', 'tdd_telegram');
      fs.mkdirSync(m2, { recursive: true }); fs.mkdirSync(v2, { recursive: true });
      fs.writeFileSync(path.join(m2, 'o.zip'), JSON.stringify({ Size: 50, Dirty: true })); fs.writeFileSync(path.join(v2, 'o.zip'), Buffer.alloc(50));
      assert.deepStrictEqual(reterPendentes(cdir).map((r) => r.rel), ['/o.zip']);
      assert.ok(!fs.existsSync(path.join(m2, 'o.zip')) && !fs.existsSync(path.join(v2, 'o.zip')), 'fora das pastas do rclone');
      let l2 = pendentesRclone(dados);
      assert.deepStrictEqual([l2[0].sub, l2[0].bytes, l2[0].ficheiros[0].retido], ['telegram', 50, true]);
      assert.strictEqual(fs.readFileSync(l2[0].ficheiros[0].dados).length, 50);
      // A shorter copy of the same file left by a cut «Enviar agora» does not replace the held one.
      fs.writeFileSync(path.join(m2, 'o.zip'), JSON.stringify({ Size: 20, Dirty: true })); fs.writeFileSync(path.join(v2, 'o.zip'), Buffer.alloc(20));
      reterPendentes(cdir);
      l2 = pendentesRclone(dados);
      assert.deepStrictEqual([l2[0].ficheiros.length, l2[0].bytes], [1, 50]);
      descartarPendentes(l2[0].ficheiros);
      assert.strictEqual(pendentesRclone(dados).length, 0);
      // Cache tab (18/12): reading cache apart from uploads on their way; «Limpar» leaves the uploads alone.
      {
        const { estatisticasCache, limparTudoCache } = require('../src/cache-manager');
        const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-cache2-'));
        const b = path.join(d3, 'cache', 'telegram-55');
        const mm = path.join(b, 'vfsMeta', 'tdd_tg_55'); const vv = path.join(b, 'vfs', 'tdd_tg_55');
        fs.mkdirSync(mm, { recursive: true }); fs.mkdirSync(vv, { recursive: true });
        fs.writeFileSync(path.join(vv, 'lido.mkv'), Buffer.alloc(700)); fs.writeFileSync(path.join(mm, 'lido.mkv'), JSON.stringify({ Size: 700, Dirty: false }));
        fs.writeFileSync(path.join(vv, 'subir.zip'), Buffer.alloc(300)); fs.writeFileSync(path.join(mm, 'subir.zip'), JSON.stringify({ Size: 300, Dirty: true }));
        fs.mkdirSync(path.join(d3, 'temp'), { recursive: true }); fs.writeFileSync(path.join(d3, 'temp', 'recv-1.bin'), Buffer.alloc(50));
        const e1 = estatisticasCache(d3, {});
        assert.strictEqual(e1.vfsPorEnviarBytes, 300);
        assert.strictEqual(e1.enviosBytes, 350);
        assert.ok(e1.leituraVfsBytes >= 700 && e1.leituraVfsBytes < 900, String(e1.leituraVfsBytes));
        await limparTudoCache(d3, null, {});
        assert.ok(!fs.existsSync(path.join(vv, 'lido.mkv')), 'a leitura sai');
        assert.ok(fs.existsSync(path.join(vv, 'subir.zip')) && fs.existsSync(path.join(mm, 'subir.zip')), 'o envio fica');
        assert.ok(fs.existsSync(path.join(d3, 'temp', 'recv-1.bin')), 'temporários de envio ficam');
        const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'pagina.html'), 'utf8');
        assert.ok(html.includes('🧹 Limpar cache de leitura') && html.includes('id="cacheEnviosLbl"') && !html.includes('cacheTotalLbl'));
      }
      const rm = fs.readFileSync(path.join(__dirname, '..', 'src', 'rclone-mount.js'), 'utf8');
      assert.match(rm, /reterPendentes\(cacheDir, log\)/);

      const srvJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      assert.ok(!/montarDiscosComPendentes/.test(srvJs), 'não retoma sozinho no arranque');
      assert.match(srvJs, /\.\.\.ctrlPendentes,/);
      const tray = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '13-transferencias.js'), 'utf8');
      assert.match(tray, /por enviar de uma sessão anterior/);
      assert.match(tray, /\/_api\/pendentes\/descartar/);
      assert.match(tray, /function mostrarPerguntaPendentes\(\)/);
      assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'pagina.html'), 'utf8').includes('id="pendentesModal"'), 'pergunta à vista no painel');

      // The endpoints reach the controller; a strange disk name is refused.
      const chamadas = [];
      const ctx2 = montar(false);
      ctx2.srv.ctrl = { pendentesResumo: () => [{ sub: 'telegram', nome: 'T', bytes: 5, ficheiros: 1, podeEnviar: true }], pendentesEnviar: async (s) => { chamadas.push('e:' + s); return { ok: true }; }, pendentesDescartar: async (s) => { chamadas.push('d:' + s); return { ok: true }; } };
      const port2 = await ctx2.srv.listen(0);
      try {
        const j = (o) => Buffer.from(JSON.stringify(o));
        const t = await pedir(port2, 'GET', '/_api/transferencias', Buffer.alloc(0));
        assert.deepStrictEqual(JSON.parse(t.body).pendentesRclone.map((x) => x.sub), ['telegram']);
        assert.strictEqual((await pedir(port2, 'POST', '/_api/pendentes/enviar', j({ sub: 'telegram' }))).status, 200);
        assert.strictEqual((await pedir(port2, 'POST', '/_api/pendentes/descartar', j({ sub: 'telegram-12' }))).status, 200);
        assert.strictEqual((await pedir(port2, 'POST', '/_api/pendentes/descartar', j({ sub: '../x' }))).status, 400);
        assert.deepStrictEqual(chamadas, ['e:telegram', 'd:telegram-12']);
      } finally { await ctx2.srv.close(); }
      ok('envios por acabar de outra sessão: retidos ao montar, lista, Enviar agora/Descartar, linha no painel');
    }

    // 6. The window and the panel: no sleeping, no closing without warning, Windows script ASCII only.
    {
      const { argumentosJanela } = require('../src/janela');
      const aj = argumentosJanela('u', 'p', 'win32');
      for (const f of ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']) assert.ok(aj.includes(f), f);
      const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '06-novo-uploads.js'), 'utf8');
      assert.match(cli, /async function pickUpload\(\) \{ if \(!\(await enviarDoPc\('ficheiros'\)\)\)/);
      assert.match(cli, /navigator\.locks\.request\('teldra-envio-painel'/);
      assert.match(cli, /addEventListener\('beforeunload'/);
      assert.match(cli, /ARRASTO_GRANDE = 2 \* 1024 \* 1024 \* 1024/);
      const ps = Buffer.from(scriptWindows('ficheiros', 'Escolher os ficheiros «x»'), 'base64').toString('utf16le');
      assert.ok([...ps].every((ch) => ch.charCodeAt(0) < 128), 'script do PowerShell só ASCII');
      assert.ok(ps.includes('Multiselect = $true'));
      ok('janela sem adormecer, aviso ao fechar e ao arrastar grande, script ASCII');
    }
  } finally {
    td._tamanhosParaTestes(512 * 1024 * 1024, 2000 * 1024 * 1024);
  }
  console.log(`envio-do-pc: ${passed} testes ok`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
