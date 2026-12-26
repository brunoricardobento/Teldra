'use strict';
/**
 * Firewall do Windows: a TV tem de conseguir ligar-se ao node.exe em uso para ler o que se transmite.
 *  - estado(): só lê as regras (sem administrador). Fora do Windows não há nada a dizer.
 *  - permitir(): só quando o utilizador carrega no botão. Pede administrador (UAC) e mexe apenas nas regras
 *    deste programa, nos perfis privado e domínio. Nunca desliga a Firewall.
 */
const path = require('path');
const { execFile } = require('child_process');

const NOME_REGRA = 'Teldra - transmitir para a TV'; // o mesmo nome que o instalador usa (teldra.iss)
const PORTA = 8390;
const DOMINIO_PRIVADO = 3; // perfis: 1 = domínio, 2 = privado, 4 = público
const psAspas = (s) => "'" + String(s).replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'";
const codificar = (ps) => Buffer.from(ps, 'utf16le').toString('base64');
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function correr(ps, tempo) {
  return new Promise((resolve, reject) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', codificar('[Console]::OutputEncoding=[Text.Encoding]::UTF8\n' + ps)],
      { windowsHide: true, timeout: tempo, encoding: 'utf8' }, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

const scriptLer = (exe) => `
$ErrorActionPreference = 'Stop'
$exe = ${psAspas(exe)}
$p = New-Object -ComObject HNetCfg.FwPolicy2
$atual = [int]$p.CurrentProfileTypes
$ligados = 0; $tudo = 0
foreach ($b in 1, 2, 4) { if ($p.FirewallEnabled($b)) { $ligados += $b }; if ($p.BlockAllInboundTraffic($b)) { $tudo += $b } }
$regras = @(foreach ($r in $p.Rules) {
  if ($r.Direction -eq 1 -and $r.Enabled -and $r.ApplicationName -and [Environment]::ExpandEnvironmentVariables($r.ApplicationName) -eq $exe) {
    @{ permite = ($r.Action -eq 1); perfis = ([int]$r.Profiles -band 7); protocolo = [int]$r.Protocol; portas = [string]$r.LocalPorts }
  }
})
@{ atual = $atual; ligados = $ligados; tudo = $tudo; regras = $regras } | ConvertTo-Json -Compress -Depth 4
`;

/** A regra abrange a porta da TV? (vazio ou * = todas; aceita listas e intervalos) */
function abrangePorta(portas) {
  const t = String(portas || '*').trim();
  return t === '*' || t.split(',').some((x) => { const [a, b] = x.split('-').map(Number); return PORTA >= a && PORTA <= (b === undefined ? a : b); });
}

/** 'ok' | 'falta' (sem regra) | 'bloqueio' (regra Block, que ganha à Allow) | 'publica' (rede pública) | 'tudo' (recusa todas as entradas) */
function avaliar(d) {
  if (!(d.atual & d.ligados)) return 'ok'; // Firewall desligada nesta rede
  const perfis = d.atual & DOMINIO_PRIVADO;
  if (!perfis) return 'publica';
  const vigiados = perfis & d.ligados;
  if (!vigiados) return 'ok';
  if (d.tudo & vigiados) return 'tudo';
  const regras = [].concat(d.regras || []).filter((r) => (r.perfis & vigiados) && abrangePorta(r.portas));
  // 6 = TCP (a TV a ler o ficheiro), 17 = UDP (as respostas da procura), 256 = todos
  if (regras.some((r) => !r.permite && [6, 17, 256].includes(r.protocolo))) return 'bloqueio';
  const permitidos = regras.filter((r) => r.permite && [6, 256].includes(r.protocolo)).reduce((n, r) => n | r.perfis, 0);
  return (permitidos & vigiados) === vigiados ? 'ok' : 'falta';
}

async function estado({ exe = process.execPath, plataforma = process.platform, ler = (ps) => correr(ps, 20000) } = {}) {
  if (plataforma !== 'win32') return { estado: 'ok', programa: exe };
  return { estado: avaliar(JSON.parse(await ler(scriptLer(exe)))), programa: exe };
}

/**
 * Corre como administrador. Os bloqueios deste programa deixam de valer nas redes privadas e de domínio (na pública
 * ficam como estavam; se só valiam nas outras, a regra é desativada, não apagada) e junta-se a regra que permite.
 */
const scriptPermitir = (exe) => `
$ErrorActionPreference = 'Stop'
try {
  $exe = ${psAspas(exe)}
  $nome = ${psAspas(NOME_REGRA)}
  $p = New-Object -ComObject HNetCfg.FwPolicy2
  $existe = $false
  foreach ($r in @($p.Rules)) {
    if ($r.Direction -ne 1 -or -not $r.ApplicationName -or [Environment]::ExpandEnvironmentVariables($r.ApplicationName) -ne $exe) { continue }
    if ($r.Action -eq 0 -and $r.Enabled -and ($r.Profiles -band 3)) {
      if ($r.Profiles -band 4) { $r.Profiles = 4 } else { $r.Enabled = $false }
    } elseif ($r.Action -eq 1 -and $r.Name -eq $nome) {
      $r.Protocol = 256; $r.Profiles = 3; $r.Enabled = $true; $existe = $true
    }
  }
  if (-not $existe) {
    $n = New-Object -ComObject HNetCfg.FWRule
    $n.Name = $nome; $n.ApplicationName = $exe; $n.Direction = 1; $n.Action = 1; $n.Protocol = 256; $n.Profiles = 3; $n.Enabled = $true
    $p.Rules.Add($n)
  }
  exit 0
} catch { exit 1 }
`;

const scriptElevar = (exe) => `
$ErrorActionPreference = 'Stop'
try { $x = Start-Process -FilePath ${psAspas(POWERSHELL)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${codificar(scriptPermitir(exe))}' }
catch { 'recusado'; exit 0 }
if ($x.ExitCode -eq 0) { 'feito' } else { 'falhou' }
`;

let aPermitir = null;
/** Pede administrador e cria a regra. Devolve o estado relido das regras, nunca o que se espera delas. */
function permitir({ exe = process.execPath, plataforma = process.platform, elevar = (ps) => correr(ps, 300000), ler } = {}) {
  if (aPermitir) return aPermitir;
  aPermitir = (async () => {
    if (plataforma !== 'win32') return { estado: 'ok', programa: exe };
    const r = String(await elevar(scriptElevar(exe))).trim();
    if (r === 'recusado') throw new Error('O Windows não recebeu a autorização. A Firewall ficou como estava.');
    const depois = await estado({ exe, plataforma, ler });
    if (r !== 'feito' || depois.estado === 'falta' || depois.estado === 'bloqueio') throw new Error('A regra não ficou ativa na Firewall do Windows.');
    return depois;
  })().finally(() => { aPermitir = null; });
  return aPermitir;
}

module.exports = { estado, permitir, _interno: { avaliar, abrangePorta, scriptPermitir, scriptLer, NOME_REGRA } };
