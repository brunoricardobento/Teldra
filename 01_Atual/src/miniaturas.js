'use strict';
/**
 * Miniaturas para as vistas Miniaturas e Ícones, sem programas pesados (nem ffmpeg, nem bibliotecas de imagem).
 * Lê só o que precisa através de `ler(inicio, fim)` (fim exclusivo):
 *  - fotografias JPEG: a miniatura que a câmara/telemóvel guarda no EXIF (uns KB no início do ficheiro);
 *  - Office (docx/xlsx/pptx…) e OpenDocument: a miniatura embutida (docProps/thumbnail.*, Thumbnails/thumbnail.png),
 *    lida do ZIP com pedidos parciais (diretório central no fim e só essa entrada);
 *  - texto (txt, md, csv, legendas…): uma «página» SVG com as primeiras linhas;
 *  - o resto (PDF, .doc antigos…) ou quando não há miniatura: um ícone SVG por tipo, com a cor do programa.
 */
const zlib = require('zlib');

const LIMITE_ENTRADA = 4 * 1024 * 1024;

// ---------------------------------------------------------------- EXIF
/** Miniatura JPEG do EXIF (IFD1), ou null. `b` = início do ficheiro (64 KB chegam quase sempre). */
function miniaturaExif(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return null;
    const marca = b[o + 1];
    if (marca === 0xda || marca === 0xd9) return null; // começou a imagem: não há EXIF
    const len = b.readUInt16BE(o + 2);
    if (marca === 0xe1 && b.slice(o + 4, o + 10).toString('latin1') === 'Exif\0\0') {
      const t = o + 10; // início do TIFF
      const fim = Math.min(b.length, o + 2 + len);
      try {
        const le = b.slice(t, t + 2).toString('latin1') === 'II';
        const u16 = (x) => (le ? b.readUInt16LE(x) : b.readUInt16BE(x));
        const u32 = (x) => (le ? b.readUInt32LE(x) : b.readUInt32BE(x));
        const ifd0 = t + u32(t + 4);
        const n0 = u16(ifd0);
        const ifd1Rel = u32(ifd0 + 2 + n0 * 12);
        if (!ifd1Rel) return null;
        const ifd1 = t + ifd1Rel;
        const n1 = u16(ifd1);
        let off = 0, tam = 0;
        for (let i = 0; i < n1; i++) {
          const e = ifd1 + 2 + i * 12;
          const tag = u16(e);
          if (tag === 0x0201) off = u32(e + 8);
          if (tag === 0x0202) tam = u32(e + 8);
        }
        if (!off || !tam || t + off + tam > fim) return null;
        const j = b.slice(t + off, t + off + tam);
        return j[0] === 0xff && j[1] === 0xd8 ? j : null;
      } catch { return null; }
    }
    o += 2 + len;
  }
  return null;
}

// ---------------------------------------------------------------- ZIP
/** Lê uma das entradas `nomes` (a primeira que existir) de um ZIP, só com pedidos parciais. */
async function lerEntradaZip(ler, tamanho, nomes) {
  const cauda = Math.min(tamanho, 66 * 1024);
  const fimB = await ler(tamanho - cauda, tamanho);
  let e = -1;
  for (let i = fimB.length - 22; i >= 0; i--) { if (fimB.readUInt32LE(i) === 0x06054b50) { e = i; break; } }
  if (e < 0) return null;
  const cdTam = fimB.readUInt32LE(e + 12), cdOff = fimB.readUInt32LE(e + 16);
  if (cdOff === 0xffffffff || cdTam > 8 * 1024 * 1024 || cdOff + cdTam > tamanho) return null;
  const cd = await ler(cdOff, cdOff + cdTam);
  const achadas = new Map();
  for (let o = 0; o + 46 <= cd.length && cd.readUInt32LE(o) === 0x02014b50;) {
    const metodo = cd.readUInt16LE(o + 10), comp = cd.readUInt32LE(o + 20), orig = cd.readUInt32LE(o + 24);
    const ln = cd.readUInt16LE(o + 28), lx = cd.readUInt16LE(o + 30), lc = cd.readUInt16LE(o + 32);
    const loc = cd.readUInt32LE(o + 42);
    const nome = cd.slice(o + 46, o + 46 + ln).toString('utf8');
    achadas.set(nome.toLowerCase(), { metodo, comp, orig, loc });
    o += 46 + ln + lx + lc;
  }
  for (const n of nomes) {
    const x = achadas.get(n.toLowerCase());
    if (!x || x.comp > LIMITE_ENTRADA || x.orig > LIMITE_ENTRADA) continue;
    const cab = await ler(x.loc, x.loc + 30);
    if (cab.length < 30 || cab.readUInt32LE(0) !== 0x04034b50) continue;
    const ini = x.loc + 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28);
    const dados = await ler(ini, ini + x.comp);
    try {
      if (x.metodo === 0) return { nome: n, dados };
      if (x.metodo === 8) return { nome: n, dados: zlib.inflateRawSync(dados) };
    } catch {}
  }
  return null;
}

