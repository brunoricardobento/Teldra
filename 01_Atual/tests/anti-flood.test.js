'use strict';
// Anti-FloodWait: pausa pedida pelo Telegram, ritmo reduzido que sobe aos poucos, histórico para o
// painel (caixa de transferências e Limites de Taxa), partes de um ficheiro grande que esperam pela
// pausa em vez de serem deitadas fora, e uma linha por envio no servidor.log.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { TX_PT } = require('./textos-visiveis.test.js');
const { TelegramStorage } = require('../src/telegram');

const RAIZ = path.join(__dirname, '..');
const PASSO = 2 * 60 * 1000;
let falhas = 0;
const pendentes = [];
function caso(nome, fn) {
  const p = Promise.resolve().then(fn).then(
    () => console.log('  [PASS] ' + nome),
    (e) => { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + (e && e.stack || e)); });
  pendentes.push(p);
  return p;
}
function novo(rate = { intervalMs: 50, burst: 10, workers: 8 }) {
  const linhas = [];
  const st = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '', log: (...a) => linhas.push(a.join(' ')), rate });
  return { st, linhas };
}

caso('sem FloodWait: nada a mostrar, ritmo configurado', () => {
  const { st } = novo();
  assert.strictEqual(st.floodResumo(), null);
  assert.strictEqual(st.uploadWorkersEfetivos(), 8);
  assert.strictEqual(st.pausaFloodSeg(), 0);
  assert.deepStrictEqual(st.rateInfo().flood.historico, []);
});

caso('FloodWait: pausa o tempo pedido +2 s, depois 1 worker e o dobro do intervalo', () => {
  const { st, linhas } = novo();
  st._degradarPorFlood(30);
  const r = st.floodResumo();
  assert.ok(r.pausaSeg >= 31 && r.pausaSeg <= 32, 'pausa ' + r.pausaSeg);
  assert.strictEqual(r.ultimo.segundos, 30);
  assert.strictEqual(r.ultimo.workersAntes, 8);
  assert.strictEqual(r.ultimo.workersMax, 8);
  assert.strictEqual(st.uploadWorkersEfetivos(), 1);
  assert.strictEqual(st.rateLimiter.intervalMs, 100);
  assert.ok(/\[Anti-Flood\].*30s.*1 worker.*8 workers/.test(linhas.join('\n')), linhas.join('\n'));
  clearTimeout(st._floodRestoreTimer);
});

caso('a recuperação sobe aos poucos (1 → 2 → 4 → 8) e repõe o ritmo normal', () => {
  const { st, linhas } = novo();
  st._degradarPorFlood(5);
  clearTimeout(st._floodRestoreTimer);
  const agora = Date.now();
  st.floodState.cooldownUntil = agora - 1;
  st.floodState.recuperacao.desde = agora - 10;
  assert.strictEqual(st.uploadWorkersEfetivos(), 1);
  assert.strictEqual(st.pausaFloodSeg(), 0);
  assert.deepStrictEqual(st.floodResumo().recuperando, { workers: 1, max: 8 });
  st.floodState.recuperacao.desde = agora - PASSO - 10;
  assert.strictEqual(st.uploadWorkersEfetivos(), 2);
  st.floodState.recuperacao.desde = agora - 2 * PASSO - 10;
  assert.strictEqual(st.uploadWorkersEfetivos(), 4);
  st.floodState.recuperacao.desde = agora - 3 * PASSO - 10;
  assert.strictEqual(st.uploadWorkersEfetivos(), 8);
  assert.strictEqual(st.floodState.recuperacao, null);
  assert.strictEqual(st.rateLimiter.intervalMs, 50);
  assert.ok(st.floodState.historico[0].recuperadoEm > 0);
  assert.ok(/Ritmo normal reposto/.test(linhas.join('\n')));
  // Ainda recente: a caixa mostra o ⓘ discreto (sem pausa nem recuperação).
  const r = st.floodResumo();
  assert.ok(r && !r.pausaSeg && !r.recuperando && r.ultimo);
  st.floodState.historico[0].em = Date.now() - 11 * 60 * 1000;
  assert.strictEqual(st.floodResumo(), null, 'passados 10 minutos desaparece');
});

caso('Guardar os Limites de Taxa durante a recuperação mantém o intervalo reduzido', () => {
  const { st } = novo();
  st._degradarPorFlood(5);
  clearTimeout(st._floodRestoreTimer);
  st.applyRate({ intervalMs: 80, burst: 10, workers: 4 });
  assert.strictEqual(st.rateLimiter.intervalMs, 160);
  assert.strictEqual(st.uploadWorkersEfetivos(), 1);
});

