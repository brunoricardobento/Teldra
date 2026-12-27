'use strict';
// Guardas do desempenho e das operações do painel (05/12).
// Contam os pedidos a um Telegram falso em vez de medir tempos: se alguém voltar a pôr
// a releitura do canal inteiro nas operações de pastas, ou tirar o Cancelar, o Cortar ou a
// pergunta ao copiar para o mesmo sítio, estes testes ficam a vermelho.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { TX_PT } = require('./textos-visiveis.test.js');
const { PonteTeleDrive } = require('../src/teledrive');
const { IndexStore } = require('../src/index-store');

const testes = [];
const t = (nome, fn) => testes.push([nome, fn]);

// ---------- Telegram falso que conta os pedidos ----------
function discoFalso({ mensagensAntigas = 500 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-desempenho-'));
  const msgs = new Map();
  let prox = 1;
  for (let i = 0; i < mensagensAntigas; i++) msgs.set(prox++, { buf: Buffer.from('x'), name: 'antigo' + i + '.bin', caption: '' });
  const c = { varrerTotal: 0, varrerDesde: 0, porIds: 0, descargas: 0, envios: 0, edicoes: 0, apagamentos: 0 };
  const storage = {
    async uploadFile(local, nome, legenda) { c.envios++; const id = prox++; msgs.set(id, { buf: fs.readFileSync(local), name: nome, caption: legenda }); return { msgId: id, size: msgs.get(id).buf.length }; },
    async uploadBuffer(buf, nome, legenda) { c.envios++; const id = prox++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { c.edicoes++; const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) { c.descargas++; const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { c.apagamentos++; for (const id of ids) msgs.delete(id); },
    async mensagensPorIds(ids) { c.porIds++; return ids.filter((id) => msgs.has(id)).map((id) => ({ msg: { id, message: msgs.get(id).caption }, info: { name: msgs.get(id).name } })); },
    async *varrerCanal(ref, minId) {
      if (minId) c.varrerDesde++; else c.varrerTotal++;
      for (const [id, r] of msgs) if (id > (minId || 0) && r.name) yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } };
    },
    async canalExiste() { return true; },
  };
  const p = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal: { id: '77', hash: '1', title: 'TeleDrive Guarda' }, log: () => {} });
  p.estado.canal = { type: 'channel', id: '77', hash: '1', title: 'TeleDrive Guarda' };
  p.estado.ultimoMsgId = mensagensAntigas; // o canal já foi lido uma vez (arranque)
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  p.aplicar(idx, '/');
  const zerar = () => { for (const k of Object.keys(c)) c[k] = 0; };
  const pastasNoCanal = () => [...msgs.values()].filter((m) => m.name === 'teledrive.folders.json');
  const enviarFicheiro = async (destino) => {
    const f = path.join(dir, 'f-' + Math.random().toString(36).slice(2));
    fs.writeFileSync(f, 'conteúdo pequeno');
    await p.uploadArquivo({ caminhoLocal: f, caminhoDrive: destino, index: idx });
  };
  return { p, idx, c, msgs, zerar, pastasNoCanal, enviarFicheiro, apagarDir: () => fs.rmSync(dir, { recursive: true, force: true }), proximoId: () => prox++ };
}

const SEM_RELEITURA = 'releu o canal inteiro (era isto que fazia criar uma pasta demorar ~25 s)';
const SEM_DESCARGA = 'voltou a descarregar o teledrive.folders.json que o próprio Teldra publicou';

// ---------- Operações de pastas: nunca releem o canal inteiro ----------
t('Criar uma pasta: 0 releituras do canal, 0 descargas, 1 envio do folders.json', async () => {
  const d = discoFalso();
  await d.p.criarPasta('/Primeira', d.idx); // a 1.ª publicação pode descarregar o folders.json de outro sítio
  d.zerar();
  await d.p.criarPasta('/Segunda', d.idx);
  assert.strictEqual(d.c.varrerTotal, 0, SEM_RELEITURA);
  assert.strictEqual(d.c.descargas, 0, SEM_DESCARGA);
  assert.strictEqual(d.c.envios, 1, 'um só envio do folders.json');
  assert.ok(d.c.porIds <= 1 && d.c.varrerDesde <= 1, 'no máximo um pedido por números e uma leitura das novidades');
  assert.strictEqual(d.pastasNoCanal().length, 1, 'fica um só folders.json no canal');
  d.apagarDir();
});

