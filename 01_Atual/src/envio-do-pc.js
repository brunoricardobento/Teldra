'use strict';
/**
 * «Upload files» / «Upload folder» in the panel: the system's own file window (Windows/Linux) gives the
 * server the real path of what was chosen, and the server uploads the originals straight from the
 * disk, like the folder sync does: no temporary copy, and the upload carries on with the panel
 * closed. Same backends (cipher, parts above 2000 MiB, Limites de Taxa), MP4 conversion question,
 * conflict answers and transfer box as the uploads from the panel.
 *
 * The browser only ever sees names, sizes and an id for the choice: the paths stay in the server,
 * so a page cannot ask the server to upload any file it likes.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { norm, parentOf, baseOf } = require('./index-store');
const { ehProtegido } = require('./teledrive');
const envios = require('./envios');
const conversao = require('./conversao-video');

const NOMES_SISTEMA = /^(\$RECYCLE\.BIN|System Volume Information|RECYCLER|found\.\d+|\.Trash-\d+|lost\+found)$/i;
const ESCOLHA_VALIDA_MS = 30 * 60 * 1000;
const MAX_TENTATIVAS = 4;
const LIMITE_ITENS = 100000;

/** Runs a command and resolves with { codigo, saida }; ENOENT resolves with { falta: true }. */
function correr(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30 * 60 * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (e, out) => {
      if (e && e.code === 'ENOENT') return resolve({ falta: true });
      resolve({ codigo: e ? (typeof e.code === 'number' ? e.code : 1) : 0, saida: String(out || '') });
    });
  });
}

function linhas(txt) { return String(txt || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean); }

/** PowerShell (Windows): the window in front of the panel, as in the folder sync's «Escolher…». ASCII only. */
function scriptWindows(modo, titulo) {
  const tituloB64 = Buffer.from(String(titulo || 'Teldra'), 'utf8').toString('base64');
  const comum = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -Namespace TeldraW -Name U -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);\'',
    `$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${tituloB64}'))`,
    '$f = New-Object System.Windows.Forms.Form',
    '$f.TopMost = $true; $f.ShowInTaskbar = $false; $f.FormBorderStyle = "None"; $f.Opacity = 0',
    '$f.StartPosition = "CenterScreen"; $f.Size = New-Object System.Drawing.Size(1,1)',
    '$f.Show()',
    '[TeldraW.U]::keybd_event(0x12, 0, 0, [System.UIntPtr]::Zero); [TeldraW.U]::keybd_event(0x12, 0, 2, [System.UIntPtr]::Zero)',
    '[void][TeldraW.U]::SetForegroundWindow($f.Handle); $f.Activate()',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  ];
  const proprio = modo === 'pasta' ? [
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$d.Description = $t; $d.ShowNewFolderButton = $false',
    '$r = $d.ShowDialog($f); $f.Close()',
    'if ($r -eq "OK") { Write-Output $d.SelectedPath }',
  ] : [
    '$d = New-Object System.Windows.Forms.OpenFileDialog',
    '$d.Title = $t; $d.Multiselect = $true; $d.Filter = "*.*|*.*"; $d.DereferenceLinks = $true',
    '$r = $d.ShowDialog($f); $f.Close()',
    'if ($r -eq "OK") { $d.FileNames | ForEach-Object { Write-Output $_ } }',
  ];
  return Buffer.from(comum.concat(proprio).join('\n'), 'utf16le').toString('base64');
}

/**
 * Opens the system's window and resolves with the chosen absolute paths ([] = cancelled), or null when
 * this PC has no such window (Linux without zenity/kdialog): the panel then uses the browser's picker.
 */
async function abrirJanelaDoSistema(modo, titulo, plataforma = process.platform) {
  if (plataforma === 'win32') {
    const r = await correr('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', scriptWindows(modo, titulo)]);
    if (r.falta) return null;
    return linhas(r.saida).filter((l) => path.isAbsolute(l));
  }
  const home = process.env.HOME || '/';
  const z = await correr('zenity', modo === 'pasta'
    ? ['--file-selection', '--directory', `--title=${titulo}`]
    : ['--file-selection', '--multiple', '--separator=\n', `--title=${titulo}`]);
  if (!z.falta) return z.codigo === 0 ? linhas(z.saida).filter((l) => path.isAbsolute(l)) : [];
  const k = await correr('kdialog', modo === 'pasta'
    ? ['--title', titulo, '--getexistingdirectory', home]
    : ['--title', titulo, '--getopenfilename', home, '--multiple', '--separate-output']);
  if (!k.falta) return k.codigo === 0 ? linhas(k.saida).filter((l) => path.isAbsolute(l)) : [];
  return null;
}

