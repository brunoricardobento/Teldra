'use strict';
// Área de transferência do sistema: lê os ficheiros copiados no Explorador (Windows)
// ou no Nemo/Nautilus (Linux) e as imagens copiadas, para o «Colar» do Teldra.
// Windows: PowerShell + System.Windows.Forms.Clipboard. Linux: xclip (X11) ou wl-paste (Wayland).
const { execFile } = require('child_process');
const fs = require('fs');

function correr(cmd, args, { binario = false, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: binario ? 'buffer' : 'utf8' }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout);
    });
  });
}

function powershell(script) {
  const enc = Buffer.from('[Console]::OutputEncoding=[Text.Encoding]::UTF8\n' + script, 'utf16le').toString('base64');
  return correr('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc]);
}

/** Converte uma lista de URIs (text/uri-list ou x-special/gnome-copied-files) em caminhos locais. */
function urisParaCaminhos(texto) {
  const out = [];
  for (const linha of String(texto || '').split(/\r?\n/)) {
    const l = linha.trim();
    if (!l || l.startsWith('#') || l === 'copy' || l === 'cut') continue;
    if (!l.startsWith('file://')) continue;
    try {
      const u = new URL(l);
      if (u.host && u.host !== 'localhost') continue;
      out.push(decodeURIComponent(u.pathname));
    } catch {}
  }
  return out;
}

function normalizarLista(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
}

const PS_LER = `
Add-Type -AssemblyName System.Windows.Forms
$r = @{ ficheiros = @(); imagem = $false; texto = '' }
try { foreach ($x in [System.Windows.Forms.Clipboard]::GetFileDropList()) { $r.ficheiros += [string]$x } } catch {}
try { $r.imagem = [System.Windows.Forms.Clipboard]::ContainsImage() } catch {}
try { $r.texto = [System.Windows.Forms.Clipboard]::GetText() } catch {}
$r | ConvertTo-Json -Compress
`;

async function lerLinux() {
  // X11 (Cinnamon e outros) com xclip; Wayland com wl-paste.
  const ferramentas = [
    { tipos: ['xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o']], ler: (t) => ['xclip', ['-selection', 'clipboard', '-t', t, '-o']] },
    { tipos: ['wl-paste', ['--list-types']], ler: (t) => ['wl-paste', ['--no-newline', '--type', t]] },
  ];
  let ultimoErro = null;
  for (const f of ferramentas) {
    let tipos;
    try { tipos = String(await correr(...f.tipos)).split(/\r?\n/).map((x) => x.trim()).filter(Boolean); }
    catch (e) { ultimoErro = e; if (e.code === 'ENOENT') continue; return { ficheiros: [], imagem: false, texto: '', ferramenta: f.tipos[0] }; }
    const r = { ficheiros: [], imagem: false, texto: '', ferramenta: f.tipos[0] };
    const tipoFich = tipos.includes('x-special/gnome-copied-files') ? 'x-special/gnome-copied-files' : (tipos.includes('text/uri-list') ? 'text/uri-list' : '');
    if (tipoFich) {
      try { r.ficheiros = urisParaCaminhos(await correr(...f.ler(tipoFich))); } catch {}
    }
    r.imagem = tipos.includes('image/png');
    const tipoTexto = ['UTF8_STRING', 'text/plain;charset=utf-8', 'text/plain', 'STRING'].find((t) => tipos.includes(t));
    if (tipoTexto && !r.ficheiros.length) {
      try { r.texto = String(await correr(...f.ler(tipoTexto))); } catch {}
    }
    r._ler = f.ler;
    return r;
  }
  const e = new Error('Para colar ficheiros copiados no Nemo, instala o xclip: sudo apt install xclip');
  e.code = 'SEM_FERRAMENTA';
  e.causa = ultimoErro;
  throw e;
}

/** { ficheiros: [caminhos locais], imagem: bool, texto: string } */
async function ler() {
  if (process.platform === 'win32') {
    const out = await powershell(PS_LER);
    let j = {};
    try { j = JSON.parse(String(out).trim() || '{}'); } catch {}
    return { ficheiros: normalizarLista(j.ficheiros), imagem: !!j.imagem, texto: String(j.texto || '') };
  }
  if (process.platform === 'darwin') return { ficheiros: [], imagem: false, texto: '' };
  const r = await lerLinux();
  delete r._ler;
  return r;
}

/** Grava a imagem da área de transferência em PNG. Devolve true se havia imagem. */
async function guardarImagem(destino) {
  if (process.platform === 'win32') {
    const alvo = String(destino).replace(/'/g, "''");
    const out = await powershell(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$i = [System.Windows.Forms.Clipboard]::GetImage()
if ($i) { $i.Save('${alvo}', [System.Drawing.Imaging.ImageFormat]::Png); 'ok' }
`);
    return String(out).includes('ok') && fs.existsSync(destino);
  }
  const r = await lerLinux();
  if (!r.imagem || !r._ler) return false;
  const buf = await correr(...r._ler('image/png'), { binario: true });
  if (!buf || !buf.length) return false;
  fs.writeFileSync(destino, buf);
  return true;
}

module.exports = { ler, guardarImagem, urisParaCaminhos };