t('Várias pastas seguidas (e subpastas) nunca releem o canal', async () => {
  const d = discoFalso();
  for (const c of ['/A', '/A/B', '/A/B/C', '/D', '/E/F']) await d.p.criarPasta(c, d.idx);
  assert.strictEqual(d.c.varrerTotal, 0, SEM_RELEITURA);
  assert.strictEqual(d.c.descargas, 0, SEM_DESCARGA);
  d.apagarDir();
});

t('Criar pastas em lote (sincronizar pastas): um só envio do folders.json', async () => {
  const d = discoFalso();
  await d.p.criarPastas(['/S/1', '/S/2', '/S/3', '/S/4', '/S/5'], d.idx);
  assert.strictEqual(d.c.envios, 1);
  assert.strictEqual(d.c.varrerTotal, 0, SEM_RELEITURA);
  d.apagarDir();
});

t('Mover/renomear uma pasta e apagá-la (Reciclagem e definitivo) não releem o canal', async () => {
  const d = discoFalso();
  await d.p.criarPasta('/Origem', d.idx);
  await d.p.criarPasta('/Destino', d.idx);
  await d.p.criarPasta('/Outra', d.idx);
  d.zerar();
  await d.p.mover('/Origem', '/Destino/Origem', { index: d.idx });
  await d.p.mover('/Destino/Origem', '/Destino/Renomeada', { index: d.idx });
  await d.p.apagar('/Destino/Renomeada', { lixo: true, index: d.idx });
  await d.p.apagar('/Outra', { lixo: false, index: d.idx });
  assert.strictEqual(d.c.varrerTotal, 0, SEM_RELEITURA);
  assert.strictEqual(d.c.descargas, 0, SEM_DESCARGA);
  d.apagarDir();
});

