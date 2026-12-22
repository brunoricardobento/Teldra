'use strict';
/**
 * Opens a web address in the system's default browser, i.e. in the user's own main profile, where they are
 * already signed in. The panel is a browser window with a separate profile (dados/janela, see janela.js), so
 * anything it opened itself (window.open, target=_blank) landed in a profile with no sign-ins.
 * Every external link and the Google sign-in go through here.
 */

/** Only complete https addresses, with nothing a command line could take for something else. */
function ehEnderecoWeb(url) {
  const s = String(url || '');
  if (!/^https:\/\//i.test(s) || /[\s"'<>`\\]/.test(s)) return false;
  try { const u = new URL(s); return !!u.hostname && !u.username && !u.password; } catch { return false; }
}

/**
 * Resolves { ok } once the browser was called. ok:false = this system has no way to open it (no xdg-open or no
 * default browser): the panel then opens the address itself, as a last resort.
 */
function abrirNoNavegadorPadrao(url, { plataforma = process.platform, spawnImpl, esperaMs = 2000 } = {}) {
  if (!ehEnderecoWeb(url)) return Promise.reject(Object.assign(new Error('Endereço inválido.'), { code: 'EINVAL' }));
  const lancar = spawnImpl || require('child_process').spawn;
  const [cmd, args] = plataforma === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : plataforma === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve) => {
    let filho;
    try { filho = lancar(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }); } catch { return resolve({ ok: false, cmd }); }
    // xdg-open may stay alive as long as the browser it started: no answer within esperaMs means it is open.
    const t = setTimeout(() => resolve({ ok: true, cmd }), esperaMs);
    const fim = (ok) => { clearTimeout(t); resolve({ ok, cmd }); };
    filho.on('error', () => fim(false));
    // The exit code of rundll32 means nothing; xdg-open and open return an error when nothing was opened.
    filho.on('exit', (c) => fim(plataforma === 'win32' || c === 0));
    filho.unref();
  });
}

module.exports = { ehEnderecoWeb, abrirNoNavegadorPadrao };
