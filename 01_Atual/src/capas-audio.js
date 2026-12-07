'use strict';
/**
 * Capa e etiquetas (título, artista, álbum) de ficheiros de música, sem ffmpeg.
 * Lê só o que precisa do ficheiro através de `ler(inicio, fim)` (fim exclusivo), que devolve um Buffer:
 *  - MP3: ID3v2 (APIC/PIC, TIT2/TPE1/TALB) e, se faltar, ID3v1 no fim;
 *  - M4A/MP4: moov > udta > meta > ilst (©nam, ©ART, ©alb, aART, covr);
 *  - FLAC: blocos VORBIS_COMMENT e PICTURE;
 *  - OGG (Vorbis/Opus): comentários, com METADATA_BLOCK_PICTURE ou COVERART.
 * Devolve { titulo, artista, album, capa: { mime, dados } | null }. Nunca lança: em caso de dúvida, devolve vazio.
 */

const LIMITE_TAG = 16 * 1024 * 1024; // nunca lê mais do que isto para etiquetas e capa

function vazio() { return { titulo: '', artista: '', album: '', capa: null }; }
function limpar(s) { return String(s || '').replace(/\u0000+$/g, '').replace(/\u0000/g, ' / ').trim(); }

function mimeDe(dados, sugerido) {
  if (!dados || dados.length < 4) return sugerido || 'image/jpeg';
  if (dados[0] === 0xff && dados[1] === 0xd8) return 'image/jpeg';
  if (dados[0] === 0x89 && dados[1] === 0x50 && dados[2] === 0x4e && dados[3] === 0x47) return 'image/png';
  if (dados.slice(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (dados.slice(0, 4).toString('latin1') === 'RIFF' && dados.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (dados[0] === 0x42 && dados[1] === 0x4d) return 'image/bmp';
  return sugerido && /^image\//.test(sugerido) ? sugerido : 'image/jpeg';
}

// ---------------------------------------------------------------- ID3
function textoId3(buf, enc) {
  if (!buf.length) return '';
  if (enc === 0) return buf.toString('latin1');
  if (enc === 3) return buf.toString('utf8');
  if (enc === 1) {
    if (buf[0] === 0xfe && buf[1] === 0xff) return trocarBytes(buf.slice(2)).toString('utf16le');
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
    return buf.toString('utf16le');
  }
  if (enc === 2) return trocarBytes(buf).toString('utf16le');
  return buf.toString('latin1');
}
function trocarBytes(b) { const c = Buffer.from(b.slice(0, b.length - (b.length % 2))); c.swap16(); return c; }
function semUnsync(b) {
  const out = Buffer.alloc(b.length);
  let j = 0;
  for (let i = 0; i < b.length; i++) { out[j++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0x00) i++; }
  return out.slice(0, j);
}
const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
/** Fim do texto (terminador 00, ou 00 00 alinhado em UTF-16). */
function fimTexto(b, o, enc) {
  if (enc === 1 || enc === 2) { for (let i = o; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i; return b.length; }
  const i = b.indexOf(0, o); return i < 0 ? b.length : i;
}

function analisarId3(tag) {
  const r = vazio();
  const ver = tag[3];
  const flags = tag[5];
  let corpo = tag.slice(10);
  if (ver < 4 && (flags & 0x80)) corpo = semUnsync(corpo);
  let o = 0;
  if (flags & 0x40) o = ver === 4 ? syncsafe(corpo, 0) : corpo.readUInt32BE(0) + 4;
  const capas = [];
  const curto = ver === 2;
  while (o + (curto ? 6 : 10) <= corpo.length) {
    const id = corpo.slice(o, o + (curto ? 3 : 4)).toString('latin1');
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    let tam, fflags = 0, ini;
    if (curto) { tam = corpo.readUIntBE(o + 3, 3); ini = o + 6; }
    else { tam = ver === 4 ? syncsafe(corpo, o + 4) : corpo.readUInt32BE(o + 4); fflags = corpo.readUInt16BE(o + 8); ini = o + 10; }
    if (tam <= 0 || ini + tam > corpo.length) break;
    let d = corpo.slice(ini, ini + tam);
    o = ini + tam;
    if (ver === 4) {
      if (fflags & 0x0001) d = d.slice(4); // tamanho original à frente
      if (fflags & 0x0002) d = semUnsync(d);
      if (fflags & 0x000c) continue; // comprimido ou cifrado: ignora
    } else if (ver === 3 && (fflags & 0x00c0)) continue;
    const enc = d[0];
    const texto = () => limpar(textoId3(d.slice(1), enc));
    switch (id) {
      case 'TIT2': case 'TT2': r.titulo = r.titulo || texto(); break;
      case 'TPE1': case 'TP1': r.artista = r.artista || texto(); break;
      case 'TPE2': case 'TP2': r._artistaAlbum = r._artistaAlbum || texto(); break;
      case 'TALB': case 'TAL': r.album = r.album || texto(); break;
      case 'APIC': {
        const fm = d.indexOf(0, 1); if (fm < 0) break;
        const mime = d.slice(1, fm).toString('latin1').toLowerCase();
        const tipo = d[fm + 1];
        const fd = fimTexto(d, fm + 2, enc);
        const dados = d.slice(fd + (enc === 1 || enc === 2 ? 2 : 1));
        if (dados.length > 16) capas.push({ tipo, mime: mimeDe(dados, mime.includes('/') ? mime : 'image/' + mime), dados });
        break;
      }
      case 'PIC': {
        const fmt = d.slice(1, 4).toString('latin1').toUpperCase();
        const tipo = d[4];
        const fd = fimTexto(d, 5, enc);
        const dados = d.slice(fd + (enc === 1 || enc === 2 ? 2 : 1));
        if (dados.length > 16) capas.push({ tipo, mime: mimeDe(dados, fmt === 'PNG' ? 'image/png' : 'image/jpeg'), dados });
        break;
      }
      default: break;
    }
  }
  r.capa = escolherCapa(capas);
  return r;
}
function escolherCapa(capas) {
  if (!capas.length) return null;
  const c = capas.find((x) => x.tipo === 3) || capas.find((x) => x.tipo === 0) || capas[0];
  return { mime: c.mime, dados: c.dados };
}
function analisarId3v1(b) {
  const r = vazio();
  if (!b || b.length < 128 || b.slice(0, 3).toString('latin1') !== 'TAG') return r;
  const t = (i, n) => limpar(b.slice(i, i + n).toString('latin1').replace(/\u0000.*$/, ''));
  r.titulo = t(3, 30); r.artista = t(33, 30); r.album = t(63, 30);
  return r;
}

// ---------------------------------------------------------------- MP4
function caixas(b, ini = 0, fim = b.length) {
  const out = [];
  let o = ini;
  while (o + 8 <= fim) {
    let tam = b.readUInt32BE(o);
    const tipo = b.slice(o + 4, o + 8).toString('latin1');
    let cab = 8;
    if (tam === 1) { if (o + 16 > fim) break; tam = Number(b.readBigUInt64BE(o + 8)); cab = 16; }
    else if (tam === 0) tam = fim - o;
    if (tam < cab || o + tam > fim) break;
    out.push({ tipo, ini: o + cab, fim: o + tam });
    o += tam;
  }
  return out;
}
function analisarIlst(moov) {
  const r = vazio();
  const achar = (lista, t) => lista.find((x) => x.tipo === t);
  const udta = achar(caixas(moov), 'udta'); if (!udta) return r;
  const meta = achar(caixas(moov, udta.ini, udta.fim), 'meta'); if (!meta) return r;
  // meta é «full box» (4 bytes de versão), mas alguns ficheiros não o seguem
  let filhos = caixas(moov, meta.ini + 4, meta.fim);
  if (!achar(filhos, 'ilst')) filhos = caixas(moov, meta.ini, meta.fim);
  const ilst = achar(filhos, 'ilst'); if (!ilst) return r;
  for (const it of caixas(moov, ilst.ini, ilst.fim)) {
    const data = achar(caixas(moov, it.ini, it.fim), 'data');
    if (!data || data.fim - data.ini < 8) continue;
    const tipoDados = moov.readUInt32BE(data.ini) & 0xffffff;
    const val = moov.slice(data.ini + 8, data.fim);
    const txt = () => limpar(val.toString('utf8'));
    switch (it.tipo) {
      case '©nam': r.titulo = r.titulo || txt(); break;
      case '©ART': r.artista = r.artista || txt(); break;
      case 'aART': r._artistaAlbum = r._artistaAlbum || txt(); break;
      case '©alb': r.album = r.album || txt(); break;
      case 'covr': if (!r.capa && val.length > 16) r.capa = { mime: mimeDe(val, tipoDados === 14 ? 'image/png' : 'image/jpeg'), dados: val }; break;
      default: break;
    }
  }
  return r;
}
async function lerMp4(ler, tamanho) {
  let o = 0;
  for (let n = 0; n < 64 && o + 8 <= tamanho; n++) {
    const cab = await ler(o, Math.min(tamanho, o + 16));
    if (cab.length < 8) break;
    let tam = cab.readUInt32BE(0);
    const tipo = cab.slice(4, 8).toString('latin1');
    if (tam === 1 && cab.length >= 16) tam = Number(cab.readBigUInt64BE(8));
    else if (tam === 0) tam = tamanho - o;
    if (tam < 8) break;
    if (tipo === 'moov') {
      if (tam > LIMITE_TAG * 2) return vazio();
      const moov = await ler(o, o + tam);
      const c = caixas(moov)[0];
      return analisarIlst(moov.slice(c ? c.ini : 8, c ? c.fim : moov.length));
    }
    o += tam;
  }
  return vazio();
}

// ---------------------------------------------------------------- Vorbis comment / FLAC
function lerImagemFlac(b) {
  try {
    let o = 0;
    const tipo = b.readUInt32BE(o); o += 4;
    const lm = b.readUInt32BE(o); o += 4;
    const mime = b.slice(o, o + lm).toString('latin1'); o += lm;
    const ld = b.readUInt32BE(o); o += 4 + ld;
    o += 16;
    const len = b.readUInt32BE(o); o += 4;
    const dados = b.slice(o, o + len);
    return dados.length > 16 ? { tipo, mime: mimeDe(dados, mime), dados } : null;
  } catch { return null; }
}
function analisarComentarios(b, r, capas) {
  try {
    let o = 0;
    const lv = b.readUInt32LE(o); o += 4 + lv;
    const n = b.readUInt32LE(o); o += 4;
    for (let i = 0; i < n && o + 4 <= b.length; i++) {
      const l = b.readUInt32LE(o); o += 4;
      if (o + l > b.length) break;
      const s = b.slice(o, o + l).toString('utf8'); o += l;
      const eq = s.indexOf('='); if (eq < 0) continue;
      const k = s.slice(0, eq).toUpperCase(), v = s.slice(eq + 1);
      if (k === 'TITLE') r.titulo = r.titulo || limpar(v);
      else if (k === 'ARTIST') r.artista = r.artista || limpar(v);
      else if (k === 'ALBUMARTIST' || k === 'ALBUM ARTIST') r._artistaAlbum = r._artistaAlbum || limpar(v);
      else if (k === 'ALBUM') r.album = r.album || limpar(v);
      else if (k === 'METADATA_BLOCK_PICTURE') { const c = lerImagemFlac(Buffer.from(v, 'base64')); if (c) capas.push(c); }
      else if (k === 'COVERART') { const d = Buffer.from(v, 'base64'); if (d.length > 16) capas.push({ tipo: 3, mime: mimeDe(d), dados: d }); }
    }
  } catch {}
}
async function lerFlac(ler, tamanho, inicio = 0) {
  const r = vazio(); const capas = [];
  let o = inicio + 4;
  for (let n = 0; n < 128 && o + 4 <= tamanho; n++) {
    const cab = await ler(o, o + 4);
    if (cab.length < 4) break;
    const ultimo = cab[0] & 0x80, tipo = cab[0] & 0x7f, len = cab.readUIntBE(1, 3);
    if ((tipo === 4 || tipo === 6) && len <= LIMITE_TAG) {
      const d = await ler(o + 4, o + 4 + len);
      if (tipo === 4) analisarComentarios(d, r, capas);
      else { const c = lerImagemFlac(d); if (c) capas.push(c); }
    }
    o += 4 + len;
    if (ultimo) break;
  }
  r.capa = escolherCapa(capas);
  return r;
}

// ---------------------------------------------------------------- OGG
/** Junta os primeiros pacotes de um OGG (até ao 2.º, o dos comentários). */
function pacotesOgg(b, max = 2) {
  const pacotes = []; let atual = [];
  let o = 0;
  while (o + 27 <= b.length && pacotes.length < max) {
    if (b.slice(o, o + 4).toString('latin1') !== 'OggS') return { pacotes, completo: false };
    const nseg = b[o + 26];
    if (o + 27 + nseg > b.length) return { pacotes, completo: false };
    const tabela = b.slice(o + 27, o + 27 + nseg);
    let p = o + 27 + nseg;
    for (const t of tabela) {
      if (p + t > b.length) return { pacotes, completo: false };
      atual.push(b.slice(p, p + t)); p += t;
      if (t < 255) { pacotes.push(Buffer.concat(atual)); atual = []; if (pacotes.length >= max) break; }
    }
    o = p;
  }
  return { pacotes, completo: pacotes.length >= max };
}
async function lerOgg(ler, tamanho) {
  let n = 256 * 1024;
  for (;;) {
    const b = await ler(0, Math.min(tamanho, n));
    const { pacotes, completo } = pacotesOgg(b);
    if (completo) {
      const c = pacotes[1];
      const r = vazio(); const capas = [];
      if (c.slice(0, 7).toString('latin1') === '\u0003vorbis') analisarComentarios(c.slice(7), r, capas);
      else if (c.slice(0, 8).toString('latin1') === 'OpusTags') analisarComentarios(c.slice(8), r, capas);
      r.capa = escolherCapa(capas);
      return r;
    }
    if (n >= tamanho || n >= LIMITE_TAG) return vazio();
    n *= 4;
  }
}

// ---------------------------------------------------------------- entrada
async function lerEtiquetasAudio(ler, tamanho) {
  let r = vazio();
  try {
    const cab = await ler(0, Math.min(tamanho, 12));
    const s4 = cab.slice(0, 4).toString('latin1');
    if (cab.slice(0, 3).toString('latin1') === 'ID3') {
      const tam = syncsafe(cab, 6) + 10 + ((cab[5] & 0x10) ? 10 : 0);
      if (tam <= LIMITE_TAG) {
        const tag = await ler(0, Math.min(tamanho, tam));
        r = analisarId3(tag);
        // FLAC com ID3 à frente (raro)
        if (!r.titulo && !r.capa && tam + 4 <= tamanho) {
          const s = (await ler(tam, tam + 4)).toString('latin1');
          if (s === 'fLaC') r = await lerFlac(ler, tamanho, tam);
        }
      }
    } else if (s4 === 'fLaC') r = await lerFlac(ler, tamanho);
    else if (s4 === 'OggS') r = await lerOgg(ler, tamanho);
    else if (cab.slice(4, 8).toString('latin1') === 'ftyp') r = await lerMp4(ler, tamanho);
    if ((!r.titulo || !r.artista || !r.album) && tamanho > 128 && !['fLaC', 'OggS'].includes(s4) && cab.slice(4, 8).toString('latin1') !== 'ftyp') {
      const v1 = analisarId3v1(await ler(tamanho - 128, tamanho));
      r.titulo = r.titulo || v1.titulo; r.artista = r.artista || v1.artista; r.album = r.album || v1.album;
    }
  } catch { /* fica o que se leu */ }
  if (!r.artista && r._artistaAlbum) r.artista = r._artistaAlbum;
  delete r._artistaAlbum;
  return r;
}

/** Nomes de imagens de capa numa pasta, por ordem de preferência. */
const NOMES_CAPA_PASTA = ['cover', 'folder', 'front', 'album', 'albumart', 'albumartsmall', 'capa'];
function capaDaPasta(nomes) {
  const cands = nomes.filter((n) => /\.(jpe?g|png|webp|gif)$/i.test(n));
  for (const base of NOMES_CAPA_PASTA) {
    const f = cands.find((n) => n.replace(/\.[^.]+$/, '').toLowerCase() === base);
    if (f) return f;
  }
  return cands.find((n) => /^albumart_\{.*\}_large\.jpe?g$/i.test(n)) || null;
}

module.exports = { lerEtiquetasAudio, capaDaPasta, analisarId3, pacotesOgg };