t('Moving or renaming a folder full of files edits no captions, and another PC still finds every file', async () => {
  const d = discoFalso();
  await d.p.criarPasta('/Fotos/Sub', d.idx);
  await d.p.criarPasta('/Imagens', d.idx);
  for (let i = 0; i < 20; i++) await d.enviarFicheiro((i % 2 ? '/Fotos/Sub/' : '/Fotos/') + 'f' + i + '.jpg');
  d.zerar();
  await d.p.mover('/Fotos', '/Imagens/Fotos', { index: d.idx });
  await d.p.mover('/Imagens/Fotos', '/Imagens/Album', { index: d.idx });
  assert.strictEqual(d.c.edicoes, 0, 'moving a folder edited the caption of each file (one request per file: FloodWait)');
  assert.strictEqual(d.c.envios, 2, 'one folders.json per operation');
  assert.strictEqual(d.c.varrerTotal, 0, SEM_RELEITURA);
  // Another PC reads the whole channel from scratch: the captions still carry the old path.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-outro-'));
  const outro = new PonteTeleDrive({ storage: d.p.storage, dadosDir: dir, tmpDir: dir, canal: d.p.estado.canal, log: () => {} });
  outro.estado.canal = d.p.estado.canal;
  await outro.varrer(true);
  const idx2 = new IndexStore(path.join(dir, 'indice.json'));
  outro.aplicar(idx2, '/');
  for (const idx of [d.idx, idx2]) {
    const ficheiros = (p) => idx.list(p).filter((x) => x.type === 'file').length;
    assert.strictEqual(ficheiros('/Imagens/Album'), 10);
    assert.strictEqual(ficheiros('/Imagens/Album/Sub'), 10);
    assert.ok(!idx.get('/Fotos') && !idx.get('/Imagens/Fotos'), 'the old folder must not come back');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  d.apagarDir();
});

t('Moving a folder still edits the files that have no folder id (they depend on the path)', async () => {
  const d = discoFalso();
  await d.p.criarPasta('/Fotos', d.idx);
  await d.p.criarPasta('/Imagens', d.idx);
  await d.enviarFicheiro('/Fotos/com.jpg');
  await d.enviarFicheiro('/Fotos/sem.jpg');
  Object.values(d.p.estado.ficheiros).find((f) => f.n === 'sem.jpg').fid = null;
  d.zerar();
  await d.p.mover('/Fotos', '/Imagens/Fotos', { index: d.idx });
  assert.strictEqual(d.c.edicoes, 1);
  assert.ok(d.idx.get('/Imagens/Fotos/sem.jpg') && d.idx.get('/Imagens/Fotos/com.jpg'), 'both files follow the folder');
  d.apagarDir();
});

t('Mover, renomear e apagar um ficheiro: só os pedidos necessários (sem leituras do canal)', async () => {
  const d = discoFalso();
  await d.p.criarPasta('/P', d.idx);
  await d.enviarFicheiro('/a.txt');
  await d.enviarFicheiro('/b.txt');
  d.zerar();
  await d.p.mover('/a.txt', '/P/a.txt', { index: d.idx });
  assert.deepStrictEqual([d.c.edicoes, d.c.envios, d.c.varrerTotal, d.c.varrerDesde, d.c.descargas], [1, 0, 0, 0, 0], 'mover um ficheiro para uma pasta que existe = 1 edição de legenda');
  d.zerar();
  await d.p.apagar('/P/a.txt', { lixo: true, index: d.idx });
  assert.deepStrictEqual([d.c.edicoes, d.c.apagamentos, d.c.varrerTotal, d.c.varrerDesde], [1, 0, 0, 0], 'para a Reciclagem = 1 edição');
  d.zerar();
  await d.p.apagar('/b.txt', { lixo: false, index: d.idx });
  assert.deepStrictEqual([d.c.apagamentos, d.c.edicoes, d.c.varrerTotal, d.c.varrerDesde], [1, 0, 0, 0], 'apagar definitivo = 1 pedido de apagar');
  d.apagarDir();
});

t('Um folders.json publicado pelo telemóvel é lido (uma vez) e juntado', async () => {
  const d = discoFalso();
  await d.p.criarPasta('/A', d.idx);
  const atual = JSON.parse(d.pastasNoCanal()[0].buf.toString('utf8'));
  const agora = Date.now();
  d.msgs.set(d.proximoId(), { buf: Buffer.from(JSON.stringify({ f: [...atual.f, { id: 'tel', n: 'DoTelemovel', ct: agora, mt: agora, ca: agora }] })), name: 'teledrive.folders.json', caption: '' });
  d.zerar();
  await d.p.criarPasta('/B', d.idx);
  assert.strictEqual(d.c.varrerTotal, 0, SEM_RELEITURA);
  assert.ok(d.c.descargas >= 1 && d.c.descargas <= 2, 'descarrega só os folders.json de fora');
  const final = JSON.parse(d.pastasNoCanal()[0].buf.toString('utf8'));
  assert.deepStrictEqual(final.f.map((x) => x.n).sort(), ['A', 'B', 'DoTelemovel']);
  d.apagarDir();
});

t('Canal nunca lido (ultimoMsgId 0): aí sim, lê o canal inteiro uma vez', async () => {
  const d = discoFalso({ mensagensAntigas: 0 });
  d.p.estado.ultimoMsgId = 0;
  await d.p.criarPasta('/A', d.idx);
  assert.strictEqual(d.c.varrerTotal, 1);
  d.apagarDir();
});

t('O Telegram verdadeiro (telegram.js) tem mensagensPorIds com um só pedido getMessages', async () => {
  const { TelegramStorage } = require('../src/telegram');
  const Classe = TelegramStorage || Object.values(require('../src/telegram')).find((x) => typeof x === 'function' && x.prototype && x.prototype.varrerCanal);
  assert.ok(Classe && typeof Classe.prototype.mensagensPorIds === 'function', 'falta mensagensPorIds em telegram.js');
  let pedidos = 0, idsPedidos = null;
  const falso = Object.create(Classe.prototype);
  falso.client = { async getMessages(peer, o) { pedidos++; idsPedidos = o.ids; return [{ id: 5, media: { document: { attributes: [], size: 3 } } }, null, { id: 7 }]; } };
  falso._peerDe = () => ({});
  const r = await falso.mensagensPorIds([5, 6, 7, 5], { type: 'channel', id: '1', hash: '1' });
  assert.strictEqual(pedidos, 1);
  assert.deepStrictEqual(idsPedidos, [5, 6, 7]);
  assert.deepStrictEqual(r.map((x) => x.msg.id), [5], 'só as mensagens com ficheiro');
});

// ---------- Pelo servidor (o mesmo caminho do painel) ----------
t('Pelo painel: criar, renomear, mover e apagar pastas não releem o canal; pedidos lentos vão para o registo', async () => {
  const { iniciarFake } = require('../server');
  const token = 'tok-desempenho';
  const ctx = await iniciarFake({ token, porta: 0 });
  const srv = ctx.server;
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const post = async (url, corpo) => (await fetch(base + url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })).json();
    await post('/_api/mkdir', { path: '/GuardaA' });
    const cont = ctx.fakeStorage.contagem;
    for (const k of Object.keys(cont)) cont[k] = 0;
    await post('/_api/mkdir', { path: '/GuardaB', opId: 'op1' });
    await post('/_api/rename', { from: '/GuardaB', to: '/GuardaC', opId: 'op2' });
    await post('/_api/batch', { action: 'move', paths: ['/GuardaC'], destDir: '/GuardaA', opId: 'op3' });
    await post('/_api/batch', { action: 'delete', paths: ['/GuardaA'], trash: false, opId: 'op4' });
    assert.strictEqual(cont.varrerTotal, 0, SEM_RELEITURA + ' (pelo painel)');
    assert.strictEqual(cont.descargas, 0, SEM_DESCARGA + ' (pelo painel)');
    // O registo dos pedidos lentos
    const linhas = [];
    const logAntes = srv.log;
    srv.log = (m) => linhas.push(String(m));
    const handleAntes = srv._handleApi;
    srv._handleApi = async function (...a) { await new Promise((r) => setTimeout(r, 1600)); return handleAntes.apply(this, a); };
    await post('/_api/mkdir', { path: '/Lenta' });
    srv._handleApi = handleAntes; srv.log = logAntes;
    assert.ok(linhas.some((l) => /^Lento: \/_api\/mkdir demorou .* Telegram: \d+ pedido/.test(l)), 'linha «Lento:» no registo: ' + linhas.join(' | '));
  } finally { try { await srv.close(); } catch (e) {} }
});

