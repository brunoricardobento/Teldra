'use strict';
// Vídeos que a TV/Chromecast não mostram: deteção pelas faixas do ffprobe e as perguntas do envio.
const assert = require('assert');
const conv = require('../src/conversao-video');
let falhas = 0;
function caso(nome, fn) {
  return Promise.resolve().then(fn).then(() => console.log('  [PASS] ' + nome), (e) => { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message); });
}
const v = (codec, extra = {}) => ({ codec_type: 'video', codec_name: codec, ...extra });
const a = (codec) => ({ codec_type: 'audio', codec_name: codec });

(async () => {
  await caso('Xvid em .avi não é compatível; o som MP3 copia-se', () => {
    const r = conv.avaliar([v('mpeg4'), a('mp3')], 'Filme.avi');
    assert.strictEqual(r.compativel, false);
    assert.match(r.motivo, /Xvid/);
    assert.strictEqual(r.copiarAudio, true);
  });
  await caso('H.264 em .mp4 é compatível', () => {
    assert.strictEqual(conv.avaliar([v('h264', { profile: 'High', level: 41, pix_fmt: 'yuv420p' }), a('aac')], 'a.mp4').compativel, true);
  });
  await caso('H.264 10 bits e HEVC não são compatíveis', () => {
    assert.strictEqual(conv.avaliar([v('h264', { profile: 'High 10', pix_fmt: 'yuv420p10le' })], 'a.mkv').compativel, false);
    assert.strictEqual(conv.avaliar([v('hevc')], 'a.mkv').compativel, false);
  });
  await caso('H.264 dentro de .avi: o contentor obriga a converter', () => {
    const r = conv.avaliar([v('h264', { level: 40 })], 'a.avi');
    assert.strictEqual(r.compativel, false);
    assert.match(r.motivo, /contentor/);
  });
  await caso('Ficheiro só com som (ou capa) não pergunta', () => {
    assert.strictEqual(conv.avaliar([a('mp3'), v('mjpeg', { disposition: { attached_pic: 1 } })], 'a.mp4').compativel, true);
  });
  await caso('Pergunta pendente: aparece na lista e a resposta resolve-a', async () => {
    conv.configurar({ preferencia: 'perguntar' });
    const pr = conv.perguntar({ nome: 'x.avi', destino: '/', motivo: 'Xvid', tamanho: 10 });
    const lista = conv.listaPerguntas();
    assert.strictEqual(lista.length, 1);
    assert.ok(conv.responder(lista[0].id, 'converter'));
    assert.deepStrictEqual(await pr, { escolha: 'converter', guardar: false });
    assert.strictEqual(conv.listaPerguntas().length, 0);
  });
  await caso('«Não voltar a perguntar» guarda a preferência e responde a todos', async () => {
    let gravada = null;
    conv.configurar({ preferencia: 'perguntar', aoMudar: (p) => { gravada = p; } });
    const p1 = conv.perguntar({ nome: '1.avi' });
    const p2 = conv.perguntar({ nome: '2.avi' });
    assert.ok(conv.responder(conv.listaPerguntas()[0].id, 'assim', true, true));
    assert.deepStrictEqual([(await p1).escolha, (await p2).escolha], ['assim', 'assim']);
    assert.strictEqual(gravada, 'assim');
    assert.strictEqual((await conv.perguntar({ nome: '3.avi' })).escolha, 'assim'); // já não pergunta
    conv.configurar({ preferencia: 'perguntar' });
  });
  await caso('Responder com «guardar» passa a escolha ao envio', async () => {
    conv.configurar({ preferencia: 'perguntar' });
    const pr = conv.perguntar({ nome: 'g.avi' });
    assert.ok(conv.responder(conv.listaPerguntas()[0].id, 'converter', false, false, true));
    assert.deepStrictEqual(await pr, { escolha: 'converter', guardar: true });
  });
  await caso('Cópia do MP4: mesmas subpastas da nuvem, nome livre e caracteres inválidos trocados', () => {
    const os = require('os'); const fs = require('fs'); const path = require('path');
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-'));
    const f1 = path.join(raiz, 'a.tmp'); fs.writeFileSync(f1, 'x');
    const r1 = conv.guardarCopia(f1, '/Filmes/Série: 1/ep1.mp4', path.join(raiz, 'saida'));
    assert.strictEqual(r1, path.join(raiz, 'saida', 'Filmes', 'Série_ 1', 'ep1.mp4'));
    assert.ok(!fs.existsSync(f1));
    const f2 = path.join(raiz, 'b.tmp'); fs.writeFileSync(f2, 'y');
    const r2 = conv.guardarCopia(f2, '/Filmes/Série: 1/ep1.mp4', path.join(raiz, 'saida'));
    assert.strictEqual(path.basename(r2), 'ep1 (2).mp4');
    fs.rmSync(raiz, { recursive: true, force: true });
  });
  await caso('Preferência de guardar: pasta por omissão e mudança gravada', () => {
    let gravado = null;
    conv.configurarGuardar({ modo: 'apagar', pasta: '', aoMudar: (g) => { gravado = g; } });
    assert.strictEqual(conv.obterGuardar().pasta, conv.PASTA_MP4_PADRAO);
    conv.definirGuardar({ modo: 'pasta', pasta: '/tmp/x' });
    assert.deepStrictEqual(gravado, { modo: 'pasta', pasta: '/tmp/x' });
    assert.strictEqual(conv.obterGuardar().pasta, '/tmp/x');
    conv.configurarGuardar({ modo: 'apagar', pasta: '' });
  });
  await caso('Codec exato: HEVC 10 bits, H.264 8 bits, 4K', () => {
    assert.strictEqual(conv.descrever({ codec: 'hevc', pixFmt: 'yuv420p10le', altura: 1080, contentor: 'mp4' }), 'HEVC (H.265) · 10 bits · 1080p · MP4');
    assert.strictEqual(conv.descrever({ codec: 'h264', pixFmt: 'yuv420p', altura: 720, contentor: 'mkv' }), 'H.264 · 720p · MKV');
    assert.strictEqual(conv.descrever({ codec: 'av1', profile: 'Main 10', altura: 2160, contentor: 'webm' }), 'AV1 · 10 bits · 4K · WEBM');
  });
  await caso('Tamanho estimado: HEVC fica maior (nota), Xvid fica mais pequeno', () => {
    const h = conv.estimarTamanho({ codec: 'hevc', altura: 1080, duracao: 7800, tamanho: 1.17 * 2 ** 30, audio: ['aac'], copiarAudio: true });
    assert.ok(h.maior && h.comprimeMelhor);
    assert.ok(h.bytes > 1.3 * 2 ** 30 && h.bytes < 1.6 * 2 ** 30, String(h.bytes));
    const x = conv.estimarTamanho({ codec: 'mpeg4', altura: 480, duracao: 6000, tamanho: 700 * 2 ** 20, audio: ['mp3'], copiarAudio: true });
    assert.ok(!x.maior && x.bytes < 700 * 2 ** 20);
    assert.strictEqual(conv.estimarTamanho({ codec: 'hevc', duracao: 0, tamanho: 10 }), null);
  });
  // Caso real de 22/12 (The Outer Limits 5x08): MP3 a 11025 Hz não se pode copiar para MP4; converte o som para AAC.
  if (conv.disponivel()) await caso('Som MP3 que o MP4 não aceita: converte na mesma, com o som em AAC', async () => {
    const fs = require('fs'), path = require('path');
    const { spawnSync } = require('child_process');
    const ffmpeg = require('../src/media-subs').encontrarFerramentaMedia('ffmpeg');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'teldra-mp3-'));
    try {
      const avi = path.join(dir, 'antigo.avi');
      const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2:sample_rate=11025',
        '-c:v', 'mpeg4', '-c:a', 'libmp3lame', '-ar', '11025', avi], { windowsHide: true });
      if (r.status !== 0) return; // este ffmpeg não sabe criar o vídeo de teste
      const info = await conv.analisarParaMp4(avi, 'antigo.avi');
      assert.strictEqual(info.copiarAudio, true);
      const mp4 = await conv.converter(avi, info, { pastaTmp: dir });
      assert.strictEqual((await conv.verificarMp4(mp4, info.duracao)).ok, true);
      assert.deepStrictEqual((await conv.analisarParaMp4(mp4, 'novo.mp4')).audio, ['aac']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  if (falhas) { console.log('✗ ' + falhas + ' falha(s)'); process.exit(1); }
  console.log('✓ Conversão de vídeos: todas as verificações passaram!');
})();
