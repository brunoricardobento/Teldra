'use strict';
// DVD nativo (VIDEO_TS / .IFO) nunca é convertido para MP4: sobe como está (17/12, caso dos DVDs de karaoke).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IndexStore } = require('../src/index-store');
const { Sincronizacao, pastasDvd, aplicarConvertidos } = require('../src/sincronizacao');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-dvd-'));
const pc = path.join(dir, 'pc');
const escrever = (rel, txt) => { const f = path.join(pc, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
escrever('Karaoke/DVD A/VIDEO_TS/VIDEO_TS.IFO', 'i');
escrever('Karaoke/DVD A/VIDEO_TS/VTS_01_1.VOB', 'vvvv');
escrever('Karaoke/DVD B/VTS_01_1.vob', 'vvvv'); // sem VIDEO_TS, mas com .IFO
escrever('Karaoke/DVD B/VTS_01_0.IFO', 'i');
escrever('Filmes/filme.avi', 'aaaa');
escrever('Filmes/solto.vob', 'bbbb'); // .vob solto (sem .IFO): converte-se como qualquer vídeo

const index = new IndexStore(path.join(dir, 'i.json'));
index.mkdirp('/Telegram');
const srv = { index, storage: {}, _backendDe: () => ({ kind: 'teledrive', b: {} }), _track: () => ({}), _untrack() {}, onActivity() {} };
const s = new Sincronizacao({ ficheiro: path.join(dir, 's.json'), servidorDe: (c) => ({ srv, caminho: c, discoId: 'X', discoNome: 'X' }) });
const par = s.guardarPar({ nome: 'M', local: pc, destino: '/Telegram/M', modo: 'atualizar', conversao: { ativo: true, guardarAoLado: true } });

const plano = s.comparar(par.id);
const sem = plano._semConversao;
assert.ok(sem.has('karaoke/dvd a/video_ts/vts_01_1.vob'));
assert.ok(sem.has('karaoke/dvd b/vts_01_1.vob'));
assert.ok(!sem.has('filmes/filme.avi') && !sem.has('filmes/solto.vob'));
assert.strictEqual(plano.videosDvd, 2);
const so = Sincronizacao.videosParaSoConverter(plano).map((x) => x.rel).sort();
assert.deepStrictEqual(so, ['Filmes/filme.avi', 'Filmes/solto.vob']);

// Um .VOB que já tinha sido convertido: o original volta a contar (o MP4 não o esconde).
const lidos = new Map([['d/video_ts/vts_01_1.vob', { rel: 'd/VIDEO_TS/VTS_01_1.VOB', tipo: 'file', size: 4, mtime: 1 }]]);
const tabela = { 'd/video_ts/vts_01_1.vob': { mp4: 'd/VIDEO_TS/VTS_01_1.mp4', size: 4, mtime: 1 } };
assert.strictEqual(aplicarConvertidos(lidos, tabela).local.has('d/video_ts/vts_01_1.vob'), false);
assert.strictEqual(aplicarConvertidos(lidos, tabela, pastasDvd(lidos)).local.has('d/video_ts/vts_01_1.vob'), true);
console.log('✓ DVD nativo (VIDEO_TS/.IFO) fica fora da conversão e sobe como está');
