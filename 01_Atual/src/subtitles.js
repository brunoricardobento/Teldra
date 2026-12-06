'use strict';
/**
 * Motor de legendas multi-formato → WebVTT (text/vtt; charset=utf-8).
 * Suporta: .vtt, .srt, .ass, .ssa, .sub (MicroDVD e SubViewer texto), .sbv.
 * Deteta também legendas bitmap VobSub (.idx + .sub binário) e encoding automático
 * (UTF-8, UTF-16LE/BE, Windows-1252/Latin-1 para acentos portugueses).
 */
const path = require('path');

const SUB_EXTS = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub', '.sbv', '.idx']);
const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v', '.3gp']);

function ehLegenda(nome) {
  return SUB_EXTS.has(path.extname(String(nome || '')).toLowerCase());
}
function ehVideo(nome) {
  return VIDEO_EXTS.has(path.extname(String(nome || '')).toLowerCase());
}

/** Deteta se um Buffer `.sub` é VobSub binário (DVD MPEG-PS pack 00 00 01 BA) em vez de texto. */
function ehVobSubBinario(buf) {
  if (!buf || buf.length < 4) return false;
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0xba) return true;
  // Verifica excesso de bytes nulos fora de UTF-16
  if (!(buf[0] === 0xff && buf[1] === 0xfe) && !(buf[0] === 0xfe && buf[1] === 0xff)) {
    let zeros = 0;
    const n = Math.min(buf.length, 512);
    for (let i = 0; i < n; i++) if (buf[i] === 0) zeros++;
    if (zeros > n * 0.2) return true;
  }
  return false;
}

/** Decodifica Buffer de legenda preservando acentos PT (UTF-8 BOM, UTF-16LE/BE, UTF-8 estrito, fallback Windows-1252). */
function decodificarTextoLegenda(buf) {
  if (!buf || !buf.length) return '';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  // Tenta UTF-8 estrito (TextDecoder fatal) — se falhar, cai para Windows-1252 (muito comum em .srt PT!)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(buf);
    } catch {
      return buf.toString('latin1');
    }
  }
}

