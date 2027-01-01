'use strict';
/**
 * Vídeo adaptado ao navegador (ex.: .mkv com som E-AC-3), queixa do Bruno de 26/12: depois de saltar na barra, a
 * legenda do primeiro minuto aparecia ao minuto 9 e o som ficava adiantado em relação à imagem.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const M = require('../src/media-subs');

const cliente = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', f), 'utf8').replace(/\r/g, '');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-saltos-'));

async function painel() {
  const cues = [];
  const faixa = { get cues() { return cues; }, addCue: (c) => cues.push(c), removeCue: (c) => cues.splice(cues.indexOf(c), 1) };
  const v = { currentTime: 0, paused: false, readyState: 0, querySelectorAll: () => [], pause() { this.paused = true; }, play: async () => {}, addEventListener() {}, set src(u) { assert.ok(!this.semFalas || !cues.length, 'o vídeo mudou de endereço com falas ainda na faixa: no Edge ficam presas no ecrã'); this._src = u; this.currentTime = 0; }, get src() { return this._src; } };
  const it = { path: '/F.mkv' };
  const pedidas = [];
  let respostaPonto = async (start) => ({ inicio: start - 4 });
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance, AbortController, URLSearchParams, v, it,
    document: { createElement: () => ({ style: {}, canPlayType: () => 'probably' }), addEventListener() {}, getElementById: () => null, documentElement: { style: { setProperty() {} } }, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, window: {}, location: { origin: '' },
    VTTCue: class { constructor(s, e, t) { this.startTime = s; this.endTime = e; this.text = t; } },
    tx: (s) => s, txH: (s) => s, toast() {}, esc: (s) => s, elLeitor: (id) => (id === 'vidEl' ? v : null), avisoEspera: () => ({ fim() {} }), fmtTime: String, mostrarFaixaCarga() {}, transmitirAtivo: () => false, encPath: (p) => p,
    api: (u) => respostaPonto(Number(new URLSearchParams(u.split('?')[1]).get('start'))),
    fetch: async (u) => { const p = new URLSearchParams(u.split('?')[1]); pedidas.push(Number(p.get('start'))); return { ok: true, text: async () => 'WEBVTT\n' }; },
    player: { kind: 'video', index: 0, playlist: [it], compat: null, mediaInfo: { duration: 1200 }, subOffset: 0, subLine: 88, subCues: [], subWindows: [], subTrackObj: faixa, activeSubPath: '', speed: 1 },
  });
  vm.runInContext(cliente('05-leitor.js') + '\n' + cliente('11-video-compat.js'), ctx);
  const falas = () => cues.map((c) => [c.text, +c.startTime.toFixed(2)]);
  const D = { tipo: 'remux', fmt: 'mp4', v: 'copy', a: 'aac' };
  ctx.addEmbeddedCuesToTrack(faixa, [{ start: 30, end: 32, text: 'primeiro minuto' }, { start: 545, end: 547, text: 'minuto 9' }]);

  v.semFalas = true;
  await ctx.videoCompatAplicar(D, 540, true);
  assert.strictEqual(ctx.player.compat.inicio, 536, 'conta da imagem onde o vídeo recomeça mesmo, e não do ponto pedido');
  assert.ok(v.src.includes('start=536.000'), v.src);
  assert.deepStrictEqual(falas(), [['minuto 9', 9]], 'só a fala desse ponto, no tempo certo');
  ctx.setSubOffset(1.5);
  assert.deepStrictEqual(falas(), [['minuto 9', 10.5]], 'o atraso escolhido soma-se');
  ctx.setSubOffset(0);
  await ctx.videoCompatAplicar(D, 24, true);
  assert.deepStrictEqual(falas(), [['primeiro minuto', 10], ['minuto 9', 525]], 'saltar para trás não perde falas');
  console.log('  [PASS] Depois de um salto, as legendas acertam com o tempo do filme');

  // Dois saltos seguidos: a resposta atrasada do primeiro não manda no segundo
  let soltar; respostaPonto = (s) => (s === 300 ? new Promise((r) => { soltar = () => r({ inicio: 299 }); }) : Promise.resolve({ inicio: s - 1 }));
  const a = ctx.videoCompatAplicar(D, 300, true);
  await ctx.videoCompatAplicar(D, 700, true);
  soltar(); await a;
  assert.ok(ctx.player.compat.inicio === 699 && v.src.includes('start=699.000'), 'fica o último salto');
  respostaPonto = async () => { throw new Error('sem ffprobe'); };
  await ctx.videoCompatAplicar(D, 100, true);
  assert.ok(v.src.includes('start=100.000'), 'sem saber o ponto da imagem, salta na mesma');
  // Salto em pausa e Play logo a seguir, antes de o vídeo recomeçar: o Play não se perde
  let tocou = 0; v.play = async () => { tocou++; v.paused = false; };
  respostaPonto = async (s) => { v.paused = false; return { inicio: s - 1 }; };
  await ctx.videoCompatAplicar(D, 200, false);
  assert.strictEqual(tocou, 1, 'Play durante a espera');
  respostaPonto = async (s) => ({ inicio: s - 1 });
  await ctx.videoCompatAplicar(D, 220, false);
  assert.strictEqual(tocou, 1, 'em pausa continua em pausa');
  respostaPonto = async () => { throw new Error('sem ffprobe'); };
  console.log('  [PASS] Saltos seguidos: fica o último; sem ffprobe o salto funciona na mesma');

  // Legenda interna: pede as falas do ponto do filme (e não do relógio do <video>, que recomeçou do zero) e segue daí
  ctx.player.activeSubPath = 'embedded:0'; ctx.player.videoSizeBytes = 3e9; ctx.player.subWindows = [{ start: 0, end: 75 }];
  await ctx.videoCompatAplicar(D, 901, true);
  v.currentTime = 3;
  await espera(400);
  assert.deepStrictEqual(pedidas.slice(0, 2), [904, 924], 'segue carregando depois do salto');
  ctx.clearVideoTracks();
  console.log('  [PASS] Legendas internas: chegam no ponto do filme, também no vídeo adaptado');

  // Disco secundário: escolher a faixa que o navegador não lê adapta no mesmo ponto; «Original» volta ao vídeo direto
  it.path = ctx.player.currentVideoPath = '/_disco/9/F.mkv';
  ctx.document.createElement = () => ({ style: {}, canPlayType: (t) => (/ec-3|eac3/.test(t) ? '' : 'probably') });
  ctx.player.mediaInfo = { ok: true, ffmpeg: true, duration: 1200, format: 'matroska', video: { codec: 'h264' }, audio: [{ codec: 'eac3' }, { codec: 'aac' }] };
  ctx.player.compat = null; ctx.player.subTrackObj = null; v.currentTime = 600; respostaPonto = async (s) => ({ inicio: s - 2 });
  ctx.selectAudioTrack('0'); await espera(20);
  assert.ok(ctx.player.compat && v.src.includes('/_api/video-compat') && v.src.includes('start=598.000'), v.src);
  v.currentTime = 10; const depois = []; v.addEventListener = (ev, f) => { if (ev === 'loadedmetadata') depois.push(f); };
  await ctx.selectAudioTrack(''); depois.forEach((f) => f());
  assert.ok(!ctx.player.compat && !/_api/.test(v.src), 'volta ao ficheiro original: ' + v.src);
  assert.strictEqual(v.currentTime, 608);
  console.log('  [PASS] Trocar a faixa de som e voltar ao original: fica no mesmo ponto do filme');

  // MP4 (26/12): escolher a faixa que já toca não mexe no vídeo; a barra ficava só com o que já tinha chegado
  const mp4 = { ok: true, ffmpeg: true, duration: 9133, format: 'mov,mp4,m4a', video: { codec: 'h264' }, audio: [{ codec: 'aac' }, { codec: 'aac' }] };
  it.path = ctx.player.currentVideoPath = '/_disco/9/B.mp4'; ctx.player.mediaInfo = mp4; ctx.player.compat = null;
  v.src = '/_disco/9/B.mp4'; v.currentTime = 600;
  await ctx.selectAudioTrack('0');
  assert.deepStrictEqual([v.src, v.currentTime, ctx.player.compat], ['/_disco/9/B.mp4', 600, null]);
  await ctx.selectAudioTrack('1');
  assert.ok(v.src.includes('/_api/video-compat') && v.src.includes('audio=1'), v.src);
  assert.strictEqual(ctx.videoCompatDuracao({ duration: 10 }), 9133, 'a duração é a do filme, não a do que já chegou');
  depois.length = 0; v.currentTime = 10;
  await ctx.selectAudioTrack('0'); depois.forEach((f) => f());
  assert.deepStrictEqual([v.src, v.currentTime, ctx.player.compat], ['/_disco/9/B.mp4', 608, null], 'volta ao vídeo direto no mesmo ponto');
  // Sem análise do vídeo: a duração vem do que o navegador já sabia
  ctx.player.mediaInfo = null; respostaPonto = async () => { throw new Error('sem ffprobe'); }; v.duration = 9133;
  await ctx.selectAudioTrack('0');
  assert.strictEqual(ctx.videoCompatDuracao({ duration: 10 }), 9133);
  console.log('  [PASS] MP4: mudar a faixa de som não perde a duração do filme');

  // Que legenda nasce ligada ao abrir um vídeo (Bruno, 26/12: a interna também, como o .srt)
  const sel = { value: '', options: [], innerHTML: '' };
  ctx.elLeitor = (id) => (id === 'subSelect' ? sel : null);
  const nasce = async (embedded, subtitles, pref) => {
    ctx.localStorage.getItem = (k) => (k === 'tdd_sub_choice' ? pref || null : null);
    ctx.player.activeSubPath = ''; ctx.api = async () => ({ embedded, subtitles, audioTracks: [] });
    await ctx.discoverSubtitles('/B.mp4');
    return ctx.player.activeSubPath;
  };
  const int = (subIndex, extra) => ({ subIndex, label: 'L' + subIndex, ...extra });
  const srt = (n) => ({ path: '/' + n, name: n, ext: '.srt' });
  assert.strictEqual(await nasce([int(0)], []), 'embedded:0', 'a única interna');
  assert.strictEqual(await nasce([int(0), int(1, { default: true })], []), 'embedded:1', 'a marcada como principal');
  assert.strictEqual(await nasce([int(0, { label: 'FORÇADA PT-BR [por]', default: true }), int(1, { label: 'PT-BR [por]' })], []), 'embedded:1', 'a completa, e não a forçada (o filme do Bruno)');
  assert.strictEqual(await nasce([int(0), int(1)], []), '', 'várias sem marca: escolhe o utilizador');
  assert.strictEqual(await nasce([int(0), int(1, { default: true })], [], 'emb:L0'), 'embedded:0', 'a escolhida da última vez ganha');
  assert.strictEqual(await nasce([int(0, { default: true })], [srt('B.srt')]), '/B.srt', 'o .srt continua a ganhar');
  assert.strictEqual(await nasce([int(0, { default: true })], [srt('a.srt'), srt('b.srt')]), '', 'vários .srt: escolhe o utilizador');
  assert.strictEqual(await nasce([int(0, { default: true })], [], 'off'), '', 'desligadas pelo utilizador: respeita-se');
  assert.strictEqual(await nasce([int(0, { isBitmap: true }), int(1, { forced: true, default: true })], []), '', 'em imagem ou forçada não se liga');
  console.log('  [PASS] Legenda interna: nasce ligada quando só há uma ou há uma marcada como principal');

  // A faixa de som só se escolhe quando há duas ou mais (Bruno, 27/12): com uma só, o menu não a mostra
  const menu = { innerHTML: '', style: {}, classList: { add() {}, remove() {} } };
  const palco = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 450 }), classList: { add() {}, remove() {} } };
  ctx.elLeitor = (id) => (id === 'videoStage' ? palco : null);
  ctx.document.getElementById = (id) => (id === 'vidCtxMenu' ? menu : null);
  const abre = (n) => {
    ctx.player.audioTracks = Array.from({ length: n }, (_, i) => ({ audioIndex: i, label: 'Som ' + i }));
    ctx.player.activeAudio = ''; ctx.player.vidCtxOpen = false;
    ctx.openVideoCtx({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 });
    assert.ok(menu.innerHTML.includes('Legendas (CC)') && menu.innerHTML.includes('Abrir no programa do sistema'), 'o resto do menu fica sempre');
    return menu.innerHTML;
  };
  for (const n of [0, 1]) { const h = abre(n); assert.ok(!/Faixa de Áudio|selectAudioTrack/.test(h) && !h.startsWith('<div class="ctx-sep">'), n + ' faixa(s): sem seletor'); }
  const duas = abre(2);
  assert.ok(duas.includes('Faixa de Áudio') && duas.includes("selectAudioTrack('0')") && duas.includes("selectAudioTrack('1')"), 'duas faixas: com seletor');
  // Na capa da transmissão a regra é a mesma
  assert.ok(cliente('17-transmitir.js').includes('if (faixas.length > 1) {'), 'a transmitir: seletor só com duas ou mais');
  console.log('  [PASS] Faixa de som: o seletor só aparece com duas ou mais');
}

async function somEImagem() {
  const ffmpeg = M.encontrarFerramentaMedia('ffmpeg'), ffprobe = M.encontrarFerramentaMedia('ffprobe');
  if (!ffmpeg || !ffprobe) return console.log('  [SKIP] som e imagem depois de um salto (sem ffmpeg)');
  const mkv = path.join(tmp, 'm.mkv'), mp4 = path.join(tmp, 's.mp4');
  // Uma imagem completa só de 10 em 10 s, como em muitos filmes
  const f = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '40', '-c:v', 'mpeg4', '-g', '100', '-sc_threshold', '1000000000', '-c:a', 'ac3', mkv], { encoding: 'utf8' });
  assert.strictEqual(f.status, 0, f.stderr);
  const inicio = await M.pontoDeImagem(mkv, '', 27);
  assert.ok(Math.abs(inicio - 20) < 0.2, 'a imagem completa antes dos 27 s está nos 20 s: ' + inicio);
  const cp = M.criarStreamCompat({ videoUrl: mkv, fmt: 'mp4', v: 'copy', a: 'aac', startSec: inicio });
  const partes = []; cp.stdout.on('data', (d) => partes.push(d));
  await new Promise((r) => cp.on('close', r));
  fs.writeFileSync(mp4, Buffer.concat(partes));
  const tempos = (t) => spawnSync(ffprobe, ['-v', 'error', '-select_streams', t, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', mp4], { encoding: 'utf8' }).stdout.split(/\r?\n/).filter(Boolean).map(parseFloat);
  const som = tempos('a'), img = tempos('v');
  // Um buraco no início do som é o que o navegador não respeita: toca-o logo, adiantado
  const buraco = Math.max(...som.slice(1).map((x, i) => x - som[i]));
  assert.ok(buraco < 0.3, 'o som começa com a imagem, sem buraco: ' + buraco.toFixed(2) + ' s');
  assert.ok(Math.abs(Math.max(...img) - 20) < 0.5, 'começa na imagem dos 20 s: ' + Math.max(...img));
  console.log('  [PASS] Depois de um salto, o som e a imagem começam no mesmo ponto');
}

painel().then(somEImagem).then(() => { console.log('✓ Saltos no leitor: tudo verde'); return 0; }, (e) => { console.error(e); return 1; })
  .then((c) => { fs.rmSync(tmp, { recursive: true, force: true }); process.exit(c); });
