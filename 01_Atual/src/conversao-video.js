'use strict';
/**
 * Vídeos que o Chromecast, as TVs e os telemóveis não conseguem mostrar (Xvid/DivX em
 * .avi, WMV, MPEG-2…): deteção com o ffprobe e conversão para MP4 (H.264 + AAC) com o
 * ffmpeg, antes de enviar (pergunta no painel) ou depois («Converter para MP4»).
 *
 * Sem ffmpeg/ffprobe (ex.: PCs fracos sem o componente) não se pergunta nada e os
 * ficheiros vão como estão.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { encontrarFerramentaMedia } = require('./media-subs');

const EXT_VIDEO = new Set(['avi', 'divx', 'xvid', 'wmv', 'asf', 'flv', 'mpg', 'mpeg', 'vob', 'rm', 'rmvb', '3gp', 'ts', 'm2ts', 'mts', 'ogv', 'mkv', 'mp4', 'm4v', 'mov', 'webm']);
// Recetor do Chromecast (incluindo o v2): imagem H.264 (até High@4.1, 8 bits) ou VP8; som AAC, MP3, Opus, Vorbis, FLAC.
const VIDEO_OK = new Set(['h264', 'vp8']);
const AUDIO_OK = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const CONTENTOR_OK = new Set(['mp4', 'm4v', 'webm', 'mkv', 'mov']);
const NOMES_CODEC = {
  mpeg4: 'Xvid/DivX (MPEG-4 Part 2)', msmpeg4v3: 'DivX 3', msmpeg4v2: 'MS-MPEG4', wmv1: 'WMV', wmv2: 'WMV', wmv3: 'WMV 9', vc1: 'VC-1',
  mpeg2video: 'MPEG-2', mpeg1video: 'MPEG-1', h263: 'H.263', flv1: 'Flash Video', rv40: 'RealVideo', rv30: 'RealVideo',
  hevc: 'H.265/HEVC', vp9: 'VP9', av1: 'AV1', theora: 'Theora', h264: 'H.264',
};

let preferencia = 'perguntar'; // perguntar | converter | assim
let aoMudarPreferencia = null;
function configurar({ preferencia: p, aoMudar } = {}) {
  if (['perguntar', 'converter', 'assim'].includes(p)) preferencia = p;
  if (typeof aoMudar === 'function') aoMudarPreferencia = aoMudar;
}
function obterPreferencia() { return preferencia; }
function definirPreferencia(p) {
  if (!['perguntar', 'converter', 'assim'].includes(p)) return;
  preferencia = p;
  if (aoMudarPreferencia) try { aoMudarPreferencia(p); } catch {}
}

// Ficar com o MP4 convertido neste PC: 'apagar' (por omissão) ou 'pasta' (cópia numa pasta
// escolhida, com as mesmas subpastas da nuvem), para não ter de o baixar outra vez.
// Nome em inglês (pastas criadas pelo Teldra são em inglês). Quem já tem a antiga «Teldra convertidos»
// (e ainda não a nova) continua a usá-la, para não partir as cópias em duas pastas.
const PASTA_MP4_NOVA = path.join(os.homedir(), 'Videos', 'Teldra converted');
const PASTA_MP4_ANTIGA = path.join(os.homedir(), 'Videos', 'Teldra convertidos');
const PASTA_MP4_PADRAO = (() => { try { return fs.existsSync(PASTA_MP4_ANTIGA) && !fs.existsSync(PASTA_MP4_NOVA) ? PASTA_MP4_ANTIGA : PASTA_MP4_NOVA; } catch { return PASTA_MP4_NOVA; } })();
let guardarMp4 = 'apagar';
let pastaMp4 = '';
let aoMudarGuardar = null;
function configurarGuardar({ modo, pasta, aoMudar } = {}) {
  if (['apagar', 'pasta'].includes(modo)) guardarMp4 = modo;
  if (typeof pasta === 'string') pastaMp4 = pasta.trim();
  if (typeof aoMudar === 'function') aoMudarGuardar = aoMudar;
}
function obterGuardar() { return { modo: guardarMp4, pasta: pastaMp4 || PASTA_MP4_PADRAO, padrao: PASTA_MP4_PADRAO }; }
function definirGuardar({ modo, pasta } = {}) {
  if (['apagar', 'pasta'].includes(modo)) guardarMp4 = modo;
  if (typeof pasta === 'string') pastaMp4 = pasta.trim() === PASTA_MP4_PADRAO ? '' : pasta.trim();
  if (aoMudarGuardar) try { aoMudarGuardar({ modo: guardarMp4, pasta: pastaMp4 }); } catch {}
}

const INVALIDOS = /[<>:"|?*\x00-\x1f]/g;
/**
 * Move o MP4 convertido para a pasta escolhida, em <pasta>/<pastas da nuvem>/<nome>.mp4.
 * Se já existir um ficheiro com esse nome, junta « (2)», « (3)»… Devolve o caminho final.
 */
