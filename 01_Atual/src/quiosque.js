'use strict';
/**
 * Modo quiosque (Teldra Live): o PC só serve para o Teldra, sem ambiente de trabalho.
 * Liga-se com a variável TELDRA_QUIOSQUE=1, posta pela sessão do Teldra Live.
 *
 * Neste modo não há bandeja nem gestor de ficheiros, e o painel tem de fazer o que o
 * ambiente de trabalho faria: escolher a rede Wi‑Fi (NetworkManager, nmcli) e desligar
 * ou reiniciar o PC (systemd). As regras do polkit do Teldra Live deixam o utilizador
 * fazê-lo sem palavra-passe.
 */
const { execFile } = require('child_process');

const emQuiosque = (env = process.env) => env.TELDRA_QUIOSQUE === '1';

function correr(cmd, args, limiteMs = 30000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: limiteMs, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || '').replace(/^Error:\s*/i, '').trim() || err.message;
        const e = new Error(msg);
        e.code = err.code === 'ENOENT' ? 'ENOENT' : 'EIO';
        return reject(e);
      }
      resolve(stdout);
    });
  });
}

/** Divide uma linha do nmcli -t (campos separados por «:», com «\:» e «\\» escapados). */
function camposNmcli(linha) {
  const out = [];
  let atual = '';
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (c === '\\' && i + 1 < linha.length) { atual += linha[++i]; continue; }
    if (c === ':') { out.push(atual); atual = ''; continue; }
    atual += c;
  }
  out.push(atual);
  return out;
}

/** Redes da lista do nmcli: uma por nome (a de sinal mais forte), as escondidas fora, a ligada primeiro. */
function lerRedes(texto) {
  const porNome = new Map();
  for (const linha of String(texto || '').split('\n')) {
    if (!linha.trim()) continue;
    const [emUso, ssid, sinal, seguranca] = camposNmcli(linha);
    if (!ssid) continue;
    const rede = { ssid, sinal: Number(sinal) || 0, segura: !!(seguranca && seguranca !== '--'), ligada: emUso === '*' };
    const ja = porNome.get(ssid);
    if (!ja || rede.ligada || (!ja.ligada && rede.sinal > ja.sinal)) porNome.set(ssid, rede);
  }
  return [...porNome.values()].sort((a, b) => (b.ligada - a.ligada) || (b.sinal - a.sinal) || a.ssid.localeCompare(b.ssid));
}

async function listarWifi({ procurar = true } = {}) {
  const [estado, lista] = await Promise.all([
    correr('nmcli', ['-t', '-f', 'STATE,CONNECTIVITY,WIFI', 'general']).catch(() => ''),
    correr('nmcli', ['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', procurar ? 'yes' : 'no'], 45000),
  ]);
  const [geral, internet, wifi] = camposNmcli(String(estado).trim());
  return { estado: geral || '', internet: internet === 'full', wifiLigado: wifi !== 'disabled', redes: lerRedes(lista) };
}

async function ligarWifi({ ssid, senha } = {}) {
  ssid = String(ssid || '');
  if (!ssid || ssid.length > 64) throw Object.assign(new Error('Escolha uma rede.'), { code: 'EINVAL' });
  const args = ['device', 'wifi', 'connect', ssid];
  if (senha) args.push('password', String(senha));
  try {
    await correr('nmcli', args, 60000);
  } catch (e) {
    if (/secrets were required|password|802-11-wireless-security/i.test(e.message)) {
      throw Object.assign(new Error('A palavra-passe da rede não está certa.'), { code: 'EACCES' });
    }
    throw e;
  }
  return { ok: true, ssid };
}

async function energia(acao) {
  if (acao !== 'poweroff' && acao !== 'reboot') throw Object.assign(new Error('Ação inválida.'), { code: 'EINVAL' });
  await correr('systemctl', [acao], 15000);
  return { ok: true };
}

module.exports = { emQuiosque, camposNmcli, lerRedes, listarWifi, ligarWifi, energia };