t('Cancelar: a operação aparece no painel, para antes do ficheiro seguinte e sai da lista', async () => {
  const { iniciarFake } = require('../server');
  const token = 'tok-cancelar';
  const ctx = await iniciarFake({ token, porta: 0 });
  const srv = ctx.server;
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const hdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const post = async (url, corpo) => (await fetch(base + url, { method: 'POST', headers: hdr, body: JSON.stringify(corpo) })).json();
    await post('/_api/mkdir', { path: '/C1' });
    await post('/_api/mkdir', { path: '/C2' });
    await post('/_api/batch', { action: 'copy', paths: ['/ola.txt'], destDir: '/C1' });
    let vista = null;
    const r = await srv._comOperacao('opX', 'A copiar', 2, async () => {
      vista = (await (await fetch(base + '/_api/transferencias', { headers: hdr })).json()).operacoes;
      const rc = await post('/_api/operacao/cancelar', { id: 'opX' });
      assert.strictEqual(rc.encontrada, true);
      return srv._copiarMulti('/C1', '/C2');
    }).catch((e) => e.code);
    assert.strictEqual(r, 'ECANCELADO', 'o cancelamento tem de parar a cópia');
    assert.ok(vista && vista.some((o) => o.id === 'opX' && o.total === 2), 'a operação aparece em /_api/transferencias');
    assert.ok(!srv.index.get('/C2/C1/ola.txt'), 'nada copiado depois de cancelar');
    assert.strictEqual(srv._listaOperacoes().length, 0, 'sai da lista no fim');
    const rb = await post('/_api/batch', { action: 'copy', paths: ['/ola.txt'], destDir: '/C2', opId: 'opY' });
    assert.strictEqual(rb.done, 1);
    assert.strictEqual(rb.cancelado, false);
  } finally { try { await srv.close(); } catch (e) {} }
});

