'use strict';
// Miniaturas sem programas pesados: EXIF das fotografias, miniatura embutida do Office/ODF, texto e ícones por tipo.
const assert = require('assert');
const JSZip = require('jszip');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { gerarMiniatura, miniaturaExif, configurarVideo, videoLigado, miniaturaVideo } = require('../src/miniaturas');
const { encontrarFerramentaMedia } = require('../src/media-subs');

const leitor = (b) => async (a, f) => b.slice(Math.max(0, a), Math.min(f, b.length));
const THUMB = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xdb]), Buffer.alloc(2000, 5), Buffer.from([0xff, 0xd9])]);

/** JPEG com APP1/EXIF (little-endian) cujo IFD1 aponta para THUMB. */
function jpegComExif(resto) {
  const tiff = Buffer.alloc(8 + 2 + 4 + 2 + 24 + 4);
  tiff.write('II'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(0, 8); tiff.writeUInt32LE(14, 10); // IFD0 vazio → IFD1 em 14
  tiff.writeUInt16LE(2, 14);
  const offThumb = tiff.length;
  tiff.writeUInt16LE(0x0201, 16); tiff.writeUInt16LE(4, 18); tiff.writeUInt32LE(1, 20); tiff.writeUInt32LE(offThumb, 24);
  tiff.writeUInt16LE(0x0202, 28); tiff.writeUInt16LE(4, 30); tiff.writeUInt32LE(1, 32); tiff.writeUInt32LE(THUMB.length, 36);
  const corpo = Buffer.concat([Buffer.from('Exif\0\0'), tiff, THUMB]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(corpo.length + 2) >> 8, (corpo.length + 2) & 255]), corpo]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda]), resto]);
}

(async () => {
  // Fotografia grande com miniatura EXIF: só a miniatura
  const foto = jpegComExif(Buffer.alloc(400 * 1024, 1));
  assert.ok(miniaturaExif(foto).equals(THUMB));
  const r1 = await gerarMiniatura('Férias.JPG', foto.length, leitor(foto));
  assert.ok(r1.dados && r1.dados.equals(THUMB) && r1.mime === 'image/jpeg');
  // Imagem pequena sem EXIF: inteira; enorme sem EXIF: ícone
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100)]);
  assert.deepStrictEqual(await gerarMiniatura('a.png', png.length, leitor(png)), { inteira: true, mime: 'image/png' });
  const enorme = await gerarMiniatura('b.png', 50 * 1024 * 1024, async () => Buffer.alloc(0));
  assert.strictEqual(enorme.mime, 'image/svg+xml');
  console.log('  [PASS] Imagens: miniatura EXIF, inteira se pequena, ícone se enorme');

  // Office e ODF com miniatura embutida
  const z = new JSZip();
  z.file('[Content_Types].xml', '<x/>'); z.file('word/document.xml', '<w/>'.repeat(500)); z.file('docProps/thumbnail.jpeg', THUMB);
  const docx = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const r2 = await gerarMiniatura('Relatório.docx', docx.length, leitor(docx));
  assert.ok(r2.dados.equals(THUMB) && r2.mime === 'image/jpeg', 'docx: docProps/thumbnail.jpeg');
  const o = new JSZip();
  o.file('mimetype', 'application/vnd.oasis.opendocument.text'); o.file('Thumbnails/thumbnail.png', png);
  const odt = await o.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  const r3 = await gerarMiniatura('nota.odt', odt.length, leitor(odt));
  assert.ok(r3.dados.equals(png) && r3.mime === 'image/png', 'odt: Thumbnails/thumbnail.png');
  const sem = new JSZip(); sem.file('xl/workbook.xml', '<x/>');
  const xlsx = await sem.generateAsync({ type: 'nodebuffer' });
  const r4 = await gerarMiniatura('Contas.xlsx', xlsx.length, leitor(xlsx));
  assert.ok(r4.mime === 'image/svg+xml' && r4.dados.toString().includes('XLSX') && r4.dados.toString().includes('#217346'), 'xlsx sem miniatura: ícone verde');
  console.log('  [PASS] Office/ODF: miniatura embutida; sem ela, ícone com a cor do programa');

  // Texto: página com as primeiras linhas (escapadas); PDF: ícone vermelho
  const txt = Buffer.from('Lista de compras\n- leite & pão\n<b>ovos</b>\n');
  const r5 = (await gerarMiniatura('lista.txt', txt.length, leitor(txt))).dados.toString();
  assert.ok(r5.startsWith('<svg') && r5.includes('Lista de compras') && r5.includes('leite &amp; pão') && r5.includes('&lt;b&gt;ovos'));
  const r6 = (await gerarMiniatura('manual.pdf', 9999, leitor(Buffer.alloc(9999)))).dados.toString();
  assert.ok(r6.includes('PDF') && r6.includes('#d93025'));
  console.log('  [PASS] Texto: primeiras linhas; PDF e outros: ícone por tipo');
  // Vídeo: desligado sem ffmpeg ou com a opção desligada; com ffmpeg, fotograma guardado em cache
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-mini-'));
  configurarVideo({ ligado: true, dir: tmp, ffmpeg: () => '' });
  assert.strictEqual(videoLigado(), false, 'sem ffmpeg não há fotogramas');
  const ff = encontrarFerramentaMedia('ffmpeg');
  if (ff) {
    const vid = path.join(tmp, 'v.mp4');
    spawnSync(ff, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=10', '-pix_fmt', 'yuv420p', vid]);
    configurarVideo({ ffmpeg: () => ff });
    assert.strictEqual(videoLigado(), true);
    const b = await miniaturaVideo('v:1', vid, '');
    assert.ok(b && b[0] === 0xff && b[1] === 0xd8, 'fotograma JPEG (vídeo curto: 1.º fotograma)');
    assert.strictEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('.jpg')).length, 1, 'guardado em cache');
    configurarVideo({ ffmpeg: () => '/nao/existe' });
    assert.ok((await miniaturaVideo('v:1', vid, '')).equals(b), 'a cache serve sem voltar a chamar o ffmpeg');
    configurarVideo({ ligado: false });
    assert.strictEqual(await miniaturaVideo('v:1', vid, ''), null, 'opção desligada');
    console.log('  [PASS] Vídeo: fotograma com ffmpeg, cache permanente, desligável');
  } else console.log('  [SKIP] Vídeo: sem ffmpeg neste PC');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('✓ Todos os testes de miniaturas passaram!');
})().catch((e) => { console.error(e); process.exit(1); });