// ---------------------------------------------------------------- SVG
const escXml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const CORES = [
  [/^(docx?|docm|dotx?|dotm|odt|ott|rtf)$/, '#2b579a'],
  [/^(xlsx?|xlsm|xlsb|xltx?|xltm|ods|ots|csv|tsv)$/, '#217346'],
  [/^(pptx?|pptm|pps|ppsx|ppsm|potx?|potm|odp|otp)$/, '#c43e1c'],
  [/^pdf$/, '#d93025'],
  [/^(srt|vtt|ass|ssa|sub|sbv)$/, '#7c3aed'],
  [/^(odg)$/, '#b45309'],
  [/^(jpe?g|png|gif|webp|bmp|svg|heic)$/, '#16a34a'],
];
function corDe(ext) { const c = CORES.find(([re]) => re.test(ext)); return c ? c[1] : '#64748b'; }
/** Ícone de página com a etiqueta do tipo (DOCX, PDF…) na cor do programa. */
function svgIcone(ext) {
  const e = String(ext || '').replace(/^\./, '').toLowerCase();
  const rot = escXml(e.toUpperCase().slice(0, 4) || '?');
  const cor = corDe(e);
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="150" viewBox="0 0 120 150">'
    + '<path d="M14 6h64l28 28v104a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V12a6 6 0 0 1 6-6z" fill="#f8fafc"/>'
    + '<path d="M78 6v22a6 6 0 0 0 6 6h22z" fill="#cbd5e1"/>'
    + '<g fill="#cbd5e1"><rect x="22" y="48" width="64" height="6" rx="3"/><rect x="22" y="62" width="76" height="6" rx="3"/><rect x="22" y="76" width="56" height="6" rx="3"/></g>'
    + '<rect x="8" y="98" width="104" height="34" rx="6" fill="' + cor + '"/>'
    + '<text x="60" y="122" font-family="Segoe UI,Arial,sans-serif" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">' + rot + '</text></svg>');
}
/** «Página» com as primeiras linhas de um ficheiro de texto. */
function svgTexto(texto, ext) {
  const linhas = String(texto).replace(/\r/g, '').replace(/\t/g, '  ').split('\n').slice(0, 14)
    .map((l) => (l.length > 30 ? l.slice(0, 29) + '…' : l));
  const cor = corDe(String(ext || '').replace(/^\./, '').toLowerCase());
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="150" viewBox="0 0 120 150">'
    + '<rect x="4" y="4" width="112" height="142" rx="6" fill="#f8fafc"/><rect x="4" y="4" width="112" height="5" rx="2" fill="' + cor + '"/>'
    + '<g font-family="Consolas,DejaVu Sans Mono,monospace" font-size="6.4" fill="#334155">'
    + linhas.map((l, i) => '<text x="10" y="' + (20 + i * 9) + '" xml:space="preserve">' + escXml(l) + '</text>').join('')
    + '</g></svg>');
}

const EXT_TEXTO = /^(txt|md|json|csv|tsv|srt|vtt|ass|ssa|sub|sbv|log|ini|xml|html?|css|js)$/;
const EXT_ZIP = /^(docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|ppsx|ppsm|potx|potm|odt|ods|odp|odg|ott|ots|otp)$/;
const EXT_IMAGEM_WEB = /^(jpe?g|png|gif|webp|bmp|svg)$/;
const MIME_IMAGEM = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
const IMAGEM_INTEIRA_MAX = 12 * 1024 * 1024; // sem miniatura EXIF, imagens até isto vão inteiras (o navegador guarda em cache)

/**
 * Miniatura de um ficheiro. Devolve { mime, dados } ou, para imagens sem miniatura própria, { inteira: true, mime }
 * (quem chama envia o ficheiro). Nunca lança.
 */
async function gerarMiniatura(nome, tamanho, ler) {
  const ext = (String(nome).match(/\.([^./]+)$/) || [, ''])[1].toLowerCase();
  try {
    if (EXT_IMAGEM_WEB.test(ext)) {
      if ((ext === 'jpg' || ext === 'jpeg') && tamanho > 256 * 1024) {
        const t = miniaturaExif(await ler(0, Math.min(tamanho, 128 * 1024)));
        if (t && t.length > 1024) return { mime: 'image/jpeg', dados: t };
      }
      if (tamanho <= IMAGEM_INTEIRA_MAX) return { inteira: true, mime: MIME_IMAGEM[ext] };
      return { mime: 'image/svg+xml', dados: svgIcone(ext) };
    }
    if (EXT_ZIP.test(ext)) {
      const z = await lerEntradaZip(ler, tamanho, ['docProps/thumbnail.jpeg', 'docProps/thumbnail.jpg', 'docProps/thumbnail.png', 'Thumbnails/thumbnail.png']);
      if (z && z.dados.length > 64) return { mime: /png$/i.test(z.nome) ? 'image/png' : 'image/jpeg', dados: z.dados };
      return { mime: 'image/svg+xml', dados: svgIcone(ext) };
    }
    if (EXT_TEXTO.test(ext)) {
      const b = await ler(0, Math.min(tamanho, 2048));
      let s = b.toString('utf8');
      if (b[0] === 0xff && b[1] === 0xfe) s = b.slice(2).toString('utf16le');
      s = s.replace(/^﻿/, '');
      if (!s.trim() || /[\u0000-\u0008\u000e-\u001f]/.test(s.slice(0, 400))) return { mime: 'image/svg+xml', dados: svgIcone(ext) };
      return { mime: 'image/svg+xml', dados: svgTexto(s, ext) };
    }
  } catch { /* cai no ícone */ }
  return { mime: 'image/svg+xml', dados: svgIcone(ext) };
}

