'use strict';
/**
 * Definições de sistema multiplataforma:
 *  - Windows: listar letras de unidade livres via [IO.DriveInfo]::GetDrives() (máscara Win32,
 *    sem I/O nem deadlock com o próprio disco WebDAV M: ou unidades de rede Y:/Z:);
 *    ativar/desativar arranque automático silencioso via pasta Startup do utilizador.
 *  - Linux: ativar/desativar arranque automático via ~/.config/autostart/teldra.desktop.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFile } = require('child_process');

const APP_ROOT = path.resolve(__dirname, '..');

function startupWindowsLnk() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Teldra.lnk');
}

function autostartLinuxDesktop() {
  return path.join(os.homedir(), '.config', 'autostart', 'teldra.desktop');
}

function parseDrivesOutput(txt) {
  const set = new Set();
  for (const part of String(txt || '').split(/[,\r\n\s]+/)) {
    const m = /^([A-Za-z]):/.exec(part.trim());
    if (m) set.add(m[1].toUpperCase() + ':');
  }
  return set;
}

/** Obtém letras de unidade em uso no Windows de forma assíncrona (não bloqueia o event loop WebDAV!). */
function obterLetrasEmUsoWindowsAsync() {
  if (process.platform !== 'win32') return Promise.resolve(new Set());
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-Command', '[IO.DriveInfo]::GetDrives().Name -join ","'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) return resolve(new Set(['C:']));
        resolve(parseDrivesOutput(stdout));
      },
    );
  });
}

async function listarLetrasWindows(letraAtual = '', excluirLetras = []) {
  if (process.platform !== 'win32') return [];
  const atualNorm = String(letraAtual || '').toUpperCase().replace(/\\+$/, '');
  const excluir = new Set(
    (Array.isArray(excluirLetras) ? excluirLetras : [excluirLetras])
      .filter(Boolean)
      .map((x) => String(x).toUpperCase().replace(/\\+$/, ''))
      .filter((x) => x !== atualNorm),
  );
  const emUso = await obterLetrasEmUsoWindowsAsync();
  const todas = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => l + ':');
  const livres = [];
  for (const l of todas) {
    if (excluir.has(l)) continue;
    if (!emUso.has(l) || l === atualNorm) {
      livres.push({ letter: l, current: l === atualNorm });
    }
  }
  return livres;
}

function estadoArranqueAutomatico() {
  if (process.platform === 'win32') {
    return fs.existsSync(startupWindowsLnk());
  }
  return fs.existsSync(autostartLinuxDesktop());
}

function definirArranqueAutomatico(ativar) {
  if (process.platform === 'win32') {
    const lnk = startupWindowsLnk();
    if (!ativar) {
      try { fs.rmSync(lnk, { force: true }); } catch {}
      return { enabled: false, path: lnk };
    }
    const vbs = path.join(APP_ROOT, 'scripts', 'iniciar-oculto.vbs');
    const ps = [
      '$s = New-Object -ComObject WScript.Shell',
      `$sc = $s.CreateShortcut('${lnk.replace(/'/g, "''")}')`,
      `$sc.TargetPath = 'wscript.exe'`,
      `$sc.Arguments = '"${vbs.replace(/"/g, '""')}"'`,
      `$sc.WorkingDirectory = '${APP_ROOT.replace(/'/g, "''")}'`,
      `$sc.Description = 'Teldra - Arranque silencioso com o Windows'`,
      '$sc.Save()',
    ].join('; ');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error('Falha ao configurar arranque no Windows: ' + (r.stderr || '').trim());
    return { enabled: true, path: lnk };
  }

  const desktop = autostartLinuxDesktop();
  if (!ativar) {
    try { fs.rmSync(desktop, { force: true }); } catch {}
    return { enabled: false, path: desktop };
  }
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  const content = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Teldra',
    'Comment=Teldra — arranque e montagem automática',
    `Exec="${process.execPath}" "${path.join(APP_ROOT, 'server.js')}" serve --porta 8388 --montar auto`,
    `Path=${APP_ROOT}`,
    'Icon=folder-remote',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
  fs.writeFileSync(desktop, content, 'utf8');
  return { enabled: true, path: desktop };
}

module.exports = {
  obterLetrasEmUsoWindowsAsync,
  listarLetrasWindows,
  estadoArranqueAutomatico,
  definirArranqueAutomatico,
  startupWindowsLnk,
  autostartLinuxDesktop,
};