caso('histórico guarda no máximo 10 e o painel recebe os últimos 5', () => {
  const { st } = novo();
  for (let i = 0; i < 12; i++) { st._degradarPorFlood(i + 1); st.floodState.lastAt -= 10000; }
  clearTimeout(st._floodRestoreTimer);
  assert.strictEqual(st.floodState.historico.length, 10);
  assert.strictEqual(st.rateInfo().flood.historico.length, 5);
  assert.strictEqual(st.rateInfo().flood.historico[0].segundos, 12);
  assert.strictEqual(st.floodState.count, 12);
});

caso('ficheiro grande: a parte seguinte espera pela pausa em vez de deitar fora as anteriores', async () => {
  const src = fs.readFileSync(path.join(RAIZ, 'src', 'teledrive.js'), 'utf8');
  const i = src.indexOf('async _enviarPartes(');
  const corpo = src.slice(i, src.indexOf('\n  }\n', i));
  assert.ok(/pi > 0 && typeof this\.storage\.esperarPausaFlood === 'function'\) await this\.storage\.esperarPausaFlood\(\)/.test(corpo));
  assert.ok(corpo.indexOf('esperarPausaFlood') < corpo.indexOf('this.storage.uploadFile('));
  const { st } = novo();
  st._degradarPorFlood(1);
  clearTimeout(st._floodRestoreTimer);
  st.floodState.cooldownUntil = Date.now() + 700;
  const t0 = Date.now();
  await st.esperarPausaFlood();
  assert.ok(Date.now() - t0 >= 600, 'esperou pela pausa');
  assert.strictEqual(st.pausaFloodSeg(), 0);
});

caso('cada envio fica no servidor.log com tamanho, tempo e velocidade', () => {
  const { PonteTeleDrive } = require('../src/teledrive');
  const linhas = [];
  const fake = { log: (m) => linhas.push(m), storage: { uploadWorkers: 8, uploadWorkersEfetivos: () => 2 } };
  PonteTeleDrive.prototype._registarEnvio.call(fake, 'filme.mp4', 25 * 1048576, 10000);
  assert.ok(/^\[Envio\] "filme\.mp4" · 25,0 MB em 10,0 s \(2,50 MB\/s\) · 2 de 8 workers/.test(linhas[0]), linhas[0]);
  fake.storage.uploadWorkersEfetivos = () => 8;
  PonteTeleDrive.prototype._registarEnvio.call(fake, 'a.txt', 512 * 1024, 1000);
  assert.ok(/^\[Envio\] "a\.txt" · 0,50 MB em 1,0 s \(512 KB\/s\)$/.test(linhas[1]), linhas[1]);
});

caso('/_api/transferencias leva o resumo do FloodWait', () => {
  const src = fs.readFileSync(path.join(RAIZ, 'src', 'webdav.js'), 'utf8');
  const i = src.indexOf("p === '/_api/transferencias'");
  assert.ok(/flood: this\.storage && typeof this\.storage\.floodResumo === 'function'/.test(src.slice(i, i + 1200)));
});

