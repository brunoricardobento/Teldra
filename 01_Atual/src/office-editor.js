'use strict';
/**
 * Leitor e editor em tempo real de documentos (.txt/.md/código, .docx, .xlsx, .pptx)
 * 100% em JavaScript puro — compatível com Windows e Linux sem dependências nativas.
 */
const path = require('path');
const JSZip = require('jszip');
const XLSX = require('xlsx');
const mammoth = require('mammoth');

const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.csv', '.tsv', '.xml', '.html', '.htm', '.css',
  '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.py', '.sh', '.bash', '.bat', '.ps1',
  '.yml', '.yaml', '.toml', '.ini', '.conf', '.cfg', '.log', '.sql', '.srt', '.vtt',
  '.ass', '.ssa', '.sub', '.env', '.gitignore',
]);

function tipoDocumento(nome) {
  const ext = path.extname(String(nome || '')).toLowerCase();
  if (ext === '.docx') return 'docx';
  if (ext === '.xlsx' || ext === '.xls' || ext === '.ods') return 'xlsx';
  if (ext === '.pptx') return 'pptx';
  if (TEXT_EXTS.has(ext)) return 'text';
  return null;
}

function xmlEsc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnesc(s) {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

/** O HTML do Word entra no painel: das ligações do documento só ficam as da web, de email e do próprio texto. */
function semLigacoesPerigosas(html) {
  return String(html || '').replace(/<a\b[^>]*>/gi, (a) => a.replace(/\shref="([^"]*)"/gi, (h, url) => (/^(https?:\/\/|mailto:|#)/i.test(xmlUnesc(url).trim()) ? h : '')));
}

// ==================== LEITURA ====================
async function lerDocumento(buffer, nome) {
  const kind = tipoDocumento(nome);
  if (!kind) throw Object.assign(new Error('Tipo de documento não suportado para edição.'), { code: 'EINVAL' });
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');

  if (kind === 'text') {
    return { kind: 'text', text: buf.toString('utf8') };
  }

  if (kind === 'docx') {
    if (!buf.length) return { kind: 'docx', html: '<p></p>' };
    const r = await mammoth.convertToHtml({ buffer: buf });
    return { kind: 'docx', html: semLigacoesPerigosas(r.value) || '<p></p>' };
  }

  if (kind === 'xlsx') {
    if (!buf.length) return { kind: 'xlsx', sheets: [{ name: 'Folha1', rows: [['', '', '', ''], ['', '', '', '']] }] };
    const wb = XLSX.read(buf, { type: 'buffer' });
    const sheets = (wb.SheetNames || ['Folha1']).map((name) => {
      const ws = wb.Sheets[name];
      // Sem o formato, as datas (.ods) ficam no número da célula em vez de virarem Date (texto ISO em UTC no painel).
      for (const ref in ws) if (ws[ref] && ws[ref].t === 'n') delete ws[ref].z;
      const rows = ws ? XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) : [];
      return { name, rows: rows.length ? rows : [['', '', '', '']] };
    });
    return { kind: 'xlsx', sheets };
  }

  if (kind === 'pptx') {
    if (!buf.length) return { kind: 'pptx', slides: [{ index: 1, title: 'Diapositivo 1', text: '' }] };
    const zip = await JSZip.loadAsync(buf);
    const slideFiles = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]));
    const slides = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const xml = await zip.files[slideFiles[i]].async('string');
      const paras = [];
      const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
      let pm;
      while ((pm = pRe.exec(xml)) !== null) {
        const texts = [];
        const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
        let tm;
        while ((tm = tRe.exec(pm[1])) !== null) texts.push(xmlUnesc(tm[1]));
        const line = texts.join('');
        if (line.trim()) paras.push(line);
      }
      slides.push({
        index: i + 1,
        title: paras[0] || `Diapositivo ${i + 1}`,
        text: paras.slice(1).join('\n'),
      });
    }
    if (!slides.length) slides.push({ index: 1, title: 'Diapositivo 1', text: '' });
    return { kind: 'pptx', slides };
  }
}

// ==================== CONVERSÃO HTML -> DOCX OOXML ====================
function htmlRunsParaWXml(htmlFrag) {
  const runs = [];
  let bold = false, italic = false, underline = false;
  const tokens = String(htmlFrag || '').split(/(<\/?[^>]+>)/g);
  for (const tok of tokens) {
    if (!tok) continue;
    if (tok.startsWith('<')) {
      const tag = tok.toLowerCase().replace(/^<\s*\/?\s*([a-z0-9]+)[\s\S]*$/, '$1');
      const closing = /^<\s*\//.test(tok);
      if (tag === 'b' || tag === 'strong') bold = !closing;
      else if (tag === 'i' || tag === 'em') italic = !closing;
      else if (tag === 'u') underline = !closing;
      else if (tag === 'br') runs.push('<w:r><w:br/></w:r>');
      continue;
    }
    const text = xmlUnesc(tok.replace(/&nbsp;/g, ' '));
    if (!text) continue;
    const rPr = (bold ? '<w:b/>' : '') + (italic ? '<w:i/>' : '') + (underline ? '<w:u w:val="single"/>' : '');
    runs.push(`<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`);
  }
  return runs.join('') || '<w:r><w:t></w:t></w:r>';
}