// ---------- Painel (código do navegador num sandbox) ----------
const CLIENTE = path.join(__dirname, '..', 'src', 'ui', 'cliente');
const ler = (n) => fs.readFileSync(path.join(CLIENTE, n), 'utf8');
function elementoFalso() {
  return { innerHTML: '', textContent: '', value: '', checked: false, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, appendChild() {}, remove() {}, focus() {} };
}
function sandbox(ficheiros, extra) {
  const elementos = {};
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, AbortController, JSON, Promise, Date, Math, Object,
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { clipboard: { async writeText() {} } },
    document: {
      hidden: true, body: { classList: { contains: () => false }, appendChild() {} },
      getElementById: (id) => (elementos[id] = elementos[id] || elementoFalso()),
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => elementoFalso(),
    },
    window: { addEventListener() {} },
    esc: (s) => String(s),
    toast: () => {},
    state: { status: { active: [] }, items: [], selected: new Set() },
    ...extra,
  };
  ctx.window = Object.assign(ctx.window, ctx);
  vm.createContext(ctx);
  vm.runInContext(TX_PT, ctx);
  for (const f of ficheiros) vm.runInContext(ler(f), ctx, { filename: f });
  ctx._elementos = elementos;
  return ctx;
}
const parentPath = (p) => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };

t('Copiar para a pasta onde o item já está pergunta; Cancelar não copia nada', async () => {
  const pedidos = [], perguntas = [];
  const ctx = sandbox(['04-selecao-menus.js'], {
    parentPath,
    escolher: async (titulo, texto, botoes) => { perguntas.push(botoes.map((b) => b.valor)); return ctx._resposta; },
    comOperacao: async (rot, fn) => fn('op', null),
    api: async (url, o) => { const b = JSON.parse(o.body); pedidos.push(b); return b.verificar ? { conflitos: [], total: 1 } : { done: 1, saltados: 0, errors: [] }; },
    perguntarConflitos: async () => ({ decisoes: {} }),
    loadList: async () => {},
  });
  ctx.state.copiados = { paths: ['/Docs/a.txt'], texto: '/Docs/a.txt' };
  ctx._resposta = 'cancelar';
  await ctx.colarCopiados('/Docs');
  assert.strictEqual(perguntas.length, 1, 'tem de perguntar antes de criar a «(cópia)»');
  assert.ok(!pedidos.some((b) => b.action === 'copy' && !b.verificar), 'Cancelar não pode copiar');
  ctx._resposta = 'copia';
  await ctx.colarCopiados('/Docs');
  assert.ok(pedidos.some((b) => b.action === 'copy' && !b.verificar && b.opId), '«Criar cópia» copia, com opId (para o Cancelar)');
  // Para outra pasta não pergunta
  perguntas.length = 0;
  await ctx.colarCopiados('/Outra');
  assert.strictEqual(perguntas.length, 0);
});

t('Cortar + Colar move (com a pergunta de conflitos) e deixa de estar cortado', async () => {
  const movidos = [];
  const ctx = sandbox(['04-selecao-menus.js'], {
    parentPath,
    executeBatchMove: async (paths, dest) => { movidos.push([paths, dest]); },
    api: async () => { throw new Error('Colar de cortados não pode copiar'); },
    renderItems: () => {},
  });
  await ctx.cortarItens(['/A/x.txt', '/A/y.txt']);
  assert.strictEqual(ctx.state.copiados.cortar, true);
  await ctx.colarCopiados('/B');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(movidos)), [[['/A/x.txt', '/A/y.txt'], '/B']]);
  assert.strictEqual(ctx.state.copiados, null, 'depois de colado deixa de estar cortado');
});