caso('caixa de transferências: linha discreta, detalhe no title e na caixa aberta, traduzida', () => {
  const ctx = { console, Date, String, Math, localStorage: { getItem: () => null } };
  vm.createContext(ctx);
  vm.runInContext(TX_PT, ctx);
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'src', 'ui', 'cliente', '01-base.js'), 'utf8').match(/const esc = [^\n]+/)[0].replace('const esc', 'var esc'), ctx);
  const t = fs.readFileSync(path.join(RAIZ, 'src', 'ui', 'cliente', '13-transferencias.js'), 'utf8');
  const pedaco = t.slice(t.indexOf('function tempoLegivel'), t.indexOf('function dataLegivel'))
    + t.slice(t.indexOf('function horaCurta'), t.indexOf('function renderTray'));
  vm.runInContext(pedaco, ctx);
  const ult = { em: new Date(2026, 11, 8, 13, 42).getTime(), segundos: 37, pausaSeg: 39, workersMax: 8, recuperadoEm: 0 };
  const pausa = ctx.linhaFlood({ pausaSeg: 42, recuperando: null, ultimo: ult }, false);
  assert.ok(pausa.includes('class="tray-flood ativo"') && pausa.includes('⏳ Pausa pedida pelo Telegram (FloodWait): retoma em 42 s'), pausa);
  assert.ok(pausa.includes('title="O Telegram pediu 37 s às 13:42. Envios em pausa 39 s; depois retomam com 1 worker e sobem até 8."'), pausa);
  assert.ok(!pausa.includes('tray-flood-det'), 'fechada: só a linha');
  const rec = ctx.linhaFlood({ pausaSeg: 0, recuperando: { workers: 2, max: 8 }, ultimo: ult }, true);
  assert.ok(rec.includes('ⓘ Ritmo reduzido depois de um FloodWait: 2 de 8 workers') && rec.includes('tray-flood-det'), rec);
  const depois = ctx.linhaFlood({ pausaSeg: 0, recuperando: null, ultimo: Object.assign({}, ult, { recuperadoEm: new Date(2026, 11, 8, 13, 49).getTime() }) }, false);
  assert.ok(depois.includes('ⓘ Houve um FloodWait às 13:42') && depois.includes('ritmo normal reposto às 13:49'), depois);
  assert.strictEqual(ctx.linhaFlood(null, true), '');
  assert.ok(!/toast\(/.test(pedaco), 'nunca toasts');
  const en = JSON.parse(fs.readFileSync(path.join(RAIZ, 'src', 'ui', 'idiomas', 'en.json'), 'utf8'));
  for (const k of ['⏳ Pausa pedida pelo Telegram (FloodWait): retoma em {}', 'ⓘ Ritmo reduzido depois de um FloodWait: {} de {} workers',
    'ⓘ Houve um FloodWait às {}', 'O Telegram pediu {} s às {}. Envios em pausa {} s; ritmo normal reposto às {}.',
    'O Telegram pediu {} s às {}. Envios em pausa {} s; depois retomam com 1 worker e sobem até {}.',
    'Entre ficheiros: a preparar o próximo envio…', 'Últimos FloodWaits:']) assert.ok(en[k], 'Falta en.json: ' + k);
});

caso('pedaços dos ficheiros passam pelos Limites de Taxa e um FloodWait neles aciona o aviso', async () => {
  const { st } = novo();
  const enviados = [];
  const sender = { dcId: 2, ligado: true, isConnected() { return this.ligado; }, async send(req) {
    enviados.push(req.className);
    if (req.flood) { const e = new Error('A wait of 7 seconds is required'); e.seconds = 7; e.errorMessage = 'FLOOD_WAIT'; throw e; }
    return true;
  } };
  st.client.getSender = async () => sender;
  st._wrapSender();
  const p = await st.client.getSender(2);
  assert.strictEqual(await st.client.getSender(2), p, 'o mesmo sender embrulhado é reutilizado');
  assert.ok(p.isConnected(), 'o resto do sender continua a funcionar');
  let pedidos = 0;
  const acquire = st.rateLimiter.acquire.bind(st.rateLimiter);
  st.rateLimiter.acquire = async () => { pedidos++; return acquire(); };
  await p.send({ className: 'upload.SaveBigFilePart' });
  await p.send({ className: 'upload.GetFile' });
  assert.strictEqual(pedidos, 1, 'só os pedaços dos envios passam pelo limitador');
  await assert.rejects(p.send({ className: 'upload.SaveFilePart', flood: true }));
  assert.ok(st.pausaFloodSeg() >= 8, 'a pausa foi acionada');
  assert.strictEqual(st.floodState.historico.length, 1);
  // Os outros pedaços do mesmo lote recebem o mesmo FloodWait: conta como um só.
  await assert.rejects(p.send({ className: 'upload.SaveFilePart', flood: true }));
  assert.strictEqual(st.floodState.historico.length, 1);
  assert.strictEqual(st.floodState.count, 1);
  clearTimeout(st._floodRestoreTimer);
});

caso('criar mensagens tem limite próprio (1/s, rajada 5), que abranda na recuperação', async () => {
  const { st } = novo();
  let msgs = 0;
  const acq = st.msgLimiter.acquire.bind(st.msgLimiter);
  st.msgLimiter.acquire = async () => { msgs++; return acq(); };
  st.client.invoke = async () => 'ok';
  st._wrapInvoke();
  await st.client.invoke({ className: 'messages.SendMedia' });
  await st.client.invoke({ className: 'channels.GetMessages' });
  assert.strictEqual(msgs, 1);
  assert.strictEqual(st.msgLimiter.intervalMs, 1000);
  assert.strictEqual(st.msgLimiter.burst, 5);
  st._degradarPorFlood(3);
  clearTimeout(st._floodRestoreTimer);
  assert.strictEqual(st.msgLimiter.intervalMs, 2000);
  st.floodState.cooldownUntil = Date.now() - 1;
  st.floodState.recuperacao.desde = Date.now() - 4 * PASSO;
  st._atualizarRecuperacao();
  assert.strictEqual(st.msgLimiter.intervalMs, 1000);
});

