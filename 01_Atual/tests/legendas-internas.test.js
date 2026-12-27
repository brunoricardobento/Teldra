'use strict';
/**
 * Legendas internas (embutidas no vídeo) no painel, depois de saltar na barra:
 *  - cada fala aparece à hora verdadeira do filme (ficavam 5 a 8 s fora do sítio);
 *  - lê-se primeiro um bocado curto e continua-se à frente do vídeo (acabavam 90 s depois do salto);
 *  - um salto novo cancela a leitura que já não serve, e não se lê o filme todo (menos pedidos ao Telegram);
 *  - cada fala aparece mal é lida, sem esperar pelo resto do bocado (eram ~10 s de espera);
 *  - o aviso aparece dentro do vídeo, para se ver em ecrã inteiro.
 * Usa vídeos feitos aqui e um leitor simulado; não toca em contas nem discos verdadeiros.
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { encontrarFerramentaMedia, extrairFaixaEmbutidaVtt } = require('../src/media-subs');

let falhas = 0;
async function caso(nome, fn) {
  try { await fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + ((e && e.stack) || e)); }
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const hms = (s) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23);

// ---- Leitor simulado: o código verdadeiro de 05-leitor.js, com o relógio 100 vezes mais depressa ----
const LEITOR = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '05-leitor.js'), 'utf8');
function novoLeitor() {
  const pedidos = [], avisos = [];
  const v = { currentTime: 0, duration: 6000, paused: false, querySelectorAll: () => [], addTextTrack() { const t = { mode: '', cues: [], addCue(c) { t.cues.push(c); }, removeCue(c) { t.cues.splice(t.cues.indexOf(c), 1); } }; return t; } };
  const palco = { id: 'palco' };
  const c = {
    console, AbortController, URL, encodeURIComponent, isFinite, Set, Date, Math, clearTimeout, setInterval() {}, clearInterval() {},
    setTimeout: (f, ms) => setTimeout(f, (ms || 0) / 100),
    tx: (s, ...a) => a.reduce((x, y) => x.replace('{}', y), s), txH: (s) => s, esc: (s) => String(s), toast() {}, avisoEspera: () => ({ fim() {}, texto() {} }),
    fmtTime: String, videoCompatTempo: (el) => el.currentTime, videoCompatDuracao: (el) => el.duration, transmitirAtivo: () => false, localStorage: { getItem: () => '', setItem() {}, removeItem() {} },
    VTTCue: function (s, e, t) { this.startTime = s; this.endTime = e; this.text = t; },
    elLeitor: (id) => (id === 'vidEl' ? v : id === 'videoStage' ? palco : null),
    mostrarFaixaCarga: (alvo, tipo, html) => { if (html) avisos.push({ alvo, tipo, html }); },
    window: { addEventListener() {} }, document: { addEventListener() {}, getElementById: () => null, querySelector: () => null },
    player: { activeSubPath: 'embedded:0', subWindows: [], subCues: [], subAbort: null, subTrackObj: null, subOffset: 0, subLine: 88, videoSizeBytes: 3e9, embeddedSubs: [{ subIndex: 0, label: 'PT' }], currentVideoPath: '/F.mkv', compat: null },
  };
  vm.createContext(c);
  vm.runInContext(LEITOR, c);
  // O servidor: uma fala de 5 em 5 s, à hora verdadeira
  c.demora = 5;
  c.fetchEmbeddedWindow = async (i, start, dur, sinal) => {
    const p = { start, dur, cancelado: false }; pedidos.push(p);
    await new Promise((r, x) => { const h = setTimeout(r, c.demora); sinal.addEventListener('abort', () => { clearTimeout(h); p.cancelado = true; x(new Error('Cancelado')); }); });
    let o = 'WEBVTT\n';
    for (let s = Math.floor(start / 5) * 5; s < start + dur; s += 5) o += `\n${hms(s + 0.1)} --> ${hms(s + 4.9)}\nT${s}\n`;
    return o;
  };
  const falaEm = (t) => player().subTrackObj.cues.filter((q) => q.startTime <= t && q.endTime > t).map((q) => q.text);
  const player = () => c.player;
  return { c, v, pedidos, avisos, palco, falaEm, ligar: () => c.loadEmbeddedProgressive(0, 'PT', v.currentTime), saltar(t) { v.currentTime = t; (c.acompanharSaltoLegendas || c.ensureEmbeddedSubForTime)(t); } };
}

(async () => {
  await caso('Painel: ao ligar a legenda, o primeiro bocado é curto e no sítio do vídeo', async () => {
    const l = novoLeitor(); l.v.currentTime = 1000; l.ligar(); await espera(20);
    assert.strictEqual(l.pedidos[0].start, 1000);
    assert.ok(l.pedidos[0].dur <= 20, 'pediu ' + l.pedidos[0].dur + ' s');
    assert.deepStrictEqual(l.falaEm(1002), ['T1000']);
    l.c.clearVideoTracks();
  });
  for (const pausado of [false, true]) {
    await caso(`Painel: salto ${pausado ? 'em pausa' : 'a tocar'}, a fala é a daquele momento`, async () => {
      const l = novoLeitor(); l.ligar(); await espera(20);
      l.v.paused = pausado; l.saltar(3002); await espera(40); l.v.paused = false;
      for (const t of [3002, 3007, 3018]) assert.deepStrictEqual(l.falaEm(t), ['T' + Math.floor(t / 5) * 5]);
      l.c.clearVideoTracks();
    });
  }
  await caso('Painel: as legendas continuam para lá dos 90 segundos depois de um salto', async () => {
    const l = novoLeitor(); l.ligar(); await espera(20); l.saltar(3000); await espera(40);
    for (let t = 3000; t <= 3400; t += 20) { l.v.currentTime = t; await espera(25); assert.deepStrictEqual(l.falaEm(t + 2), ['T' + t], 'aos ' + (t - 3000) + ' s'); }
    l.c.clearVideoTracks();
  });
  await caso('Painel: não lê o filme todo, só um pouco à frente do vídeo', async () => {
    const l = novoLeitor(); l.ligar(); await espera(300);
    const lido = Math.max(...l.pedidos.map((p) => p.start + p.dur));
    assert.ok(lido <= 160, 'com o vídeo no início leu até aos ' + lido + ' s');
    const n = l.pedidos.length; await espera(150);
    assert.strictEqual(l.pedidos.length, n, 'continuou a pedir com o vídeo parado');
    l.c.clearVideoTracks();
  });
  await caso('Painel: um salto novo cancela a leitura anterior, e arrastar a barra só pede o último sítio', async () => {
    const l = novoLeitor(); l.ligar(); await espera(20);
    l.c.demora = 60; l.saltar(2000); await espera(15);
    const velho = l.pedidos.at(-1); assert.strictEqual(velho.start, 2000);
    const antes = l.pedidos.length;
    for (const t of [2500, 3000, 3500, 4000]) l.saltar(t);
    await espera(15);
    assert.ok(velho.cancelado, 'a leitura do sítio antigo continuou');
    assert.deepStrictEqual(l.pedidos.slice(antes).map((p) => p.start), [4000]);
    l.c.clearVideoTracks();
  });
  await caso('Painel: voltar a um sítio já lido não pede nada, e fechar o vídeo para tudo', async () => {
    const l = novoLeitor(); l.ligar(); await espera(100);
    const n = l.pedidos.length; l.saltar(10); await espera(40);
    assert.strictEqual(l.pedidos.length, n);
    l.c.clearVideoTracks(); l.v.currentTime = 5000; await espera(60);
    assert.strictEqual(l.pedidos.length, n);
  });
  await caso('Painel: o aviso aparece dentro do vídeo', async () => {
    const l = novoLeitor(); l.ligar(); await espera(20); const n = l.avisos.length; l.saltar(3000); await espera(30);
    assert.ok(l.avisos.length > n);
    assert.ok(l.avisos.every((a) => a.alvo === l.palco && /A sincronizar legenda/.test(a.html)));
    l.c.clearVideoTracks();
  });

  await caso('Painel: a fala aparece mal é lida, o aviso sai logo e o que já foi lido não se pede outra vez', async () => {
    const l = novoLeitor(); let largar;
    l.c.fetchEmbeddedWindow = (i, start, dur, sinal, aoLer) => new Promise((r, x) => {
      l.pedidos.push({ start, dur }); sinal.addEventListener('abort', () => x(new Error('Cancelado')));
      if (start !== 1000) return;
      aoLer('WEBVTT\n\n00:16:40.100 --> 00:16:44.900\nT1000\n\nNOTE lido 1006\n\n', 1006); largar = x;
    });
    l.v.currentTime = 1000; l.c.mostrarFaixaCarga = (a, t, html) => { l.aviso = html; };
    l.ligar(); await espera(20);
    assert.deepStrictEqual(l.falaEm(1002), ['T1000']); assert.ok(!l.aviso, 'o aviso ficou');
    largar(new Error('cortada')); await espera(80);
    assert.deepStrictEqual(l.pedidos.map((p) => p.start), [1000, 1006]);
    l.c.clearVideoTracks();
  });

  await caso('Telegram: quando quem lia se vai embora (salto), não se pedem os pedaços seguintes', async () => {
    const { TelegramStorage } = require('../src/telegram');
    const MB = 1024 * 1024;
    const ler = async (vivo) => {
      const tg = Object.create(TelegramStorage.prototype), pedidos = [];
      tg._trecho = async (parte, o) => { pedidos.push(o / MB); await espera(5); return Buffer.alloc(MB, o / MB); };
      let bytes = 0;
      for await (const b of tg.readRange({}, 0, 20 * MB - 1, vivo && (() => vivo(pedidos)))) bytes += b.length;
      return { pedidos, bytes };
    };
    const saiu = await ler((p) => p.length < 2);
    assert.ok(saiu.pedidos.length <= 2, 'pediu ' + saiu.pedidos.length + ' pedaços');
    for (const v of [null, () => true]) assert.deepStrictEqual(await ler(v), { pedidos: [...Array(20).keys()], bytes: 20 * MB });
  });

  await caso('Telegram: o vídeo e as legendas no mesmo sítio do filme não descarregam duas vezes o mesmo', async () => {
    const { TelegramStorage } = require('../src/telegram');
    const MB = 1024 * 1024, tg = Object.create(TelegramStorage.prototype), pedidos = [];
    let falha = true;
    tg._trecho = async (parte, o) => { pedidos.push(parte.msgId + ':' + o / MB); await espera(5); if (parte.msgId === 9 && falha) throw new Error('Falha ao baixar trecho'); return Buffer.alloc(MB, o / MB + parte.msgId); };
    const ler = async (id, de, ate, calma) => { const v = []; for await (const b of tg.readRange({ msgId: id }, de * MB, ate * MB - 1, null, calma)) v.push(b[0]); return v; };
    const [a, b] = await Promise.all([ler(1, 10, 16), ler(1, 12, 15, true)]);
    assert.deepStrictEqual([a, b], [[11, 12, 13, 14, 15, 16], [13, 14, 15]]);
    assert.strictEqual(pedidos.length, 6, pedidos.join(' '));
    assert.deepStrictEqual(await ler(2, 10, 11), [12], 'outro ficheiro não se confunde com este');
    await assert.rejects(ler(9, 0, 1)); falha = false;
    assert.deepStrictEqual(await ler(9, 0, 1), [9], 'um pedaço que falhou pede-se de novo');
    await ler(3, 0, 60);
    assert.ok(tg._recentes.size <= 32, 'não enche a memória');
  });

  await caso('Depois de um salto, ler as legendas não atrasa o vídeo (26/12: o vídeo ficava à espera de dados)', async () => {
    const { TelegramStorage } = require('../src/telegram');
    const MB = 1024 * 1024;
    // Uma ligação só, que serve os pedaços por ordem de pedido: 30 ms cada um
    const rede = () => { const tg = Object.create(TelegramStorage.prototype); let livre = 0; tg._trecho = async () => { livre = Math.max(livre, Date.now()) + 30; await espera(livre - Date.now()); return Buffer.alloc(MB); }; return tg; };
    const ler = async (tg, mb, calma) => { const t = Date.now(); let n = 0; for await (const b of tg.readRange({ msgId: calma ? 2 : 1 }, 0, mb * MB - 1, null, calma)) n += b.length; assert.strictEqual(n, mb * MB); return Date.now() - t; };
    const so = await ler(rede(), 8, false);
    const tg = rede();
    const legendas = ler(tg, 8, true);
    const video = await ler(tg, 8, false);
    assert.ok(video < so * 1.5, `o vídeo demorou ${video} ms com as legendas a ler e ${so} ms sozinho`);
    await legendas; // e as legendas acabam por chegar todas
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'media-subs.js'), 'utf8');
    assert.ok(/durSec > 0 && .* \? 'X-Teldra-Calma: 1/.test(src), 'a leitura das legendas diz que pode esperar');
  });

  const ffmpeg = encontrarFerramentaMedia('ffmpeg');
  if (!ffmpeg) { console.log('  [SKIP] sem ffmpeg neste PC: a hora das falas em vídeos verdadeiros não foi testada'); process.exit(falhas ? 1 : 0); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-li-'));
  let lidos = 0, lento = false; // lento: cerca de 2 MB/s, como uma ligação a sério
  const srv = http.createServer((q, r) => {
    const f = path.join(dir, path.basename(q.url)); const tam = fs.statSync(f).size;
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''); const a = m ? +m[1] : 0, b = m && m[2] ? +m[2] : tam - 1;
    r.writeHead(m ? 206 : 200, { 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${a}-${b}/${tam}` } : {}) });
const dados = fs.readFileSync(f); let pos = a, ligado = true; r.on('close', () => { ligado = false; });
    const mandar = () => {
      if (!ligado) return;
      const p = dados.subarray(pos, Math.min(b + 1, pos + 32768)); pos += p.length; lidos += p.length;
      if (pos > b) return r.end(p);
      r.write(p, () => (lento ? setTimeout(mandar, 15) : setImmediate(mandar)));
    };
    mandar();
  });
  try {
    // Uma fala de 5 em 5 s e um ponto de imagem (keyframe) só de 10 em 10 s, como nos filmes
    let srt = '', n = 0;
    for (let s = 0; s < 300; s += 5) srt += `${++n}\n${hms(s + 0.1).replace('.', ',')} --> ${hms(s + 4.9).replace('.', ',')}\nT${s}\n\n`;
    fs.writeFileSync(path.join(dir, 'f.srt'), srt);
    fs.writeFileSync(path.join(dir, 'poucas.srt'), '1\n00:00:02,000 --> 00:00:04,000\nInicio\n\n2\n00:04:50,000 --> 00:04:52,000\nFim\n');
    const gerar = (leg, saida, codec) => {
      const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=10:d=300', '-f', 'lavfi', '-i', 'anoisesrc=d=300:r=48000', '-i', path.join(dir, leg),
        '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '100', '-keyint_min', '100', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '256k', '-c:s', codec, path.join(dir, saida)], { windowsHide: true });
      assert.strictEqual(r.status, 0, String(r.stderr));
    };
    gerar('f.srt', 'F.mkv', 'srt'); gerar('f.srt', 'F.mp4', 'mov_text'); gerar('poucas.srt', 'P.mkv', 'srt');
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = (f) => `http://127.0.0.1:${srv.address().port}/${f}`;
    const falas = (vtt) => [...vtt.matchAll(/((?:\d+:)?\d\d:\d\d\.\d{3}) --> .*\r?\n(\w+)/g)].map((m) => ({ t: m[1].split(':').reduce((a, x) => a * 60 + Number(x), 0), fala: m[2] }));
    const tudoAte = (ate) => { let o = ''; for (let s = 120; s + 1 < ate; s += 5) o += `\n${hms(s + 0.1)} --> x\nT${s}\n`; return o; };
    for (const f of ['F.mkv', 'F.mp4']) {
      await caso(`${f}: em qualquer ponto do filme, cada fala tem a hora verdadeira`, async () => {
        await Promise.all([0, 5, 117, 123, 200, 209].map(async (ini) => {
          const l = falas(await extrairFaixaEmbutidaVtt({ videoUrl: url(f), subIndex: 0, startSec: ini, durSec: 20 }));
          for (const x of l) assert.ok(Math.abs(x.t - Number(x.fala.slice(1)) - 0.1) < 0.15, `salto ${ini}: ${x.fala} aos ${x.t}`);
          for (let s = Math.floor(ini / 5) * 5; s < ini + 20; s += 5) assert.ok(l.some((x) => x.fala === 'T' + s), `salto ${ini}: falta T${s}`);
        }));
      });
    }
    await caso('Ligação lenta: a primeira fala chega muito antes do fim do bocado, e nenhuma se perde', async () => {
      lento = true; const t0 = Date.now(); let primeira = 0, aos = '', lido = 0;
      const tudo = await extrairFaixaEmbutidaVtt({ videoUrl: url('F.mkv'), subIndex: 0, startSec: 123, durSec: 60, aoLer: (s) => {
        aos += s; if (!primeira && /-->/.test(s)) primeira = Date.now() - t0;
        for (const m of s.matchAll(/NOTE lido (\d+)/g)) { assert.ok(+m[1] > lido); lido = +m[1]; for (const x of falas(tudoAte(lido))) assert.ok(aos.includes(x.fala + '\n'), 'disse que leu até ' + lido + ' sem dar ' + x.fala); }
      } });
      const total = Date.now() - t0; lento = false;
      assert.deepStrictEqual(falas(aos), falas(tudo)); assert.ok(falas(tudo).length >= 12);
      assert.ok(primeira && primeira < total * 0.6, `1.ª fala aos ${primeira} ms, fim aos ${total} ms`);
      assert.ok(lido >= 180, 'só disse que leu até ' + lido);
    });
    await caso('Servidor: com parcial=1 dá as mesmas falas que sem ele, também depois de guardadas', async () => {
      const ctx = await require('../server').iniciarFake({ token: 't', porta: 0 });
      try {
        const B = `http://127.0.0.1:${ctx.server.port}`, h = { Authorization: 'Bearer t' };
        assert.ok((await fetch(B + '/F.mkv', { method: 'PUT', headers: h, body: fs.readFileSync(path.join(dir, 'F.mkv')) })).ok);
        const pedir = async (x) => { const r = await fetch(`${B}/_api/subtitle-embedded?video=/F.mkv&track=0&offset=0&start=${x}`, { headers: h }); assert.strictEqual(r.status, 200); return falas(await r.text()); };
        const a = await pedir('117&dur=20&parcial=1'), b = await pedir('117&dur=20&parcial=1'), c = await pedir('117&dur=20');
        assert.ok(a.length >= 4); assert.deepStrictEqual(b, a); assert.deepStrictEqual(c, a);
      } finally { Promise.resolve(ctx.server.close()).catch(() => {}); } // sem esperar: o fetch deixa ligações abertas
    });
    await caso('A janela guardada em disco dá as mesmas horas que a acabada de extrair', async () => {
      const o = { videoUrl: url('F.mkv'), subIndex: 0, startSec: 123, durSec: 20, cacheKey: 'k', cacheDir: path.join(dir, 'c') };
      const a = await extrairFaixaEmbutidaVtt(o); assert.strictEqual(await extrairFaixaEmbutidaVtt(o), a);
    });
    await caso('Filme com poucas falas: a leitura para no fim do bocado e não segue até à fala seguinte', async () => {
      lento = true; lidos = 0; const tam = fs.statSync(path.join(dir, 'P.mkv')).size;
      assert.deepStrictEqual(falas(await extrairFaixaEmbutidaVtt({ videoUrl: url('P.mkv'), subIndex: 0, startSec: 60, durSec: 20 })), []);
      assert.ok(lidos < tam * 0.6, `leu ${Math.round(lidos / tam * 100)}% do filme`);
    });
  } finally { srv.closeAllConnections(); srv.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  console.log(falhas ? `legendas-internas: ${falhas} falha(s)` : 'legendas-internas: tudo OK');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