/**
 * What was chosen, as the list to upload: files with their path relative to the destination folder
 * («Folder/sub/file» for a folder) and the empty folders to create. Links and system folders are left out.
 */
function lerEscolha(caminhos, modo) {
  const itens = [];
  const pastasVazias = [];
  const visitar = (abs, rel) => {
    if (itens.length >= LIMITE_ITENS) return;
    let st;
    try { st = fs.lstatSync(abs); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) { itens.push({ local: abs, rel, tamanho: st.size, mtime: Math.floor(st.mtimeMs) }); return; }
    if (!st.isDirectory()) return;
    let filhos = [];
    try { filhos = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    filhos = filhos.filter((d) => !NOMES_SISTEMA.test(d.name) && !conversao.ehPastaDoTeldra(d.name));
    if (!filhos.length) { pastasVazias.push(rel); return; }
    filhos.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of filhos) visitar(path.join(abs, d.name), rel + '/' + d.name);
  };
  for (const c of caminhos) {
    const nome = path.basename(c) || c.replace(/[\\/:]+/g, '') || 'Disk';
    if (modo === 'pasta') visitar(c, nome);
    else {
      try { const st = fs.statSync(c); if (st.isFile()) itens.push({ local: c, rel: nome, tamanho: st.size, mtime: Math.floor(st.mtimeMs) }); } catch {}
    }
  }
  return { itens, pastasVazias };
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Choices kept for the whole process: the panel may start the upload on another disk's server
// (/_disco/<id>/), not the one that opened the window.
const escolhas = new Map();

class EnvioDoPc {
  /** @param {object} srv the DriveServer (webdav.js) of the panel that asked */
  constructor(srv, { janela = abrirJanelaDoSistema } = {}) {
    this.srv = srv;
    this.janela = janela;
    this.fila = [];
    this.lotes = new Map();
    this.erros = [];
    this.errosSeq = 0;
    this.aTrabalhar = false;
    this._tirarFonte = envios.registarFonteFila(() => this.fila.map((x) => ({ nome: baseOf(x.destino), caminho: x.destino, bytes: x.tamanho, origem: 'PC' })));
  }

  fechar() { if (this._tirarFonte) this._tirarFonte(); }

  /** Opens the window and keeps the choice. Answer for the panel: names and sizes only. */
  async escolher(modo, titulo) {
    modo = modo === 'pasta' ? 'pasta' : 'ficheiros';
    const caminhos = await this.janela(modo, titulo || 'Teldra');
    if (caminhos === null) return { semJanela: true };
    if (!caminhos.length) return { cancelado: true };
    const { itens, pastasVazias } = lerEscolha(caminhos, modo);
    const id = crypto.randomBytes(8).toString('hex');
    const agora = Date.now();
    for (const [k, e] of escolhas) if (agora - e.em > ESCOLHA_VALIDA_MS) escolhas.delete(k);
    escolhas.set(id, { itens, pastasVazias, em: agora });
    return {
      id,
      itens: itens.map((x) => ({ rel: x.rel, tamanho: x.tamanho, mtime: x.mtime })),
      pastasVazias,
      bytes: itens.reduce((s, x) => s + x.tamanho, 0),
    };
  }

  /** Starts uploading a kept choice to `destDir`. decisoes: { rel: 'saltar' | 'manter' | 'substituir' }. */
  async iniciar(id, destDir, decisoes = {}) {
    const e = escolhas.get(String(id || ''));
    if (!e) throw Object.assign(new Error('A escolha expirou. Escolha os ficheiros outra vez.'), { status: 410 });
    const base = norm(destDir || '/');
    const b = this.srv._backendDe(base === '/' ? '/x' : base + '/x');
    if (!b) throw Object.assign(new Error('Destino protegido ou fora de uma nuvem ativa.'), { status: 403 });
    if (b.kind === 'gdrive') { try { b.b.exigirSessao(); } catch (e) { throw Object.assign(e, { status: 403 }); } }
    escolhas.delete(String(id));
    const pre = base === '/' ? '' : base;
    for (const rel of e.pastasVazias) {
      try { await b.b.criarPasta(norm(pre + '/' + rel), this.srv.index); } catch (err) { if (err.code !== 'EEXIST') this._erro(rel, err); }
    }
    const lote = { id, cancelado: false, total: 0, feitos: 0 };
    this.lotes.set(id, lote);
    let n = 0, bytes = 0;
    for (const x of e.itens) {
      const d = decisoes && decisoes[x.rel];
      if (d === 'saltar') continue;
      this.fila.push({ ...x, destino: norm(pre + '/' + x.rel), conflito: d || '', lote });
      n++; bytes += x.tamanho;
    }
    lote.total = n;
    this.srv.log(`Upload from the PC: ${n} file(s), ${bytes} B, to ${base} (no temporary copy).`);
    this.srv.onActivity();
    this._trabalhar();
    return { ok: true, total: n, bytes, saltados: e.itens.length - n };
  }

  estado() {
    return { fila: this.fila.length, aEnviar: this.aTrabalhar, errosSeq: this.errosSeq, erros: this.erros.slice(0, 10) };
  }

  _erro(rel, e) {
    this.errosSeq++;
    this.erros.unshift({ seq: this.errosSeq, nome: rel, erro: String((e && e.message) || e), em: Date.now() });
    this.erros.length = Math.min(this.erros.length, 50);
    this.srv.log(`Upload from the PC failed: ${rel}: ${(e && e.message) || e}`);
  }

  async _trabalhar() {
    if (this.aTrabalhar) return;
    this.aTrabalhar = true;
    try {
      while (this.fila.length) {
        const x = this.fila.shift();
        if (x.lote.cancelado) continue;
        try { await this._enviarUm(x); } catch (e) {
          if (e.code === 'ECANCELED' || x.lote.cancelado) this.srv.log(`Upload from the PC cancelled: ${x.local}`);
          else this._erro(x.rel, e);
        }
        x.lote.feitos++;
        this.srv.onActivity();
      }
    } finally {
      this.aTrabalhar = false;
      for (const [k, l] of this.lotes) if (l.cancelado || l.feitos >= l.total) this.lotes.delete(k);
    }
  }

  async _enviarUm(x) {
    const srv = this.srv;
    let destino = x.destino;
    let st;
    try { st = fs.statSync(x.local); } catch (e) { throw new Error(`O ficheiro já não está no PC: ${x.local}`); }
    if (x.conflito === 'manter' && srv.index.get(destino)) destino = srv._nomeLivre(parentOf(destino), baseOf(destino));
    const b = srv._backendDe(destino);
    if (!b || ehProtegido(baseOf(destino), '')) throw new Error('Destino protegido ou fora de uma nuvem ativa.');

    // Video the TV cannot show: same question as the uploads from the panel, on the original (no copy).
    let local = x.local, bytes = st.size, convertido = null, guardarMp4 = false;
    const plano = await srv._prepararVideo(x.local, destino, st.size);
    if (plano) { local = convertido = plano.ficheiro; destino = plano.destino; bytes = plano.bytes; guardarMp4 = plano.guardar; }

    const lbl = b.kind === 'gdrive' ? 'enviando (Google Drive)' : 'enviando (Telegram td1:)';
    try {
      for (let tentativa = 1; ; tentativa++) {
        if (x.lote.cancelado) throw Object.assign(new Error('Envio cancelado'), { code: 'ECANCELED' });
        const t = srv._track(lbl, baseOf(destino), bytes, () => { x.lote.cancelado = true; });
        try {
          await b.b.uploadArquivo({
            caminhoLocal: local,
            caminhoDrive: destino,
            index: srv.index,
            desistir: () => x.lote.cancelado,
            onProgress: (done, total) => {
              if (x.lote.cancelado) throw Object.assign(new Error('Envio cancelado'), { code: 'ECANCELED' });
              t.done = done; t.total = total; srv.onActivity();
            },
          });
          break;
        } catch (e) {
          if (e.code === 'ECANCELED' || x.lote.cancelado || tentativa >= MAX_TENTATIVAS) throw e;
          const flood = e.code === 'EBUSY' || /FLOOD|cooldown/i.test(String(e.message));
          if (!flood && e.code !== 'ETIMEDOUT') throw e;
          srv.log(`Upload from the PC: ${baseOf(destino)}: ${e.message}; trying again.`);
          if (flood && srv.storage && typeof srv.storage.esperarPausaFlood === 'function') await srv.storage.esperarPausaFlood();
          else await esperar(this.esperaRepetirMs != null ? this.esperaRepetirMs : 5000);
        } finally {
          srv._untrack(t);
        }
      }
      if (convertido && guardarMp4) { srv._guardarMp4(convertido, destino); convertido = null; }
    } finally {
      if (convertido) try { fs.rmSync(convertido, { force: true }); } catch {}
    }
  }
}

module.exports = { EnvioDoPc, abrirJanelaDoSistema, lerEscolha, scriptWindows };