t('Cortar está no clique direito, no menu da seleção e no Ctrl+X', () => {
  const menus = ler('04-selecao-menus.js');
  assert.ok(/cortarItens\(/.test(menus) && /Cortar/.test(menus) && /Ctrl\+X/.test(menus), 'falta «Cortar» no clique direito');
  assert.ok(/cortarSelecao\(\)/.test(ler('03-definicoes.js')), 'falta «Cortar seleção» no menu do espaço vazio');
  assert.ok(/k === 'x'[^\n]*cortarSelecao\(\)/.test(ler('07-editor.js')), 'falta o atalho Ctrl+X');
});

t('As operações do painel passam por comOperacao com opId (criar pasta, renomear, mover, copiar, apagar)', () => {
  const novo = ler('06-novo-uploads.js'), menus = ler('04-selecao-menus.js');
  const dentro = (src, nomeFn) => { const i = src.indexOf('function ' + nomeFn); assert.ok(i >= 0, 'falta ' + nomeFn); return src.slice(i, src.indexOf('\n}', i)); };
  for (const [src, fn, rota] of [[novo, 'submitMkdir', '/_api/mkdir'], [novo, 'submitRename', '/_api/rename'], [novo, 'executeBatchMove', "action: 'move'"], [novo, 'submitDelete', "action: 'delete'"], [menus, 'colarCaminhos', "action: 'copy'"]]) {
    const corpo = dentro(src, fn);
    assert.ok(/comOperacao\(/.test(corpo) && /JSON\.stringify\(\{[^)]*\bopId\b/.test(corpo) && /signal[,} ]/.test(corpo) && corpo.includes(rota), fn + ' tem de usar comOperacao e mandar o opId ao servidor (com o signal)');
  }
});

t('comOperacao mostra a espera com ✕ e o Cancelar avisa o servidor e deixa de esperar', async () => {
  const pedidos = [];
  const ctx = sandbox(['13-transferencias.js'], {
    api: async (url, o) => { pedidos.push([url, o && o.body]); return {}; },
    loadList: () => {},
    loadStatus: async () => {},
  });
  let sinal = null;
  const prom = ctx.comOperacao('A criar a pasta «X»', (opId, signal) => new Promise((res, rej) => {
    sinal = signal;
    signal.addEventListener('abort', () => rej(Object.assign(new Error('abortado'), { name: 'AbortError' })));
  }));
  await new Promise((r) => setTimeout(r, 800));
  const tray = ctx._elementos.tray.innerHTML;
  assert.ok(tray.includes('A criar a pasta «X»') && tray.includes('cancelarOperacao') && tray.includes('bar-indef'), 'a caixa do canto mostra a operação com ✕ e barra de espera');
  const op = ctx.state.operacoes[0];
  ctx.cancelarOperacao(op.id);
  assert.ok(pedidos.some(([u, b]) => u === '/_api/operacao/cancelar' && JSON.parse(b).id === op.id), 'avisa o servidor');
  const r = await Promise.race([prom, new Promise((res) => setTimeout(() => res('ainda à espera'), 3500))]);
  assert.strictEqual(r, null, 'o painel tem de deixar de esperar até 2 s depois do Cancelar');
  assert.ok(sinal.aborted);
  assert.strictEqual(ctx.state.operacoes.length, 0);
});

// ---------- Abrir um disco (arranque, painel, montar): nunca espera pela releitura completa ----------
// Caso real de 14/12: o «NAS Drive» (canal grande) no painel fazia cada arranque esperar ~2 min pela releitura.
t('Abrir um disco com índice guardado: só as novidades já; a releitura completa vai para segundo plano', async () => {
  const { FilaReleitura, lerAoAbrir } = require('../src/releitura');
  const d = discoFalso({ mensagensAntigas: 300 });
  d.p.estado.varridoTotalEm = Date.now() - 13 * 3600 * 1000; // última releitura há mais de 12 h
  const fila = new FilaReleitura();
  let reaplicado = 0;
  d.zerar();
  const r = await lerAoAbrir(d.p, { fila, reaplicar: () => { reaplicado++; } });
  assert.strictEqual(r, 'novidades+fila');
  assert.strictEqual(d.c.varrerTotal, 0, 'abrir o disco ' + SEM_RELEITURA);
  assert.strictEqual(d.c.varrerDesde, 1, 'lê as novidades');
  for (let i = 0; i < 100 && fila.emCurso; i++) await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(d.c.varrerTotal, 1, 'a releitura completa corre em segundo plano');
  assert.strictEqual(reaplicado, 1, 'e a árvore é refeita no fim');
  assert.ok(Date.now() - d.p.estado.varridoTotalEm < 60000);
  // Releitura recente: nada na fila.
  d.zerar();
  assert.strictEqual(await lerAoAbrir(d.p, { fila }), 'novidades');
  assert.strictEqual(d.c.varrerTotal, 0);
  // Disco nunca lido neste PC: leitura completa já (sem ela não há nada para mostrar).
  d.p.estado.varridoTotalEm = 0;
  assert.strictEqual(await lerAoAbrir(d.p, { fila }), 'total');
  d.apagarDir();
  // O servidor usa-o ao juntar discos ao painel e ao montar discos extra.
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const fn of ['async function ligarPainel', 'async function montarCanalExtra']) {
    const corpo = fonte.slice(fonte.indexOf(fn), fonte.indexOf('\n  }\n', fonte.indexOf(fn)));
    assert.ok(corpo.includes('lerAoAbrir(') && !corpo.includes('sincronizarPonte('), fn + ' voltou a esperar pela releitura completa');
  }
});

t('Fila de releituras: um disco de cada vez', async () => {
  const { FilaReleitura } = require('../src/releitura');
  let ativos = 0, max = 0;
  const ponte = () => ({ async varreduraTotalSombra() { ativos++; max = Math.max(max, ativos); await new Promise((r) => setTimeout(r, 30)); ativos--; return { ok: true, lidas: 1 }; } });
  const fila = new FilaReleitura();
  const a = ponte(), b = ponte();
  assert.ok(fila.pedir(a) && fila.pedir(b));
  assert.strictEqual(fila.pedir(a), false, 'o mesmo disco não entra duas vezes');
  for (let i = 0; i < 100 && fila.emCurso; i++) await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(max, 1);
});

t('Índice: alterações não gravam o ficheiro (nunca é lido) e o norm não muda caminhos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-indice-'));
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  idx.mkdirp('/A/B');
  idx.putFile('/A/B/x.txt', { size: 1, parts: [] });
  idx.changed();
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(!fs.existsSync(path.join(dir, 'indice.json')), 'gravar 13 MB a cada alteração prendia o servidor');
  fs.rmSync(dir, { recursive: true, force: true });
  const { norm } = require('../src/index-store');
  const casos = { '/': '/', '': '/', '/a/b': '/a/b', 'a/b': '/a/b', '/a/': '/a', '//a': '/a', '/a/./b': '/a/b', '/a/../b': '/b', '\\a\\b': '/a/b', '/a/..': '/', '/.': '/', '/..x/y': '/..x/y', '/x/.oculto': '/x/.oculto' };
  for (const [de, para] of Object.entries(casos)) assert.strictEqual(norm(de), para, de);
  for (const f of ['gdrive.js', 'teledrive.js']) {
    assert.ok(!/index\.saveNow\(\)/.test(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8')), f + ': aplicar não grava o índice');
  }
});

t('Vista Fundida: uma mudança no Google Drive (ou no Telegram) só refaz a parte dessa nuvem', async () => {
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/if \(so === 'gdrive'\) gdrive\.aplicar\(index, '\/GoogleDrive'\);/.test(srv));
  assert.ok(/reaplicarIndice\('gdrive'\);\s*\n\s*log\(`\[GoogleDrive\] Tempo real/.test(srv), 'tempo real do Drive só refaz o Drive');
  assert.ok(/reaplicarIndice\('telegram'\);\s*\n\s*log\(`\[Telegram\] Novidades/.test(srv), 'novidades do Telegram só refazem o Telegram');
});

(async () => {
  let falhas = 0;
  for (const [nome, fn] of testes) {
    try { await fn(); console.log('  [PASS]', nome); }
    catch (e) { falhas++; console.log('  [FAIL]', nome, '\n   ', e.stack); }
  }
  if (falhas) { console.log(`${falhas} guarda(s) de desempenho falharam.`); process.exit(1); }
  console.log(`✓ Todas as ${testes.length} guardas de desempenho e das operações do painel passaram!`);
  process.exit(0);
})();