caso('FloodWait curto num pedido: o Teldra espera, regista e repete (o gramJS já não dorme em silêncio)', async () => {
  const { st } = novo();
  assert.strictEqual(st.client.floodSleepThreshold, 0);
  let n = 0;
  st.client.invoke = async () => { n++; if (n === 1) { const e = new Error('A wait of 1 seconds is required'); e.seconds = 1; throw e; } return 'ok'; };
  st._wrapInvoke();
  const t0 = Date.now();
  assert.strictEqual(await st.client.invoke({ className: 'messages.SendMedia' }), 'ok');
  assert.ok(Date.now() - t0 >= 2900, 'esperou os segundos pedidos +2');
  assert.strictEqual(n, 2);
  assert.strictEqual(st.floodState.count, 1);
  clearTimeout(st._floodRestoreTimer);
});

caso('limite Premium (FLOOD_PREMIUM_WAIT): só espera, sem abrandar, linha calma e log poupado', async () => {
  const erros = require('telegram/errors');
  assert.strictEqual(erros.RPCMessageToError({ errorMessage: 'FLOOD_PREMIUM_WAIT_12' }, {}).premium, true);
  assert.ok(!erros.RPCMessageToError({ errorMessage: 'FLOOD_WAIT_12' }, {}).premium);
  const { st, linhas } = novo();
  for (let i = 0; i < 5; i++) st._degradarPorFlood(12, { premium: true });
  clearTimeout(st._floodRestoreTimer);
  assert.strictEqual(st.uploadWorkersEfetivos(), 8, 'não reduz workers');
  assert.strictEqual(st.rateLimiter.intervalMs, 50, 'não muda o intervalo');
  assert.strictEqual(st.floodState.historico.length, 0, 'fora do histórico de FloodWaits');
  assert.ok(st.pausaFloodSeg() >= 12, 'mas espera o tempo pedido');
  const r = st.floodResumo();
  assert.strictEqual(r.pausaSeg, 0, 'sem contagem ⏳');
  assert.strictEqual(r.limitadoPremium.vezes, 5);
  assert.strictEqual(linhas.filter((l) => /conta sem Premium/.test(l)).length, 1, 'uma linha no log, não cinco');
  // Pausa curta: o próximo ficheiro espera por ela em vez de ser recusado.
  st.floodState.cooldownUntil = Date.now() + 400;
  st.client.sendFile = async () => ({ id: 9 });
  const fs2 = require('fs'); const os = require('os');
  const tmp = path.join(os.tmpdir(), 'af-' + process.pid + '.bin'); fs2.writeFileSync(tmp, 'x');
  st.peer = {};
  const t0 = Date.now();
  const res = await st.uploadFile(tmp, 'a.bin', '');
  assert.strictEqual(res.msgId, 9);
  assert.ok(Date.now() - t0 >= 300, 'esperou pela pausa curta');
  try { fs2.unlinkSync(tmp); } catch {}
});

caso('caixa: linha do limite Premium com detalhe e tradução', () => {
  const ctx = { console, Date, String, Math };
  vm.createContext(ctx);
  vm.runInContext(TX_PT, ctx);
  vm.runInContext("var esc = (s) => String(s ?? '');", ctx);
  const t = fs.readFileSync(path.join(RAIZ, 'src', 'ui', 'cliente', '13-transferencias.js'), 'utf8');
  vm.runInContext(t.slice(t.indexOf('function tempoLegivel'), t.indexOf('function dataLegivel')) + t.slice(t.indexOf('function horaCurta'), t.indexOf('function renderTray')), ctx);
  const h = ctx.linhaFlood({ pausaSeg: 0, recuperando: null, ultimo: null, limitadoPremium: { vezes: 7 } }, true);
  assert.ok(h.includes('ⓘ Velocidade limitada pelo Telegram (conta sem Premium)') && h.includes('Pausas nos últimos minutos: 7.'), h);
  const en = JSON.parse(fs.readFileSync(path.join(RAIZ, 'src', 'ui', 'idiomas', 'en.json'), 'utf8'));
  assert.ok(en['ⓘ Velocidade limitada pelo Telegram (conta sem Premium)']);
  assert.ok(en['O Telegram limita a velocidade de envio das contas sem Premium depois de muitos GB enviados. O Teldra espera o que ele pede e continua. Pausas nos últimos minutos: {}.']);
});