function guardarCopia(mp4, destinoNuvem, pasta = obterGuardar().pasta) {
  const partes = String(destinoNuvem || '').split('/').filter(Boolean)
    .map((x) => x.replace(INVALIDOS, '_').replace(/[. ]+$/, '') || '_');
  const nome = partes.pop() || path.basename(mp4);
  const dir = path.join(pasta, ...partes);
  fs.mkdirSync(dir, { recursive: true });
  const base = nome.replace(/\.[^.]+$/, '');
  const extensao = path.extname(nome) || '.mp4';
  let alvo = path.join(dir, nome);
  for (let i = 2; fs.existsSync(alvo); i++) alvo = path.join(dir, `${base} (${i})${extensao}`);
  try { fs.renameSync(mp4, alvo); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(mp4, alvo);
    try { fs.rmSync(mp4, { force: true }); } catch {}
  }
  return alvo;
}

function ext(nome) { return String(nome || '').split('.').pop().toLowerCase(); }
function ehVideoPeloNome(nome) { return EXT_VIDEO.has(ext(nome)); }
function disponivel() { return !!(encontrarFerramentaMedia('ffprobe') && encontrarFerramentaMedia('ffmpeg')); }

/**
 * Decide se a TV consegue mostrar o vídeo, pelas faixas do ffprobe.
 * Devolve { compativel, motivo, video, audio, copiarAudio }.
 */
