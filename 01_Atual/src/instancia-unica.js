'use strict';
/**
 * Um só servidor Teldra por pasta de dados.
 *
 * A porta (8388) já impede dois servidores a responder, mas o segundo só dava por isso depois de
 * ligar a sessão do Telegram e ler os índices (dois clientes com a mesma sessão ao mesmo tempo).
 * Este trinco, criado logo no início com «wx» (falha se já existir), faz o segundo desistir antes
 * de tocar em nada. Guarda o PID; um trinco de um processo que já morreu (corte de luz, kill) é
 * apagado e tomado. No Linux confirma-se ainda pela linha de comandos que o PID é mesmo um Teldra,
 * porque o sistema pode ter dado esse número a outro programa entretanto.
 */
const fs = require('fs');

function pidVivo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function eTeldra(pid, plataforma = process.platform) {
  if (plataforma === 'linux') {
    try { return /server\.js/.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return true; }
  }
  if (plataforma === 'win32') {
    // O Windows reaproveita PIDs depressa: o dono tem de ser um node.exe. Na dúvida (tasklist falhou), conta como Teldra.
    try {
      const r = require('child_process').spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (r.status !== 0 || !r.stdout) return true;
      return /"node\.exe"/i.test(r.stdout);
    } catch { return true; }
  }
  return true;
}

/**
 * Tenta ficar com o trinco. Devolve { ok: true, libertar } ou { ok: false, pid } se outro Teldra
 * vivo o tiver.
 */
function obterTrinco(arquivo, { pid = process.pid, vivo = pidVivo, teldra = eTeldra } = {}) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try {
      fs.writeFileSync(arquivo, String(pid), { flag: 'wx', mode: 0o600 });
      let libertado = false;
      const libertar = () => {
        if (libertado) return;
        libertado = true;
        try { if (Number(fs.readFileSync(arquivo, 'utf8').trim()) === pid) fs.rmSync(arquivo, { force: true }); } catch {}
      };
      process.once('exit', libertar);
      return { ok: true, libertar };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return { ok: true, libertar: () => {} }; // sem escrita na pasta: não bloqueia
    }
    let dono = 0;
    try { dono = Number(fs.readFileSync(arquivo, 'utf8').trim()); } catch {}
    if (dono && dono !== pid && vivo(dono) && teldra(dono)) return { ok: false, pid: dono };
    // Trinco abandonado (ou vazio, de uma escrita cortada): apaga e tenta outra vez.
    try { fs.rmSync(arquivo, { force: true }); } catch {}
  }
  return { ok: true, libertar: () => {} };
}

module.exports = { obterTrinco, pidVivo };