// ---------------------------------------------------------------- vídeo (só com ffmpeg)
// Um fotograma reduzido (320 px), feito em segundo plano, um de cada vez, e guardado para sempre em
// dados/miniaturas (sobrevive a reinícios). Sem ffmpeg, ou com a opção desligada nas Definições, não há.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const video = { ligado: true, dir: '', ffmpeg: () => '', falhas: new Set() };
function configurarVideo(o = {}) {
  if (typeof o.ligado === 'boolean') video.ligado = o.ligado;
  if (o.dir) video.dir = o.dir;
  if (typeof o.ffmpeg === 'function') video.ffmpeg = o.ffmpeg;
}
function videoLigado() { return !!(video.ligado && video.dir && video.ffmpeg()); }
const ficheiroCache = (chave) => path.join(video.dir, crypto.createHash('sha1').update(chave).digest('hex').slice(0, 32) + '.jpg');
function miniaturaVideoEmCache(chave) {
  try { const f = ficheiroCache(chave); return fs.statSync(f).size > 0 ? fs.readFileSync(f) : null; } catch { return null; }
}
function fotograma(ffmpeg, url, auth, seg, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve(null);
    const args = ['-hide_banner', '-loglevel', 'error'];
    // X-Teldra-Interno: o servidor sabe que é uma miniatura (não trava as miniaturas nem aparece nas transferências)
    if (/^https?:/i.test(url)) args.push('-headers', (auth ? `Authorization: ${auth}\r\n` : '') + 'X-Teldra-Interno: 1\r\n');
    args.push('-ss', String(seg), '-i', url, '-frames:v', '1', '-an', '-sn', '-vf', 'scale=320:-2', '-q:v', '5', '-c:v', 'mjpeg', '-f', 'image2', 'pipe:1');
    let p;
    try { p = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { return resolve(null); }
    const partes = [];
    const matar = () => { try { p.kill('SIGKILL'); } catch {} };
    const t = setTimeout(matar, 30000);
    if (signal) signal.addEventListener('abort', matar, { once: true });
    const fim = (b) => { clearTimeout(t); if (signal) signal.removeEventListener('abort', matar); resolve(b); };
    p.stdout.on('data', (d) => partes.push(d));
    p.on('error', () => fim(null));
    p.on('close', () => { const b = Buffer.concat(partes); fim(b.length > 200 && b[0] === 0xff && b[1] === 0xd8 ? b : null); });
  });
}
/**
 * Fotograma de um vídeo (Buffer JPEG) ou null. `url` é o endereço local do ficheiro; `auth`, o cabeçalho Authorization.
 * Quem chama trata da vez (src/fila-miniaturas.js, origem «video»); `signal` mata o ffmpeg se o painel desistir.
 */
async function miniaturaVideo(chave, url, auth, signal) {
  if (!videoLigado()) return null;
  const guardada = miniaturaVideoEmCache(chave);
  if (guardada) return guardada;
  if (video.falhas.has(chave)) return null;
  const ff = video.ffmpeg();
  // Aos 30 s (passa as entradas negras), senão aos 8 s, senão o 1.º fotograma (vídeos curtos).
  // Um JPEG muito pequeno é quase sempre um fotograma negro: tenta o seguinte e fica com o melhor.
  let b = null;
  for (const seg of [30, 8, 0]) {
    if (signal && signal.aborted) return null;
    const f = await fotograma(ff, url, auth, seg, signal);
    if (f && (!b || f.length > b.length)) b = f;
    if (b && b.length >= 1500) break;
  }
  if (signal && signal.aborted) return null; // desistiu: não conta como falha
  if (!b) { video.falhas.add(chave); return null; }
  try { fs.mkdirSync(video.dir, { recursive: true }); fs.writeFileSync(ficheiroCache(chave), b); } catch {}
  return b;
}

module.exports = { miniaturaVideoEmCache, gerarMiniatura, miniaturaExif, lerEntradaZip, svgIcone, svgTexto, configurarVideo, videoLigado, miniaturaVideo };