caso('FloodWait numa leitura (ex.: releitura do canal no arranque) não pausa nem abranda os envios', async () => {
  const { st, linhas } = novo();
  st._degradarPorFlood(15, { tipo: 'GetHistory' });
  st._degradarPorFlood(9, { tipo: 'GetHistory' });
  assert.strictEqual(st.pausaFloodSeg(), 0);
  assert.strictEqual(st.uploadWorkersEfetivos(), 8);
  assert.strictEqual(st.floodResumo(), null, 'sem aviso no painel');
  assert.strictEqual(st.floodState.historico.length, 0);
  assert.strictEqual(linhas.filter((l) => /Leitura \(GetHistory\)/.test(l)).length, 1, 'uma linha por minuto');
  st._degradarPorFlood(10, { tipo: 'SaveBigFilePart' });
  clearTimeout(st._floodRestoreTimer);
  assert.ok(st.pausaFloodSeg() > 0, 'nos envios continua a pausar');
  assert.ok(/FloodWait em SaveBigFilePart/.test(linhas.join('\n')));
  // No invoke: a leitura espera e repete, com o tipo certo.
  const { st: st2 } = novo();
  let n = 0;
  st2.client.invoke = async () => { n++; if (n === 1) { const e = new Error('A wait of 1 seconds is required'); e.seconds = 1; throw e; } return 'ok'; };
  st2._wrapInvoke();
  assert.strictEqual(await st2.client.invoke({ className: 'messages.GetHistory' }), 'ok');
  assert.strictEqual(st2.pausaFloodSeg(), 0);
  assert.strictEqual(st2.floodState.leituras.vezes, 1);
});

caso('arranque: releitura completa só passadas 12 h e, em segundo plano, devagar', async () => {
  const srv = fs.readFileSync(path.join(RAIZ, 'server.js'), 'utf8');
  assert.ok(/releituraTotalPendente = ponte\.precisaVarreduraTotal\(\);/.test(srv), 'só quando precisa');
  assert.ok(!/releituraTotalPendente = true;/.test(srv), 'nunca em todos os arranques');
  const td = fs.readFileSync(path.join(RAIZ, 'src', 'teledrive.js'), 'utf8');
  const i = td.indexOf('async varreduraTotalSombra(');
  assert.ok(td.slice(i, i + 600).includes('sombra._lerDevagar = true'));
  assert.ok(/varrerCanal\(ref, total \? 0 : antes, this\._lerDevagar \? ESPERA_RELEITURA_SEG : 1\)/.test(td));
  assert.ok(/const ESPERA_RELEITURA_SEG = ([3-9]|\d{2,});/.test(td), 'pelo menos 3 s entre páginas');
  // O storage passa a pausa ao gramJS.
  const { st } = novo();
  let opcoes = null;
  st.client.iterMessages = async function* (peer, o) { opcoes = o; };
  st._peerDe = () => ({});
  for await (const x of st.varrerCanal(null, 0, 3)) void x;
  assert.strictEqual(opcoes.waitTime, 3);
  for await (const x of st.varrerCanal(null, 5)) void x;
  assert.strictEqual(opcoes.waitTime, 1);
  assert.strictEqual(opcoes.minId, 5);
});

caso('pedaços pequenos (128/256 KB) pesam pelo tamanho: o limite de 20/s já não trava os envios em 2,5 MB/s', async () => {
  const { RateLimiter } = require('../src/telegram');
  const medir = async (peso, n) => {
    const rl = new RateLimiter({ intervalMs: 50, burst: 10 });
    const t0 = Date.now();
    for (let i = 0; i < n; i++) await rl.acquire(peso);
    return Date.now() - t0;
  };
  // 40 pedaços de 128 KB (5 MB): antes 40 tokens (~1,5 s); agora 10 tokens, cabem na rajada.
  assert.ok(await medir(0.25, 40) < 300, '128 KB não deve esperar como 512 KB');
  assert.ok(await medir(1, 20) >= 450, '512 KB continua a contar 1 token');
  const { st } = novo();
  const pesos = [];
  st.rateLimiter.acquire = async (p) => { pesos.push(p); };
  st.client.getSender = async () => ({ send: async () => 'ok' });
  st._wrapSender();
  const s = await st.client.getSender(2);
  await s.send({ className: 'upload.SaveBigFilePart', bytes: Buffer.alloc(128 * 1024) });
  await s.send({ className: 'upload.SaveFilePart', bytes: Buffer.alloc(512 * 1024) });
  assert.deepStrictEqual(pesos, [0.25, 1]);
});

Promise.all(pendentes).then(() => {
  if (falhas) { console.log(falhas + ' caso(s) falharam'); process.exit(1); }
  console.log('anti-flood: tudo verde');
});
