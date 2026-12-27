'use strict';
/**
 * Um pedaço do Telegram que falha a meio de um vídeo não pode derrubar o Teldra (26/12: «Falha ao baixar trecho»).
 * O readRange pede 4 pedaços ao mesmo tempo; se um falhava enquanto ainda se esperava por outro anterior, ninguém
 * estava à escuta desse erro, o Node dava-o por não tratado e o servidor terminava.
 * E, sem servidor, o painel dizia que o navegador não lia o codec do vídeo.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { TelegramStorage } = require('../src/telegram');

const MB = 1024 * 1024;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const soltos = [];
process.on('unhandledRejection', (e) => soltos.push(e.message));

/** Leitor com a rede simulada: `falha(o)` diz que pedaços falham; o pedaço 2 é lento, para os seguintes falharem antes. */
function leitor(falha) {
  const tg = Object.create(TelegramStorage.prototype);
  tg._trecho = async (part, o) => {
    const n = o / MB;
    await espera(n === 2 ? 80 : 5);
    if (falha(n)) throw new Error('Falha ao baixar trecho');
    return Buffer.alloc(MB, n);
  };
  return tg;
}

async function painel(api) {
  const it = { path: '/a.mkv' };
  const c = { console, setTimeout, clearTimeout, setInterval, clearInterval, api, esc: String, toast() {}, localStorage: { getItem: () => null, setItem() {} },
    document: { createElement: () => ({ canPlayType: () => '', style: {} }), addEventListener() {} }, navigator: { userAgent: '' }, window: {},
    player: { kind: 'video', playlist: [it], index: 0, mediaInfo: null, compat: null } };
  c.tx = (s, ...v) => v.reduce((a, x) => a.replace('{}', x), s);
  c.txH = c.tx;
  vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '11-video-compat.js'), 'utf8'), c);
  vm.runInContext("mostrarAvisoVideo = (t) => { globalThis.aviso = t; }; prefVideoNaoLido = () => '';", c);
  await vm.runInContext("videoCompatErro({ id: 'vidEl', currentTime: 0 })", c);
  return String(c.aviso || '');
}

(async () => {
  // 1) Um pedaço adiantado falha: quem lê recebe o erro, e nada fica por tratar
  let lidos = 0, erro = null;
  try { for await (const b of leitor((n) => n >= 3).readRange({}, 0, 8 * MB - 1)) lidos += b.length; } catch (e) { erro = e; }
  await espera(150);
  assert.strictEqual(erro && erro.message, 'Falha ao baixar trecho', 'quem está a ler tem de saber que falhou');
  assert.strictEqual(lidos, 3 * MB, 'os pedaços bons antes da falha são entregues');
  assert.deepStrictEqual(soltos, [], 'nenhum erro sem dono: terminava o servidor');
  console.log('  [PASS] Um pedaço que falha chega a quem lê e não derruba o Teldra');

  // 2) O leitor fecha a meio (saltar, fechar o vídeo) e os pedaços já pedidos falham depois
  for await (const b of leitor((n) => n >= 2).readRange({}, 0, 8 * MB - 1)) { if (b[0] === 1) break; }
  await espera(150);
  assert.deepStrictEqual(soltos, [], 'fechar o vídeo a meio também não deixa erros sem dono');
  console.log('  [PASS] Fechar o vídeo com pedaços a caminho não derruba o Teldra');

  // 3) Sem falhas, a leitura continua inteira e por ordem
  const ordem = [];
  for await (const b of leitor(() => false).readRange({}, 0, 6 * MB - 1)) ordem.push(b[0]);
  assert.deepStrictEqual(ordem, [0, 1, 2, 3, 4, 5]);
  console.log('  [PASS] Leitura normal: todos os pedaços, por ordem');

  // Um .srt é um pedaço só: chega num pedido e logo, mesmo com um vídeo a falhar e a ser largado ao lado (os MP4 com
  // .srt perderam as legendas imediatas no dia em que esta correção entrou pela primeira vez)
  const tg = leitor((n) => n >= 3), pedidos = [], trecho = tg._trecho;
  tg._trecho = (parte, o, estado) => { if (parte.srt) { pedidos.push(o); return trecho({}, 0); } return trecho(parte, o, estado); };
  const video = (async () => { for await (const b of tg.readRange({ msgId: 1 }, 0, 8 * MB - 1)) if (!b) break; })().catch(() => 'falhou');
  const t0 = Date.now(); let srt = 0;
  for await (const b of tg.readRange({ srt: true, msgId: 2 }, 0, 59999)) srt += b.length;
  assert.deepStrictEqual([srt, pedidos], [60000, [0]]);
  assert.ok(Date.now() - t0 < 60, 'a legenda não espera pelo vídeo: ' + (Date.now() - t0) + ' ms');
  assert.strictEqual(await video, 'falhou');
  assert.deepStrictEqual(soltos, []);
  console.log('  [PASS] Uma legenda .srt chega logo, num pedido só, com um vídeo a falhar ao lado');

  // As legendas internas (e as conversões) leem com calma, por outro caminho: também aí uma falha não pode ficar sem dono
  for (const fecha of [false, true]) {
    const tl = leitor((n) => n >= 3); erro = null;
    try { for await (const b of tl.readRange({ msgId: 1 }, 0, 8 * MB - 1, null, true)) if (fecha && b[0] === 1) break; } catch (e) { erro = e; }
    await espera(200);
    assert.strictEqual(erro && erro.message, fecha ? null : 'Falha ao baixar trecho');
    assert.deepStrictEqual(soltos, [], 'legenda interna: nenhum erro sem dono');
  }
  console.log('  [PASS] Legenda interna: um pedaço que falha também não derruba o Teldra');

  // E a legenda interna não fica presa atrás de um vídeo que falhou: a prioridade dele tem de acabar com a falha
  const tv = leitor((n) => n >= 3);
  await (async () => { for await (const b of tv.readRange({ msgId: 1 }, 0, 8 * MB - 1)) if (!b) break; })().catch(() => {});
  await espera(100);
  assert.strictEqual(tv._urgentes, 0, 'nada a contar como urgente depois de o vídeo falhar');
  const t1 = Date.now(); let interna = 0;
  for await (const b of tv.readRange({ msgId: 1 }, 0, 3 * MB - 1, null, true)) interna += b.length;
  assert.strictEqual(interna, 3 * MB);
  assert.ok(Date.now() - t1 < 400, 'a legenda interna de um MP4 lê-se logo: ' + (Date.now() - t1) + ' ms');
  console.log('  [PASS] Legenda interna: lê-se logo depois de um vídeo falhar');

  // 4) O painel não culpa o codec quando o problema é outro
  let a = await painel(async () => { throw new TypeError('Failed to fetch'); });
  assert.ok(a.includes('O Teldra não está a responder.') && !/codec|ffmpeg/.test(a), 'servidor parado: ' + a);
  a = await painel(async () => { throw Object.assign(new Error('Vídeo não encontrado'), { data: { error: 'Vídeo não encontrado' } }); });
  assert.ok(a.includes('Vídeo não encontrado') && !/codec|ffmpeg/.test(a), 'erro do servidor: ' + a);
  a = await painel(async () => ({ available: true, ffmpeg: false, ok: true, video: { codec: 'hevc' }, audio: [] }));
  assert.ok(a.includes('codec HEVC') && a.includes('ffmpeg'), 'codec mesmo não lido: o aviso de sempre');
  console.log('  [PASS] Painel: Teldra parado, erro do servidor e codec não lido têm avisos diferentes');
  console.log('✓ Leitura falhada: tudo verde');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
