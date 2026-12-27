'use strict';
/**
 * Um ficheiro guardado num disco não pode correr código no endereço do painel. O tipo que a nuvem diz é escolhido por
 * quem enviou o ficheiro (um «foto.jpg» pode vir marcado como página web). Vídeo, som, fotos, PDF e texto saem como sempre.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-guardados-'));
process.env.TELDRA_DIR = tmp;
const assert = require('assert');
const JSZip = require('jszip');
const { iniciarFake } = require('../server');
const { gerarDocumento, lerDocumento } = require('../src/office-editor');
let falhas = 0;
async function caso(nome, fn) { try { await fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message); } }

const PAGINA = '<!doctype html><script>fetch("/_api/status")</script>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>';

(async () => {
  const token = 'guardados';
  const { server } = await iniciarFake({ token, porta: 0 });
  const base = 'http://127.0.0.1:' + server.port, H = { Authorization: 'Bearer ' + token };
  /** Guarda um ficheiro, com o tipo que a nuvem diria, e devolve o que o navegador recebe. */
  const guardar = async (nome, corpo, daNuvem) => {
    const r = await fetch(base + '/' + encodeURIComponent(nome), { method: 'PUT', headers: H, body: corpo });
    assert.ok(r.ok, 'PUT ' + nome + ' ' + r.status);
    if (daNuvem) server.index.get('/' + nome).mime = daNuvem;
  };
  const pedir = async (nome, cab = {}) => {
    const r = await fetch(base + '/' + encodeURIComponent(nome), { headers: { ...H, ...cab } });
    return { estado: r.status, tipo: r.headers.get('content-type'), nosniff: r.headers.get('x-content-type-options'), csp: r.headers.get('content-security-policy') || '', range: r.headers.get('content-range'), corpo: Buffer.from(await r.arrayBuffer()) };
  };
  const isolado = (r) => /(^|;)\s*sandbox\s*(;|$)/.test(r.csp) && !/allow-/.test(r.csp);

  await caso('Página web guardada com nome de foto, PDF ou texto: sai com o tipo do nome e sem adivinhas', async () => {
    for (const [nome, tipo] of [['foto.jpg', 'image/jpeg'], ['conta.pdf', 'application/pdf'], ['notas.txt', 'text/plain'], ['filme.mkv', 'video/x-matroska'], ['faixa.ts', 'video/mp2t']]) {
      await guardar(nome, PAGINA, 'text/html');
      const r = await pedir(nome);
      assert.deepStrictEqual([nome, r.tipo, r.nosniff], [nome, tipo, 'nosniff']);
      assert.strictEqual(r.corpo.toString(), PAGINA, 'o ficheiro em si não muda');
    }
  });

  await caso('HTML, SVG, XML e tipos desconhecidos: abrem isolados, sem código', async () => {
    for (const [nome, daNuvem] of [['a.html', ''], ['a.htm', ''], ['a.svg', ''], ['a.xml', ''], ['semextensao', 'text/html'], ['b.xhtml', 'application/xhtml+xml'], ['c.qualquer', 'video/x+xml'], ['d.qualquer', 'IMAGE/SVG+XML; charset=utf-8'], ['e.js', 'text/javascript']]) {
      await guardar(nome, /svg/i.test(nome + daNuvem) ? SVG : PAGINA, daNuvem);
      const r = await pedir(nome);
      assert.ok(isolado(r), nome + ' sem sandbox: ' + r.tipo + ' | ' + r.csp);
      assert.strictEqual(r.nosniff, 'nosniff');
    }
    await guardar('f.qualquer', PAGINA, 'multipart/x-mixed-replace; boundary=x');
    assert.strictEqual((await pedir('f.qualquer')).tipo, 'application/octet-stream');
    await guardar('g.qualquer', PAGINA, 'text/html\r\nX-Mau: 1');
    assert.strictEqual((await pedir('g.qualquer')).tipo, 'application/octet-stream', 'tipo mal escrito não vai no cabeçalho');
  });

  await caso('Vídeo, som, fotos, PDF e texto saem como sempre (sem CSP), com saltos', async () => {
    const mb = Buffer.alloc(300000, 7);
    for (const [nome, tipo] of [['v.mp4', 'video/mp4'], ['v.webm', 'video/webm'], ['s.mp3', 'audio/mpeg'], ['i.png', 'image/png'], ['d.pdf', 'application/pdf'], ['t.txt', 'text/plain']]) {
      await guardar(nome, mb);
      const r = await pedir(nome, { Range: 'bytes=1000-1999' });
      assert.deepStrictEqual([nome, r.estado, r.tipo, r.csp, r.range, r.corpo.length], [nome, 206, tipo, '', 'bytes 1000-1999/300000', 1000]);
    }
    await guardar('i.svg', SVG);
    assert.strictEqual((await pedir('i.svg')).tipo, 'image/svg+xml', 'o SVG continua a ser imagem');
  });

  await caso('Miniaturas e capas de música: também isoladas', async () => {
    const cab = async (p) => { const r = await fetch(base + p, { headers: H }); await r.arrayBuffer(); return { estado: r.status, tipo: r.headers.get('content-type'), csp: r.headers.get('content-security-policy') || '' }; };
    const m = await cab('/_api/miniatura?path=' + encodeURIComponent('/a.svg'));
    assert.deepStrictEqual([m.estado, m.tipo, isolado(m)], [200, 'image/svg+xml', true]);
    const fr = (id, d) => { const h = Buffer.alloc(10); h.write(id); h.writeUInt32BE(d.length, 4); return Buffer.concat([h, d]); };
    const corpo = fr('APIC', Buffer.concat([Buffer.from('\u0000image/svg+xml\u0000\u0003\u0000'), Buffer.from(SVG)])), n = corpo.length;
    await guardar('capa.mp3', Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]), corpo, Buffer.alloc(2000, 1)]));
    for (const rota of ['audio-capa', 'miniatura']) {
      const c = await cab('/_api/' + rota + '?path=' + encodeURIComponent('/capa.mp3'));
      assert.deepStrictEqual([rota, c.estado, isolado(c)], [rota, 200, true]);
    }
  });

  await caso('O painel em si não fica isolado', async () => {
    const r = await fetch(base + '/', { headers: { ...H, Accept: 'text/html' } });
    assert.ok((await r.text()).includes('id="castPop"') || r.ok);
    assert.strictEqual(r.headers.get('content-security-policy'), null);
    assert.ok(r.headers.get('content-type').startsWith('text/html'));
  });

  await caso('Visor: só o PDF abre numa moldura sem isolamento', () => {
    for (const f of ['04-selecao-menus.js', '07-editor.js']) {
      const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', f), 'utf8');
      const molduras = s.match(/'<iframe[^\n]*/g) || [];
      assert.ok(molduras.length && molduras.every((x) => x.includes(`(ext === 'pdf' ? '' : ' sandbox=""')`)), f);
    }
  });

  await caso('Word: ligações com código saem do documento, as da web ficam', async () => {
    const zip = await JSZip.loadAsync(await gerarDocumento({ html: '<p>MARCA</p>' }, 'a.docx'));
    const alvos = ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,x', 'https://exemplo.pt/?a=1&amp;b=2', 'mailto:a@exemplo.pt'];
    const rels = 'word/_rels/document.xml.rels';
    const antes = zip.file(rels) ? await zip.file(rels).async('string') : '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    zip.file(rels, antes.replace(/<Relationships([^>]*?)\/>/, '<Relationships$1></Relationships>').replace('</Relationships>', alvos.map((a, i) => `<Relationship Id="rX${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${a}" TargetMode="External"/>`).join('') + '</Relationships>'));
    const doc = await zip.file('word/document.xml').async('string');
    const liga = alvos.map((_, i) => `<w:p><w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rX${i}"><w:r><w:t>L${i}</w:t></w:r></w:hyperlink></w:p>`).join('');
    assert.ok(/<w:body>/.test(doc));
    zip.file('word/document.xml', doc.replace('<w:body>', '<w:body>' + liga));
    const { html } = await lerDocumento(await zip.generateAsync({ type: 'nodebuffer' }), 'a.docx');
    assert.ok(html.includes('L0') && html.includes('L4') && html.includes('MARCA'), html);
    assert.ok(!/javascript:|data:/i.test(html), html);
    assert.ok(html.includes('href="https://exemplo.pt/?a=1&amp;b=2"') && html.includes('href="mailto:a@exemplo.pt"'), html);
  });

  await server.fechar?.();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  if (falhas) { console.log(`\n${falhas} falha(s)`); process.exit(1); }
  console.log('Ficheiros guardados: tudo certo.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
