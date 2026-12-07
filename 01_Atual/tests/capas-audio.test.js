'use strict';
// Capas e etiquetas de música sem ffmpeg: ID3v2 (MP3), FLAC, OGG (METADATA_BLOCK_PICTURE), MP4 (ilst) e capa da pasta.
const assert = require('assert');
const { lerEtiquetasAudio, capaDaPasta } = require('../src/capas-audio');

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]);
const leitor = (b) => async (a, f) => b.slice(a, Math.min(f, b.length));
const u32be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const syncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

function id3v23() {
  const frame = (id, d) => Buffer.concat([Buffer.from(id), u32be(d.length), Buffer.from([0, 0]), d]);
  const txt = (s) => Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(s, 'utf16le')]);
  const apic = Buffer.concat([Buffer.from([0]), Buffer.from('image/jpeg\0'), Buffer.from([3]), Buffer.from('capa\0'), JPG]);
  const corpo = Buffer.concat([frame('TIT2', txt('Abertura 1812')), frame('TPE1', txt('Tchaikovsky')), frame('TALB', Buffer.from('\u0003Clássicos', 'utf8')), frame('APIC', apic)]);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), syncsafe(corpo.length), corpo, Buffer.alloc(500)]);
}
function blocoImagem() {
  return Buffer.concat([u32be(3), u32be(10), Buffer.from('image/jpeg'), u32be(0), u32be(1), u32be(1), u32be(24), u32be(0), u32be(JPG.length), JPG]);
}
function comentarios(pares) {
  const l = pares.map(([k, v]) => { const s = Buffer.from(k + '=' + v, 'utf8'); return Buffer.concat([u32le(s.length), s]); });
  return Buffer.concat([u32le(4), Buffer.from('test'), u32le(l.length), ...l]);
}
function flac() {
  const vc = comentarios([['TITLE', 'Faixa FLAC'], ['ARTIST', 'Artista'], ['ALBUM', 'Álbum']]);
  const pic = blocoImagem();
  const bloco = (tipo, d, ultimo) => Buffer.concat([Buffer.from([(ultimo ? 0x80 : 0) | tipo]), Buffer.from([(d.length >> 16) & 255, (d.length >> 8) & 255, d.length & 255]), d]);
  return Buffer.concat([Buffer.from('fLaC'), bloco(0, Buffer.alloc(34)), bloco(4, vc), bloco(6, pic, true), Buffer.alloc(100)]);
}
function paginaOgg(pacote) {
  const segs = []; let n = pacote.length;
  while (n >= 255) { segs.push(255); n -= 255; } segs.push(n);
  const cab = Buffer.alloc(27); cab.write('OggS'); cab[26] = segs.length;
  return Buffer.concat([cab, Buffer.from(segs), pacote]);
}
function opus() {
  const tags = Buffer.concat([Buffer.from('OpusTags'), comentarios([['TITLE', 'Faixa Opus'], ['ARTIST', 'Opus Band'], ['METADATA_BLOCK_PICTURE', blocoImagem().toString('base64')]])]);
  return Buffer.concat([paginaOgg(Buffer.concat([Buffer.from('OpusHead'), Buffer.alloc(11)])), paginaOgg(tags), Buffer.alloc(200)]);
}
function mp4() {
  const caixa = (t, d) => Buffer.concat([u32be(d.length + 8), Buffer.from(t, 'latin1'), d]);
  const item = (t, tipo, d) => caixa(t, caixa('data', Buffer.concat([u32be(tipo), u32be(0), d])));
  const ilst = caixa('ilst', Buffer.concat([item('©nam', 1, Buffer.from('Faixa M4A')), item('©ART', 1, Buffer.from('Artista M4A')), item('©alb', 1, Buffer.from('Álbum M4A')), item('covr', 13, JPG)]));
  const meta = caixa('meta', Buffer.concat([Buffer.alloc(4), caixa('hdlr', Buffer.alloc(25)), ilst]));
  const moov = caixa('moov', Buffer.concat([caixa('mvhd', Buffer.alloc(100)), caixa('udta', meta)]));
  return Buffer.concat([caixa('ftyp', Buffer.from('M4A \0\0\0\0')), caixa('mdat', Buffer.alloc(3000)), moov]); // moov no fim
}

(async () => {
  for (const [nome, b, esperado] of [
    ['MP3 (ID3v2.3)', id3v23(), ['Abertura 1812', 'Tchaikovsky', 'Clássicos']],
    ['FLAC', flac(), ['Faixa FLAC', 'Artista', 'Álbum']],
    ['Opus', opus(), ['Faixa Opus', 'Opus Band', '']],
    ['M4A (moov no fim)', mp4(), ['Faixa M4A', 'Artista M4A', 'Álbum M4A']],
  ]) {
    const r = await lerEtiquetasAudio(leitor(b), b.length);
    assert.deepStrictEqual([r.titulo, r.artista, r.album], esperado, nome);
    assert.ok(r.capa && r.capa.mime === 'image/jpeg' && r.capa.dados.equals(JPG), nome + ': capa');
    console.log('  [PASS] ' + nome + ': etiquetas e capa');
  }
  const v1 = Buffer.concat([Buffer.alloc(1000), Buffer.from('TAG'), Buffer.from('Titulo v1'.padEnd(30, '\0')), Buffer.from('Artista v1'.padEnd(30, '\0')), Buffer.from('Album v1'.padEnd(30, '\0')), Buffer.alloc(35)]);
  const r1 = await lerEtiquetasAudio(leitor(v1), v1.length);
  assert.deepStrictEqual([r1.titulo, r1.artista, r1.album, r1.capa], ['Titulo v1', 'Artista v1', 'Album v1', null]);
  const lixo = Buffer.alloc(5000, 3);
  const r2 = await lerEtiquetasAudio(leitor(lixo), lixo.length);
  assert.deepStrictEqual([r2.titulo, r2.capa], ['', null], 'ficheiro sem etiquetas não rebenta');
  console.log('  [PASS] ID3v1 e ficheiro sem etiquetas');
  assert.strictEqual(capaDaPasta(['01.mp3', 'Folder.JPG', 'cover.png']), 'cover.png');
  assert.strictEqual(capaDaPasta(['01.mp3', 'Folder.jpg']), 'Folder.jpg');
  assert.strictEqual(capaDaPasta(['01.mp3', 'foto.jpg']), null);
  console.log('  [PASS] Capa da pasta: cover, folder, front…');
  console.log('✓ Todos os testes de capas de música passaram!');
})().catch((e) => { console.error(e); process.exit(1); });