function fmtVttTime(ms) {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  const p2 = (n) => String(n).padStart(2, '0');
  const p3 = (n) => String(n).padStart(3, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}.${p3(rem)}`;
}

function parseHmsMs(str) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[.,:](\d{1,3})$/.exec(String(str || '').trim());
  if (!m) {
    const m2 = /^(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(String(str || '').trim());
    if (!m2) return null;
    const ms2 = m2[3].length === 1 ? Number(m2[3]) * 100 : m2[3].length === 2 ? Number(m2[3]) * 10 : Number(m2[3]);
    return (Number(m2[1]) * 60 + Number(m2[2])) * 1000 + ms2;
  }
  const ms = m[4].length === 1 ? Number(m[4]) * 100 : m[4].length === 2 ? Number(m[4]) * 10 : Number(m[4]);
  return ((Number(m[1]) * 3600) + (Number(m[2]) * 60) + Number(m[3])) * 1000 + ms;
}

function aplicarOffset(cues, offsetMs) {
  if (!offsetMs) return cues;
  return cues.map((c) => ({
    start: Math.max(0, c.start + offsetMs),
    end: Math.max(0, c.end + offsetMs),
    text: c.text,
  })).filter((c) => c.end > c.start);
}

function renderVtt(cues) {
  const lines = ['WEBVTT', ''];
  for (const c of cues) {
    if (!c.text || !c.text.trim()) continue;
    lines.push(`${fmtVttTime(c.start)} --> ${fmtVttTime(c.end)}`);
    lines.push(c.text.trim());
    lines.push('');
  }
  return lines.join('\n');
}

function parseSrtOrVtt(txt) {
  const clean = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = clean.split(/\n{2,}/);
  const cues = [];
  for (const b of blocks) {
    const ls = b.split('\n').map((l) => l.trimEnd());
    let ti = ls.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const m = /^([0-9:.,]+)\s*-->\s*([0-9:.,]+)/.exec(ls[ti].trim());
    if (!m) continue;
    const start = parseHmsMs(m[1]);
    const end = parseHmsMs(m[2]);
    if (start === null || end === null) continue;
    const text = ls.slice(ti + 1).join('\n')
      .replace(/\{\\[^}]*\}/g, '') // remove eventuais tags ASS em SRT
      .trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

function parseAssSsa(txt) {
  const ls = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let inEvents = false;
  let format = null;
  const cues = [];
  for (const raw of ls) {
    const line = raw.trim();
    if (/^\[events\]$/i.test(line)) { inEvents = true; continue; }
    if (line.startsWith('[') && line.endsWith(']')) { inEvents = false; continue; }
    if (!inEvents) continue;
    if (/^format:/i.test(line)) {
      format = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
      continue;
    }
    if (/^dialogue:/i.test(line)) {
      const cols = format || ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
      const textIdx = cols.indexOf('text');
      const startIdx = cols.indexOf('start');
      const endIdx = cols.indexOf('end');
      if (textIdx < 0 || startIdx < 0 || endIdx < 0) continue;
      const body = line.slice(9).trim();
      const parts = [];
      let cur = 0;
      for (let i = 0; i < textIdx; i++) {
        const comma = body.indexOf(',', cur);
        if (comma < 0) break;
        parts.push(body.slice(cur, comma).trim());
        cur = comma + 1;
      }
      parts.push(body.slice(cur));
      const start = parseHmsMs(parts[startIdx]);
      const end = parseHmsMs(parts[endIdx]);
      if (start === null || end === null) continue;
      const text = String(parts[textIdx] || '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N|\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (text) cues.push({ start, end, text });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function parseMicroDvd(txt, fps = 23.976) {
  const ls = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const cues = [];
  let rate = Number(fps) > 0 ? Number(fps) : 23.976;
  for (const raw of ls) {
    const m = /^\{(\d+)\}\{(\d+)\}(.*)$/.exec(raw.trim());
    if (!m) continue;
    const f1 = Number(m[1]), f2 = Number(m[2]);
    // Linha especial de FPS no MicroDVD: {1}{1}25.000
    if (f1 <= 1 && f2 <= 1 && /^\d+(\.\d+)?$/.test(m[3].trim())) {
      const detected = Number(m[3].trim());
      if (detected >= 15 && detected <= 120) { rate = detected; continue; }
    }
    const text = m[3]
      .replace(/\{[^}]*\}/g, '')
      .replace(/\|/g, '\n')
      .trim();
    if (text) cues.push({ start: (f1 / rate) * 1000, end: (f2 / rate) * 1000, text });
  }
  return cues;
}

function parseSubViewer(txt) {
  const clean = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = clean.split(/\n{2,}/);
  const cues = [];
  for (const b of blocks) {
    const ls = b.split('\n');
    const ti = ls.findIndex((l) => /^\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}\s*,\s*\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}/.test(l.trim()));
    if (ti < 0) continue;
    const [a, e] = ls[ti].trim().split(',');
    const start = parseHmsMs(a), end = parseHmsMs(e);
    if (start === null || end === null) continue;
    const text = ls.slice(ti + 1).join('\n').replace(/\[br\]/gi, '\n').trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

function parseSbv(txt) {
  const clean = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = clean.split(/\n{2,}/);
  const cues = [];
  for (const b of blocks) {
    const ls = b.split('\n');
    const m = /^(\d{1,2}:\d{2}:\d{2}\.\d{3})\s*,\s*(\d{1,2}:\d{2}:\d{2}\.\d{3})$/.exec((ls[0] || '').trim());
    if (!m) continue;
    const start = parseHmsMs(m[1]), end = parseHmsMs(m[2]);
    if (start === null || end === null) continue;
    const text = ls.slice(1).join('\n').trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

function parseIdxInfo(txt) {
  const langs = [];
  const ls = txt.replace(/\r\n/g, '\n').split('\n');
  for (const l of ls) {
    const m = /^id:\s*([a-zA-Z_-]+),\s*index:\s*(\d+)/i.exec(l.trim());
    if (m) langs.push({ lang: m[1], index: Number(m[2]) });
  }
  return { bitmap: true, format: 'vobsub', tracks: langs };
}

/**
 * Converte um Buffer de legenda de qualquer formato suportado para WebVTT.
 * Retorna `{ ok: true, vtt, format, count }` ou `{ ok: false, bitmap: true, format, info }`.
 */
function converterParaVtt(buf, fileName, { fps = 23.976, offsetMs = 0 } = {}) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.idx') {
    const txt = decodificarTextoLegenda(buf);
    return { ok: false, bitmap: true, ...parseIdxInfo(txt) };
  }
  if (ext === '.sub' && ehVobSubBinario(buf)) {
    return {
      ok: false,
      bitmap: true,
      format: 'vobsub',
      message: 'Legenda VobSub (.idx/.sub bitmap de DVD): para ver legendas de imagem use VLC/MPV diretamente pelo disco virtual montado.',
    };
  }
  const txt = decodificarTextoLegenda(buf);
  let cues = [];
  let format = ext.slice(1) || 'srt';
  if (ext === '.vtt' || ext === '.srt') {
    cues = parseSrtOrVtt(txt);
  } else if (ext === '.ass' || ext === '.ssa') {
    cues = parseAssSsa(txt);
  } else if (ext === '.sbv') {
    cues = parseSbv(txt);
  } else if (ext === '.sub') {
    if (/^\s*\{\d+\}\{\d+\}/m.test(txt)) {
      format = 'microdvd';
      cues = parseMicroDvd(txt, fps);
    } else {
      format = 'subviewer';
      cues = parseSubViewer(txt);
    }
  } else {
    cues = parseSrtOrVtt(txt);
  }
  cues = aplicarOffset(cues, Number(offsetMs) || 0);
  return { ok: true, vtt: renderVtt(cues), format, count: cues.length };
}

module.exports = {
  SUB_EXTS, VIDEO_EXTS, ehLegenda, ehVideo, ehVobSubBinario,
  decodificarTextoLegenda, converterParaVtt, fmtVttTime,
};
