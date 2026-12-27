'use strict';
/**
 * Vídeos num disco Telegram secundário do painel (/_disco/<id>/...): faixas, legendas internas e Transmitir
 * têm de funcionar como no disco principal. O servidor desse disco não escuta numa porta própria, e o ffprobe
 * e o ffmpeg liam da porta 0: a análise falhava, ficava guardada e a transmissão dizia «Ficheiro não encontrado».
 * Usa um Telegram falso e vídeos feitos aqui; não toca em contas nem discos verdadeiros.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { iniciarFake } = require('../server');
const { DriveServer } = require('../src/webdav');
const { encontrarFerramentaMedia, sondarFormato } = require('../src/media-subs');

let falhas = 0;
async function caso(nome, fn) {
  try { await fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + ((e && e.stack) || e)); }
}
const SRT = '1\n00:00:01,000 --> 00:00:03,000\nPrimeira fala\n\n2\n00:00:05,000 --> 00:00:07,000\nSegunda fala\n';

(async () => {
  // ---- Painel: o que toca diretamente num disco secundário continua a tocar diretamente ----
  const compat = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '11-video-compat.js'), 'utf8');
  async function abrirNoPainel(caminho, audio) {
    const it = { path: caminho };
    const c = {
      console, setInterval, clearInterval, setTimeout, clearTimeout, encodeURIComponent, tx: (s) => s, txH: (s) => s, toast() {}, performance,
      document: { createElement: () => ({ canPlayType: (m) => (/ec-3|ac-3/.test(m) ? '' : 'probably') }), getElementById: () => null },
      player: { playlist: [it], index: 0 }, el: { readyState: 4, videoWidth: 1920, currentTime: 0, play: () => Promise.resolve(), pause() {}, addEventListener() {} }, posicionarLegendas() {}, soltarFalas() {}, acompanharSaltoLegendas() {},
      api: async () => ({ available: true, ffmpeg: true, ok: true, format: 'matroska,webm', duration: 600, video: { codec: 'h264', pixFmt: 'yuv420p' }, audio }),
    };
    c.elLeitor = (id) => (id === 'vidEl' ? c.el : null);
    vm.createContext(c);
    vm.runInContext(compat, c);
    await vm.runInContext('videoCompatIniciar(player.playlist[0], el)', c);
    return c.player.compat;
  }
  const DUPLO = [{ codec: 'eac3' }, { codec: 'aac' }];
  await caso('Painel: MKV com uma faixa que o navegador lê toca direto no disco secundário', async () => {
    assert.strictEqual(await abrirNoPainel('/_disco/123/F.mkv', DUPLO), null);
  });
  await caso('Painel: no disco principal nada muda (converte o som)', async () => {
    assert.strictEqual((await abrirNoPainel('/F.mkv', DUPLO)).a, 'aac');
  });
  await caso('Painel: MKV só com som que o navegador não lê é adaptado também no disco secundário', async () => {
    assert.strictEqual((await abrirNoPainel('/_disco/123/F.mkv', [{ codec: 'eac3' }])).a, 'aac');
  });
  await caso('server.js liga cada disco do painel ao servidor que escuta', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(/srv\.noPainel = \{ id: d\.id, servidor: \(\) => server \}/.test(s));
  });

  const ffmpeg = encontrarFerramentaMedia('ffmpeg');
  if (!ffmpeg || !encontrarFerramentaMedia('ffprobe')) {
    console.log('  [SKIP] sem ffmpeg/ffprobe neste PC: a parte com vídeos verdadeiros não correu');
    process.exit(falhas ? 1 : 0);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-vd-'));
  const principal = await iniciarFake({ token: 'tok-p', porta: 0 });
  const outro = await iniciarFake({ token: 'tok-s', porta: 0 });
  try {
    fs.writeFileSync(path.join(dir, 'l.srt'), SRT);
    const base = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=10:d=8', '-f', 'lavfi', '-i', 'sine=440:d=8'];
    const mk = spawnSync(ffmpeg, [...base, '-i', path.join(dir, 'l.srt'), '-map', '0:v', '-map', '1:a', '-map', '1:a', '-map', '2:s',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a:0', 'eac3', '-c:a:1', 'aac', '-c:s', 'srt', path.join(dir, 'F.mkv')], { windowsHide: true });
    assert.strictEqual(mk.status, 0, String(mk.stderr));
    const mp = spawnSync(ffmpeg, [...base, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, 'M.mp4')], { windowsHide: true });
    assert.strictEqual(mp.status, 0, String(mp.stderr));

    const B = 'http://127.0.0.1:' + principal.server.port;
    const H = { Authorization: 'Bearer tok-p', 'Content-Type': 'application/json' };
    const enviar = async (srv, tok, nome, dados) => {
      const r = await fetch('http://127.0.0.1:' + srv.port + '/' + encodeURIComponent(nome), { method: 'PUT', headers: { Authorization: 'Bearer ' + tok }, body: dados });
      assert.ok(r.ok, 'PUT ' + nome + ' ' + r.status);
    };
    const nomeMkv = 'Filme é 1.mkv';
    // O filme só existe no outro disco; o MP4 com .srt existe nos dois, com falas diferentes para não se confundirem.
    await enviar(outro.server, 'tok-s', nomeMkv, fs.readFileSync(path.join(dir, 'F.mkv')));
    for (const [srv, tok] of [[principal.server, 'tok-p'], [outro.server, 'tok-s']]) {
      await enviar(srv, tok, 'M.mp4', fs.readFileSync(path.join(dir, 'M.mp4')));
      await enviar(srv, tok, 'M.srt', srv === outro.server ? SRT.replace('Primeira fala', 'Do outro disco') : SRT);
    }
    // Como em server.js (ligarPainel): um servidor sem porta e, ao arrancar, ainda sem token.
    const o = outro.server;
    const sub = new DriveServer({ index: o.index, storage: o.storage, ponte: o.ponte, tmpDir: o.tmpDir, token: null, log() {} });
    sub.noPainel = { id: '123', servidor: () => principal.server };
    principal.server.subServidor = (id) => (id === '123' ? sub : null);

    const pedir = async (url, corpo) => {
      const r = await fetch(B + url, corpo ? { method: 'POST', headers: H, body: JSON.stringify(corpo) } : { headers: H });
      return { estado: r.status, texto: await r.text() };
    };
    const q = (nome) => encodeURIComponent('/_disco/123/' + nome);

    await caso('Disco secundário: a análise do vídeo encontra a imagem e as duas faixas de som', async () => {
      const i = JSON.parse((await pedir('/_api/media-info?path=' + q(nomeMkv))).texto);
      assert.strictEqual(i.video && i.video.codec, 'h264');
      assert.deepStrictEqual(i.audio.map((a) => a.codec), ['eac3', 'aac']);
    });
    await caso('Disco secundário: as legendas internas e as faixas aparecem na lista', async () => {
      const l = JSON.parse((await pedir('/_api/subtitles?video=' + q(nomeMkv))).texto);
      assert.strictEqual(l.embedded.length, 1);
      assert.strictEqual(l.audioTracks.length, 2);
    });
    await caso('Disco secundário: a legenda interna é extraída com os tempos certos', async () => {
      const r = await pedir('/_api/subtitle-embedded?track=0&video=' + q(nomeMkv));
      assert.strictEqual(r.estado, 200, r.texto.slice(0, 200));
      assert.ok(/00:01\.0\d\d --> 00:03\.0\d\d\s+Primeira fala/.test(r.texto), r.texto);
      assert.ok(/00:05\.0\d\d --> 00:07\.0\d\d\s+Segunda fala/.test(r.texto), r.texto);
    });
    await caso('Disco secundário: o vídeo adaptado e a troca de faixa entregam imagem e som', async () => {
      for (const url of ['/_api/video-compat?fmt=mp4&v=copy&a=aac&vc=h264&path=', '/_api/video-stream?audio=1&path=']) {
        const r = await fetch(B + url + q(nomeMkv), { headers: H });
        assert.strictEqual(r.status, 200);
        assert.ok((await r.arrayBuffer()).byteLength > 5000, url);
      }
    });
    await caso('Disco secundário: Transmitir encontra o ficheiro (só falta o aparelho)', async () => {
      const r = await pedir('/_disco/123/_api/transmitir/iniciar', { caminho: '/' + nomeMkv, tipo: 'video', aparelho: 'nenhum' });
      assert.ok(/Aparelho não encontrado/.test(r.texto), r.estado + ' ' + r.texto);
    });
    await caso('Disco secundário: o endereço dado à TV entrega o filme inteiro, sem token', async () => {
      const u = sub.criarBilhete('/' + nomeMkv);
      assert.ok(u, 'sem endereço');
      const dados = Buffer.from(await (await fetch(u)).arrayBuffer());
      assert.ok(dados.equals(fs.readFileSync(path.join(dir, 'F.mkv'))));
      assert.strictEqual(sub.criarBilhete('/nao-existe.mkv'), null);
    });
    await caso('MP4 com .srt: igual no disco principal e no secundário', async () => {
      const ver = async (pre) => {
        const p = (n) => encodeURIComponent(pre + '/' + n);
        const i = JSON.parse((await pedir('/_api/media-info?path=' + p('M.mp4'))).texto);
        const l = JSON.parse((await pedir('/_api/subtitles?video=' + p('M.mp4'))).texto);
        // Como o painel: pede a legenda pelo caminho que a lista deu (26/12: «Legenda não encontrada»)
        assert.strictEqual(l.subtitles[0].path, pre + '/M.srt');
        const s = await pedir('/_api/subtitle?offset=0&fps=23.976&path=' + encodeURIComponent(l.subtitles[0].path));
        assert.strictEqual(s.estado, 200);
        return { video: i.video.codec, som: i.audio.map((a) => a.codec), externas: l.subtitles.map((x) => x.name), internas: l.embedded.length, vtt: s.texto };
      };
      const a = await ver(''), b = await ver('/_disco/123');
      assert.ok(b.vtt.includes('Do outro disco'), b.vtt);
      assert.deepStrictEqual({ ...b, vtt: b.vtt.replace('Do outro disco', 'Primeira fala') }, a);
      assert.deepStrictEqual([a.video, a.som, a.externas, a.internas], ['h264', ['aac'], ['M.srt'], 0]);
      assert.ok(a.vtt.includes('Primeira fala'));
    });
    await caso('Uma análise que falhou não fica guardada: a seguinte já acerta', async () => {
      const chave = 'teste-falha:' + Date.now();
      const ma = await sondarFormato('http://127.0.0.1:0/F.mkv', '', chave);
      assert.ok(!ma.ok, 'uma análise sem resultado não pode dizer que correu bem');
      const boa = await sondarFormato(path.join(dir, 'F.mkv'), '', chave);
      assert.strictEqual(boa.video && boa.video.codec, 'h264');
    });
  } finally {
    try { await principal.server.close(); await outro.server.close(); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  console.log(falhas ? `video-discos: ${falhas} falha(s)` : 'video-discos: tudo OK');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