function avaliar(streams, nome) {
  const v = (streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = (streams || []).filter((s) => s.codec_type === 'audio');
  if (!v) return { compativel: true, motivo: '', video: null, audio: a.map((x) => x.codec_name) };
  const codec = String(v.codec_name || '').toLowerCase();
  const audio = a.map((x) => String(x.codec_name || '').toLowerCase());
  const problemas = [];
  if (!VIDEO_OK.has(codec)) problemas.push(NOMES_CODEC[codec] || codec || 'desconhecido');
  else if (codec === 'h264') {
    const prof = String(v.profile || '').toLowerCase();
    if (/high 10|4:2:2|4:4:4/.test(prof) || /10le|12le/.test(String(v.pix_fmt || ''))) problemas.push('H.264 10 bits');
    else if (Number(v.level) > 42) problemas.push('H.264 nível ' + (Number(v.level) / 10));
  }
  if (!CONTENTOR_OK.has(ext(nome)) && !problemas.length) problemas.push('contentor .' + ext(nome));
  const copiarAudio = audio.length > 0 && ['aac', 'mp3'].includes(audio[0]);
  return { compativel: problemas.length === 0, motivo: problemas.join(', '), video: codec, audio, copiarAudio };
}

// ------------------------------------------------------- formato exato e tamanho estimado

const NOMES_CURTOS = {
  hevc: 'HEVC (H.265)', h264: 'H.264', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'Xvid/DivX', msmpeg4v3: 'DivX 3',
  msmpeg4v2: 'MS-MPEG4', wmv1: 'WMV', wmv2: 'WMV', wmv3: 'WMV 9', vc1: 'VC-1', mpeg2video: 'MPEG-2', mpeg1video: 'MPEG-1',
  h263: 'H.263', flv1: 'Flash Video', rv40: 'RealVideo', rv30: 'RealVideo', theora: 'Theora',
};
// Quanto o H.264 (com as definições da conversão) precisa a mais ou a menos do que o original, para a mesma qualidade
// (medido: HEVC 1,17 GB → MP4 1,44 GB com a placa gráfica).
const FATOR_H264 = { hevc: 1.25, av1: 1.4, vp9: 1.2, h264: 1.0, vp8: 1.0, mpeg4: 0.85, msmpeg4v3: 0.85, msmpeg4v2: 0.85,
  wmv1: 0.9, wmv2: 0.9, wmv3: 0.9, vc1: 0.9, mpeg2video: 0.6, mpeg1video: 0.7, h263: 0.9, flv1: 0.9, rv40: 0.9, rv30: 0.9, theora: 0.9 };
// Som típico de cada codec (bits/s), para separar o som da imagem no tamanho do original.
const SOM_BPS = { aac: 160e3, mp3: 192e3, opus: 128e3, vorbis: 160e3, ac3: 448e3, eac3: 640e3, dts: 1509e3, truehd: 3000e3, flac: 900e3, pcm_s16le: 1411e3 };
const COMPRIME_MELHOR = new Set(['hevc', 'av1', 'vp9']);

function bitsDe(pixFmt, profile, bitsRaw) {
  const b = Number(bitsRaw) || 0;
  if (b >= 10) return b;
  const m = /p(\d{2})(le|be)/.exec(String(pixFmt || ''));
  if (m) return Number(m[1]);
  if (/main 10|high 10/i.test(String(profile || ''))) return 10;
  return 8;
}

/**
 * Formato exato, sem palavras de nenhuma língua (para o painel traduzir à volta):
 * «HEVC (H.265) · 10 bits · 1080p · MKV».
 */
function descrever({ codec, pixFmt, profile, bitsRaw, altura, contentor }) {
  const c = String(codec || '').toLowerCase();
  const partes = [NOMES_CURTOS[c] || (c ? c.toUpperCase() : '?')];
  const bits = bitsDe(pixFmt, profile, bitsRaw);
  if (bits !== 8) partes.push(bits + ' bits');
  if (altura) partes.push((altura >= 2000 ? '4K' : altura + 'p'));
  if (contentor) partes.push(String(contentor).toUpperCase());
  return partes.join(' · ');
}

/**
 * Tamanho aproximado do MP4 depois da conversão (imagem H.264 com qualidade constante + som).
 * Devolve { bytes, maior, comprimeMelhor } ou null sem duração/tamanho.
 */
function estimarTamanho({ codec, altura, duracao, tamanho, audio = [], copiarAudio = false }) {
  const d = Number(duracao) || 0;
  const t = Number(tamanho) || 0;
  if (d <= 0 || t <= 0) return null;
  const c = String(codec || '').toLowerCase();
  const somOrig = audio.reduce((s, a) => s + (SOM_BPS[String(a).toLowerCase()] || 192e3), 0);
  const total = t * 8 / d;
  const imagemOrig = Math.max(total * 0.3, total - somOrig);
  let imagem = imagemOrig * (FATOR_H264[c] || 1.0);
  const h = Number(altura) || 1080;
  const teto = h <= 480 ? 2.5e6 : h <= 720 ? 5e6 : h <= 1080 ? 9e6 : h <= 1440 ? 16e6 : 30e6;
  // A qualidade constante não passa muito do que a resolução pede (mas o teto nunca encolhe abaixo do original).
  imagem = Math.min(imagem, Math.max(teto, imagemOrig));
  const som = audio.length === 0 ? 0 : (copiarAudio ? (SOM_BPS[String(audio[0]).toLowerCase()] || 160e3) : 192e3);
  const bytes = Math.round((imagem + som) * d / 8 * 1.01);
  return { bytes, maior: bytes > t * 1.05, comprimeMelhor: COMPRIME_MELHOR.has(c) };
}

function sondar(ficheiro) { return sondarDetalhe(ficheiro).then((r) => r.json); }
/** ffprobe com o motivo da falha (stderr, tempo esgotado, código de saída), para o registo. */
function sondarDetalhe(ficheiro, tempoMs = 30000) {
  const ffprobe = encontrarFerramentaMedia('ffprobe');
  if (!ffprobe) return Promise.resolve({ json: null, erro: 'sem ffprobe' });
  return new Promise((resolve) => {
    const cp = spawn(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', ficheiro], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = '', err = '', fim = false;
    const acabar = (r) => { if (!fim) { fim = true; clearTimeout(t); resolve(r); } };
    const t = setTimeout(() => { try { cp.kill(); } catch {} acabar({ json: null, erro: `sem resposta em ${Math.round(tempoMs / 1000)} s` }); }, tempoMs);
    cp.stdout.on('data', (d) => { buf += d.toString('utf8'); });
    cp.stderr.on('data', (d) => { if (err.length < 2000) err += d.toString('utf8'); });
    cp.on('exit', (code) => {
      let json = null; try { json = JSON.parse(buf); } catch {}
      const bom = json && Array.isArray(json.streams);
      acabar({ json, erro: bom ? '' : (err.trim().split(/\r?\n/).pop() || `código ${code}`) });
    });
    cp.on('error', (e) => acabar({ json: null, erro: e.message }));
  });
}

/** Junta a [info] o formato exato e a estimativa do MP4 (r.formato, r.estimativa). */
function completarInfo(r, streams, nome, tamanho) {
  const v = (streams || []).find((x) => x.codec_type === 'video' && !(x.disposition && x.disposition.attached_pic));
  if (!v) return r;
  r.formato = descrever({ codec: v.codec_name, pixFmt: v.pix_fmt, profile: v.profile, bitsRaw: v.bits_per_raw_sample, altura: v.height, contentor: ext(nome) });
  r.tamanho = tamanho || 0;
  r.estimativa = estimarTamanho({ codec: v.codec_name, altura: v.height, duracao: r.duracao, tamanho, audio: r.audio || [], copiarAudio: r.copiarAudio });
  return r;
}

/** Analisa um ficheiro local. Devolve null se não for vídeo ou não houver ffprobe. */
async function analisar(ficheiro, nome) {
  if (!ehVideoPeloNome(nome || ficheiro) || !disponivel()) return null;
  const j = await sondar(ficheiro);
  if (!j || !Array.isArray(j.streams)) return null;
  const r = avaliar(j.streams, nome || ficheiro);
  r.duracao = Number(j.format && j.format.duration) || 0;
  completarInfo(r, j.streams, nome || ficheiro, (() => { try { return fs.statSync(ficheiro).size; } catch { return 0; } })());
  return r;
}

// Codificadores H.264 por ordem de preferência: placa gráfica (rápido) e depois o processador.
let _codificadores = null;
function codificadores() {
  if (_codificadores) return _codificadores;
  const lista = [];
  try {
    const out = spawnSync(encontrarFerramentaMedia('ffmpeg'), ['-hide_banner', '-encoders'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).stdout || '';
    for (const c of ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox', 'h264_vaapi']) if (out.includes(' ' + c + ' ')) lista.push(c);
  } catch {}
  lista.push('libx264');
  _codificadores = lista;
  return lista;
}

function argsVideo(cod) {
  switch (cod) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '23', '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-global_quality', '23', '-profile:v', 'high', '-pix_fmt', 'nv12'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24', '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-q:v', '60', '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
    case 'h264_vaapi': return ['-vaapi_device', '/dev/dri/renderD128', '-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi', '-qp', '23'];
    default: return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p'];
  }
}

/** Versão leve (para streaming numa ligação lenta): ~5 Mbps, picos de 6, no máximo 1080p. */
function argsVideoLeve(cod) {
  const taxa = ['-b:v', '5M', '-maxrate', '6M', '-bufsize', '12M'];
  const escala = ['-vf', "scale='min(1920,iw)':-2"];
  switch (cod) {
    case 'h264_nvenc': return [...escala, '-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', ...taxa, '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return [...escala, '-c:v', 'h264_qsv', ...taxa, '-profile:v', 'high', '-pix_fmt', 'nv12'];
    case 'h264_amf': return [...escala, '-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', ...taxa, '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
    case 'h264_videotoolbox': return [...escala, '-c:v', 'h264_videotoolbox', ...taxa, '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
    case 'h264_vaapi': return ['-vaapi_device', '/dev/dri/renderD128', '-vf', "scale='min(1920,iw)':-2,format=nv12,hwupload", '-c:v', 'h264_vaapi', ...taxa];
    default: return [...escala, '-c:v', 'libx264', '-preset', 'veryfast', ...taxa, '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p'];
  }
}

// ---- Suspender/retomar o ffmpeg a meio (pausa da sincronização, pedido do Bruno 20/12) ----
// Windows: NtSuspendProcess/NtResumeProcess (ntdll) por PowerShell; Linux/macOS: SIGSTOP/SIGCONT.
const suspensos = new Set();
function sinalProcesso(cp, suspender) {
  if (!cp || !cp.pid || cp.exitCode != null) return Promise.resolve(false);
  if (process.platform !== 'win32') {
    try { process.kill(cp.pid, suspender ? 'SIGSTOP' : 'SIGCONT'); } catch { return Promise.resolve(false); }
    if (suspender) suspensos.add(cp); else suspensos.delete(cp);
    return Promise.resolve(true);
  }
  const fn = suspender ? 'NtSuspendProcess' : 'NtResumeProcess';
  const ps = 'Add-Type -Name N -Namespace T -MemberDefinition \'[DllImport("ntdll.dll")] public static extern int ' + fn + '(System.IntPtr h);\'; '
    + '$p = [System.Diagnostics.Process]::GetProcessById([int]$env:TELDRA_PID); [void][T.N]::' + fn + '($p.Handle)';
  return new Promise((resolve) => {
    const { execFile } = require('child_process');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true, timeout: 30000, env: { ...process.env, TELDRA_PID: String(cp.pid) } }, (e) => {
        if (!e) { if (suspender) suspensos.add(cp); else suspensos.delete(cp); }
        resolve(!e);
      });
  });
}
const suspenderFfmpeg = (cp) => sinalProcesso(cp, true);
const retomarFfmpeg = (cp) => sinalProcesso(cp, false);
// Se o Teldra fechar com uma conversão em pausa, o ffmpeg não pode ficar parado para sempre no sistema.
process.on('exit', () => { for (const cp of suspensos) { try { if (process.platform !== 'win32') process.kill(cp.pid, 'SIGCONT'); cp.kill('SIGKILL'); } catch {} } });

function correrFfmpeg(args, duracao, onProgresso, sinal, controlo) {
  return new Promise((resolve, reject) => {
    const cp = spawn(encontrarFerramentaMedia('ffmpeg'), args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    if (controlo) { controlo.cp = cp; if (controlo.pausado) sinalProcesso(cp, true); } // pausa pedida entre dois ffmpeg
    let erro = '';
    let resto = '';
    const parar = () => {
      // Um processo parado com SIGSTOP só recebe o SIGTERM depois de continuar.
      if (suspensos.has(cp) && process.platform !== 'win32') try { process.kill(cp.pid, 'SIGCONT'); } catch {}
      suspensos.delete(cp);
      try { cp.kill(); } catch {}
    };
    if (sinal) { if (sinal.aborted) parar(); else sinal.addEventListener('abort', parar, { once: true }); }
    cp.stdout.on('data', (d) => {
      resto += d.toString('utf8');
      const linhas = resto.split('\n'); resto = linhas.pop();
      for (const l of linhas) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(l.trim());
        if (m && duracao > 0 && onProgresso) onProgresso(Math.min(0.99, Number(m[1]) / 1e6 / duracao));
      }
    });
    cp.stderr.on('data', (d) => { erro = (erro + d.toString('utf8')).slice(-2000); });
    cp.on('error', reject);
    cp.on('exit', (code) => {
      suspensos.delete(cp);
      if (controlo && controlo.cp === cp) controlo.cp = null;
      if (sinal && sinal.aborted) return reject(Object.assign(new Error('Conversão cancelada'), { code: 'ECANCELED' }));
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg terminou com o código ${code}: ${erro.split('\n').filter(Boolean).slice(-2).join(' ')}`));
    });
  });
}

// ------------------------------------------- sincronização: MP4 nativo do Teldra

/** Formato nativo do Teldra (máxima compatibilidade com o painel e o Chromecast). */
const FORMATO_NATIVO = 'MP4 · H.264 8 bits + AAC';

/**
 * O que é preciso para o vídeo ficar no formato nativo do Teldra (MP4 com H.264 8 bits + AAC/MP3):
 *   'nada'      já é MP4 compatível;
 *   'remux'     a imagem já é H.264 compatível: só muda de contentor (segundos, sem perda);
 *   'converter' conversão completa da imagem (placa gráfica, se houver).
 * Devolve { acao, motivo, copiarAudio, video, audio }.
 */
function decidirMp4(streams, nome) {
  const r = avaliar(streams, nome);
  if (!r.video) return { ...r, acao: 'nada' };
  const e = ext(nome);
  const ehMp4 = e === 'mp4' || e === 'm4v';
  const somOk = !r.audio.length || ['aac', 'mp3'].includes(r.audio[0]);
  const imagemOk = r.video === 'h264' && (r.compativel || /^contentor /.test(r.motivo));
  if (imagemOk && ehMp4 && somOk) return { ...r, acao: 'nada', motivo: '' };
  if (imagemOk) return { ...r, acao: 'remux', motivo: r.compativel ? 'contentor .' + e : r.motivo };
  return { ...r, acao: 'converter' };
}

/** Analisa um ficheiro local para a sincronização. Devolve null se não for vídeo ou não houver ffprobe. */
async function analisarParaMp4(ficheiro, nome) {
  if (!ehVideoPeloNome(nome || ficheiro) || !disponivel()) return null;
  const j = await sondar(ficheiro);
  if (!j || !Array.isArray(j.streams)) return null;
  const r = decidirMp4(j.streams, nome || ficheiro);
  r.duracao = Number(j.format && j.format.duration) || 0;
  const tamanho = (() => { try { return fs.statSync(ficheiro).size; } catch { return 0; } })();
  completarInfo(r, j.streams, nome || ficheiro, tamanho);
  if (r.acao === 'remux') r.estimativa = { bytes: tamanho, maior: false, comprimeMelhor: false };
  return r;
}

/** Segundos que a conversão deve levar (aproximado): placa gráfica ~4× o tempo real, processador ~1,5×; mudar de contentor ~200 MB/s. */
function estimarSegundos(info) {
  if (!info || info.acao === 'nada') return 0;
  if (info.acao === 'remux') return Math.max(2, (info.tamanho || 0) / 200e6);
  const temPlaca = codificadores().some((c) => c !== 'libx264');
  return Math.max(5, (info.duracao || 0) / (temPlaca ? 4 : 1.5));
}

/**
 * Confirma que o MP4 ficou bem: tem imagem H.264 e a mesma duração do original (±1 %, no mínimo 2 s).
 * Devolve { ok, motivo }.
 */
async function verificarMp4(mp4, duracaoOriginal, { esperasMs = [3000, 10000] } = {}) {
  // Logo depois de o ffmpeg fechar o ficheiro, o antivírus ou o disco podem tê-lo ainda preso: uma leitura falhada
  // não chega para dar o MP4 como estragado (caso real de 17/12: The Ring (2002), que estava bom). Tenta mais 2 vezes.
  let r = await sondarDetalhe(mp4, 90000);
  for (const ms of esperasMs) {
    if (r.json && Array.isArray(r.json.streams)) break;
    await new Promise((ok) => setTimeout(ok, ms));
    r = await sondarDetalhe(mp4, 90000);
  }
  const j = r.json;
  if (!j || !Array.isArray(j.streams)) return { ok: false, motivo: 'o ffprobe não conseguiu ler o MP4', detalhe: r.erro || '' };
  const v = j.streams.find((s) => s.codec_type === 'video');
  if (!v || String(v.codec_name).toLowerCase() !== 'h264') return { ok: false, motivo: 'o MP4 não tem imagem H.264' };
  const d = Number(j.format && j.format.duration) || 0;
  const o = Number(duracaoOriginal) || 0;
  if (o > 0 && Math.abs(d - o) > Math.max(2, o * 0.01)) return { ok: false, motivo: `duração diferente (${Math.round(d)} s em vez de ${Math.round(o)} s)`, duracao: d, original: o };
  return { ok: true, motivo: '' };
}

// Nomes das pastas que o Teldra cria nos discos do utilizador: em inglês (pedido do Bruno, 17/12).
const PASTA_CONVERSAO = '.teldra-converting';
// Discos sem Reciclagem (pens, cartões SD, discos de rede): o original vai para esta pasta na raiz do disco.
const PASTA_ORIGINAIS = 'Teldra - converted originals';
// MP4 que chumbaram na verificação: ficam aqui (na raiz do disco do original) para o utilizador os ver e decidir.
const PASTA_COM_ERRO = '.teldra-with-errors';
// Nomes antigos (em português, até 17/12): continuam reconhecidos e passam para os novos no arranque.
const PASTAS_ANTIGAS = { '.teldra-conversao': PASTA_CONVERSAO, '.teldra-com-erro': PASTA_COM_ERRO, 'Teldra - originais convertidos': PASTA_ORIGINAIS };
const PASTAS_DO_TELDRA = new Set([PASTA_CONVERSAO, PASTA_ORIGINAIS, PASTA_COM_ERRO, ...Object.keys(PASTAS_ANTIGAS)]);
const NOMES_COM_ERRO = [PASTA_COM_ERRO, '.teldra-com-erro'];
// Pastas temporárias das conversões (só têm MP4 a meio: apagam-se inteiras). A última é a alternativa na pasta temporária do Teldra.
const NOMES_CONVERSAO = [PASTA_CONVERSAO, '.teldra-conversao', 'conversao-sincronizacao'];
/** true para as pastas do Teldra (nomes novos e antigos): nunca se sincronizam. */
function ehPastaDoTeldra(nome) { return PASTAS_DO_TELDRA.has(nome); }
/** Caminho com o nome antigo de uma pasta do Teldra trocado pelo novo (para caminhos guardados antes da mudança). */
function caminhoMigrado(p) {
  if (!p) return p;
  return String(p).split(/([\\/])/).map((seg) => (Object.prototype.hasOwnProperty.call(PASTAS_ANTIGAS, seg) ? PASTAS_ANTIGAS[seg] : seg)).join('');
}
const FOLGA_ESPACO = 512 * 1024 * 1024;

// Lixo que o Windows deixa numa pasta só por a ter aberto: não conta para «pasta com ficheiros».
const LIXO_PASTA = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);
function tirarSeVazia(dir) {
  let ents; try { ents = fs.readdirSync(dir); } catch { return false; }
  if (ents.some((n) => !LIXO_PASTA.has(n.toLowerCase()))) return false;
  try { for (const n of ents) fs.rmSync(path.join(dir, n), { force: true }); fs.rmdirSync(dir); return true; } catch { return false; }
}
/** Depois de um ficheiro sair de «.teldra-with-errors»: apaga as pastas que ficaram vazias, até à própria pasta. */
function podarComErro(ficheiro) {
  let dir = path.dirname(path.resolve(ficheiro));
  const partes = dir.split(path.sep);
  const i = Math.max(...NOMES_COM_ERRO.map((n) => partes.lastIndexOf(n)));
  if (i < 0) return;
  const raiz = partes.slice(0, i + 1).join(path.sep);
  while (dir.length >= raiz.length && tirarSeVazia(dir)) { if (dir === raiz) break; dir = path.dirname(dir); }
}
/** Apaga todas as pastas vazias dentro de <raiz>/.teldra-with-errors (e da antiga .teldra-com-erro; e ela própria, se ficar vazia). Nunca toca em ficheiros. */
function varrerVazias(dir) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of ents) if (d.isDirectory()) varrerVazias(path.join(dir, d.name));
  tirarSeVazia(dir);
}
function limparComErroVazias(raizDisco) {
  for (const n of NOMES_COM_ERRO) { const base = path.join(raizDisco, n); if (fs.existsSync(base)) varrerVazias(base); }
}

/**
 * Passa as pastas do Teldra com nomes antigos (português) para os nomes novos, na raiz de um disco.
 * «.teldra-conversao» só tem ficheiros temporários: é esvaziada. As outras mudam de nome; se a nova já
 * existir, os ficheiros passam um a um (nunca por cima de um que já lá esteja) e as pastas vazias saem.
 * Nunca apaga um ficheiro do utilizador. Devolve quantas pastas antigas tratou.
 */
function migrarPastasAntigas(raizDisco) {
  let n = 0;
  for (const [antigo, novo] of Object.entries(PASTAS_ANTIGAS)) {
    const de = path.join(raizDisco, antigo);
    let st; try { st = fs.statSync(de); } catch { continue; }
    if (!st.isDirectory()) continue;
    n++;
    if (novo === PASTA_CONVERSAO) { limparPastaConversao(de); continue; }
    const para = path.join(raizDisco, novo);
    if (!fs.existsSync(para)) { try { fs.renameSync(de, para); continue; } catch {} }
    const passar = (rel) => {
      let ents; try { ents = fs.readdirSync(path.join(de, rel), { withFileTypes: true }); } catch { return; }
      for (const d of ents) {
        const r = rel ? path.join(rel, d.name) : d.name;
        if (d.isDirectory()) passar(r);
        else if (d.isFile() && !fs.existsSync(path.join(para, r))) { try { moverFicheiro(path.join(de, r), path.join(para, r)); } catch {} }
      }
    };
    passar('');
    varrerVazias(de);
  }
  return n;
}

/** Raiz do disco (ponto de montagem) onde está [ficheiro]: sobe enquanto o dispositivo for o mesmo. */
function raizDoDisco(ficheiro) {
  let atual = path.resolve(path.dirname(ficheiro));
  let dev;
  try { dev = fs.statSync(atual).dev; } catch { return null; }
  for (;;) {
    const cima = path.dirname(atual);
    if (cima === atual) return atual;
    let st; try { st = fs.statSync(cima); } catch { return atual; }
    if (st.dev !== dev) return atual;
    atual = cima;
  }
}

function espacoLivre(pasta) {
  try { const s = fs.statfsSync(pasta); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

/**
 * Pasta temporária para converter [original]: «.teldra-converting» (oculta) na raiz do disco do original,
 * para o MP4 ficar no mesmo disco e chegar à pasta do original por um simples renomear.
 * Sem espaço (precisa de [bytesPrevistos] + 10 % + 512 MB) ou sem escrita nesse disco, devolve [alternativa]
 * (a pasta temporária do Teldra) com o motivo. Devolve { pasta, noDiscoDoOriginal, motivo }.
 */
function pastaTemporariaPara(original, bytesPrevistos, alternativa) {
  const raiz = raizDoDisco(original);
  const cair = (motivo) => { fs.mkdirSync(alternativa, { recursive: true }); return { pasta: alternativa, noDiscoDoOriginal: false, motivo }; };
  if (!raiz) return cair('não encontrei o disco do original');
  const pasta = path.join(raiz, PASTA_CONVERSAO);
  const precisa = Math.round((Number(bytesPrevistos) || 0) * 1.1) + FOLGA_ESPACO;
  const livre = espacoLivre(raiz);
  if (livre < precisa) return cair(`sem espaço no disco do original (${Math.round(livre / 1e9 * 10) / 10} GB livres)`);
  try {
    const nova = !fs.existsSync(pasta);
    fs.mkdirSync(pasta, { recursive: true });
    const sonda = path.join(pasta, '.escrita-' + crypto.randomBytes(3).toString('hex'));
    fs.writeFileSync(sonda, '');
    fs.rmSync(sonda, { force: true });
    if (nova && process.platform === 'win32') {
      try { require('child_process').execFile('attrib', ['+h', pasta], { windowsHide: true }, () => {}); } catch {}
    }
  } catch (e) { return cair('sem escrita no disco do original (' + (e.code || e.message) + ')'); }
  return { pasta, noDiscoDoOriginal: true, motivo: '' };
}

/** Apaga uma pasta «.teldra-converting» (ou a antiga «.teldra-conversao»; só com esse nome, por segurança). */
function limparPastaConversao(pasta) {
  if (!pasta || !NOMES_CONVERSAO.includes(path.basename(pasta))) return false;
  try { fs.rmSync(pasta, { recursive: true, force: true }); return true; } catch { return false; }
}

/** Move um ficheiro (renomear no mesmo disco; copiar e apagar entre discos). */
function moverFicheiro(de, para) {
  fs.mkdirSync(path.dirname(para), { recursive: true });
  try { fs.renameSync(de, para); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(de, para);
    try { fs.rmSync(de, { force: true }); } catch {}
  }
  return para;
}

/**
 * Manda um ficheiro do PC para a Reciclagem do sistema (Windows: Reciclagem; Linux: Lixo com o gio).
 * Nunca apaga de vez: se não conseguir, o ficheiro fica onde está e a promessa rejeita.
 */
const PRAZO_RECICLAGEM_MS = 180000;
const VIGIA_RECICLAGEM_MS = 5000;
function paraReciclagemDoPc(ficheiro) {
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    const fim = (e) => (e ? reject(e) : (fs.existsSync(ficheiro) ? reject(new Error('o ficheiro continua no sítio')) : resolve()));
    if (process.platform === 'win32') {
      // Caminho passado por variável de ambiente (sem problemas de aspas nem acentos). Só ASCII no script (PowerShell 5.1).
      // Só os discos fixos têm Reciclagem: numa pen, cartão SD ou disco de rede o Windows apagaria de vez sem
      // perguntar. Aí sai com o código 3 e o ficheiro fica intacto (quem chama decide o que fazer).
      const ps = 'try { $d = New-Object System.IO.DriveInfo([System.IO.Path]::GetPathRoot($env:TELDRA_RECICLAR)); if ($d.DriveType -ne \'Fixed\') { exit 3 } } catch { exit 3 }; '
        + 'Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:TELDRA_RECICLAR, \'OnlyErrorDialogs\', \'SendToRecycleBin\')';
      // spawn com stdio ignorado e prazo próprio: com execFile, uma janela do Windows aberta pelo DeleteFile (ficheiro em
      // uso, confirmação…) podia deixar a promessa por resolver para sempre e o envio da sincronização parado (caso real 15/12).
      const { spawn } = require('child_process');
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
        { windowsHide: true, stdio: 'ignore', env: { ...process.env, TELDRA_RECICLAR: ficheiro } });
      let acabou = false;
      // O Windows pode demorar mais de um minuto a responder com o ficheiro já na Reciclagem (Reciclagem grande
      // ou cheia num disco lento, ex.: o X: do Synology, 20/12: cinco avisos «não respondeu em 60 s» com os .avi
      // já fora da pasta). Por isso conta o que está no disco: o ficheiro saiu da pasta = feito. Só ao fim de
      // 3 min, com o ficheiro ainda lá, desiste (provavelmente há uma janela do Windows à espera de resposta).
      const inicio = Date.now();
      const vigia = setInterval(() => {
        if (acabou) return;
        const saiu = !fs.existsSync(ficheiro);
        if (!saiu && Date.now() - inicio < PRAZO_RECICLAGEM_MS) return;
        acabou = true;
        clearInterval(vigia);
        // Saiu da pasta: o PowerShell acaba sozinho (matá-lo agora podia deixar a Reciclagem sem o registo do ficheiro).
        if (saiu) return resolve();
        try { execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch {}
        reject(Object.assign(new Error(`o Windows não respondeu em ${Math.round(PRAZO_RECICLAGEM_MS / 1000)} s (pode ter aberto uma janela a pedir confirmação)`), { code: 'ETIMEDOUT' }));
      }, VIGIA_RECICLAGEM_MS);
      const prazo = vigia;
      p.on('error', (e) => { if (acabou) return; acabou = true; clearInterval(prazo); reject(e); });
      p.on('exit', (code) => {
        if (acabou) return; acabou = true; clearInterval(prazo);
        if (code === 3) return reject(Object.assign(new Error('este disco não tem Reciclagem'), { code: 'ESEMRECICLAGEM' }));
        fim(code ? new Error(`o PowerShell terminou com o código ${code}`) : null);
      });
    } else {
      execFile('gio', ['trash', ficheiro], { timeout: 60000 }, (e) => {
        if (e && e.code === 'ENOENT') return execFile('trash-put', [ficheiro], { timeout: 60000 }, (e2) => fim(e2));
        fim(e);
      });
    }
  });
}

/**
 * Converte [entrada] para MP4 (H.264 + AAC, ou o som copiado se já for AAC/MP3),
 * com as legendas de texto embutidas passadas para mov_text. Devolve o caminho do MP4.
 * Com remux, a imagem H.264 é copiada tal como está (só muda o contentor e, se preciso, o som).
 */
async function converter(entrada, info, { onProgresso, sinal, pastaTmp, leve = false, remux = false, onCodificador, controlo } = {}) {
  const saida = path.join(pastaTmp || path.dirname(entrada), 'conv-' + crypto.randomBytes(6).toString('hex') + '.mp4');
  const duracao = (info && info.duracao) || 0;
  let ultimoErro = null;
  const montar = (cod, legendas, copiarSom) => ['-hide_banner', '-nostdin', '-y', '-i', entrada,
    '-map', '0:v:0', '-map', '0:a?', ...(legendas ? ['-map', '0:s?'] : []),
    ...(remux ? ['-c:v', 'copy'] : leve ? argsVideoLeve(cod) : argsVideo(cod)),
    ...(copiarSom ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', leve ? '160k' : '192k', '-ac', '2']),
    ...(legendas ? ['-c:s', 'mov_text'] : ['-sn']),
    '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', saida];
  for (const cod of (remux ? ['copy'] : codificadores())) {
    // Primeiro com as legendas de texto embutidas; se não passarem para mov_text (imagens), sem elas.
    if (onCodificador) try { onCodificador(cod); } catch {}
    // Som copiado que o MP4 não aceita (caso real de 22/12: MP3 a 11025 Hz num .avi antigo): repete com o som em AAC.
    const tentativas = [[true, false], [false, false]];
    if (info && info.copiarAudio && !leve) tentativas.unshift([true, true], [false, true]);
    for (const [legendas, copiarSom] of tentativas) {
      try {
        await correrFfmpeg(montar(cod, legendas, copiarSom), duracao, onProgresso, sinal, controlo);
        return saida;
      } catch (e) {
        try { fs.rmSync(saida, { force: true }); } catch {}
        if (e.code === 'ECANCELED') throw e;
        ultimoErro = e;
      }
    }
    if (cod !== 'libx264' && cod !== 'copy') _codificadores = codificadores().filter((c) => c !== cod); // a placa gráfica falhou: não voltar a tentar
  }
  throw ultimoErro || new Error('Não foi possível converter');
}

// ------------------------------------------------------------------ perguntas no painel

const perguntas = new Map();
const ESPERA_MS = 3 * 60 * 1000;

/**
 * Pergunta no painel o que fazer com um vídeo que a TV não lê. Resolve com
 * { escolha: 'converter' | 'assim', guardar } (guardar = ficar com uma cópia do MP4 neste PC).
 * Sem resposta em 3 min (painel fechado), envia assim.
 */
function perguntar({ nome, destino, motivo, tamanho, formato = '', estimativa = null }) {
  const guardarPadrao = guardarMp4 === 'pasta';
  if (preferencia !== 'perguntar') return Promise.resolve({ escolha: preferencia, guardar: guardarPadrao });
  return new Promise((resolve) => {
    const id = crypto.randomBytes(4).toString('hex');
    const t = setTimeout(() => { if (perguntas.delete(id)) resolve({ escolha: 'assim', guardar: false }); }, ESPERA_MS);
    perguntas.set(id, { id, nome, destino, motivo, tamanho, formato, estimativa, desde: Date.now(), resolve: (r) => { clearTimeout(t); resolve(r); } });
  });
}
function responder(id, escolha, todos = false, lembrar = false, guardar = guardarMp4 === 'pasta') {
  const alvo = todos ? [...perguntas.values()] : [perguntas.get(id)].filter(Boolean);
  if (!alvo.length || !['converter', 'assim'].includes(escolha)) return false;
  if (lembrar) definirPreferencia(escolha);
  for (const p of alvo) { perguntas.delete(p.id); p.resolve({ escolha, guardar: !!guardar }); }
  return true;
}
function listaPerguntas() {
  const g = obterGuardar();
  return [...perguntas.values()].map(({ resolve, ...r }) => ({ ...r, guardar: g.modo === 'pasta', pastaMp4: g.pasta }));
}

module.exports = {
  configurar, obterPreferencia, definirPreferencia,
  ehVideoPeloNome, disponivel, avaliar, analisar, descrever, estimarTamanho, completarInfo, converter, codificadores, argsVideo, argsVideoLeve,
  perguntar, responder, listaPerguntas,
  configurarGuardar, obterGuardar, definirGuardar, guardarCopia, PASTA_MP4_PADRAO,
  FORMATO_NATIVO, decidirMp4, analisarParaMp4, estimarSegundos, verificarMp4, suspenderFfmpeg, retomarFfmpeg, podarComErro, limparComErroVazias,
  PASTA_CONVERSAO, PASTA_ORIGINAIS, PASTA_COM_ERRO, PASTAS_ANTIGAS, ehPastaDoTeldra, caminhoMigrado, migrarPastasAntigas, raizDoDisco, espacoLivre, pastaTemporariaPara, limparPastaConversao, moverFicheiro, paraReciclagemDoPc,
};