function htmlParaDocxBodyXml(html) {
  const clean = String(html || '').replace(/\r\n/g, '\n');
  const blocks = [];
  const blockRe = /<(h[1-3]|p|div|li|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRe.exec(clean)) !== null) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    if (tag === 'tr') {
      const cells = [];
      const cellRe = /<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi;
      let cm;
      while ((cm = cellRe.exec(inner)) !== null) {
        cells.push(`<w:tc><w:p>${htmlRunsParaWXml(cm[2])}</w:p></w:tc>`);
      }
      if (cells.length) blocks.push({ type: 'tr', xml: `<w:tr>${cells.join('')}</w:tr>` });
    } else if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const sz = tag === 'h1' ? 36 : (tag === 'h2' ? 28 : 24);
      const runs = htmlRunsParaWXml(inner).replace(/<w:r>/g, `<w:r><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr>`);
      blocks.push({ type: 'p', xml: `<w:p><w:pPr><w:spacing w:before="180" w:after="100"/></w:pPr>${runs}</w:p>` });
    } else if (tag === 'li') {
      blocks.push({ type: 'p', xml: `<w:p><w:r><w:t xml:space="preserve">• </w:t></w:r>${htmlRunsParaWXml(inner)}</w:p>` });
    } else {
      blocks.push({ type: 'p', xml: `<w:p>${htmlRunsParaWXml(inner)}</w:p>` });
    }
  }
  if (!blocks.length) {
    const plain = clean.replace(/<[^>]+>/g, '').trim();
    for (const line of (plain || '').split('\n')) {
      blocks.push({ type: 'p', xml: `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r></w:p>` });
    }
  }
  // Agrupa linhas consecutivas de tabela num <w:tbl>
  const out = [];
  let inTbl = false;
  for (const b of blocks) {
    if (b.type === 'tr') {
      if (!inTbl) {
        out.push('<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>');
        inTbl = true;
      }
      out.push(b.xml);
    } else {
      if (inTbl) { out.push('</w:tbl>'); inTbl = false; }
      out.push(b.xml);
    }
  }
  if (inTbl) out.push('</w:tbl>');
  return out.join('');
}

async function construirDocxBuffer(html) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${htmlParaDocxBodyXml(html)}<w:sectPr/></w:body>
</w:document>`);
  return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ==================== CONSTRUÇÃO PPTX OOXML ====================
function slideXml(title, bodyText) {
  const bodyParas = String(bodyText || '')
    .split(/\r?\n/)
    .map((line) => `<a:p><a:r><a:rPr lang="pt-PT" sz="2000"/><a:t>${xmlEsc(line)}</a:t></a:r></a:p>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="365760"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="pt-PT" sz="3600" b="1"/><a:t>${xmlEsc(title || '')}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="1600200"/><a:ext cx="8229600" cy="4572000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${bodyParas || '<a:p><a:endParaRPr lang="pt-PT"/></a:p>'}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
}

async function construirPptxBuffer(slides) {
  const list = Array.isArray(slides) && slides.length ? slides : [{ title: 'Diapositivo 1', text: '' }];
  const zip = new JSZip();
  const ctSlides = list.map((_, i) => `  <Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('\n');
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
${ctSlides}
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`);
  const sldIds = list.map((_, i) => `    <p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('\n');
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
${sldIds}
  </p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`);
  const relSlides = list.map((_, i) => `  <Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('\n');
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${relSlides}
</Relationships>`);
  zip.file('ppt/slideMasters/slideMaster1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`);
  zip.file('ppt/slideLayouts/slideLayout1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`);

  for (let i = 0; i < list.length; i++) {
    zip.file(`ppt/slides/slide${i + 1}.xml`, slideXml(list[i].title, list[i].text));
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`);
  }
  return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ==================== ESCRITA ====================
async function gerarDocumento(payload, nome) {
  const kind = tipoDocumento(nome) || payload?.kind;
  if (kind === 'text') {
    return Buffer.from(String(payload?.text ?? ''), 'utf8');
  }
  if (kind === 'docx') {
    return await construirDocxBuffer(payload?.html || '<p></p>');
  }
  if (kind === 'xlsx') {
    const wb = XLSX.utils.book_new();
    const sheets = Array.isArray(payload?.sheets) && payload.sheets.length
      ? payload.sheets
      : [{ name: 'Folha1', rows: [['']] }];
    for (const sh of sheets) {
      const ws = XLSX.utils.aoa_to_sheet(Array.isArray(sh.rows) ? sh.rows : [['']]);
      XLSX.utils.book_append_sheet(wb, ws, String(sh.name || 'Folha1').slice(0, 31));
    }
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }
  if (kind === 'pptx') {
    return await construirPptxBuffer(payload?.slides || [{ title: 'Diapositivo 1', text: '' }]);
  }
  throw Object.assign(new Error('Formato não suportado para gravação.'), { code: 'EINVAL' });
}

async function criarDocumentoVazio(kind, titulo = 'Novo Documento') {
  if (kind === 'docx') return await gerarDocumento({ html: `<h1>${xmlEsc(titulo)}</h1><p></p>` }, 'doc.docx');
  if (kind === 'xlsx') return await gerarDocumento({ sheets: [{ name: 'Folha1', rows: [['Coluna A', 'Coluna B', 'Coluna C'], ['', '', ''], ['', '', '']] }] }, 'folha.xlsx');
  if (kind === 'pptx') return await gerarDocumento({ slides: [{ title: titulo, text: 'Escreva o conteúdo do diapositivo aqui.' }] }, 'apresentacao.pptx');
  return Buffer.from('', 'utf8');
}

module.exports = {
  tipoDocumento,
  lerDocumento,
  gerarDocumento,
  criarDocumentoVazio,
};
