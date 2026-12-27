'use strict';
/**
 * Deteção multiplataforma de ffmpeg/ffprobe (Windows + Linux) e extração de faixas
 * de legendas embutidas em vídeos (.mkv, .mp4, .webm, etc.) para WebVTT.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const _toolCache = {};
const _probeCache = new Map();

function encontrarFerramentaMedia(nome) {
  if (_toolCache[nome] !== undefined) return _toolCache[nome];
  const envKey = nome === 'ffprobe' ? 'FFPROBE_PATH' : 'FFMPEG_PATH';
  if (process.env[envKey] && fs.existsSync(process.env[envKey])) {
    _toolCache[nome] = process.env[envKey];
    return _toolCache[nome];
  }

  const exe = process.platform === 'win32' ? `${nome}.exe` : nome;
  const candidatos = [
    path.join(__dirname, '..', 'vendor', 'ffmpeg', 'bin', exe), // o que vem com os instaladores
    path.join(__dirname, '..', 'vendor', exe),
  ];

  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const prog = process.env.ProgramFiles || 'C:\\Program Files';
    const prog86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    candidatos.push(
      path.join(local, 'Programs', 'Stremio', exe),
      path.join(local, 'Microsoft', 'WinGet', 'Links', exe),
      path.join('C:\\ffmpeg\\bin', exe),
      path.join(prog, 'ffmpeg', 'bin', exe),
      path.join(os.homedir(), 'scoop', 'shims', exe),
      path.join('C:\\ProgramData\\chocolatey\\bin', exe),
      path.join(prog, 'Shotcut', exe),
      path.join(prog, 'Jellyfin', 'Server', exe),
      path.join(prog, 'SteelSeries', 'GG', 'apps', 'moments', exe),
      path.join(prog86, 'K-Lite Codec Pack', 'Tools', exe),
    );
  } else {
    candidatos.push(
      `/usr/bin/${nome}`,
      `/usr/local/bin/${nome}`,
      `/snap/bin/${nome}`,
    );
  }

  for (const c of candidatos) {
    if (c && fs.existsSync(c)) {
      _toolCache[nome] = c;
      return c;
    }
  }

  // Fallback: procura no PATH do sistema
  try {
    const r = spawnSync(exe, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    if (r.status === 0) {
      _toolCache[nome] = exe;
      return exe;
    }
  } catch {}

  _toolCache[nome] = null;
  return null;
}

function limparCacheFerramentas() {
  for (const k of Object.keys(_toolCache)) delete _toolCache[k];
}

function parseVttTimeSec(ts) {
  const parts = String(ts || '').trim().split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2].replace(',', '.'));
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1].replace(',', '.'));
  }
  return 0;
}

function fmtVttTimeSec(sec) {
  const t = Math.max(0, Math.round(Number(sec || 0) * 1000));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const r = t % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}

function deslocarVtt(vtt, offsetSec = 0) {
  const off = Number(offsetSec || 0);
  if (!off) return vtt;
  return String(vtt || '').replace(
    /((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})/g,
    (_, t1, t2) => {
      const a = Math.max(0, parseVttTimeSec(t1) + off);
      const b = Math.max(a + 0.1, parseVttTimeSec(t2) + off);
      return `${fmtVttTimeSec(a)} --> ${fmtVttTimeSec(b)}`;
    },
  );
}

async function listarFaixasEmbutidas(videoUrl, authHeader, cacheKey = '') {
  const ffprobe = encontrarFerramentaMedia('ffprobe');
  if (!ffprobe) return { available: false, tracks: [], audioTracks: [] };
  if (cacheKey && _probeCache.has(cacheKey)) {
    const cached = _probeCache.get(cacheKey);
    return { available: true, tracks: cached.tracks, audioTracks: cached.audioTracks };
  }

  const args = [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_streams',
  ];
  if (authHeader) args.push('-headers', `Authorization: ${authHeader}\r\n`);
  args.push(videoUrl);

  const out = await new Promise((resolve) => {
    const cp = spawn(ffprobe, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let buf = '';
    const t = setTimeout(() => { try { cp.kill(); } catch {} resolve(''); }, 25000);
    t.unref?.();
    cp.stdout.on('data', (d) => { buf += d.toString('utf8'); });
    cp.on('exit', () => { clearTimeout(t); resolve(buf); });
    cp.on('error', () => { clearTimeout(t); resolve(''); });
  });

  let parsed = null;
  try { parsed = JSON.parse(out); } catch {}
  const allStreams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  const subStreams = allStreams.filter((s) => s.codec_type === 'subtitle');
  const audStreams = allStreams.filter((s) => s.codec_type === 'audio');

  const tracks = subStreams.map((s, idx) => {
    const codec = String(s.codec_name || '').toLowerCase();
    const lang = String(s.tags?.language || '').trim();
    const title = String(s.tags?.title || '').trim();
    const forced = !!s.disposition?.forced;
    const isDefault = !!s.disposition?.default;
    const isBitmap = /pgs|dvd_subtitle|dvb_subtitle|xsub/i.test(codec);
    const parts = [];
    if (title) parts.push(title);
    else parts.push(`Faixa ${idx + 1}`);
    if (lang) parts.push(`[${lang}]`);
    if (forced && !/forç|forc/i.test(title)) parts.push('(Forçada)');
    if (isBitmap) parts.push('(bitmap)');
    return {
      subIndex: idx,
      streamIndex: s.index,
      codec,
      language: lang,
      title,
      forced,
      default: isDefault,
      isBitmap,
      label: parts.join(' '),
    };
  });

  const audioTracks = audStreams.map((s, idx) => {
    const codec = String(s.codec_name || '').toLowerCase();
    const lang = String(s.tags?.language || '').trim();
    const title = String(s.tags?.title || '').trim();
    const channels = Number(s.channels || 2);
    const isDefault = !!s.disposition?.default;
    const needsTranscode = !['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(codec);
    const parts = [];
    if (title) parts.push(title);
    else parts.push(`Áudio ${idx + 1}`);
    if (lang) parts.push(`[${lang}]`);
    if (codec) parts.push(`(${codec}${channels > 2 ? ' ' + channels + 'ch' : ''})`);
    return {
      audioIndex: idx,
      streamIndex: s.index,
      codec,
      channels,
      language: lang,
      title,
      default: isDefault,
      needsTranscode,
      label: parts.join(' '),
    };
  });

  if (cacheKey && allStreams.length) _probeCache.set(cacheKey, { tracks, audioTracks });
  return { available: true, tracks, audioTracks };
}

function criarStreamAudioFfmpeg({ videoUrl, authHeader, audioIndex = 0, startSec = 0 }) {
  const ffmpeg = encontrarFerramentaMedia('ffmpeg');
  if (!ffmpeg) {
    throw Object.assign(new Error('ffmpeg não encontrado no sistema para trocar faixa de áudio.'), { code: 'ENOENT' });
  }
  const args = ['-v', 'error'];
  if (authHeader) args.push('-headers', `Authorization: ${authHeader}\r\n`);
  const ss = Number(startSec || 0);
  if (ss > 0.5) args.push('-noaccurate_seek', '-ss', ss.toFixed(2)); // som e imagem a partir do mesmo ponto
  args.push(
    '-i', videoUrl,
    '-map', '0:v:0',
    '-map', `0:a:${Number(audioIndex) || 0}`,
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-ac', '2',
    '-b:a', '192k',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4',
    'pipe:1',
  );
  return spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

async function extrairFaixaEmbutidaVtt({
  videoUrl,
  authHeader,
  subIndex = 0,
  offsetSec = 0,
  startSec = 0,
  durSec = 0,
  cacheKey = '',
  cacheDir = '',
  sinal = null,       // AbortSignal: quem pediu desistiu (leitor fechado, transmissão parada) → mata o ffmpeg
  tempoMax = 180000,  // 0 = sem limite (a faixa inteira de um filme pode demorar minutos)
  rotulo = '',        // 'tv': a leitura aparece como «a transmitir» na caixa das transferências
  aoLer = null,       // só em janelas: recebe as falas mal são lidas, e «NOTE lido N» (já leu o filme até ao segundo N)
}) {
  const ffmpeg = encontrarFerramentaMedia('ffmpeg');
  if (!ffmpeg) {
    throw Object.assign(new Error('ffmpeg não encontrado no sistema. Instale ffmpeg para extrair legendas embutidas.'), { code: 'ENOENT' });
  }

  const ss = Math.max(0, Math.floor(Number(startSec || 0)));
  const dur = Math.max(0, Math.floor(Number(durSec || 0)));
  const winTag = dur > 0 ? `@${ss}+${dur}` : '';

  let cacheFile = '';
  if (cacheDir && cacheKey) {
    const h = crypto.createHash('sha1').update(`${cacheKey}#s:${subIndex}${winTag}`).digest('hex').slice(0, 24);
    cacheFile = path.join(cacheDir, `sub-${h}.vtt`);
    if (fs.existsSync(cacheFile)) {
      const cached = fs.readFileSync(cacheFile, 'utf8');
      return deslocarVtt(cached, Number(offsetSec || 0));
    }
  }

  const args = ['-v', 'error'];
  const cab = (authHeader ? `Authorization: ${authHeader}\r\n` : '') + (rotulo ? `X-Teldra-Rotulo: ${rotulo}\r\n` : '')
    + (durSec > 0 && /^http/i.test(videoUrl) ? 'X-Teldra-Calma: 1\r\n' : ''); // um bocado, com o vídeo a dar: a leitura dele passa à frente
  if (cab) args.push('-headers', cab);
  // -copyts: as falas ficam com a hora verdadeira do filme. Sem ele, o ffmpeg punha a zero a primeira fala depois do
  // ponto de imagem anterior a -ss, e a seguir a um salto as legendas apareciam segundos fora do sítio.
  if (ss > 0) args.push('-ss', String(ss));
  args.push('-copyts', '-start_at_zero', '-i', videoUrl, '-map', `0:s:${Number(subIndex) || 0}`);
  if (dur > 0) args.push('-to', String(ss + dur), '-flush_packets', '1');
  args.push('-f', 'webvtt', 'pipe:1');
  // Janela: o ffmpeg só para quando encontra uma fala depois do fim, e com poucas falas lia o filme quase todo.
  // As horas da imagem (framecrc, no stderr) dizem quando a leitura já passou do fim da janela.
  if (dur > 0) args.push('-map', '0:v:0', '-c:v', 'copy', '-to', String(ss + dur + 5), '-flush_packets', '1', '-f', 'framecrc', 'pipe:2');

  const { code, stdout, stderr } = await new Promise((resolve) => {
    const cp = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '';
    const t = tempoMax > 0 ? setTimeout(() => { try { cp.kill(); } catch {} resolve({ code: -1, stdout: out, stderr: 'Timeout a extrair legenda embutida.' }); }, tempoMax) : null;
    t?.unref?.();
    const parar = () => { try { cp.kill('SIGKILL'); } catch {} };
    if (sinal) { if (sinal.aborted) parar(); else sinal.addEventListener('abort', parar, { once: true }); }
    let porDar = '', lidoAte = -1;
    const letras = new StringDecoder('utf8');
    cp.stdout.on('data', (d) => {
      const s = letras.write(d);
      out += s;
      if (!aoLer || !dur) return;
      porDar += s;
      // O ffmpeg escreve uma fala de cada vez, sempre acabada em mudança de linha
      if (porDar.endsWith('\n')) { aoLer(deslocarVtt(porDar, Number(offsetSec || 0)) + '\n'); porDar = ''; }
    });
    let resto = '', base = 0, passou = false;
    cp.stderr.on('data', (d) => {
      if (!dur) { err += d.toString('utf8'); return; }
      const linhas = (resto + d.toString('utf8')).split(/\r?\n/);
      resto = linhas.pop();
      for (const l of linhas) {
        const tb = /^#tb 0: (\d+)\/(\d+)/.exec(l);
        if (tb) { base = Number(tb[1]) / Number(tb[2]); continue; }
        const q = /^0,\s*(-?\d+),\s*(-?\d+),/.exec(l);
        if (!q) { if (l && l[0] !== '#') err += l + '\n'; continue; }
        const seg = Math.floor(Number(q[1]) * base) - 1; // 1 s de folga: a fala pode vir logo a seguir à imagem
        if (aoLer && !passou && seg > ss && seg > lidoAte) { lidoAte = seg; aoLer(`\nNOTE lido ${Math.min(seg, ss + dur)}\n\n`); }
        if (!passou && base && Number(q[1]) * base >= ss + dur + 1) { passou = true; setTimeout(parar, 200); } // deixa sair as últimas falas
      }
    });
    // «close» e não «exit»: só aí já chegou tudo o que o ffmpeg escreveu
    cp.on('close', (c) => { clearTimeout(t); if (sinal) sinal.removeEventListener('abort', parar); const des = sinal && sinal.aborted; resolve({ code: des ? -2 : (passou ? 0 : c), stdout: out, stderr: des ? 'Cancelado' : err + resto }); });
    cp.on('error', (e) => { clearTimeout(t); resolve({ code: -1, stdout: '', stderr: e.message }); });
  });

  if (code !== 0 || !stdout.trim()) {
    throw new Error(`Falha ao extrair legenda embutida: ${stderr.trim().split('\n').slice(-1)[0] || 'faixa incompatível (ex.: bitmap PGS/VobSub).'}`);
  }

  if (cacheFile) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, stdout, 'utf8');
    } catch {}
  }
  return deslocarVtt(stdout, Number(offsetSec || 0));
}

// ---------- Vídeos que o navegador não lê: sondar e adaptar (remux ou conversão) ----------
const _formatoCache = new Map();

/** ffprobe do contentor e dos codecs, para o leitor escolher o degrau certo (direto, remux ou conversão). */
async function sondarFormato(videoUrl, authHeader, cacheKey = '') {
  const ffprobe = encontrarFerramentaMedia('ffprobe');
  const ffmpeg = !!encontrarFerramentaMedia('ffmpeg');
  if (!ffprobe) return { available: false, ffmpeg };
  if (cacheKey && _formatoCache.has(cacheKey)) return _formatoCache.get(cacheKey);
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams'];
  if (authHeader) args.push('-headers', `Authorization: ${authHeader}\r\n`);
  args.push(videoUrl);
  const out = await new Promise((resolve) => {
    const cp = spawn(ffprobe, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let buf = '';
    const t = setTimeout(() => { try { cp.kill(); } catch {} resolve(''); }, 25000);
    t.unref?.();
    cp.stdout.on('data', (d) => { buf += d.toString('utf8'); });
    cp.on('exit', () => { clearTimeout(t); resolve(buf); });
    cp.on('error', () => { clearTimeout(t); resolve(''); });
  });
  let j = null;
  try { j = JSON.parse(out); } catch {}
  if (!j) return { available: true, ffmpeg, ok: false };
  const streams = Array.isArray(j.streams) ? j.streams : [];
  // Sem ler o ficheiro, o ffprobe responde «{}»: é uma falha, e não fica guardada (senão valia até fechar o Teldra)
  if (!streams.length) return { available: true, ffmpeg, ok: false };
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const r = {
    available: true,
    ffmpeg,
    ok: true,
    format: String(j.format?.format_name || ''),
    duration: Number(j.format?.duration || v?.duration || 0) || 0,
    video: v ? { codec: String(v.codec_name || ''), profile: String(v.profile || ''), pixFmt: String(v.pix_fmt || ''), width: v.width || 0, height: v.height || 0 } : null,
    audio: streams.filter((s) => s.codec_type === 'audio').map((s, i) => ({ audioIndex: i, codec: String(s.codec_name || ''), channels: Number(s.channels || 2) })),
  };
  if (cacheKey) _formatoCache.set(cacheKey, r);
  return r;
}

/** Onde começa a imagem completa (keyframe) igual ou anterior a este ponto do filme, em segundos; null se não souber. */
async function pontoDeImagem(videoUrl, authHeader, sec) {
  const ffprobe = encontrarFerramentaMedia('ffprobe');
  if (!ffprobe) return null;
  const args = ['-v', 'quiet', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0'];
  if (authHeader) args.push('-headers', `Authorization: ${authHeader}\r\n`);
  args.push('-read_intervals', `${Number(sec).toFixed(3)}%+#1`, videoUrl);
  const out = await new Promise((resolve) => {
    const cp = spawn(ffprobe, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let buf = '';
    const t = setTimeout(() => { try { cp.kill(); } catch {} resolve(''); }, 15000);
    t.unref?.();
    cp.stdout.on('data', (d) => { buf += d.toString('utf8'); });
    cp.on('close', () => { clearTimeout(t); resolve(buf); });
    cp.on('error', () => { clearTimeout(t); resolve(''); });
  });
  const n = parseFloat(out);
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

/**
 * Stream adaptado ao navegador. fmt: mp4 (fragmentado) ou webm.
 * v: copy | h264 | vp8   a: copy | aac | opus | none   start: segundos.
 * Remux = v e a em copy (leve). Conversão de vídeo pesa no processador: reduz a 1280 px de largura.
 */
function criarStreamCompat({ videoUrl, authHeader, fmt = 'mp4', v = 'copy', a = 'copy', audioIndex = 0, startSec = 0, videoCodec = '' }) {
  const ffmpeg = encontrarFerramentaMedia('ffmpeg');
  if (!ffmpeg) throw Object.assign(new Error('ffmpeg não encontrado.'), { code: 'ENOENT' });
  const args = ['-v', 'error', '-nostdin'];
  if (authHeader) args.push('-headers', `Authorization: ${authHeader}\r\n`);
  const ss = Number(startSec || 0);
  // Com a imagem copiada, o vídeo começa na imagem completa anterior ao ponto pedido; sem -noaccurate_seek, o som
  // começava no ponto exato e o navegador tocava-o adiantado. O 0,2 compensa a folga que o ffmpeg desconta ao procurar.
  if (ss > 0.5) args.push(...(v === 'copy' ? ['-noaccurate_seek', '-ss', (ss + 0.2).toFixed(3)] : ['-ss', ss.toFixed(3)]));
  args.push('-i', videoUrl, '-map', '0:v:0');
  if (a !== 'none') args.push('-map', `0:a:${Number(audioIndex) || 0}?`);
  args.push('-sn', '-dn', '-map_metadata', '-1');
  const threads = String(Math.max(1, Math.min(8, os.cpus().length - 1)));
  if (v === 'copy') {
    args.push('-c:v', 'copy');
    if (fmt === 'mp4' && /hevc|h265/i.test(videoCodec)) args.push('-tag:v', 'hvc1');
  } else if (v === 'h264') {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-crf', '23', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1280,iw)':-2", '-threads', threads);
  } else {
    args.push('-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2500k', '-qmin', '4', '-qmax', '48', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1280,iw)':-2", '-threads', threads);
  }
  if (a === 'copy') args.push('-c:a', 'copy');
  else if (a === 'aac') args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k');
  else if (a === 'opus') args.push('-c:a', 'libopus', '-ac', '2', '-b:a', '128k');
  if (fmt === 'webm') args.push('-f', 'webm', 'pipe:1');
  else args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  return spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

/**
 * Procura o leitor de vídeo do sistema (VLC; no Linux também Celluloid e mpv). Devolve { cmd, args, nome } ou null.
 * Windows: Program Files e registo; Linux: PATH (inclui /snap/bin) e Flatpak; macOS: /Applications.
 * O resultado guarda-se 60 s, para apanhar um VLC instalado com o Teldra aberto.
 */
let _vlcCache = { quando: 0, valor: null };
function encontrarVlc() {
  if (Date.now() - _vlcCache.quando < 60000) return _vlcCache.valor;
  let r = null;
  const existe = (f) => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };
  if (process.env.TELDRA_VLC) {
    r = existe(process.env.TELDRA_VLC) ? { cmd: process.env.TELDRA_VLC, args: [], nome: 'VLC' } : null;
  } else if (process.platform === 'win32') {
    const pastas = [process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'];
    let exe = pastas.filter(Boolean).map((d) => path.join(d, 'VideoLAN', 'VLC', 'vlc.exe')).find(existe);
    if (!exe) {
      for (const chave of ['HKLM\\SOFTWARE\\VideoLAN\\VLC', 'HKLM\\SOFTWARE\\WOW6432Node\\VideoLAN\\VLC', 'HKCU\\SOFTWARE\\VideoLAN\\VLC']) {
        try {
          const q = spawnSync('reg', ['query', chave], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
          const linhas = String(q.stdout || '').split(/\r?\n/);
          for (const l of linhas) {
            const m = /^\s*(\(.*?\)|InstallDir)\s+REG_\w+\s+(.+?)\s*$/i.exec(l);
            if (!m) continue;
            const v = m[2].replace(/^"|"$/g, '');
            const cand = /\.exe$/i.test(v) ? v : path.join(v, 'vlc.exe');
            if (existe(cand)) { exe = cand; break; }
          }
        } catch {}
        if (exe) break;
      }
    }
    if (exe) r = { cmd: exe, args: [], nome: 'VLC' };
  } else if (process.platform === 'darwin') {
    const exe = '/Applications/VLC.app/Contents/MacOS/VLC';
    if (existe(exe)) r = { cmd: exe, args: [], nome: 'VLC' };
  } else {
    const dirs = String(process.env.PATH || '').split(':').concat(['/usr/bin', '/usr/local/bin', '/snap/bin']);
    // Linux: VLC; senão o Celluloid (o leitor que vem com muitos Linux) ou o mpv. Todos abrem o endereço local.
    const progs = [['vlc', 'VLC', 'org.videolan.VLC'], ['celluloid', 'Celluloid', 'io.github.celluloid_player.Celluloid'], ['mpv', 'mpv', 'io.mpv.Mpv']];
    for (const [bin, nome] of progs) {
      const exe = dirs.filter(Boolean).map((d) => path.join(d, bin)).find(existe);
      if (exe) { r = { cmd: exe, args: [], nome }; break; }
    }
    for (const [, nome, flat] of r ? [] : progs) {
      try {
        const q = spawnSync('flatpak', ['info', flat], { stdio: 'ignore', timeout: 4000 });
        if (q.status === 0) { r = { cmd: 'flatpak', args: ['run', flat], nome: nome + ' (Flatpak)' }; break; }
      } catch {}
    }
  }
  _vlcCache = { quando: Date.now(), valor: r };
  return r;
}

module.exports = {
  encontrarVlc,
  sondarFormato,
  criarStreamCompat,
  encontrarFerramentaMedia,
  limparCacheFerramentas,
  deslocarVtt,
  listarFaixasEmbutidas,
  extrairFaixaEmbutidaVtt,
  pontoDeImagem,
  criarStreamAudioFfmpeg,
};
