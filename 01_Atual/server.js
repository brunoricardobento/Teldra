'use strict';
/**
 * Teldra — Aplicação Multi-Nuvem (Google Drive API v3 + Telegram compatível com o formato TeleDrive)
 * para Windows e Linux!
 *
 * - Modo adaptativo automático:
 *     • Só Telegram → Raiz `/` (compatível com o formato TeleDrive `td1:` v1/v2)
 *     • Só Google Drive → Raiz `/` nativa Google Drive (`changes.list` em tempo real)
 *     • Ambos ligados → `/Telegram` + `/GoogleDrive` com transferência direta entre nuvens!
 * - Controlo rigoroso de Cache: limpeza de órfãos `dados/temp` ao arrancar, limites configuráveis
 *   de VFS (`--vfs-cache-max-size`, `--vfs-cache-max-age`) e Prévias, e botão "Limpar Cache Agora".
 */

// A cancelled upload (✕ in the panel) makes gramJS's upload workers stop with USER_CANCELED; one of them can
// fail before gramJS starts waiting for them, which Node reports as an unhandled rejection and used to bring
// the whole Teldra down (18/12). Those are expected: ignore them. Anything else still stops the Teldra.
process.on('unhandledRejection', (e) => {
  if (e && (e.code === 'ECANCELED' || e.message === 'USER_CANCELED')) return;
  throw e;
});
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
const { TELDRA_NOME, TELDRA_VERSAO } = require('./src/app-info');

const VERSAO = TELDRA_VERSAO;

// O gramJS (requestIter.js) faz sleep(waitTime - (agora - lastLoad)) com lastLoad = 0 na primeira página
// das listagens (iterDialogs/iterMessages): o setTimeout recebe um número negativo enorme e o Node avisa
// "TimeoutNegativeWarning". É inofensivo (dorme 1 ms); calamos só esse caso e deixamos os outros avisos.
{
  const avisosPadrao = process.listeners('warning');
  process.removeAllListeners('warning');
  process.on('warning', (w) => {
    if (w && w.name === 'TimeoutNegativeWarning' && (/requestIter/.test(String(w.stack || '')) || /^-1\d{9}/.test(String(w.message || '')))) return;
    for (const f of avisosPadrao) f.call(process, w);
  });
}

// Pasta dos dados: TELDRA_DIR, ou a pasta do utilizador quando a app foi instalada
// por um instalador (marca instalado.txt), ou dados/ ao lado da app (modo portátil).
function pastaDadosPadrao() {
  if (!fs.existsSync(path.join(__dirname, 'instalado.txt'))) return path.join(__dirname, 'dados');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Teldra');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'teldra');
}
const DIR = process.env.TELDRA_DIR || process.env.TELEDISCO_DIR || pastaDadosPadrao();
const ARQ_CONFIG = path.join(DIR, 'config.json');
const ARQ_SERVIDOR = path.join(DIR, 'servidor.json');

function garantirDir() {
  fs.mkdirSync(DIR, { recursive: true });
  try { fs.chmodSync(DIR, 0o700); } catch {}
}
function lerConfig() {
  garantirDir();
  try { return JSON.parse(fs.readFileSync(ARQ_CONFIG, 'utf8')); } catch { return {}; }
}
function gravarConfig(cfg) {
  garantirDir();
  const tmp = ARQ_CONFIG + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, ARQ_CONFIG);
  try { fs.chmodSync(ARQ_CONFIG, 0o600); } catch {}
}
function log(...a) {
  console.log('[' + new Date().toLocaleTimeString('pt-PT') + ']', ...a);
}

let rl = null;
function perguntar(q) {
  if (!rl) rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) => rl.question(q, (a) => r(String(a || '').trim())));
}
function perguntarSenha(q) {
  return new Promise((resolve) => {
    process.stdout.write(q);
    let buf = '';
    const wasRaw = process.stdin.isRaw;
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    const ondata = (ch) => {
      const c = ch.toString('utf8');
      if (c === '\r' || c === '\n') done();
      else if (c === '\x03') { process.stdout.write('\n'); process.exit(1); }
      else if (c === '\x7f' || c === '\b') buf = buf.slice(0, -1);
      else buf += c;
    };
    const done = () => {
      process.stdin.removeListener('data', ondata);
      if (process.stdin.isTTY && wasRaw !== undefined) process.stdin.setRawMode(wasRaw);
      process.stdin.pause();
      process.stdout.write('\n');
      resolve(buf);
    };
    process.stdin.on('data', ondata);
  });
}
function fecharLeitura() { if (rl) { rl.close(); rl = null; } }

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  const temMais = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!temMais) { d = d.replace(/^0+/, ''); if (d.length === 10 || d.length === 11) d = '55' + d; }
  if (d.length < 8) throw new Error('Número incompleto. Ex.: +351912345678');
  return '+' + d;
}

const { IndexStore } = require('./src/index-store');
const { TelegramStorage } = require('./src/telegram');
const { DriveServer, PASTA_MEU_DISCO } = require('./src/webdav');
const { PonteTeleDrive, codificarManifesto } = require('./src/teledrive');
const { PonteGoogleDrive } = require('./src/gdrive');
const canais = require('./src/canais');
const { Sincronizacao } = require('./src/sincronizacao');
const { FilaReleitura, lerAoAbrir } = require('./src/releitura');
const { FilaDiscos, PrimeiraLeitura } = require('./src/fila-discos');
const velocimetro = require('./src/velocimetro');
const envios = require('./src/envios');
const historico = require('./src/historico');
const offline = require('./src/offline');
const cifra = require('./src/cifra');
const { MotorCifra } = require('./src/motor-cifra');
const { lerChaveEmbutida, chaveDoAmbiente } = require('./src/chave-api');
const { normalizarRate } = require('./src/telegram');
const proxyTg = require('./src/proxy');
const { montarComRclone, encontrarRclone, rotuloVolume, pastaLivreLinux, limparMontagensOrfas } = require('./src/rclone-mount');
const { abrirNoNavegadorPadrao } = require('./src/navegador');
const { abrirJanelaPainel, fecharJanelaPainel, focarJanelaPainel, iniciarBandeja, idiomaBandeja } = require('./src/janela');
const { encontrarFerramentaMedia, encontrarVlc } = require('./src/media-subs');
const quiosque = require('./src/quiosque');
const conversaoVideo = require('./src/conversao-video');
const transmitir = require('./src/transmitir');
const miniaturas = require('./src/miniaturas');
const atualizacoes = require('./src/atualizacoes');
const { ehPrograma } = require('./src/programas');
const EXT_MEDIA_SISTEMA = /\.(mp4|m4v|mkv|webm|avi|mov|wmv|flv|mpg|mpeg|ts|m2ts|3gp|ogv|vob|rmvb|rm|mp3|m4a|aac|flac|ogg|oga|opus|wav|wma|mka)$/i;
const { listarLetrasWindows, estadoArranqueAutomatico, definirArranqueAutomatico } = require('./src/system-settings');
const { migrarArranqueAntigo, traduzirPontoAntigo } = require('./src/migracao-nome');
const { normalizarConfigCache, limparTempOrfaos, estatisticasCache, limparTudoCache, apagarMiniaturas, pendentesRclone, descartarPendentes } = require('./src/cache-manager');
const pastaCache = require('./src/pasta-cache');
const { obscureToken, revealToken } = require('./src/gdrive');

// A chave da API do Telegram (api_id/api_hash) vive na pasta de dados (config.json), para sobreviver a
// reinstalações e atualizações. Os instaladores não levam chave nenhuma (decisão do Bruno, 05/12).
// Recursos: variáveis de ambiente e, no modo portátil, src/ ou vendor/chave-api.dat.
function chaveApi(cfg) {
  if (cfg.apiId && cfg.apiHash) return { apiId: String(cfg.apiId), apiHash: String(cfg.apiHash), custom: true, origem: 'dados' };
  const amb = chaveDoAmbiente();
  if (amb) return { ...amb, custom: true, origem: 'ambiente' };
  if (cfg.chaveRemovida) return null;
  const emb = lerChaveEmbutida();
  return emb ? { ...emb, custom: false, origem: 'embutida' } : null;
}

/** No arranque: copia a chave antiga (chave-api.dat do modo portátil) para a pasta de dados, uma vez. */
function migrarChaveParaDados(cfg) {
  if ((cfg.apiId && cfg.apiHash) || cfg.chaveRemovida || chaveDoAmbiente()) return false;
  const emb = lerChaveEmbutida();
  if (!emb) return false;
  cfg.apiId = emb.apiId; cfg.apiHash = emb.apiHash;
  gravarConfig(cfg);
  log('Chave da API do Telegram copiada para a pasta de dados (' + DIR + '). A sessão mantém-se.');
  return true;
}

function mascaraApiId(id) {
  const s = String(id || '');
  if (s.length <= 4) return s ? '****' : '';
  return '*'.repeat(Math.max(2, s.length - 4)) + s.slice(-4);
}

function novoStorage(cfg, logFn) {
  const k = chaveApi(cfg);
  if (!k) throw new Error('Falta a chave da API do Telegram. Guarda-a primeiro em Definições → Telegram (os passos estão lá).');
  const cc = normalizarConfigCache(cfg.cache);
  return new TelegramStorage({
    apiId: k.apiId, apiHash: k.apiHash,
    session: cfg.session || '',
    log: logFn || (() => {}),
    cacheDir: path.join(DIR, 'previas'),
    previasMaxBytes: cc.previasMaxMb * 1024 * 1024,
    rate: normalizarRate(cfg.telegram),
    proxy: proxyTg.proxyAtivo(cfg.proxy),
  });
}

// ==================== LOGIN VIA CLI ====================
async function fazerLoginCli(cfg, usarQr) {
  const tg = novoStorage(cfg);
  await tg.connect();
  if (usarQr) {
    console.log('Abra o Telegram no telemóvel: Definições → Dispositivos → Ligar dispositivo de secretária.');
    const cancel = { cancelled: false };
    let mostrado = '';
    const r = await tg.qrLogin(async (url) => {
      if (url === mostrado) return;
      mostrado = url;
      const QRCode = require('qrcode');
      console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
    }, cancel);
    if (r.needPassword) {
      const pw = await perguntarSenha('Palavra-passe 2FA: ');
      await tg.checkPassword(pw);
    }
  } else {
    const phone = normalizaTelefone(await perguntar('Número de telefone (ex. +351912345678): '));
    await tg.sendCode(phone);
    const codigo = await perguntar('Código recebido: ');
    const r = await tg.signIn(codigo);
    if (r.needPassword) {
      const pw = await perguntarSenha('Palavra-passe 2FA: ');
      await tg.checkPassword(pw);
    }
  }
  cfg.session = tg.sessionString();
  gravarConfig(cfg);
  try {
    const pCli = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir: path.join(DIR, 'temp'), log: (m) => log('[Telegram]', m) });
    await pCli.preparar({ criarSeAusente: true });
  } catch (e) {
    log('[Telegram] Aviso ao preparar canal TeleDrive no login CLI:', e.message || String(e));
  }
  log('Sessão guardada.');
  await tg.disconnect();
}

// ==================== SERVIDOR MULTI-NUVEM ====================
async function iniciarServidor(cfg, opts) {
  // Transfer history and «Available offline» copies (same as the Android app), in dados/.
  historico.iniciar(DIR);
  offline.iniciar(DIR);
  // Fotogramas dos vídeos nas Miniaturas: só com ffmpeg; guardados para sempre em dados/miniaturas
  transmitir.configurar({ log, tvs: cfg.transmitirTvs || [], aoMudarTvs: (l) => { cfg.transmitirTvs = l; gravarConfig(cfg); } });
  conversaoVideo.configurar({ preferencia: cfg.conversaoVideo || 'perguntar', aoMudar: (p) => { cfg.conversaoVideo = p; gravarConfig(cfg); } });
  conversaoVideo.configurarGuardar({ modo: cfg.conversaoGuardar || 'apagar', pasta: cfg.conversaoPasta || '', aoMudar: (g) => { cfg.conversaoGuardar = g.modo; cfg.conversaoPasta = g.pasta; gravarConfig(cfg); } });
  miniaturas.configurarVideo({ ligado: cfg.miniaturasVideo !== false, dir: path.join(DIR, 'miniaturas'), ffmpeg: () => encontrarFerramentaMedia('ffmpeg') });
  // Miniaturas: sem limite por omissão (só o botão «Apagar miniaturas» as remove).
  require('./src/fila-miniaturas').configurar({ dir: path.join(DIR, 'miniaturas'), maxBytes: normalizarConfigCache(cfg.cache).miniaturasMaxMb * 1024 * 1024 });
  // Reinício pedido pelo painel: espera que a instância anterior largue a porta e os discos.
  const pidAnterior = Number(process.env.TELDRA_ESPERAR_PID || 0);
  delete process.env.TELDRA_ESPERAR_PID;
  if (pidAnterior) {
    for (let i = 0; i < 160; i++) {
      try { process.kill(pidAnterior, 0); } catch { break; }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  // Um só servidor por pasta de dados: um segundo arranque (atalho clicado duas vezes, arranque automático
  // mais o atalho) desiste aqui, antes de ligar a sessão do Telegram, e o painel abre no que já corre.
  const trinco = require('./src/instancia-unica').obterTrinco(path.join(DIR, 'servidor.lock'));
  if (!trinco.ok) {
    throw new Error(`O ${TELDRA_NOME} já está a correr (processo ${trinco.pid}). Não arranco um segundo servidor; use o ícone na bandeja ou o atalho Iniciar-Teldra.`);
  }
  // Se o servidor ficar preso, o registo diz há quanto tempo e em que função (src/vigia-bloqueio.js)
  require('./src/vigia-bloqueio').iniciarVigiaBloqueio();
  const tokenReinicio = process.env.TELDRA_TOKEN_REINICIO || '';
  delete process.env.TELDRA_TOKEN_REINICIO;
  // Limpeza automática de temporários órfãos no arranque (evita acumulação em disco!)
  // Onde ficam a cache dos discos, os temporários e a leitura antecipada da TV: a pasta do costume, ou a que o
  // utilizador escolheu (src/pasta-cache.js). Decide-se aqui, uma vez por arranque.
  const locais = await pastaCache.resolverComEspera(DIR, cfg.pastaCache, { log: (m) => log(m) });
  if (locais.falta) log(`[Cache] A pasta da cache escolhida não está acessível (${locais.falta}): nesta sessão uso a do costume.`);
  else if (locais.pasta) log(`[Cache] Pasta da cache: ${locais.pasta}`);
  if (locais.pasta) { limparTempOrfaos(locais.tv, 0); transmitir.configurar({ pastaTampao: locais.tv }); }
  const locaisCache = () => ({ ...locais, antigas: pastaCache.cachesAntigas(DIR, cfg.pastaCache, locais) });
  /** O disco da cache foi desligado a meio da sessão? Diz-se antes de montar, em vez de criar a pasta noutro sítio. */
  function exigirPastaCache() {
    if (locais.pasta && !pastaCache.disponivel(locais.pasta, (cfg.pastaCache || {}).id)) throw new Error('A pasta da cache não está acessível. Liga o disco onde ela está, ou reinicia o Teldra para usar a do costume.');
  }
  const tmpDir = locais.temp;
  const orfaos = limparTempOrfaos(tmpDir, 0);
  try { migrarArranqueAntigo(definirArranqueAutomatico, (m) => log(m)); } catch {}
  if (orfaos.removidos > 0) {
    log(`[Cache] Limpos ${orfaos.removidos} temporário(s) órfão(s) no arranque (${(orfaos.bytes / 1024 / 1024).toFixed(1)} MB libertados).`);
  }

  const index = new IndexStore(path.join(DIR, 'indice.json'));
  const metaInfo = { account: '', mount: '', mounts: { telegram: '', gdrive: '' }, syncPaused: !!cfg.syncPaused };
  // «Montar no arranque» de cada nuvem, lido pelo painel em /_api/status (menu do clique direito dos discos).
  Object.defineProperty(metaInfo, 'autoMount', {
    enumerable: true,
    get() { return { telegram: ponte ? arranqueDisco(idAtivo()) : autoMountAtivo('telegram'), gdrive: autoMountAtivo('gdrive') }; },
  });
  let tg = null;
  // Estado do proxy para o painel (src/proxy.js).
  function estadoProxy() {
    const c = proxyTg.normalizarConfigProxy(cfg.proxy);
    return { ligado: c.ligado, ativo: c.ativo, servidores: c.servidores };
  }
  let motorCifra = null; // definido mais abaixo, junto da encriptação
  let ponte = null;
  let gdrive = new PonteGoogleDrive({ dadosDir: DIR, log: (m) => log('[GoogleDrive]', m) });
  gdrive.tokenRefresher = refreshViaRclone;
  // A conta voltou a ser aceite: as cópias que o disco tinha em espera seguem já (o rclone espera até 5 min).
  const enviarEmEsperaGdrive = gdrive.aoRecuperar = () => { if (montagens.gdrive) require('./src/envios').acelerarFila(montagens.gdrive).catch(() => {}); };
  const montagens = { telegram: null, gdrive: null };
  let authPending = { tg: null, cancel: null, state: 'idle', qrDataUrl: '', error: '' };
  let quickAuth = { proc: null, state: 'idle', error: '', warning: '' };
  let server = null;
  // Discos do Telegram: lista vinda do Telegram e montagens extra (uma letra por disco).
  let listaCanais = { discos: [], outros: [], semMarca: [] };
  canais.definirLingua(idiomaBandeja(cfg.idioma || 'auto')); // língua dos avisos nos discos novos
  const extras = new Map(); // id do canal -> { ponte, index, server, mount, disco }
  // Discos secundários ativos no painel (além do disco de destino): id -> { disco, ponte, index, srv }
  const painel = new Map();

  function cacheOpts() { return normalizarConfigCache(cfg.cache); }

  // ---- Onde montar cada disco ----
  // Windows: letra guardada, ou T: (Telegram) e G: (Google Drive) por omissão, se estiverem livres.
  // Linux: a pasta tem o nome do disco (~/<nome do disco>, ~/Google Drive), que é o que o Nemo mostra.
  const CASA = os.homedir();
  const expandirCasa = (p) => String(p || '').replace(/^~(?=$|\/)/, CASA);
  /** Nome do disco ativo do Telegram, sem o prefixo «TeleDrive» nem o sufixo de aviso. */
  function nomeDiscoAtivo() {
    const id = idAtivo();
    const d = (listaCanais.discos || []).find((x) => x.id === id);
    if (d && (d.nome || d.title)) return d.nome || d.title;
    const c = ponte && ponte.estado && ponte.estado.canal;
    return (c && c.title) ? canais.nomeDeTitulo(c.title) : 'Telegram';
  }
  /** Linux: o ponto guardado foi escolhido pelo Teldra (ou é um ~/Teldra* antigo)? Então segue o nome atual do disco. */
  function ehPontoAutoLinux(p) {
    if (process.platform === 'win32') return false;
    if (!p || p === 'auto') return true;
    const abs = path.resolve(expandirCasa(p));
    if ((cfg.pontosAutoLinux || []).includes(abs)) return true;
    return path.dirname(abs) === CASA && /^(Teldra(-.*)?|Google Drive|TeleDiscoDrive|TeleDisco-GoogleDrive)$/.test(path.basename(abs));
  }
  /** Linux: ~/<nome>, lembrado como escolhido pelo Teldra (para seguir o nome se o disco mudar de nome). */
  function pontoAutoLinux(nome, reserva) {
    const p = pastaLivreLinux(nome, { casa: CASA, reserva });
    if (!(cfg.pontosAutoLinux || []).includes(p)) {
      cfg.pontosAutoLinux = [...(cfg.pontosAutoLinux || []), p].slice(-50);
      gravarConfig(cfg);
    }
    return p;
  }
  function pontoConfigurado(target = 'telegram') {
    const win = process.platform === 'win32';
    if (target === 'gdrive') {
      const g = cfg.mountPointGdrive ? traduzirPontoAntigo(cfg.mountPointGdrive, 'gdrive') : '';
      if (win) return g || 'G:';
      return ehPontoAutoLinux(g) ? pontoAutoLinux('Google Drive', 'Google Drive') : g;
    }
    if (opts.montar && opts.montar !== 'auto') return opts.montar;
    const t = cfg.mountPointTelegram ? traduzirPontoAntigo(cfg.mountPointTelegram, 'telegram')
      : (cfg.mountPoint ? traduzirPontoAntigo(cfg.mountPoint, 'telegram') : '');
    if (win) return t || 'T:';
    return ehPontoAutoLinux(t) ? pontoAutoLinux(nomeDiscoAtivo(), 'Telegram') : t;
  }
  /** Há uma letra/pasta escolhida pelo utilizador? (Senão, no Windows, T:/G: só se estiverem livres.) */
  function temPontoGuardado(target) {
    if (target === 'gdrive') return !!cfg.mountPointGdrive && !ehPontoAutoLinux(cfg.mountPointGdrive);
    if (opts.montar && opts.montar !== 'auto') return true;
    const t = cfg.mountPointTelegram || cfg.mountPoint;
    return !!t && !ehPontoAutoLinux(t);
  }
  /** Guarda a letra/pasta escolhida; no Linux, uma pasta automática fica como "automática" (segue o nome). */
  function guardarPonto(target, point) {
    const p = String(point || '').trim();
    const auto = !p || p === 'auto' || ehPontoAutoLinux(p);
    if (target === 'gdrive') {
      if (auto) delete cfg.mountPointGdrive; else cfg.mountPointGdrive = p;
    } else if (auto) {
      delete cfg.mountPointTelegram; delete cfg.mountPoint;
    } else {
      cfg.mountPointTelegram = p; cfg.mountPoint = p;
    }
    gravarConfig(cfg);
  }
  const mesmoPonto = (a, b) => String(a || '').toLowerCase().replace(/[\\/]+$/, '') === String(b || '').toLowerCase().replace(/[\\/]+$/, '');

  function autoMountAtivo(target = 'telegram') {
    if (target === 'gdrive') {
      return cfg.autoMountGdrive !== undefined ? !!cfg.autoMountGdrive : (cfg.autoMount !== false);
    }
    return cfg.autoMountTelegram !== undefined ? !!cfg.autoMountTelegram : (cfg.autoMount !== false);
  }

  /**
   * «Montar no arranque» de cada disco do Telegram (cfg.discosArranque[id]). Sem escolha guardada:
   * o disco ativo segue a caixa antiga (autoMountTelegram) e os outros montam se estavam montados ao sair.
   */
  function arranqueDisco(id) {
    id = String(id || '');
    const esc = cfg.discosArranque || {};
    if (Object.prototype.hasOwnProperty.call(esc, id)) return !!esc[id];
    if (id && id === String(idAtivo() || '')) return autoMountAtivo('telegram');
    return !!(cfg.canaisMontados && cfg.canaisMontados[id]);
  }
  function definirArranqueDisco(id, ligar) {
    id = String(id || '');
    cfg.discosArranque = Object.assign({}, cfg.discosArranque || {}, { [id]: !!ligar });
    if (id && id === String(idAtivo() || '')) cfg.autoMountTelegram = !!ligar;
    gravarConfig(cfg);
  }

  function atualizarServidorJson() {
    if (!server) return;
    garantirDir();
    // Escrita por ficheiro temporário + rename: um corte de luz não deixa servidor.json a meio (auditoria B4).
    const tmpSrv = ARQ_SERVIDOR + '.tmp';
    fs.writeFileSync(tmpSrv, JSON.stringify({
      port: server.port,
      token: server.token,
      pid: process.pid,
      mount: metaInfo.mount || '',
      mounts: { telegram: metaInfo.mounts.telegram || '', gdrive: metaInfo.mounts.gdrive || '' },
      at: Date.now(),
    }), { mode: 0o600 });
    fs.renameSync(tmpSrv, ARQ_SERVIDOR);
    try { fs.chmodSync(ARQ_SERVIDOR, 0o600); } catch {}
  }

  function sincronizarMetaMounts() {
    metaInfo.mounts = {
      telegram: montagens.telegram ? montagens.telegram.ponto : '',
      gdrive: montagens.gdrive ? montagens.gdrive.ponto : '',
    };
    metaInfo.mount = metaInfo.mounts.telegram || metaInfo.mounts.gdrive || '';
    atualizarServidorJson();
  }

  /** Reconstrói o IndexStore de forma adaptativa: só Telegram ('/'), só Google ('/'), ou ambos ('/Telegram' + '/GoogleDrive'). */
  // so = 'gdrive' | 'telegram': só essa nuvem mudou. Com as duas no índice («Vista Fundida»), refaz-se só a
  // subárvore dela, em vez de as ~30 000 entradas das duas. A reconstrução é síncrona e, num PC fraco, cada
  // segundo dela é um segundo em que o gestor de ficheiros, o painel e os envios ficam à espera.
  let disposicaoIndice = '';
  function reaplicarIndice(so) {
    metaInfo.versaoIndice = (metaInfo.versaoIndice || 0) + 1; // o painel volta a listar a pasta quando muda
    const temTd = !!(ponte && ponte.estado?.canal);
    const temGd = !!(gdrive && gdrive.estaConectado());
    const disposicao = (temTd ? 'td' : '') + (temGd ? 'gd' : '');
    const parcial = (so === 'gdrive' || so === 'telegram') && disposicao === 'tdgd' && disposicaoIndice === 'tdgd' && !!index.get('/Telegram') && !!index.get('/GoogleDrive');
    disposicaoIndice = disposicao;
    if (parcial) {
      if (so === 'gdrive') gdrive.aplicar(index, '/GoogleDrive');
      else ponte.aplicar(index, '/Telegram');
      return;
    }
    index._reset();
    if (temTd && temGd) {
      ponte.aplicar(index, '/Telegram');
      gdrive.aplicar(index, '/GoogleDrive');
    } else if (temTd && gdrive.temConta()) {
      // Google Drive desativado temporariamente: o Telegram fica em /Telegram, para os envios em curso e as
      // sincronizações não mudarem de destino ao desativar e ao reativar.
      ponte.aplicar(index, '/Telegram');
    } else if (temTd) {
      ponte.aplicar(index, '/');
    } else if (temGd) {
      gdrive.aplicar(index, '/');
    }
    if (server) {
      server.setBackends({
        storage: tg,
        ponte: temTd ? ponte : null,
        gdrive: temGd ? gdrive : null,
        ganchos: tg ? { aoListar: (arqs) => tg.preaquecer(arqs) } : {},
      });
    }
  }

  async function montarDisco(pontoForcado, target) {
    const alvoTipo = (target === 'telegram' || target === 'gdrive')
      ? target
      : (ponte ? 'telegram' : (gdrive.estaConectado() ? 'gdrive' : 'telegram'));
    if (alvoTipo === 'telegram' && !ponte) {
      throw new Error('Ligue primeiro a conta Telegram antes de montar a unidade virtual do Telegram.');
    }
    if (alvoTipo === 'gdrive' && !gdrive.estaConectado()) {
      throw new Error('Ligue primeiro a conta Google Drive antes de montar a unidade virtual do Google Drive.');
    }
    if (montagens[alvoTipo]) {
      return { mounted: true, target: alvoTipo, point: montagens[alvoTipo].ponto };
    }
    const outroTipo = alvoTipo === 'telegram' ? 'gdrive' : 'telegram';
    const outroPonto = montagens[outroTipo] ? montagens[outroTipo].ponto : '';
    const win = process.platform === 'win32';
    const alvo = (pontoForcado && pontoForcado !== 'auto')
      ? pontoForcado
      : (win && !temPontoGuardado(alvoTipo) ? 'auto' : pontoConfigurado(alvoTipo));
    if (outroPonto && alvo && alvo.toLowerCase() === outroPonto.toLowerCase()) {
      throw new Error(`O ponto de montagem "${alvo}" já está em uso pela outra unidade virtual (${outroTipo === 'gdrive' ? 'Google Drive' : 'Telegram'}). Escolha outra letra/pasta.`);
    }
    const isGd = alvoTipo === 'gdrive';
    exigirPastaCache();
    const m = await montarComRclone({
      cacheRaiz: locais.cache,
      porta: server.port,
      token: server.token,
      ponto: alvo,
      dadosDir: DIR,
      log,
      cacheOpts: cacheOpts(),
      remoteName: isGd ? 'tdd_gdrive' : 'tdd_telegram',
      davSubPath: isGd ? '/_dav/gdrive' : '/_dav/telegram',
      // Nome no Explorador: «Google Drive (G:)» e «<nome do disco> (T:)».
      volname: isGd ? 'Google Drive' : rotuloVolume(nomeDiscoAtivo(), 'Telegram'),
      perfil: isGd ? 'gdrive' : '',
      cacheSubDir: alvoTipo,
      preferLetter: isGd ? 'G:' : 'T:',
      defaultLinuxDir: isGd ? path.join(CASA, 'Google Drive') : path.join(CASA, 'Telegram'),
      excludeLetters: [outroPonto, win ? pontoConfigurado(outroTipo) : '', ...pontosExtras()].filter(Boolean),
    });
    montagens[alvoTipo] = m;
    // O painel segue o sistema: se o rclone terminar (disco ejetado no Explorador/Nemo, falha), a unidade
    // deixa de constar como montada e a lateral passa a OFF sozinha.
    aoTerminarMontagem(m, () => {
      if (montagens[alvoTipo] !== m) return;
      montagens[alvoTipo] = null;
      sincronizarMetaMounts();
      log(`Unidade virtual (${isGd ? 'Google Drive' : 'Telegram'}) em ${m.ponto} deixou de estar montada no sistema.`);
    });
    sincronizarMetaMounts();
    return { mounted: true, target: alvoTipo, point: m.ponto };
  }

  /** Chama fn quando o processo do rclone desta montagem terminar. */
  function aoTerminarMontagem(m, fn) {
    try { if (m && m.proc && typeof m.proc.once === 'function') m.proc.once('exit', () => { try { fn(); } catch {} }); } catch {}
  }

  // Operações de discos (abrir, montar, desmontar, painel, apagar) uma de cada vez. Dois cliques seguidos
  // enquanto um disco demorava a montar corriam em paralelo e deixavam o mesmo disco montado em duas letras
  // (N: como disco extra e T: como disco ativo), com a lateral a mostrar OFF.
  // A primeira leitura de um disco pode levar minutos: corre antes de entrar na fila (src/fila-discos.js).
  const filaDiscos = new FilaDiscos();
  function naFilaDiscos(fn, antes = null) { return filaDiscos.correr(fn, antes); }
  const primeiraLeitura = new PrimeiraLeitura({
    criar: (d) => new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d }),
    log: (...m) => log(...m),
  });
  const anulacoes = new Map(); // 'montar:<id>' / 'painel:<id>' -> quantas vezes se pediu o contrário
  let ultimoAtivar = '';       // o último disco escolhido como destino: durante uma leitura, ganha o mais recente
  function anularPedido(tipo, id) { const k = tipo + ':' + String(id || ''); anulacoes.set(k, (anulacoes.get(k) || 0) + 1); }
  /** Lê o disco se este PC nunca o leu (null = não é preciso). Depois confirma que o pedido ainda faz sentido. */
  function lerDiscoNovo(id, tipo = '') {
    const chave = String(id || '');
    const d = listaCanais.discos.find((x) => x.id === chave);
    if (!tg || !d || chave === idAtivo() || painel.has(chave) || extras.has(chave)) return null;
    const leitura = primeiraLeitura.ler(d);
    if (!leitura) return null;
    const k = tipo + ':' + chave, antes = anulacoes.get(k) || 0;
    return leitura.then(() => {
      if (!listaCanais.discos.some((x) => x.id === chave)) {
        try { fs.rmSync(PonteTeleDrive.arquivoDoCanal(DIR, chave), { force: true }); } catch {} // apagado entretanto
        throw erroCanal('Disco não encontrado. Atualiza a lista de discos.', 'ENOENT');
      }
      if ((anulacoes.get(k) || 0) !== antes || (tipo === 'ativar' && ultimoAtivar !== chave)) {
        throw erroCanal('O disco já foi lido, mas entretanto escolheste outra ação.', 'ECANCELED');
      }
    });
  }

  async function desmontarDisco(target) {
    const alvos = (target === 'telegram' || target === 'gdrive') ? [target] : ['telegram', 'gdrive'];
    for (const k of alvos) {
      if (montagens[k]) {
        try { montagens[k].desmontar(); } catch {}
        montagens[k] = null;
        log(`Unidade virtual (${k === 'gdrive' ? 'Google Drive' : 'Telegram'}) desmontada.`);
      }
    }
    sincronizarMetaMounts();
    return { mounted: false, target: target || 'all', point: '' };
  }

  function remontarGdrive() {
    return naFilaDiscos(() => montarDisco(undefined, 'gdrive')).catch((e) => log('Montagem após ligar o Google Drive falhou:', e.message));
  }

  let releituraTotalPendente = false;
  // Releituras completas dos canais em segundo plano, um disco de cada vez (src/releitura.js).
  const filaReleitura = new FilaReleitura({ log: (...m) => log(...m), aoMudar: (v) => { metaInfo.releituraEmCurso = v; } });
  async function ligarSessaoTelegram(storagePronto, { arranque = false, aoAbrirCanal = null, login = false } = {}) {
    if (tg && tg !== storagePronto) { try { await tg.disconnect(); } catch {} }
    tg = storagePronto || novoStorage(cfg, (m) => log(m));
    if (!storagePronto) await tg.connect();
    ligarVigiaTelegram(tg);
    // Key requests made by another device while this PC was off (they last 10 minutes).
    setTimeout(() => { procurarPedidosAbertos().catch(() => {}); }, 30000).unref();
    const valida = await tg.sessaoValida();
    if (valida === false) {
      log('Sessão Telegram expirada ou revogada.');
      try { await tg.disconnect(); } catch {}
      tg = null; ponte = null; metaInfo.account = '';
      reaplicarIndice();
      return false;
    }
    const eu = await tg.me();
    metaInfo.account = eu.name || eu.phone || eu.id;
    ponte = null;
    try {
      const canalTd = await abrirPonteAtiva({ login });
      if (canalTd) {
        if (arranque && ponte.estado.varridoTotalEm) {
          // Arranque: o índice guardado já está carregado; lê só as mensagens novas (segundos) e deixa a
          // releitura completa do canal (apagados no telemóvel, etc.) para segundo plano, depois do painel abrir.
          log('[Telegram] A ler as novidades do canal (índice guardado)...');
          await ponte.varreduraIncremental();
          // Releitura completa só se a última tiver mais de 12 h (menos pedidos ao Telegram em cada arranque).
          releituraTotalPendente = ponte.precisaVarreduraTotal();
          if (!releituraTotalPendente) log('[Telegram] Releitura completa do canal dispensada: a última foi há menos de 12 h.');
        } else {
          // Primeiro login: o canal já está escolhido; a janela de login pode fechar enquanto o canal é lido.
          if (aoAbrirCanal) aoAbrirCanal();
          log('[Telegram] A sincronizar canal (compatível com o formato TeleDrive)...');
          await ponte.varreduraTotal();
        }
      } else {
        log('[Telegram] Aviso: canal (#teledrive-storage) não encontrado nesta conta.');
        ponte = null;
      }
    } catch (e) {
      ponte = null;
      reaplicarIndice();
      throw e;
    }
    reaplicarIndice();
    if (ponte) await restaurarPainel().catch((e) => log('[Telegram] Painel:', e.message));
    if (ponte && motorCifra) motorCifra.retomarSeInterrompida();
    if (ponte) { try { aplicarCifraPorOmissao(); } catch (e) { log('[Telegram] Cifra por omissão:', e.message); } }
    return !!ponte;
  }

  // ---------- Discos do Telegram (canais ao estilo do TeleDrive para Windows) ----------
  function erroCanal(msg, code = 'EINVAL') { return Object.assign(new Error(msg), { code }); }
  function logCanal(d) { return (m) => log(`[Telegram ${d.nome || d.title}]`, m); }
  /** Caminho do painel → ficheiro no disco montado. Sem disco montado devolve { montar } com o disco a montar. */
  function ficheiroNoDisco(caminho) {
    const juntar = (ponto, rel) => (/^[A-Za-z]:$/.test(ponto) ? ponto + rel.replace(/\//g, '\\') : path.join(ponto, rel));
    const md = /^\/_disco\/(-?[0-9]+)(\/.*)?$/.exec(caminho);
    if (md) {
      const x = extras.get(md[1]);
      const d = (listaCanais.discos || []).find((y) => y.id === md[1]);
      if (x && x.mount && x.mount.ponto) return { ficheiro: juntar(x.mount.ponto, md[2] || '/') };
      return { montar: { tipo: 'disco', id: md[1] }, nome: d ? d.title : 'este disco' };
    }
    const temTd = !!(ponte && ponte.estado && ponte.estado.canal);
    const temGd = !!(gdrive && gdrive.estaConectado());
    const dentro = (raiz) => {
      const r = path.posix.normalize(raiz || '/');
      if (r === '/') return caminho;
      if (caminho.toLowerCase() === r.toLowerCase()) return '/';
      return caminho.toLowerCase().startsWith(r.toLowerCase() + '/') ? caminho.slice(r.length) : null;
    };
    let tipo = null, rel = null;
    if (temGd && gdrive.subRaiz && gdrive.subRaiz !== '/' && (rel = dentro(gdrive.subRaiz)) !== null) tipo = 'gdrive';
    else if (temTd && (rel = dentro(ponte.subRaiz || '/')) !== null) tipo = 'telegram';
    else if (temGd && (rel = dentro(gdrive.subRaiz || '/')) !== null) tipo = 'gdrive';
    if (!tipo) throw erroCanal('Este ficheiro não pertence a nenhum disco do Teldra.', 'ENOENT');
    const m = montagens[tipo];
    // No disco do Google Drive os ficheiros estão dentro de «O meu disco» (como no Google Drive da Google).
    if (m && m.ponto) return { ficheiro: juntar(m.ponto, tipo === 'gdrive' ? '/' + PASTA_MEU_DISCO + (rel === '/' ? '' : rel) : rel) };
    return { montar: { tipo }, nome: tipo === 'gdrive' ? 'Google Drive' : 'Telegram' };
  }

  /** Com vários discos Telegram no painel, a vista junta as pastas de todos (/Vídeos/...). Se a pasta ou o
   *  ficheiro não existe no disco principal nem no Google Drive, mas existe num disco do painel, devolve o
   *  caminho desse disco (/_disco/<id>/...), para «Copiar caminho» dar a letra certa (ex.: N:\Vídeos). */
  function caminhoNoDiscoCerto(caminho) {
    if (caminho === '/' || caminho.startsWith('/_disco/') || !painel.size) return caminho;
    const existe = (srv, kind) => {
      try {
        const n = srv.index.get(caminho) || srv.index.get(srv._realPathFor(kind, caminho));
        return !!n;
      } catch { return false; }
    };
    if (server && (existe(server, 'telegram') || (gdrive && gdrive.estaConectado() && existe(server, 'gdrive')))) return caminho;
    for (const [id, q] of painel) {
      if (q && q.srv && existe(q.srv, 'telegram')) return '/_disco/' + id + caminho;
    }
    return caminho;
  }
  function pontosExtras() { return [...extras.values()].map((x) => x.mount && x.mount.ponto).filter(Boolean); }
  function idAtivo() { return ponte && ponte.estado && ponte.estado.canal ? String(ponte.estado.canal.id) : ''; }
  function acharDisco(id) {
    const d = listaCanais.discos.find((x) => x.id === String(id || ''));
    if (!d) throw erroCanal('Disco não encontrado. Atualiza a lista de discos.', 'ENOENT');
    return d;
  }
  async function atualizarListaCanais() {
    if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
    listaCanais = await canais.listarCanais(tg);
    return listaCanais;
  }
  function guardarAtivo(id) {
    if (cfg.canalAtivo !== String(id)) { cfg.canalAtivo = String(id); gravarConfig(cfg); }
  }
  /** The active disk belongs to the Telegram account: forget it on sign-out or when it no longer exists. */
  function esquecerAtivo() {
    if (cfg.canalAtivo) { delete cfg.canalAtivo; gravarConfig(cfg); }
  }
  async function sincronizarPonte(p) {
    return p.precisaVarreduraTotal() ? p.varreduraTotal() : p.varreduraIncremental();
  }

  /** Abre a ponte do disco ativo. Sem discos marcados, usa o caminho antigo (adota ou cria "TeleDrive"). */
  async function abrirPonteAtiva({ login = false } = {}) {
    let lista = null;
    try { lista = await atualizarListaCanais(); }
    catch (e) { log('[Telegram] Não consegui listar os discos:', e.message || String(e)); }
    let dec = canais.decidirArranque(lista, cfg.canalAtivo);
    // Sign-in: the saved disk no longer exists in this account (e.g. its channel was deleted in Telegram).
    // Forget it and choose/create the disk as on a fresh install, instead of failing the sign-in with
    // «Could not find or create the TeleDrive channel» (Tech2AI report, 17/12). On a normal start the rule
    // above stays: never switch disks without the user knowing (audit A3).
    if (login && dec.acao === 'esperar' && dec.motivo === 'guardado-ausente') {
      log(`[Telegram] The saved disk (id ${cfg.canalAtivo}) no longer exists in this account: forgotten at sign-in.`);
      esquecerAtivo();
      dec = canais.decidirArranque(lista, null);
    }
    if (dec.acao === 'esperar') {
      // Nunca trocar de disco nem criar um canal sem o utilizador saber (auditoria A3).
      log(dec.motivo === 'lista-falhou'
        ? '[Telegram] Sem lista de discos agora: não abri nenhum disco. Volta a tentar na próxima sincronização.'
        : `[Telegram] O disco guardado (id ${cfg.canalAtivo}) não apareceu na lista: não troquei de disco nem criei outro. Escolhe o disco em "Discos Telegram".`);
      return null;
    }
    if (dec.acao === 'usar') {
      const escolhido = dec.disco;
      const p = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: (m) => log('[Telegram]', m), canal: escolhido });
      const c = await p.preparar({ criarSeAusente: false });
      if (!c) return null;
      ponte = p;
      guardarAtivo(escolhido.id);
      log(`[Telegram] Disco ativo: "${escolhido.title}".`);
      return c;
    }
    // Caminho antigo: procura um canal TeleDrive (e repõe-lhe a marca) ou cria "TeleDrive".
    const antiga = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: (m) => log('[Telegram]', m) });
    const c = await antiga.preparar({ criarSeAusente: true });
    if (!c) return null;
    ponte = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: (m) => log('[Telegram]', m), canal: c });
    guardarAtivo(c.id);
    try { await atualizarListaCanais(); } catch {}
    return ponte.estado.canal;
  }

  function reaplicarExtra(x) {
    metaInfo.versaoIndice = (metaInfo.versaoIndice || 0) + 1;
    x.index._reset();
    x.ponte.aplicar(x.index, '/');
  }

  // ---- Telegram em tempo real: apagamentos, legendas editadas e mensagens novas feitos noutro aparelho ----
  // (13/12: o que se apagava no telemóvel continuava no PC até à releitura completa, que só corre de 12 em 12 h.)
  function alvosDoCanal(canalId) {
    const id = String(canalId === undefined || canalId === null ? '' : canalId).replace(/^-100/, '');
    const vistos = new Set();
    const out = [];
    const juntar = (p, reaplicar) => {
      if (!p || vistos.has(p) || !p.estado || !p.estado.canal) return;
      if (id && String(p.estado.canal.id) !== id) return;
      vistos.add(p); out.push({ p, reaplicar });
    };
    juntar(ponte, () => reaplicarIndice());
    for (const x of extras.values()) juntar(x.ponte, () => reaplicarExtra(x));
    for (const q of painel.values()) juntar(q.ponte, () => reaplicarExtra(q));
    return out;
  }
  // Várias mudanças seguidas (ex.: apagar uma pasta inteira no telemóvel) refazem a árvore uma só vez.
  const reaplicarPendente = new Map();
  function reaplicarEmBreve(p, reaplicar) {
    if (reaplicarPendente.has(p)) return;
    reaplicarPendente.set(p, setTimeout(() => { reaplicarPendente.delete(p); try { reaplicar(); } catch {} }, 800));
  }
  // Mensagens novas: uma leitura das novidades 5 s depois do último aviso, só se o índice ainda não as tiver
  // (os envios deste PC já avançam o contador, por isso não custam pedidos).
  const novidadesPendentes = new Map(); // ponte -> { t, maxId }
  function agendarNovidades(p, reaplicar, id) {
    const pend = novidadesPendentes.get(p);
    if (pend) { pend.maxId = Math.max(pend.maxId, id || 0); return; }
    const reg = { maxId: id || 0, t: null };
    reg.t = setTimeout(async () => {
      novidadesPendentes.delete(p);
      if (cfg.syncPaused || (reg.maxId && (Number(p.estado.ultimoMsgId) || 0) >= reg.maxId)) return;
      try {
        const r = await p.varreduraIncremental();
        if (r && r.ok && r.lidas > 0) { reaplicar(); log(`[Telegram] Tempo real: +${r.lidas} mensagem(ns) nova(s) de outro aparelho.`); }
      } catch {}
    }, 5000);
    novidadesPendentes.set(p, reg);
  }
  function aoEventoTelegram(ev) {
    if (ev.tipo === 'nova' && !ev.info && ev.legenda) { try { aoTextoNovoNoCanal(ev.canalId, ev.id, ev.legenda); } catch {} }
    for (const { p, reaplicar } of alvosDoCanal(ev.canalId)) {
      let r;
      try { r = p.aplicarEventoRemoto(ev); } catch (e) { log('[Telegram] Aviso em tempo real ignorado:', e.message); continue; }
      if (r.mudou) {
        reaplicarEmBreve(p, reaplicar);
        if (ev.tipo === 'apagadas') log(`[Telegram] Tempo real: ${ev.ids.length} mensagem(ns) apagada(s) noutro aparelho; árvore atualizada.`);
      }
      if (r.novidades) agendarNovidades(p, reaplicar, ev.id);
    }
  }
  function ligarVigiaTelegram(t) {
    if (!t || typeof t.vigiarCanais !== 'function') return;
    try { t.vigiarCanais(aoEventoTelegram); } catch (e) { log('[Telegram] Sem avisos em tempo real:', e.message); }
    // Ler um ficheiro cuja mensagem já não existe: sai logo do índice (rede de segurança).
    t.aoSumirMensagem = (ref, msgId) => {
      for (const { p, reaplicar } of alvosDoCanal(ref && ref.type === 'channel' ? ref.id : '')) {
        if (p.esquecerMensagens([msgId]) > 0) {
          reaplicarEmBreve(p, reaplicar);
          log(`[Telegram] A mensagem ${msgId} já não existe no canal (apagada noutro aparelho): saiu do índice.`);
        }
      }
    };
  }

  async function montarCanalExtra(id, ponto) {
    const d = acharDisco(id);
    if (d.id === idAtivo()) {
      throw erroCanal('Este é o disco ativo: já é servido pela unidade principal do Telegram.');
    }
    if (extras.has(d.id)) return { mounted: true, id: d.id, point: extras.get(d.id).mount.ponto };
    const base = painel.get(d.id);
    const p = base ? base.ponte : new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d });
    if (!base && !(await p.preparar({ criarSeAusente: false }))) throw erroCanal(`O canal "${d.title}" já não existe no Telegram.`, 'ENOENT');
    // Só as novidades; a releitura completa (se faltar) vai para segundo plano (arranque rápido, 14/12).
    await lerAoAbrir(p, {
      fila: filaReleitura, nome: d.title,
      reaplicar: () => { const e = extras.get(d.id); if (e && e.ponte === p) reaplicarExtra(e); const q = painel.get(d.id); if (q && q.ponte === p && q !== e) reaplicarExtra(q); },
      ativa: () => [...extras.values(), ...painel.values()].some((o) => o.ponte === p),
    });
    const idx = base ? base.index : new IndexStore(path.join(DIR, `indice-${d.id}.json`));
    const srv = new DriveServer({
      index: idx, storage: tg, ponte: p, gdrive: null, tmpDir, previasDir: path.join(DIR, 'previas'),
      token: crypto.randomBytes(24).toString('hex'),
      log: (...m) => log(...m), onActivity: () => {},
      metaInfo: { account: metaInfo.account, mount: '', mounts: { telegram: '', gdrive: '' }, syncPaused: false },
    });
    const x = { ponte: p, index: idx, server: srv, mount: null, disco: d };
    reaplicarExtra(x);
    srv.setBackends({ storage: tg, ponte: p, gdrive: null, ganchos: { aoListar: (arqs) => tg.preaquecer(arqs) } });
    await srv.listen(0);
    const pedido = (ponto && ponto !== 'auto') ? ponto : ultimoPontoCanal(d.id, false);
    // Linux: ~/<nome do disco> (o Nemo mostra o nome da pasta). Windows: a letra pedida ou a última usada.
    const pontoFinal = ehPontoAutoLinux(pedido) ? pontoAutoLinux(d.nome || d.title, 'Telegram') : (pedido || undefined);
    try {
      exigirPastaCache();
      x.mount = await montarComRclone({
        cacheRaiz: locais.cache,
        porta: srv.port,
        token: srv.token,
        ponto: pontoFinal,
        dadosDir: DIR,
        log,
        cacheOpts: cacheOpts(),
        remoteName: `tdd_tg_${d.id.replace(/[^0-9]/g, '')}`,
        davSubPath: '/_dav/telegram',
        volname: rotuloVolume(d.nome || d.title, 'Telegram'),
        cacheSubDir: `telegram-${d.id}`,
        preferLetter: 'N:',
        defaultLinuxDir: path.join(CASA, 'Telegram'),
        excludeLetters: [
          montagens.telegram && montagens.telegram.ponto,
          montagens.gdrive && montagens.gdrive.ponto,
          pontoConfigurado('telegram'),
          pontoConfigurado('gdrive'),
          ...pontosExtras(),
        ].filter(Boolean),
      });
    } catch (e) {
      await srv.close().catch(() => {});
      throw e;
    }
    extras.set(d.id, x);
    // This disk's own letter, for its server (e.g. a copy cancelled in the panel is deleted from this disk).
    srv.metaInfo.mounts.telegram = x.mount.ponto || '';
    srv.metaInfo.mount = srv.metaInfo.mounts.telegram;
    aoTerminarMontagem(x.mount, () => {
      if (x.aDesmontar || extras.get(d.id) !== x) return;
      extras.delete(d.id);
      x.server.close().catch(() => {});
      log(`[Telegram] Disco "${d.title}" em ${x.mount.ponto} deixou de estar montado no sistema.`);
    });
    cfg.canaisMontados = Object.assign({}, cfg.canaisMontados || {}, { [d.id]: x.mount.ponto });
    gravarConfig(cfg);
    log(`[Telegram] Disco "${d.title}" montado em ${x.mount.ponto}.`);
    return { mounted: true, id: d.id, point: x.mount.ponto };
  }

  /** Letra (ou pasta) onde o disco esteve montado da última vez: a sugestão para voltar a montá-lo. */
  function ultimoPontoCanal(id, eAtivo) {
    if (eAtivo) return (montagens.telegram && montagens.telegram.ponto) || pontoConfigurado('telegram') || '';
    return (cfg.canaisMontados && cfg.canaisMontados[id]) || (cfg.canaisUltimoPonto && cfg.canaisUltimoPonto[id]) || '';
  }

  async function desmontarCanalExtra(id, { esquecer = true } = {}) {
    const x = extras.get(String(id));
    if (x) {
      x.aDesmontar = true;
      try { x.mount && x.mount.desmontar(); } catch {}
      await x.server.close().catch(() => {});
      extras.delete(String(id));
      log(`[Telegram] Disco "${x.disco.title}" desmontado.`);
    }
    if (esquecer && cfg.canaisMontados && cfg.canaisMontados[String(id)]) {
      // A letra deixa de ser montada no arranque, mas fica como sugestão para a próxima vez.
      cfg.canaisUltimoPonto = Object.assign({}, cfg.canaisUltimoPonto || {}, { [String(id)]: cfg.canaisMontados[String(id)] });
      delete cfg.canaisMontados[String(id)];
      gravarConfig(cfg);
    }
    return { mounted: false, id: String(id) };
  }

  // ---------- Vários discos no painel ----------
  function guardarPainel() {
    const ids = [...painel.keys()];
    const antes = JSON.stringify(cfg.discosPainel || []);
    if (antes !== JSON.stringify(ids)) { cfg.discosPainel = ids; gravarConfig(cfg); }
  }
  /** Junta um disco secundário ao painel. Usa a ponte do disco montado, se houver, para não haver duas a escrever no mesmo índice. */
  async function ligarPainel(id, { ponteExistente = null } = {}) {
    const d = acharDisco(id);
    if (d.id === idAtivo() || painel.has(d.id)) return;
    const x = extras.get(d.id);
    let p, idx;
    if (x) { p = x.ponte; idx = x.index; }
    else {
      p = ponteExistente || new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d });
      if (!ponteExistente) {
        if (!(await p.preparar({ criarSeAusente: false }))) throw erroCanal(`O canal "${d.title}" já não existe no Telegram.`, 'ENOENT');
        // Caso real de 14/12: o «NAS Drive» (canal grande) no painel fazia cada arranque esperar pela releitura
        // completa antes de o painel abrir. Agora lê só as novidades e relê o canal todo em segundo plano.
        await lerAoAbrir(p, {
          fila: filaReleitura, nome: d.title,
          reaplicar: () => { const q = painel.get(d.id); if (q && q.ponte === p) reaplicarExtra(q); },
          ativa: () => [...painel.values(), ...extras.values()].some((o) => o.ponte === p),
        });
      }
      idx = new IndexStore(path.join(DIR, `indice-${d.id}.json`));
      idx._reset();
      p.aplicar(idx, '/');
    }
    const srv = new DriveServer({
      index: idx, storage: tg, ponte: p, gdrive: null, tmpDir, previasDir: path.join(DIR, 'previas'),
      token: server ? server.token : null,
      log: (...m) => log(...m), onActivity: () => {},
      metaInfo: { account: metaInfo.account, mount: '', mounts: { telegram: '', gdrive: '' }, syncPaused: false },
    });
    srv.setBackends({ storage: tg, ponte: p, gdrive: null, ganchos: { aoListar: (arqs) => tg.preaquecer(arqs) } });
    srv.noPainel = { id: d.id, servidor: () => server }; // o ffmpeg e a TV leem os ficheiros deste disco pelo servidor principal
    painel.set(d.id, { disco: d, ponte: p, index: idx, srv });
    // Este servidor não escuta numa porta (só o painel o usa), por isso regista-se aqui: sem isto, os envios
    // para este disco (sincronização, envio do painel) não apareciam na dica da bandeja nem no ✕ da caixa.
    envios.registarServidor(srv);
    guardarPainel();
    log(`[Telegram] Disco "${d.title}" juntou-se ao painel.`);
  }
  function tirarDoPainel(id) {
    const q = painel.get(id);
    if (q && q.srv) envios.retirarServidor(q.srv);
    painel.delete(id);
  }
  function desligarPainel(id) {
    const q = painel.get(String(id));
    if (!q) return;
    tirarDoPainel(String(id));
    guardarPainel();
    log(`[Telegram] Disco "${q.disco.title}" saiu do painel.`);
  }
  async function restaurarPainel() {
    for (const id of (cfg.discosPainel || [])) {
      if (!ponte || id === idAtivo()) continue;
      try { await ligarPainel(id); }
      catch (e) { log(`[Telegram] Não consegui voltar a pôr o disco ${id} no painel:`, e.message); tirarDoPainel(id); }
    }
    guardarPainel();
  }

  /** Troca o disco ativo (janela web e unidade principal), como mudar de disco no TeleDrive.
   *  manterAnterior: o disco que era o de destino continua no painel (usado por "Usar como destino"). */
  async function ativarCanal(id, { manterAnterior = false } = {}) {
    const d = acharDisco(id);
    if (d.id === idAtivo()) return { ok: true, id: d.id };
    const anteriorId = idAtivo();
    const anteriorPonte = ponte;
    // Já montado como disco extra: passa para a unidade principal e aproveita o índice já lido.
    const ext = extras.get(d.id);
    if (ext) await desmontarCanalExtra(d.id);
    const q = painel.get(d.id);
    const pronta = q ? q.ponte : (ext ? ext.ponte : null);
    const p = pronta || new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: (m) => log('[Telegram]', m), canal: d });
    if (!pronta && !(await p.preparar({ criarSeAusente: false }))) throw erroCanal(`O canal "${d.title}" já não existe no Telegram.`, 'ENOENT');
    await lerAoAbrir(p, { fila: filaReleitura, nome: d.title, reaplicar: () => { if (ponte === p) reaplicarIndice(); }, ativa: () => ponte === p });
    const pontoPrincipal = montagens.telegram ? montagens.telegram.ponto : '';
    if (pontoPrincipal) await desmontarDisco('telegram');
    if (q) tirarDoPainel(d.id);
    ponte = p;
    guardarAtivo(d.id);
    reaplicarIndice();
    if (manterAnterior && anteriorId && anteriorPonte) {
      try { await ligarPainel(anteriorId, { ponteExistente: anteriorPonte }); }
      catch (e) { log('[Telegram] O disco anterior não ficou no painel:', e.message); }
    }
    guardarPainel();
    log(`[Telegram] Disco ativo mudou para "${d.title}".`);
    if (pontoPrincipal) {
      await new Promise((r) => setTimeout(r, 500));
      // Linux: a pasta automática passa a ter o nome do novo disco ativo.
      const pontoNovo = ehPontoAutoLinux(pontoPrincipal) ? undefined : pontoPrincipal;
      await montarDisco(pontoNovo, 'telegram').catch((e) => log('Remontagem do disco ativo falhou:', e.message));
    }
    return { ok: true, id: d.id };
  }

  async function descreverCanais({ atualizar = true } = {}) {
    if (atualizar && tg) await atualizarListaCanais();
    const ativo = idAtivo();
    // Letras do Windows para escolher onde montar cada disco (livres, ocupadas pelo sistema ou por outro disco do Teldra).
    let letras = [];
    if (process.platform === 'win32') {
      const livres = new Set((await listarLetrasWindows('', []).catch(() => [])).map((l) => l.letter));
      const daTeldra = {};
      const marcar = (pt, nome) => { if (pt && /^[A-Za-z]:$/.test(pt)) daTeldra[pt.toUpperCase()] = nome; };
      // O disco ativo desmontado guarda a sua letra: aparece livre para ele e reservada para os outros.
      const letraAtivoReservada = (ponte && !montagens.telegram) ? String(pontoConfigurado('telegram') || '').toUpperCase() : '';
      if (ponte && montagens.telegram) marcar(montagens.telegram.ponto, 'disco ativo');
      if (gdrive.estaConectado()) marcar(montagens.gdrive ? montagens.gdrive.ponto : pontoConfigurado('gdrive'), 'Google Drive');
      for (const x of extras.values()) marcar(x.mount && x.mount.ponto, x.disco.nome);
      letras = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => {
        const L = l + ':';
        const usadoPor = daTeldra[L] || (livres.has(L) ? '' : 'sistema');
        const reservadaAtivo = !usadoPor && L === letraAtivoReservada && livres.has(L);
        return { letter: L, livre: !usadoPor && !reservadaAtivo, usadoPor: reservadaAtivo ? 'disco ativo' : usadoPor, reservadaAtivo };
      });
    }
    return {
      ligado: !!tg,
      plataforma: process.platform,
      letras,
      palavraApagar: canais.PALAVRA_APAGAR,
      prefixo: canais.PREFIXO,
      // Limites e sufixo na língua dos avisos (o sufixo muda de tamanho com a língua)
      sufixo: canais.LINGUAS[canais.obterLingua()].sufixo,
      maxNomeCompat: 128 - canais.LINGUAS[canais.obterLingua()].sufixo.length - (canais.PREFIXO.length + 1),
      maxNomeLivre: 128 - canais.LINGUAS[canais.obterLingua()].sufixo.length,
      marcaTeleDrive: canais.MARCA,
      marcaTeldra: canais.MARCA_TELDRA,
      discos: listaCanais.discos.map((d) => {
        const x = extras.get(d.id);
        const eAtivo = d.id === ativo;
        const pt = eAtivo ? (montagens.telegram ? montagens.telegram.ponto : '') : (x && x.mount ? x.mount.ponto : '');
        return {
          ...d,
          ativo: eAtivo,
          noPainel: eAtivo || painel.has(d.id),
          montado: !!pt,
          ponto: pt,
          pontoGuardado: ultimoPontoCanal(d.id, eAtivo),
          arranque: arranqueDisco(d.id),
          ficheiros: eAtivo && ponte ? Object.keys(ponte.estado.ficheiros || {}).length
            : (x ? Object.keys(x.ponte.estado.ficheiros || {}).length : null),
          bytes: eAtivo && ponte ? ponte.resumo().bytes : (x ? x.ponte.resumo().bytes : (painel.has(d.id) ? painel.get(d.id).ponte.resumo().bytes : null)),
        };
      }),
      outros: listaCanais.outros || [],
    };
  }

  const ctrlCanais = {
    /** Discos a serem lidos pela primeira vez neste PC, para o aviso do painel. */
    leiturasEmCurso() { return primeiraLeitura.resumo(); },
    /** Resumo leve para a barra lateral (sem perguntar nada ao Telegram). */
    discosResumo() {
      const ativo = idAtivo();
      return listaCanais.discos.map((d) => {
        const x = extras.get(d.id);
        const eAtivo = d.id === ativo;
        return {
          id: d.id, nome: d.nome, title: d.title, compativel: d.compativel !== false, ativo: eAtivo,
          noPainel: eAtivo || painel.has(d.id),
          ponto: eAtivo ? (montagens.telegram ? montagens.telegram.ponto : '') : (x && x.mount ? x.mount.ponto : ''),
          pontoGuardado: ultimoPontoCanal(d.id, eAtivo),
          arranque: arranqueDisco(d.id),
        };
      });
    },
    /**
     * Letra (Windows) ou pasta (Linux) de um disco do Telegram. Desmontado: só grava a escolha (é usada ao
     * montar e no arranque). Montado noutra letra: desmonta e volta a montar na nova.
     */
    canalLetra(body = {}) { return naFilaDiscos(async () => {
      const d = acharDisco(body.id);
      const novo = String(body.ponto || '').trim();
      if (!novo) throw erroCanal('Escolhe uma letra ou pasta.', 'EINVAL');
      if (d.id === idAtivo()) {
        guardarPonto('telegram', novo);
        const alvo = pontoConfigurado('telegram');
        if (montagens.telegram && !mesmoPonto(alvo, montagens.telegram.ponto)) {
          await desmontarDisco('telegram');
          await new Promise((r) => setTimeout(r, 500));
          await montarDisco(alvo, 'telegram');
        }
      } else {
        const x = extras.get(d.id);
        if (x && x.mount) {
          if (!mesmoPonto(novo, x.mount.ponto)) {
            await desmontarCanalExtra(d.id, { esquecer: false });
            await new Promise((r) => setTimeout(r, 500));
            await montarCanalExtra(d.id, novo);
          }
        } else {
          if (novo === 'auto') {
            if (cfg.canaisUltimoPonto) delete cfg.canaisUltimoPonto[d.id];
          } else {
            cfg.canaisUltimoPonto = Object.assign({}, cfg.canaisUltimoPonto || {}, { [d.id]: novo });
          }
          if (cfg.canaisMontados && cfg.canaisMontados[d.id]) {
            if (novo === 'auto') delete cfg.canaisMontados[d.id]; else cfg.canaisMontados[d.id] = novo;
          }
          gravarConfig(cfg);
        }
      }
      log(`[Telegram] Disco "${d.title}": letra/pasta ${novo}.`);
      return { ok: true, discos: ctrlCanais.discosResumo() };
    }); },
    /** Liga ou desliga «Montar no arranque» de um disco do Telegram (qualquer um, montado ou não). */
    canalArranque(body = {}) {
      const d = acharDisco(body.id);
      definirArranqueDisco(d.id, !!body.ligar);
      log(`[Telegram] Disco "${d.title}": ${body.ligar ? 'monta' : 'não monta'} no arranque.`);
      return { ok: true, discos: ctrlCanais.discosResumo() };
    },
    async canaisListar() { return descreverCanais(); },
    canalCriar(body = {}) { return naFilaDiscos(async () => {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const c = await canais.criarCanal(tg, body.nome, { compativel: body.compativel !== false });
      log(`[Telegram] Disco criado: "${c.title}".`);
      await atualizarListaCanais().catch(() => {});
      if (!listaCanais.discos.some((d) => d.id === c.id)) listaCanais.discos.push(c);
      if (body.ativar) await ativarCanal(c.id);
      return { ok: true, disco: c, ...(await descreverCanais({ atualizar: false })) };
    }); },
    canalAtivar(body = {}) { return naFilaDiscos(async () => {
      await ativarCanal(body.id, { manterAnterior: !!body.manterAnterior });
      return { ok: true, ...(await descreverCanais({ atualizar: false })) };
    }, () => { ultimoAtivar = String(body.id || ''); return lerDiscoNovo(body.id, 'ativar'); }); },
    /** Liga ou desliga um disco no painel. Desligar o disco de destino passa o destino ao próximo do painel. */
    canalPainel(body = {}) { return naFilaDiscos(async () => {
      if (!tg || !ponte) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      if (body.ligar) {
        await ligarPainel(d.id);
      } else if (d.id === idAtivo()) {
        const proximo = [...painel.keys()][0];
        if (!proximo) throw erroCanal('É o único disco Telegram no painel. Para o esconder, desliga a fonte Telegram no painel.', 'EPERM');
        await ativarCanal(proximo);
      } else {
        desligarPainel(d.id);
      }
      return { ok: true, discos: ctrlCanais.discosResumo() };
    }, () => (body.ligar ? lerDiscoNovo(body.id, 'painel') : anularPedido('painel', body.id))); },
    async canalRenomear(body = {}) {
      const d = acharDisco(body.id);
      const r = await canais.renomearCanal(tg, d, body.nome, { compativel: d.compativel !== false });
      for (const p of [ponte, extras.get(d.id) && extras.get(d.id).ponte]) {
        if (p && p.canalFixo && p.canalFixo.id === d.id) {
          p.canalFixo.title = r.title;
          if (p.estado.canal) p.estado.canal.title = r.title;
          p.guardar();
        }
      }
      log(`[Telegram] Disco "${d.title}" passou a chamar-se "${r.title}".`);
      return { ok: true, ...(await descreverCanais()) };
    },
    canalApagar(body = {}) { return naFilaDiscos(async () => {
      const d = acharDisco(body.id);
      if (!canais.confirmacaoValida(body.confirmacao)) {
        throw erroCanal(`Para apagar, escreve exatamente ${canais.PALAVRA_APAGAR}.`);
      }
      if (listaCanais.discos.length <= 1) {
        throw erroCanal('Este é o único disco da conta. Cria outro disco antes de apagar este.', 'EPERM');
      }
      if (extras.has(d.id)) await desmontarCanalExtra(d.id);
      desligarPainel(d.id);
      if (d.id === idAtivo()) {
        const outro = listaCanais.discos.find((x) => x.id !== d.id);
        await ativarCanal(outro.id);
      }
      await canais.apagarCanal(tg, d, { confirmacao: body.confirmacao, totalDiscos: listaCanais.discos.length });
      try { fs.rmSync(PonteTeleDrive.arquivoDoCanal(DIR, d.id), { force: true }); } catch {}
      try { fs.rmSync(path.join(DIR, `indice-${d.id}.json`), { force: true }); } catch {}
      if (cfg.canaisMontados && cfg.canaisMontados[d.id]) { delete cfg.canaisMontados[d.id]; gravarConfig(cfg); }
      if (cfg.canaisUltimoPonto && cfg.canaisUltimoPonto[d.id]) { delete cfg.canaisUltimoPonto[d.id]; gravarConfig(cfg); }
      log(`[Telegram] Disco "${d.title}" APAGADO no Telegram, a pedido do utilizador.`);
      return { ok: true, ...(await descreverCanais()) };
    }, () => {
      // Apagar o disco de destino passa o destino a outro, que pode nunca ter sido lido.
      if (!canais.confirmacaoValida(body.confirmacao) || String(body.id || '') !== idAtivo()) return null;
      const outro = listaCanais.discos.find((x) => x.id !== idAtivo());
      return outro ? lerDiscoNovo(outro.id) : null;
    }); },
    canalMontar(body = {}) { return naFilaDiscos(async () => {
      const id = String(body.id || '');
      if (id && id === idAtivo()) {
        // Nunca o mesmo disco em duas letras: uma montagem extra antiga dele sai antes.
        if (extras.has(id)) await desmontarCanalExtra(id);
        const pedido = body.point || body.ponto;
        const r = await montarDisco(pedido, 'telegram');
        // Letra escolhida à mão para o disco ativo: passa a ser a dele (no arranque e como sugestão).
        if (pedido && pedido !== 'auto' && r && r.point && cfg.mountPointTelegram !== r.point) {
          cfg.mountPointTelegram = r.point;
          gravarConfig(cfg);
        }
        return { ok: true, ...r, ...(await descreverCanais({ atualizar: false })) };
      }
      const r = await montarCanalExtra(id, body.point || body.ponto);
      return { ok: true, ...r, ...(await descreverCanais({ atualizar: false })) };
    }, () => lerDiscoNovo(body.id, 'montar')); },
    canalDesmontar(body = {}) { return naFilaDiscos(async () => {
      const id = String(body.id || '');
      if (id && id === idAtivo()) await desmontarDisco('telegram');
      else await desmontarCanalExtra(id);
      return { ok: true, ...(await descreverCanais({ atualizar: false })) };
    }, () => anularPedido('montar', body.id)); },
    async canalReconstruir(body = {}) {
      const d = acharDisco(body.id);
      if (d.id === idAtivo()) {
        await ponte.varreduraTotal();
        reaplicarIndice();
      } else if (extras.has(d.id)) {
        const x = extras.get(d.id);
        await x.ponte.varreduraTotal();
        reaplicarExtra(x);
      } else {
        const p = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d });
        await p.varreduraTotal();
      }
      log(`[Telegram] Índice do disco "${d.title}" reconstruído a partir do Telegram.`);
      return { ok: true, ...(await descreverCanais({ atualizar: false })) };
    },
    /** Formata um disco: apaga os ficheiros do canal (fica o canal, a letra, as definições e a marca TeleDrive). */
    async canalFormatar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      if (String(body.confirmacao || '').trim() !== String(d.nome || '').trim()) {
        throw erroCanal(`Para formatar, escreve exatamente o nome do disco: ${d.nome}`);
      }
      const opcoes = { apagarCopiaChave: !!body.apagarCopiaChave };
      let r;
      if (d.id === idAtivo() && ponte) {
        r = await ponte.formatar(opcoes);
        reaplicarIndice();
      } else if (extras.has(d.id)) {
        const x = extras.get(d.id);
        r = await x.ponte.formatar(opcoes);
        reaplicarExtra(x);
      } else if (painel.has(d.id)) {
        const q = painel.get(d.id);
        r = await q.ponte.formatar(opcoes);
        q.index._reset();
        q.ponte.aplicar(q.index, '/');
      } else {
        const p = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d });
        if (!(await p.preparar({ criarSeAusente: false }))) throw erroCanal(`O canal "${d.title}" já não existe no Telegram.`, 'ENOENT');
        r = await p.formatar(opcoes);
      }
      log(`[Telegram] Disco "${d.title}" FORMATADO a pedido do utilizador: ${r.apagadas} mensagem(ns) apagada(s)`
        + (opcoes.apagarCopiaChave ? ', incluindo a cópia da chave.' : (r.copiasChaveMantidas ? ', cópia da chave mantida.' : '.')));
      return { ok: true, formatado: r, ...(await descreverCanais({ atualizar: false })) };
    },
    /** Abre a letra (ou pasta) de um disco montado pelo Teldra no Explorador / gestor de ficheiros. */
    async abrirNoExplorador(body = {}) {
      const pedido = String(body.ponto || '').trim().toLowerCase();
      const pontos = [montagens.telegram && montagens.telegram.ponto, montagens.gdrive && montagens.gdrive.ponto, ...pontosExtras()].filter(Boolean);
      const ponto = pontos.find((p) => p.toLowerCase() === pedido);
      if (!ponto) throw erroCanal('Esse disco não está montado pelo Teldra.', 'ENOENT');
      if (quiosque.emQuiosque()) throw erroCanal('No Teldra Live não há gestor de ficheiros: use o próprio painel.', 'ENOTSUP');
      const { spawn } = require('child_process');
      const alvo = /^[A-Za-z]:$/.test(ponto) ? ponto + '\\' : ponto;
      const cmd = process.platform === 'win32' ? 'explorer.exe' : (process.platform === 'darwin' ? 'open' : 'xdg-open');
      try { spawn(cmd, [alvo], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); }
      catch (e) { throw erroCanal(`Não consegui abrir o gestor de ficheiros: ${e.message}`, 'EIO'); }
      return { ok: true, ponto };
    },
    /** Documento do Google Drive no navegador do utilizador (com a sessão dele), não na janela do painel. */
    async abrirNoGoogle(body = {}) {
      const tg = require('./src/tipos-google');
      const url = String(body.url || '');
      if (!tg.ehEnderecoGoogle(url)) throw erroCanal('Endereço inválido.', 'EINVAL');
      if (quiosque.emQuiosque()) return { ok: false, painel: true };
      const r = tg.abrirNoNavegador(url, { email: (gdrive && gdrive.auth && gdrive.auth.email) || '', appDir: __dirname });
      log('[GoogleDrive] Aberto no navegador: ' + url.split('?')[0]);
      return { ok: true, via: r.cmd };
    },
    /** Any external link of the panel: in the system's default browser (the user's main profile). */
    async abrirLink(body = {}) {
      const url = String(body.url || '');
      if (quiosque.emQuiosque()) return { ok: false, painel: true };
      const r = await abrirNoNavegadorPadrao(url);
      log(`[Browser] ${r.ok ? 'Opened' : 'Could not open'}: ${url.split(/[?#]/)[0]}`);
      return { ok: r.ok, painel: !r.ok };
    },
    /**
     * Abre um ficheiro no programa do sistema. Vídeo/áudio com VLC: abre pelo endereço local (não precisa do disco).
     * Sem VLC (ou outro tipo de ficheiro): abre pelo disco montado com o programa associado.
     * Se o disco não estiver montado, devolve { precisaMontar, montar } para o painel propor montá-lo.
     * O caminho vem codificado (encodeURIComponent) para o painel não o desviar para o servidor do disco.
     */
    async abrirNoSistema(body = {}) {
      let caminho = String(body.caminho || '');
      try { caminho = decodeURIComponent(caminho); } catch {}
      caminho = path.posix.normalize('/' + caminho.replace(/\\/g, '/')).replace(/\/+$/, '');
      if (!caminho || caminho === '/') throw erroCanal('Ficheiro inválido.');
      const media = body.media === true || EXT_MEDIA_SISTEMA.test(caminho);
      if (media && body.modo !== 'disco') {
        const vlc = encontrarVlc();
        if (vlc) {
          const url = server.criarBilhete(caminho);
          if (!url) throw erroCanal('Ficheiro não encontrado.', 'ENOENT');
          try { spawn(vlc.cmd, [...vlc.args, url], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); }
          catch (e) { throw erroCanal(`Não consegui abrir o ${vlc.nome}: ${e.message}`, 'EIO'); }
          log(`Aberto no ${vlc.nome}: ${caminho}`);
          return { ok: true, via: 'vlc', programa: vlc.nome };
        }
      }
      if (ehPrograma(caminho)) throw erroCanal('Por segurança, o painel não abre programas nem scripts. Se confias neste ficheiro, abre-o pelo disco montado, no explorador de ficheiros.', 'EINVAL');
      const alvo = ficheiroNoDisco(caminho);
      if (!alvo.ficheiro) return { ok: false, precisaMontar: true, montar: alvo.montar, nome: alvo.nome };
      const cmd = process.platform === 'win32' ? 'explorer.exe' : (process.platform === 'darwin' ? 'open' : 'xdg-open');
      try { spawn(cmd, [alvo.ficheiro], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); }
      catch (e) { throw erroCanal(`Não consegui abrir o programa do sistema: ${e.message}`, 'EIO'); }
      log(`Aberto no programa do sistema: ${alvo.ficheiro}`);
      return { ok: true, via: 'disco', ficheiro: alvo.ficheiro };
    },
    /**
     * Caminho de um ficheiro ou pasta no disco montado, como o sistema o vê:
     * T:\Pasta\ficheiro no Windows, /ponto/de/montagem/Pasta/ficheiro no Linux.
     * Sem disco montado devolve { montado: false } e o painel copia o caminho do painel.
     */
    async caminhoNoSistema(body = {}) {
      let caminho = String(body.caminho || '/');
      try { caminho = decodeURIComponent(caminho); } catch {}
      caminho = path.posix.normalize('/' + caminho.replace(/\\/g, '/'));
      if (caminho.length > 1) caminho = caminho.replace(/\/+$/, '');
      caminho = caminhoNoDiscoCerto(caminho);
      let alvo;
      try { alvo = ficheiroNoDisco(caminho); } catch { return { ok: true, montado: false }; }
      if (!alvo.ficheiro) return { ok: true, montado: false, nome: alvo.nome };
      let f = alvo.ficheiro;
      if (/^[A-Za-z]:$/.test(f)) f += '\\';
      else if (!/^[A-Za-z]:\\$/.test(f) && f.length > 1) f = f.replace(/[\\/]+$/, '');
      return { ok: true, montado: true, caminho: f };
    },
    async canalCompativel(body = {}) {
      const d = acharDisco(body.id);
      if (d.compativel) return { ok: true, ...(await descreverCanais({ atualizar: false })) };
      const r = await canais.tornarCompativel(tg, d);
      for (const p of [ponte, extras.get(d.id) && extras.get(d.id).ponte]) {
        if (p && p.canalFixo && p.canalFixo.id === d.id) {
          p.canalFixo.title = r.title;
          if (p.estado.canal) p.estado.canal.title = r.title;
          p.guardar();
        }
      }
      log(`[Telegram] Disco "${d.title}" ficou compatível com o TeleDrive ("${r.title}").`);
      return { ok: true, ...(await descreverCanais()) };
    },
    async canalMarcar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const c = (listaCanais.outros || []).find((x) => x.id === String(body.id || ''));
      if (!c) throw erroCanal('Canal não encontrado. Atualiza a lista.', 'ENOENT');
      if (!c.adotavel) throw erroCanal(c.motivo || 'Este canal não pode ser usado como disco.', 'EPERM');
      const r = await canais.adotarCanal(tg, c, { compativel: body.compativel !== false });
      log(`[Telegram] Canal "${c.title}" passou a disco "${r.title}" (#teledrive-storage).`);
      return { ok: true, disco: r, ...(await descreverCanais()) };
    },
  };

  async function limparAuthPendente() {
    if (authPending.cancel) {
      authPending.cancel.cancelled = true;
      if (authPending.cancel.wake) authPending.cancel.wake();
    }
    if (authPending.tg && authPending.tg !== tg) {
      try { await authPending.tg.disconnect(); } catch {}
    }
    authPending = { tg: null, cancel: null, state: 'idle', qrDataUrl: '', error: '' };
  }

  /**
   * Fim do login (QR, telefone ou 2FA). Responde ao painel assim que o canal TeleDrive está localizado
   * (ou criado): a leitura completa do canal continua em segundo plano, com metaInfo.telegramACarregar
   * ligado, e o painel mostra «A carregar o disco» até acabar. Antes, a janela de login ficava parada
   * em «A localizar ou criar o canal» durante a leitura toda.
   */
  async function concluirAuthTelegram(tgAuthed) {
    cfg.session = tgAuthed.sessionString();
    gravarConfig(cfg);
    authPending = { tg: tgAuthed, cancel: null, state: 'preparing', qrDataUrl: '', error: '' };
    metaInfo.telegramACarregar = true;
    let avisar;
    const canalAberto = new Promise((r) => { avisar = r; });
    const tarefa = ligarSessaoTelegram(tgAuthed, { aoAbrirCanal: () => avisar(true), login: true });
    tarefa.then((ok) => avisar(ok), (e) => avisar(e));
    const r = await canalAberto;
    if (r !== true) {
      metaInfo.telegramACarregar = false;
      const e = r instanceof Error ? r : new Error('Não foi possível localizar nem criar o canal TeleDrive na tua conta Telegram.');
      authPending = { tg: null, cancel: null, state: 'error', qrDataUrl: '', error: e.message || String(e) };
      throw e;
    }
    authPending = { tg: null, cancel: null, state: 'done', qrDataUrl: '', error: '' };
    const depois = async () => {
      try {
        const ok = await tarefa;
        if (ok && autoMountAtivo('telegram') && !montagens.telegram) {
          await montarDisco(undefined, 'telegram').catch((e) => log('Montagem automática Telegram após login falhou:', e.message));
        }
      } catch (e) {
        log('[Telegram] Falha ao ler o canal depois do login:', e.message || String(e));
      } finally {
        metaInfo.telegramACarregar = false;
      }
    };
    // Canal já indexado (tarefa acabou): espera pela montagem como antes; senão segue em segundo plano.
    const pronta = await Promise.race([tarefa.then(() => true, () => true), new Promise((t) => setImmediate(() => t(false)))]);
    if (pronta) await depois(); else depois();
  }

  // ---- Ligação rápida Google Drive via rclone authorize (browser-only para o utilizador) ----
  const RCLONE_QUICK_CONF = path.join(DIR, 'gdrive-quick-rclone.conf');
  const RCLONE_QUICK_REMOTE = 'telequickgd';

  function lerTokenDoConfigRclone() {
    if (!fs.existsSync(RCLONE_QUICK_CONF)) return null;
    const txt = fs.readFileSync(RCLONE_QUICK_CONF, 'utf8');
    const m = new RegExp(`\\[${RCLONE_QUICK_REMOTE}\\][\\s\\S]*?token\\s*=\\s*([^\\n\\r]+)`).exec(txt);
    if (!m) return null;
    const raw = m[1].trim();
    if (!raw) return null;
    // O rclone guarda o campo `token` do backend drive em JSON plano (NÃO ofuscado).
    // Se existir um ficheiro antigo ofuscado (v3.3), descodifica e migra automaticamente.
    if (raw.startsWith('{')) {
      return { tok: JSON.parse(raw), migrated: false };
    }
    const decoded = JSON.parse(revealToken(raw));
    return { tok: decoded, migrated: true };
  }

  function guardarTokenNoConfigRclone(tok) {
    const body = `[${RCLONE_QUICK_REMOTE}]\ntype = drive\ntoken = ${JSON.stringify(tok)}\n`;
    garantirDir();
    fs.writeFileSync(RCLONE_QUICK_CONF, body, 'utf8');
    try { fs.chmodSync(RCLONE_QUICK_CONF, 0o600); } catch {}
  }

  function garantirConfigRcloneQuick() {
    try {
      const lido = lerTokenDoConfigRclone();
      if (lido && lido.migrated) {
        guardarTokenNoConfigRclone(lido.tok);
        log('[GoogleDrive] Migrado gdrive-quick-rclone.conf para formato JSON nativo do rclone.');
        return;
      }
      if (lido) return;
    } catch {}
    if (gdrive.auth.clientSource === 'rclone' && gdrive.auth.refreshToken) {
      guardarTokenNoConfigRclone({
        access_token: gdrive.auth.accessToken || '',
        token_type: 'Bearer',
        refresh_token: gdrive.auth.refreshToken,
        expiry: new Date(gdrive.auth.expiryDate || Date.now()).toISOString(),
      });
    }
  }

  /** Pede ao rclone para renovar o token com o cliente dele e lê o novo do config. */
  async function refreshViaRclone() {
    const rclone = encontrarRclone();
    if (!rclone) throw new Error('rclone indisponível para renovar o token Google.');
    garantirConfigRcloneQuick();
    await new Promise((resolve) => {
      const cp = spawn(rclone, ['--config', RCLONE_QUICK_CONF, 'about', `${RCLONE_QUICK_REMOTE}:`], {
        stdio: 'ignore', windowsHide: true,
      });
      const t = setTimeout(() => { try { cp.kill(); } catch {} resolve(); }, 60000);
      t.unref?.();
      cp.on('exit', () => { clearTimeout(t); resolve(); });
      cp.on('error', () => { clearTimeout(t); resolve(); });
    });
    const lido = lerTokenDoConfigRclone();
    if (!lido || !lido.tok?.access_token) {
      throw new Error('Não encontrei o token renovado no config do rclone.');
    }
    const tok = lido.tok;
    gdrive.auth.accessToken = tok.access_token;
    if (tok.refresh_token) gdrive.auth.refreshToken = tok.refresh_token;
    gdrive.auth.expiryDate = tok.expiry ? Date.parse(tok.expiry) : Date.now() + 55 * 60 * 1000;
    gdrive._guardarAuth();
    return tok.access_token;
  }

  garantirConfigRcloneQuick();

  async function cancelarQuickAuth() {
    if (quickAuth.proc) {
      try { quickAuth.proc.kill(); } catch {}
      quickAuth.proc = null;
    }
    quickAuth.state = 'idle';
    return { ok: true };
  }

  // ---- Janela do painel, bandeja, reiniciar e sair ----
  let bandeja = null;
  let reiniciando = false;
  let temporizadorJanela = null;
  // A sair (Desligar, Sair da bandeja ou «Ao fechar o painel: sair»): a janela fecha, mas o Teldra não fica
  // na bandeja, por isso a bandeja não deve avisar «continua a funcionar aqui».
  let aSair = false;
  const urlPainel = () => `http://127.0.0.1:${server.port}/?token=${server.token}`;
  // O navegador demora uns segundos (mais num PC fraco) até a página do painel ligar ao servidor, e nesse
  // tempo ainda não há janelas contadas. Sem esta guarda, um duplo clique na bandeja abria 2 ou 3 painéis.
  // Fica «a abrir» até a página ligar, ou no máximo 20 s (se o navegador falhar, volta a poder abrir).
  let janelaAbrirAte = 0;
  const abrirPainelUmaVez = () => {
    if (Date.now() < janelaAbrirAte) return { ok: true, aAbrir: true };
    janelaAbrirAte = Date.now() + 20000;
    const r = abrirJanelaPainel(urlPainel(), DIR);
    if (!r || !r.ok) janelaAbrirAte = 0;
    return r;
  };
  // Versão nova: GitHub releases/latest só no arranque (desliga-se nas Definições). O painel pergunta se quer
  // atualizar; se sim, descarrega e abre o instalador certo (só quando o Teldra foi instalado, não no portátil
  // nem no Teldra Live). A versão ignorada fica em cfg.atualizacaoIgnorada.
  const vigiaAtualizacoes = atualizacoes.criarVigia({
    ligado: () => cfg.atualizacoesAuto !== false && !quiosque.emQuiosque(),
    podeInstalar: () => fs.existsSync(path.join(__dirname, 'instalado.txt')) && !quiosque.emQuiosque(),
    ignorada: () => cfg.atualizacaoIgnorada || '',
    ignorar: (v) => { cfg.atualizacaoIgnorada = String(v); gravarConfig(cfg); },
    // «Descarregar atualizações automaticamente» (desligado por omissão): só descarrega; instalar é com o utilizador
    descarregarAuto: () => cfg.atualizacoesDescarregar === true,
    pastaDescargas: path.join(DIR, 'atualizacoes'),
    log,
  });
  const ctrlJanela = {
    atualizacoesEstado() { return vigiaAtualizacoes.estado(); },
    async atualizacoesProcurar() { return await vigiaAtualizacoes.procurar({ manual: true }); },
    async atualizacoesResponder(body = {}) {
      const acao = ['atualizar', 'depois', 'ignorar'].includes(body.acao) ? body.acao : 'depois';
      return await vigiaAtualizacoes.responder(acao);
    },
    async atualizacoesCancelar() { return vigiaAtualizacoes.cancelar(); },
    janelaEstado() {
      // A bandeja pergunta isto a cada segundo: a velocidade de envio e receção vai junto (ícone e dica).
      return { abertas: server.janelas ? server.janelas.size : 0, aSair: aSair || reiniciando, ficaNaBandeja: cfg.aoFecharJanela !== 'sair', velocidade: Object.assign(velocimetro.estado(), {
        // Pausa pedida pelo Telegram (FloodWait ou limite sem Premium): a dica diz porque está a 0.
        pausaTelegram: !!(tg && typeof tg.pausaFloodSeg === 'function' && (() => { try { return tg.pausaFloodSeg() > 0; } catch { return false; } })()),
        // Nome do ficheiro a subir e a descer, para a dica (pedido do Bruno, 15/12).
        ficheiros: (() => { try { return envios.ficheirosEmCurso(); } catch { return { envio: null, rececao: null }; } })(),
      }) };
    },
    async janelaAbrir() {
      const n = server.janelas ? server.janelas.size : 0;
      if (n > 0 && server.avisarJanelas) {
        server.avisarJanelas('focar', {});
        focarJanelaPainel(TELDRA_NOME).catch(() => {});
        return { ok: true, jaAberta: true };
      }
      return abrirPainelUmaVez();
    },
    async janelaFechar() {
      setTimeout(() => { fecharJanelaPainel(DIR).catch(() => {}); }, 150);
      return { ok: true };
    },
    async servidorReiniciar() {
      if (reiniciando) return { ok: true };
      reiniciando = true;
      log(`A reiniciar ${TELDRA_NOME} a pedido do painel...`);
      setTimeout(async () => {
        if (process.env.INVOCATION_ID) { await desligar({ manterJanela: true, codigo: 75 }); return; } // systemd volta a arrancar
        try {
          const out = fs.openSync(path.join(DIR, 'servidor.log'), 'a');
          const err = fs.openSync(path.join(DIR, 'servidor-err.log'), 'a');
          const args = process.argv.slice(1).filter((a) => a !== '--abrir-ui');
          const env = Object.assign({}, process.env, { TELDRA_ESPERAR_PID: String(process.pid), TELDRA_TOKEN_REINICIO: server.token });
          spawn(process.execPath, args, { cwd: __dirname, detached: true, stdio: ['ignore', out, err], windowsHide: true, env }).unref();
        } catch (e) {
          log('Não consegui lançar a nova instância:', e.message);
          reiniciando = false;
          return;
        }
        await desligar({ manterJanela: true });
      }, 300);
      return { ok: true };
    },
    // ---- Modo quiosque (Teldra Live): rede Wi‑Fi e energia do PC a partir do painel ----
    async quiosqueWifiLista(body = {}) {
      if (!quiosque.emQuiosque()) throw erroCanal('Só no Teldra Live.', 'EPERM');
      return quiosque.listarWifi({ procurar: body.procurar !== false });
    },
    async quiosqueWifiLigar(body = {}) {
      if (!quiosque.emQuiosque()) throw erroCanal('Só no Teldra Live.', 'EPERM');
      const r = await quiosque.ligarWifi({ ssid: body.ssid, senha: body.senha });
      log(`[Rede] Ligado à rede Wi-Fi «${r.ssid}».`);
      return r;
    },
    async quiosqueEnergia(body = {}) {
      if (!quiosque.emQuiosque()) throw erroCanal('Só no Teldra Live.', 'EPERM');
      const acao = body.acao === 'reiniciar' ? 'reboot' : 'poweroff';
      log(acao === 'reboot' ? 'A reiniciar o PC a pedido do painel...' : 'A desligar o PC a pedido do painel...');
      return quiosque.energia(acao);
    },
    async servidorSair(body = {}) {
      log(`Pedido para sair do ${TELDRA_NOME} (${body && body.origem ? String(body.origem).slice(0, 40) : 'sem origem'}).`);
      aSair = true;
      setTimeout(() => { desligar({ instalarAtualizacao: true }); }, 300);
      return { ok: true };
    },
  };
  // Quando a última janela fecha: fica na bandeja, ou sai de tudo se for essa a escolha.
  const aoMudarJanelas = (n) => {
    clearTimeout(temporizadorJanela);
    if (n > 0) janelaAbrirAte = 0;
    if (n > 0 || reiniciando) return;
    temporizadorJanela = setTimeout(() => {
      if ((server.janelas ? server.janelas.size : 0) > 0 || reiniciando) return;
      if (cfg.aoFecharJanela === 'sair') { log('Janela do painel fechada: a sair (definição «Ao fechar o painel: sair»).'); desligar({ instalarAtualizacao: true }); }
      else if (!bandeja) log('Janela do painel fechada; o Teldra continua a correr em segundo plano.');
    }, 5000);
  };

  // ---------- Encriptação compatível com o TeleDrive (chave de conteúdo + frase de recuperação) ----------
  const chaveiro = cifra.obterChaveiro(DIR);
  function refDoDisco(d) { return { type: 'channel', id: String(d.id), hash: String(d.hash || '0') }; }
  /** Todas as pontes abertas, cada uma com a forma de voltar a montar o seu índice. */
  function pontesAbertas() {
    const out = [];
    if (ponte) out.push({ id: idAtivo(), ponte, reaplicar: () => reaplicarIndice() });
    for (const [id, x] of extras) out.push({ id, ponte: x.ponte, reaplicar: () => reaplicarExtra(x) });
    for (const [id, q] of painel) out.push({ id, ponte: q.ponte, reaplicar: () => { q.index._reset(); q.ponte.aplicar(q.index, '/'); } });
    const vistos = new Set();
    return out.filter((o) => (vistos.has(o.ponte) ? false : (vistos.add(o.ponte), true)));
  }
  async function relerCifrados() {
    let lidos = 0;
    for (const o of pontesAbertas()) {
      if (!o.ponte.estado.cifradosGuardados) {
        // Índice de uma versão sem encriptação: os ficheiros cifrados foram saltados, por isso varre de novo.
        const antes = Object.values(o.ponte.estado.ficheiros || {}).filter((f) => f.e).length;
        try { await o.ponte.varreduraTotal(); } catch (e) { log('[Telegram] Não consegui varrer o disco para ler os cifrados:', e.message); continue; }
        lidos += Object.values(o.ponte.estado.ficheiros || {}).filter((f) => f.e).length - antes;
        o.reaplicar();
        continue;
      }
      const r = o.ponte.reprocessarCifrados();
      lidos += r.lidos;
      if (r.lidos) o.reaplicar();
    }
    return lidos;
  }
  /** Todas as cópias da chave do disco, mais recente primeiro (pode haver mais do que uma). */
  /** Mensagens das cópias da chave enviadas nesta sessão, por disco (a pesquisa do Telegram demora a vê-las). */
  const copiasEnviadas = new Map();
  function lembrarCopia(discoId, msgId, teldra = false) {
    if (!Number.isInteger(msgId)) return;
    datasCanalEm = 0; // cópia nova: a data da chave volta a ser lida do canal
    const k = `${teldra ? 't' : 'd'}:${discoId}`;
    const l = copiasEnviadas.get(k) || [];
    l.push(msgId);
    copiasEnviadas.set(k, l.slice(-20));
  }
  /**
   * Procura as cópias da chave de um disco: pesquisa + as que já se conhecem (varredura e envios).
   * `teldra`: as da Chave Teldra (teldra.keybackup) em vez das da Chave TeleDrive.
   */
  function procurarCopias(d, teldra = false) {
    const ids = [...(copiasEnviadas.get(`${teldra ? 't' : 'd'}:${d.id}`) || [])];
    const campo = teldra ? 'copiaTeldraMsgId' : 'copiaChaveMsgId';
    for (const o of pontesAbertas()) {
      if (o.id === String(d.id) && o.ponte.estado && Number.isInteger(o.ponte.estado[campo])) ids.push(o.ponte.estado[campo]);
    }
    return tg.procurarCopiasChave(refDoDisco(d), { ids, teldra });
  }
  async function copiasDoCanal(d, teldra = false) {
    const msgs = await procurarCopias(d, teldra);
    const out = [];
    for (const m of msgs.slice(0, 10)) {
      try {
        const blob = tg.lerCopiaChave ? await tg.lerCopiaChave(m) : await tg.downloadMessage(m);
        let info;
        try { info = cifra.lerCopia(blob); } catch { continue; }
        // TDKB v2 do TeleDrive 1.8+: uma cópia de chave própria de disco nunca serve como Chave TeleDrive.
        if (!teldra && info.ambito === 'disco') continue;
        const doTeleDrive = !!(m.media && m.media.document); // #drivekey (documento), não a mensagem de texto do Teldra
        out.push({ blob, dica: info.dica, msgId: m.id, data: m.date ? m.date * 1000 : null, disco: d, doTeleDrive });
      } catch (e) { log(`[Telegram] Não consegui descarregar a cópia da chave (mensagem ${m.id}):`, e.message); }
    }
    return out;
  }
  async function copiaDoCanal(d) {
    const todas = await copiasDoCanal(d);
    if (!todas.length) return null;
    return { ...todas[0], todas, msgIds: todas.map((c) => c.msgId) };
  }
  /**
   * Lê a chave com a frase: experimenta todas as cópias do disco (e, se nenhuma abrir, as dos outros
   * discos), cada uma com a frase exata e as variantes de teclado. Recusa trocar uma chave diferente
   * sem `substituir`.
   */
  async function restaurarDaCopia(copia, frase, substituir, { procurarNosOutros = false } = {}) {
    const f = String(frase || '');
    let achado = null;
    const tentar = async (lista) => {
      for (const c of lista) {
        const r = await cifra.abrirCopia(c.blob, f);
        if (r) return { ...r, copia: c };
      }
      return null;
    };
    achado = await tentar(copia.todas || [copia]);
    if (!achado && procurarNosOutros) {
      for (const d of listaCanais.discos) {
        if (d.id === copia.disco.id) continue;
        let outras = [];
        try { outras = await copiasDoCanal(d); } catch { continue; }
        achado = await tentar(outras);
        if (achado) break;
      }
    }
    const n = (copia.todas || [copia]).length;
    if (!achado) {
      log(`[Telegram] Restaurar chave falhou no disco "${copia.disco.title}": ${n} cópia(s) da chave, frase com ${Array.from(f).length} caracteres, nenhuma variante abriu.`);
      const dicas = [...new Set((copia.todas || [copia]).map((c) => c.dica).filter(Boolean))];
      // Frases inteiras, uma a uma: o painel traduz cada uma (chaves em src/ui/idiomas)
      const frasesErro = [];
      if (n > 1) frasesErro.push(procurarNosOutros ? `A frase não abre nenhuma das ${n} cópias da chave deste disco nem as dos outros discos.` : `A frase não abre nenhuma das ${n} cópias da chave deste disco.`);
      else frasesErro.push(procurarNosOutros ? 'A frase não abre a cópia da chave deste disco nem as dos outros discos.' : 'A frase não abre a cópia da chave deste disco.');
      if (dicas.length > 1) frasesErro.push(`Há cópias com dicas diferentes: ${dicas.map((x) => `"${x}"`).join(', ')}.`);
      frasesErro.push('Confirma maiúsculas, acentos e a frase usada nesse canal.');
      throw erroCanal(frasesErro.join(' '), 'EACCES');
    }
    const c = achado.copia;
    log(`[Telegram] Cópia da chave aberta (disco "${c.disco.title}", mensagem ${c.msgId}${achado.variante ? `, com a frase ajustada: variante ${achado.variante}` : ''}).`);
    const chave = achado.chave;
    const atual = chaveiro.chave();
    if (atual && !atual.equals(chave) && !substituir) {
      throw erroCanal('O Teldra já tem outra chave. Se a trocares, os ficheiros que cifraste com a chave atual deixam de abrir aqui. Confirma a troca para continuar.', 'ECONFLICT');
    }
    if (!atual || !atual.equals(chave)) chaveiro.definir(chave);
    return { chave, variante: achado.variante, disco: c.disco };
  }

  /** Ponte de um disco para o motor: a aberta, se houver; senão uma só para a tarefa (sem montar nada). */
  const pontesDaTarefa = new Map();
  async function ponteParaTarefa(id) {
    const aberta = pontesAbertas().find((o) => o.id === String(id));
    if (aberta) return aberta;
    if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
    if (pontesDaTarefa.has(String(id))) return pontesDaTarefa.get(String(id));
    const d = acharDisco(id);
    const p = new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d });
    if (!(await p.preparar({ criarSeAusente: false }))) throw erroCanal(`O canal "${d.title}" já não existe no Telegram.`, 'ENOENT');
    await sincronizarPonte(p);
    const o = { id: d.id, ponte: p, reaplicar: () => {} };
    pontesDaTarefa.set(d.id, o);
    return o;
  }
  /** Ficheiros que uma tarefa tem de tratar, mais os cifrados que ainda nenhuma chave abre. */
  /** `kidExcluir`: na troca, os ficheiros que já estão com a chave nova (antes de a criar, conta todos). */
  async function itensDaTarefa(tipo, id, kidExcluir = null) {
    const alvo = tipo === 'tirar' ? [acharDisco(id)] : listaCanais.discos;
    const itens = [];
    let pendentes = 0;
    const falhas = [];
    for (const d of alvo) {
      let o;
      try { o = await ponteParaTarefa(d.id); } catch (e) { falhas.push(`${d.nome || d.title}: ${e.message}`); continue; }
      pendentes += o.ponte.contarCifradosPendentes();
      for (const f of o.ponte.listarCifrados()) {
        if (kidExcluir && f.kid === kidExcluir) continue;
        // A troca da Chave TeleDrive não mexe nos ficheiros da Chave Teldra de um disco separado.
        if (tipo === 'trocar' && chaveiro.tipoChave(f.kid, d.id) === 'teldra') continue;
        itens.push({ disco: d.id, id: f.id, nome: f.nome, bytes: f.bytes, msgIds: f.msgIds });
      }
    }
    return { itens, pendentes, falhas };
  }
  /** Fim da troca de chave: as cópias antigas da chave (com a chave velha) deixam de servir. */
  async function concluirTarefaCifra(t) {
    if (!t.extra) return;
    if (t.extra.copiasAntigas) {
      for (const [discoId, ids] of Object.entries(t.extra.copiasAntigas || {})) {
        if (!ids.length) continue;
        try { await tg.deleteMessages(ids, refDoDisco(acharDisco(discoId))); }
        catch (e) { log(`[Cifra] Não consegui apagar as cópias antigas da chave no disco ${discoId}:`, e.message); }
      }
      log(`[Cifra] Tarefa "${t.tipo}" concluída: cópias antigas da chave apagadas do Telegram.`);
    }
    if (t.extra.kidAntiga) esquecerChaveSeLivre(t.extra.kidAntiga);
  }
  /**
   * Depois de uma troca, esquece neste PC a chave antiga (e outras retiradas que já nenhum ficheiro usa),
   * como se a nova tivesse sido criada de raiz. Um disco sem índice neste PC, ou com ficheiros cifrados
   * sem kid conhecido, faz com que as chaves fiquem guardadas por segurança.
   */
  /** Ficheiros cifrados de um disco agrupados por chave, cada uma com a data (para as distinguir). */
  function chavesDoDisco(d, p) {
    const porKid = new Map();
    const atual = chaveiro.chaveDoDisco(d.id);
    const kidAtual = atual ? cifra.idChave(atual) : null;
    if (kidAtual && (chaveiro.temChavePropria(d.id) || chaveiro.cifrarEnvios(d.id))) porKid.set(kidAtual, 0);
    for (const f of p.listarCifrados()) porKid.set(f.kid || '', (porKid.get(f.kid || '') || 0) + 1);
    const ordem = { teledrive: 0, teldra: 1, retirada: 2 };
    return [...porKid.entries()].map(([kid, n]) => {
      const tipo = kid ? (chaveiro.tipoChave(kid, d.id) || 'desconhecida') : 'desconhecida';
      return { kid: kid || null, tipo, n, ...chaveiro.datasDaChave(kid, d.id) };
    }).sort((a, b) => (ordem[a.tipo] ?? 3) - (ordem[b.tipo] ?? 3) || (b.desde || b.ate || 0) - (a.desde || a.ate || 0));
  }
  /**
   * Data de cada chave lida do canal: a da cópia mais antiga da Chave TeleDrive (nos discos que a usam)
   * e a da cópia mais antiga da Chave Teldra de cada disco. As cópias de chaves anteriores saem do canal
   * na troca, por isso o que lá está é da chave atual. Só lê as mensagens (sem descarregar) e no máximo
   * uma vez por minuto; o valor deste PC só fica quando o canal não tem cópia.
   */
  let datasCanalEm = 0;
  function dataDaChaveDoCanal(forcar = false) {
    if (!tg || (!forcar && Date.now() - datasCanalEm < 60000)) return Promise.resolve();
    datasCanalEm = Date.now();
    return (async () => {
      let teledrive = null;
      const discos = {};
      const menor = (msgs) => msgs.reduce((m, x) => (x && x.date && (!m || x.date * 1000 < m) ? x.date * 1000 : m), null);
      for (const d of listaCanais.discos) {
        if (chaveiro.temChave() && !chaveiro.temChavePropria(d.id)) {
          try { const m = menor(await procurarCopias(d, false)); if (m && (!teledrive || m < teledrive)) teledrive = m; } catch {}
        }
        if (chaveiro.temChavePropria(d.id)) {
          try { const m = menor(await procurarCopias(d, true)); if (m) discos[d.id] = m; } catch {}
        }
      }
      chaveiro.definirDatasDoCanal({ teledrive, discos });
    })().catch(() => {});
  }
  function esquecerChaveSeLivre(kid) {
    const abertas = new Map(pontesAbertas().map((o) => [o.id, o.ponte]));
    const usadas = new Set();
    for (const d of listaCanais.discos) {
      const p = abertas.get(d.id) || ponteGuardada(d);
      if (!p) { log(`[Cifra] A chave antiga (${kid}) fica guardada neste PC: o disco "${d.title}" ainda não tem índice aqui.`); return false; }
      for (const f of p.listarCifrados()) {
        if (!f.kid) { log(`[Cifra] A chave antiga (${kid}) fica guardada neste PC: há ficheiros cifrados sem chave conhecida no disco "${d.title}".`); return false; }
        usadas.add(f.kid);
      }
    }
    const retiradas = (chaveiro.dados.chavesAntigas || []).map((a) => a && a.chave && cifra.idChave(Buffer.from(a.chave, 'base64'))).filter(Boolean);
    const livres = [...new Set([kid, ...retiradas])].filter((k) => k && !usadas.has(k));
    let n = 0;
    for (const k of livres) if (chaveiro.esquecerRetirada(k)) n++;
    if (usadas.has(kid)) log(`[Cifra] A chave antiga (${kid}) fica guardada neste PC: ainda há ficheiros com ela.`);
    if (n) log(`[Cifra] ${n} chave(s) antiga(s) apagada(s) deste PC: já nenhum ficheiro as usa.`);
    return n > 0;
  }
  motorCifra = new MotorCifra({ dadosDir: DIR, chaveiro, obterPonte: ponteParaTarefa, aoConcluir: concluirTarefaCifra, log });
  if (tg && ponte) motorCifra.retomarSeInterrompida();
  /** Discos com cópia da chave, cada um com as cópias que a frase abre (e com a chave atual). */
  async function copiasVerificadas(frase, apenas = null) {
    const atual = chaveiro.chave();
    const out = [];
    for (const d of (apenas ? [apenas] : listaCanais.discos)) {
      let todas = [];
      try { todas = await copiasDoCanal(d); } catch (e) { log(`[Telegram] Cópias da chave do disco "${d.title}":`, e.message); continue; }
      if (!todas.length && !apenas) continue;
      const verificadas = [];
      if (frase) {
        for (const c of todas) {
          const r = await cifra.abrirCopia(c.blob, frase);
          if (r && atual && r.chave.equals(atual)) verificadas.push(c.msgId);
        }
      }
      out.push({ disco: d, todas: todas.map((c) => c.msgId), verificadas });
    }
    return out;
  }
  /**
   * Guarda no canal do disco uma cópia da Chave Teldra como mensagem de texto (#teldra-keybackup), que o
   * TeleDrive não mostra nem deixa apagar, e confirma que ficou lá.
   */
  async function guardarCopiaTeldra(d, chave, frase, dica) {
    let r;
    if (chaveiro.formatoTeleDrive(d.id)) {
      // Disco com a chave própria do TeleDrive 1.8+: a cópia vai no formato dele (documento
      // teledrive.keybackup, legenda «#teledrive-keybackup #drivekey», TDKB v2 com âmbito 1).
      const blob = await cifra.codificarCopia(chave, frase, dica, { ambito: 'disco' });
      try {
        const ref = refDoDisco(d);
        r = await tg.uploadBuffer(blob, cifra.ARQ_COPIA, cifra.LEGENDA_COPIA_DISCO, ref);
        const [ok] = await tg.mensagensExistem(ref, [r.msgId]);
        if (!ok) throw new Error('a mensagem não ficou no canal');
      } catch (e) { throw erroCanal(`O Telegram não confirmou a cópia da chave do disco "${d.title}": ${e.message}`, 'EIO'); }
      lembrarCopia(d.id, r.msgId, true);
      return r.msgId;
    }
    const blob = await cifra.codificarCopia(chave, frase, dica);
    try { r = await tg.enviarCopiaChaveTexto(refDoDisco(d), blob, cifra.MARCA_COPIA_TELDRA); }
    catch (e) { throw erroCanal(`O Telegram não confirmou a cópia da Chave Teldra no disco "${d.title}": ${e.message}`, 'EIO'); }
    lembrarCopia(d.id, r.msgId, true);
    return r.msgId;
  }
  /** Cópias da Chave Teldra do disco que a frase abre e que são desta chave. */
  /**
   * Frase nova de uma troca de chave: a troca muda a chave e a frase ao mesmo tempo, para uma frase
   * exposta deixar de abrir os dados (as cópias com a frase antiga saem do canal no fim).
   */
  function fraseNovaDaTroca(body, atual) {
    const nova = String(body.fraseNova || '');
    if (Array.from(nova).length < 8) throw erroCanal('A frase nova tem de ter pelo menos 8 caracteres.', 'EINVAL');
    if (body.fraseNova2 !== undefined && String(body.fraseNova2) !== nova) throw erroCanal('As duas frases novas não são iguais.', 'EINVAL');
    if (nova === atual) throw erroCanal('A frase nova tem de ser diferente da atual: ao trocar a chave, a frase muda com ela.', 'EINVAL');
    return nova;
  }
  async function copiasTeldraVerificadas(d, chave, frase) {
    if (!frase) return [];
    const out = [];
    for (const c of await copiasDoCanal(d, true)) {
      const r = await cifra.abrirCopia(c.blob, frase);
      if (r && r.chave.equals(chave)) out.push(c.msgId);
    }
    return out;
  }
  /**
   * Ponte só de leitura com o índice guardado de um disco que não está aberto no painel (para contar os
   * ficheiros cifrados sem ir ao Telegram). Fica em memória enquanto o ficheiro do índice não mudar.
   */
  const indicesGuardados = new Map();
  function ponteGuardada(d) {
    const arq = PonteTeleDrive.arquivoDoCanal(DIR, d.id);
    let st;
    try { st = fs.statSync(arq); } catch { return null; }
    const c = indicesGuardados.get(d.id);
    if (c && c.mtime === st.mtimeMs && c.size === st.size) return c.ponte;
    try {
      const p = new PonteTeleDrive({ storage: null, dadosDir: DIR, tmpDir, log: () => {}, canal: d });
      indicesGuardados.set(d.id, { mtime: st.mtimeMs, size: st.size, ponte: p });
      return p;
    } catch { return null; }
  }
  /** O disco já usa encriptação: tem cópia da chave no canal ou ficheiros cifrados. */
  function discoTemCifra(p) {
    if (!p || !p.estado) return false;
    const e = p.estado;
    return !!(e.copiaChaveMsgId || e.copiaTeldraMsgId || p.contarCifradosPendentes() || p.listarCifrados().length);
  }
  /**
   * "Cifrar envios" vem ligado por omissão num disco que já usa encriptação (primeira vez neste PC).
   * Se este PC já abre os ficheiros cifrados do disco, liga logo; senão fica à espera da frase
   * (a janela pergunta). Só até o utilizador escolher: depois manda a escolha dele.
   */
  function aplicarCifraPorOmissao() {
    const out = { ligados: [], pedirFrase: [] };
    let abertas = null;
    for (const d of listaCanais.discos) {
      if (chaveiro.decidiuCifra(d.id)) continue;
      if (!abertas) abertas = new Map(pontesAbertas().map((o) => [o.id, o.ponte]));
      const p = abertas.get(d.id) || ponteGuardada(d);
      if (!discoTemCifra(p)) continue;
      // A chave deste PC serve se é a própria do disco, ou se já abriu ficheiros dele sem deixar nenhum à espera.
      const chaveServe = chaveiro.temChavePropria(d.id)
        || (chaveiro.temChave() && p.listarCifrados().length > 0 && !p.contarCifradosPendentes());
      if (chaveServe) {
        chaveiro.definirCifrarEnvios(d.id, true);
        out.ligados.push(d.id);
        log(`[Telegram] O disco "${d.title}" já usa encriptação: envios cifrados ligados por omissão (podes desligar em Encriptação).`);
      } else out.pedirFrase.push(d.id);
    }
    return out;
  }
  // ---------- Recovery code and device-to-device transfer (20/12, asked by Bruno) ----------
  // A forgotten passphrase must not mean lost files while some device still has the key, or while the
  // user kept the recovery code. Both are extra text copies of the key in the disk's channel, protected
  // by a random code that only the user sees (the Teldra never stores it).
  const textosEnviados = new Map(); // `${marker}:${diskId}` -> ids sent in this session (search lags behind)
  function lembrarTexto(marca, discoId, msgId) {
    if (!Number.isInteger(msgId)) return;
    const k = `${marca}:${discoId}`;
    textosEnviados.set(k, [...(textosEnviados.get(k) || []), msgId].slice(-20));
  }
  /** Recovery or transfer copies in a disk's channel, newest first: { marca, ambito, expira, blob, msgId, disco }. */
  async function copiasEspeciais(d, marca) {
    const ids = textosEnviados.get(`${marca}:${d.id}`) || [];
    const ref = refDoDisco(d);
    let msgs = await tg.procurarTextosChave(ref, marca, { ids, recentes: marca === cifra.MARCA_TRANSFERENCIA ? 300 : 0 });
    if (!msgs.length && marca === cifra.MARCA_RECUPERACAO) msgs = await tg.procurarTextosChave(ref, marca, { ids, recentes: 3000 });
    const out = [];
    for (const m of msgs) {
      const c = cifra.lerCopiaEspecial(m.message);
      if (c && c.marca === marca) out.push({ ...c, msgId: m.id, data: m.date ? m.date * 1000 : null, disco: d });
    }
    return out;
  }
  /** The key this disk uses on this PC and its scope ('teldra' = the disk's own key, 'teledrive' = shared). */
  function chaveParaCodigo(d) {
    const teldra = chaveiro.temChavePropria(d.id);
    const chave = teldra ? chaveiro.chavePropria(d.id) : chaveiro.chave();
    if (!chave) throw erroCanal('Este PC não tem a chave deste disco. Restaura-a primeiro.', 'ENOENT');
    return { ambito: teldra ? 'teldra' : 'teledrive', chave };
  }
  /** Disks whose channel holds the recovery copy of a scope: the disk itself, or every disk on the shared key. */
  function discosDoAmbito(d, ambito) {
    if (ambito === 'teldra') return [d];
    const l = listaCanais.discos.filter((x) => !chaveiro.temChavePropria(x.id));
    return l.some((x) => String(x.id) === String(d.id)) ? l : [d, ...l];
  }
  /**
   * New recovery code for the key of disk `d`. The old recovery copies of that key (same scope) leave
   * the channel only after the new ones are confirmed, so the previous code stops working.
   */
  async function criarCodigoRecuperacao(d) {
    const { ambito, chave } = chaveParaCodigo(d);
    const codigo = cifra.gerarCodigo(cifra.TAM_CODIGO_RECUPERACAO);
    const blob = await cifra.codificarCopia(chave, codigo, '');
    const alvos = discosDoAmbito(d, ambito);
    const antigas = [];
    for (const x of alvos) {
      try { for (const c of await copiasEspeciais(x, cifra.MARCA_RECUPERACAO)) if (c.ambito === ambito) antigas.push(c); } catch {}
    }
    const novas = [];
    try {
      for (const x of alvos) {
        const r = await tg.enviarCopiaChaveTexto(refDoDisco(x), blob, `${cifra.MARCA_RECUPERACAO} ${ambito}`);
        novas.push({ disco: x, msgId: r.msgId });
        lembrarTexto(cifra.MARCA_RECUPERACAO, x.id, r.msgId);
      }
    } catch (e) {
      for (const n of novas) await tg.deleteMessages([n.msgId], refDoDisco(n.disco)).catch(() => {});
      throw erroCanal(`O Telegram não confirmou o código de recuperação: ${e.message}`, 'EIO');
    }
    for (const c of antigas) await tg.deleteMessages([c.msgId], refDoDisco(c.disco)).catch(() => {});
    log(`[Cifra] New recovery code for the ${ambito === 'teldra' ? `Teldra key of "${d.title}"` : 'TeleDrive key'} (${alvos.length} disk(s), ${antigas.length} old code copy(ies) removed).`);
    return { codigo: cifra.mostrarCodigo(codigo), ambito };
  }
  /** Creates the recovery code right after a key is created; a failure never undoes the key. */
  async function codigoAoCriarChave(d) {
    try { return { codigoRecuperacao: (await criarCodigoRecuperacao(d)).codigo }; }
    catch (e) { log('[Cifra] Recovery code not created:', e.message); return { erroCodigo: e.message }; }
  }
  /** One-time code (10 minutes) to pass the key of disk `d` to another device that reads the same channel. */
  async function criarTransferencia(d) {
    const { ambito, chave } = chaveParaCodigo(d);
    const codigo = cifra.gerarCodigo(cifra.TAM_CODIGO_TRANSFERENCIA);
    const expira = Date.now() + cifra.VALIDADE_TRANSFERENCIA;
    const blob = await cifra.codificarCopia(chave, codigo, '');
    const ref = refDoDisco(d);
    let r;
    try { r = await tg.enviarCopiaChaveTexto(ref, blob, `${cifra.MARCA_TRANSFERENCIA} ${ambito} ${expira}`); }
    catch (e) { throw erroCanal(`O Telegram não confirmou o código: ${e.message}`, 'EIO'); }
    lembrarTexto(cifra.MARCA_TRANSFERENCIA, d.id, r.msgId);
    setTimeout(() => { if (tg) tg.deleteMessages([r.msgId], ref).catch(() => {}); }, cifra.VALIDADE_TRANSFERENCIA + 5000).unref();
    log(`[Cifra] Key of "${d.title}" offered to another device for 10 minutes (${ambito}).`);
    return { codigo: cifra.mostrarCodigo(codigo), expira, ambito, msgId: r.msgId };
  }
  /**
   * Opens a key with a recovery code (24 characters) or a code from another device (8): looks in this
   * disk first and then in the others. A transfer copy is deleted as soon as it is used or found expired.
   */
  async function usarCodigo(d, codigoEscrito, substituir) {
    const tipo = cifra.tipoDeCodigo(codigoEscrito);
    if (!tipo) throw erroCanal('O código não está completo: o código de recuperação tem 24 letras e números e o de outro aparelho tem 8.', 'EINVAL');
    const codigo = cifra.normalizarCodigo(codigoEscrito);
    const marca = tipo === 'recuperacao' ? cifra.MARCA_RECUPERACAO : cifra.MARCA_TRANSFERENCIA;
    const ordem = [d, ...listaCanais.discos.filter((x) => String(x.id) !== String(d.id))];
    let achado = null; let expirados = 0;
    for (const x of ordem) {
      let lista = [];
      try { lista = await copiasEspeciais(x, marca); } catch (e) { log(`[Cifra] Codes in "${x.title}":`, e.message); continue; }
      for (const c of lista) {
        if (c.expira && c.expira < Date.now()) {
          expirados++;
          tg.deleteMessages([c.msgId], refDoDisco(x)).catch(() => {});
          continue;
        }
        let chave = null;
        try { chave = await cifra.decodificarCopia(c.blob, codigo); } catch {}
        if (chave) { achado = { ...c, chave }; break; }
      }
      if (achado) break;
    }
    if (!achado) {
      throw erroCanal(tipo === 'transferencia' && expirados
        ? 'O código expirou (dura 10 minutos). Pede um código novo no outro aparelho.'
        : 'Este código não abre nenhuma chave dos teus discos. Confirma-o e tenta outra vez.', 'EACCES');
    }
    const alvo = achado.disco;
    const chave = achado.chave;
    if (achado.ambito === 'teldra') {
      const atual = chaveiro.chavePropria(alvo.id);
      if (atual && !atual.equals(chave) && !substituir) throw erroCanal('Este disco já tem outra Chave Teldra neste PC. Confirma a troca para continuar.', 'ECONFLICT');
      if (!atual || !atual.equals(chave)) chaveiro.definirPropria(alvo.id, chave);
    } else {
      const atual = chaveiro.chave();
      if (atual && !atual.equals(chave) && !substituir) throw erroCanal('O Teldra já tem outra chave. Se a trocares, os ficheiros que cifraste com a chave atual deixam de abrir aqui. Confirma a troca para continuar.', 'ECONFLICT');
      if (!atual || !atual.equals(chave)) chaveiro.definir(chave);
    }
    if (!chaveiro.decidiuCifra(alvo.id)) chaveiro.definirCifrarEnvios(alvo.id, true);
    if (tipo === 'transferencia') await tg.deleteMessages([achado.msgId], refDoDisco(alvo)).catch(() => {});
    const lidos = await relerCifrados();
    log(`[Cifra] Key opened with a ${tipo === 'recuperacao' ? 'recovery code' : 'code from another device'} (${achado.ambito}, disk "${alvo.title}", ${lidos} file(s) now open).`);
    return { tipo, ambito: achado.ambito, disco: alvo.nome || alvo.title, lidos };
  }
  // ---------- «Pedir a outro aparelho» (20/12, asked by Bruno) ----------
  // This PC asks (no key here) or answers (it has the key and the user accepts). Format in src/cifra.js.
  const pedidosRecebidos = new Map(); // `${diskId}:${msgId}` -> { disco, msgId, aparelho, expira, pub, codigo }
  const pedidosTratados = new Set(); // answered or declined here: never shown again
  const meusPedidos = new Map(); // diskId -> { disco, ecdh, msgId, expira, codigo, estado, lidos, erro, lidoEm }
  const respostasVistas = new Map(); // `${diskId}:${requestId}` -> { texto, msgId } (realtime)
  function discoDoCanalId(canalId) { return (listaCanais.discos || []).find((x) => String(x.id) === String(canalId)) || null; }
  /** The keys this PC can give for disk `d`: its Teldra key and the TeleDrive key. */
  function chavesParaPedido(d) {
    const out = [];
    const propria = chaveiro.chavePropria(d.id);
    if (propria) out.push({ ambito: 'teldra', chave: propria });
    const partilhada = chaveiro.chave();
    if (partilhada) out.push({ ambito: 'teledrive', chave: partilhada });
    return out;
  }
  function registarPedido(d, msgId, texto) {
    const p = cifra.lerPedido(texto);
    if (!p || p.expira < Date.now()) return false;
    const k = `${d.id}:${msgId}`;
    const meu = meusPedidos.get(String(d.id));
    if ((meu && meu.msgId === msgId) || pedidosTratados.has(k) || pedidosRecebidos.has(k)) return false;
    if (!chavesParaPedido(d).length) return false; // nothing to give from here
    pedidosRecebidos.set(k, { disco: d, msgId, aparelho: p.aparelho, expira: p.expira, pub: p.pub, codigo: cifra.codigoDoPedido(p.pub) });
    log(`[Cifra] ${p.aparelho === 'android' ? 'The phone' : 'Another PC'} asks for the key of "${d.title}" (code ${cifra.codigoDoPedido(p.pub)}).`);
    // The question must be seen: open (or bring forward) the panel.
    try { ctrlJanela.janelaAbrir().catch(() => {}); } catch {}
    return true;
  }
  function aoTextoNovoNoCanal(canalId, msgId, texto) {
    const t = String(texto || '');
    if (!t.startsWith(cifra.MARCA_PEDIDO) && !t.startsWith(cifra.MARCA_RESPOSTA)) return;
    const d = discoDoCanalId(canalId);
    if (!d) return;
    if (t.startsWith(cifra.MARCA_PEDIDO)) { registarPedido(d, msgId, t); return; }
    const r = cifra.lerResposta(t);
    if (r) respostasVistas.set(`${d.id}:${r.pedidoId}`, { texto: t, msgId });
  }
  /** Requests still open in the disks this PC holds a key for (one read of the newest messages per disk). */
  async function procurarPedidosAbertos() {
    if (!tg) return;
    for (const d of listaCanais.discos || []) {
      if (!chavesParaPedido(d).length) continue;
      try { for (const m of await tg.textosRecentes(refDoDisco(d), cifra.MARCA_PEDIDO, 30)) registarPedido(d, m.id, m.message); } catch {}
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  function pedidosPorResponder() {
    const out = [];
    for (const [k, p] of pedidosRecebidos) {
      if (p.expira < Date.now()) { pedidosRecebidos.delete(k); continue; }
      out.push({ id: p.disco.id, msgId: p.msgId, disco: p.disco.nome || p.disco.title, aparelho: p.aparelho, codigo: p.codigo, expira: p.expira });
    }
    return out;
  }
  async function responderPedido(id, msgId, aceitar) {
    const k = `${id}:${Number(msgId)}`;
    const p = pedidosRecebidos.get(k);
    pedidosRecebidos.delete(k);
    pedidosTratados.add(k);
    if (!p) throw erroCanal('Este pedido já não existe (expirou ou foi cancelado no outro aparelho).', 'ENOENT');
    if (p.expira < Date.now()) throw erroCanal('O pedido expirou (dura 10 minutos). Pede outra vez no outro aparelho.', 'ETIMEDOUT');
    const ref = refDoDisco(p.disco);
    const blob = aceitar ? cifra.selarResposta(p.pub, chavesParaPedido(p.disco)) : null;
    let r;
    try { r = await tg.enviarTexto(ref, cifra.textoResposta(p.msgId, blob)); }
    catch (e) { throw erroCanal(`O Telegram não confirmou a resposta: ${e.message}`, 'EIO'); }
    // The requester deletes both as soon as it reads the answer; if it never does, they leave here.
    setTimeout(() => { if (tg) tg.deleteMessages([r.msgId, p.msgId], ref).catch(() => {}); }, Math.max(0, p.expira - Date.now()) + 60000).unref();
    log(`[Cifra] Key request for "${p.disco.title}" ${aceitar ? 'accepted: key sent' : 'declined'}.`);
    return { ok: true };
  }
  async function criarPedido(d) {
    await cancelarPedido(d).catch(() => {});
    const { ecdh, pub } = cifra.novoPedido();
    const expira = Date.now() + cifra.VALIDADE_PEDIDO;
    let r;
    try { r = await tg.enviarTexto(refDoDisco(d), cifra.textoPedido('pc', expira, pub)); }
    catch (e) { throw erroCanal(`O Telegram não confirmou o pedido: ${e.message}`, 'EIO'); }
    const m = { disco: d, ecdh, msgId: r.msgId, expira, codigo: cifra.codigoDoPedido(pub), estado: 'espera', lidos: 0, erro: '', lidoEm: 0 };
    meusPedidos.set(String(d.id), m);
    log(`[Cifra] Key of "${d.title}" asked from another device (code ${m.codigo}).`);
    return { codigo: m.codigo, expira, msgId: r.msgId };
  }
  async function cancelarPedido(d) {
    const m = meusPedidos.get(String(d.id));
    meusPedidos.delete(String(d.id));
    if (m && m.estado === 'espera' && tg) await tg.deleteMessages([m.msgId], refDoDisco(d)).catch(() => {});
  }
  /** Keys received from another device: the disk's own key and/or the TeleDrive key (the old ones stay as retired). */
  function guardarChavesRecebidas(d, chaves) {
    for (const x of chaves) {
      if (x.ambito === 'teldra') {
        const atual = chaveiro.chavePropria(d.id);
        if (!atual || !atual.equals(x.chave)) chaveiro.definirPropria(d.id, x.chave);
      } else {
        const atual = chaveiro.chave();
        if (!atual || !atual.equals(x.chave)) chaveiro.definir(x.chave);
      }
    }
    if (!chaveiro.decidiuCifra(d.id)) chaveiro.definirCifrarEnvios(d.id, true);
  }
  async function estadoPedido(d) {
    const m = meusPedidos.get(String(d.id));
    if (!m) return { estado: 'nenhum' };
    const ref = refDoDisco(d);
    if (m.estado === 'espera' && tg) {
      let achada = respostasVistas.get(`${d.id}:${m.msgId}`) || null;
      if (!achada && Date.now() - m.lidoEm > 6000) {
        m.lidoEm = Date.now();
        try {
          for (const x of await tg.textosRecentes(ref, cifra.MARCA_RESPOSTA, 20)) {
            const r = cifra.lerResposta(x.message);
            if (r && r.pedidoId === m.msgId) { achada = { texto: x.message, msgId: x.id }; break; }
          }
        } catch {}
      }
      if (achada) {
        const r = cifra.lerResposta(achada.texto);
        respostasVistas.delete(`${d.id}:${m.msgId}`);
        tg.deleteMessages([m.msgId, achada.msgId], ref).catch(() => {});
        if (!r.aceite) { m.estado = 'recusado'; log(`[Cifra] The other device declined the key request for "${d.title}".`); }
        else {
          try {
            const chaves = cifra.abrirResposta(m.ecdh, r.blob);
            if (!chaves.length) throw new Error('vazia');
            guardarChavesRecebidas(d, chaves);
            m.lidos = await relerCifrados();
            m.estado = 'aceite';
            log(`[Cifra] Key of "${d.title}" received from another device (${chaves.map((x) => x.ambito).join(' + ')}, ${m.lidos} file(s) now open).`);
          } catch (e) { m.estado = 'erro'; m.erro = 'A resposta do outro aparelho não abriu. Pede outra vez.'; log('[Cifra] Key reply did not open:', e.message); }
        }
      } else if (m.expira < Date.now()) {
        m.estado = 'expirou';
        tg.deleteMessages([m.msgId], ref).catch(() => {});
      }
    }
    const p = (() => { const a = pontesAbertas().find((o) => o.id === String(d.id)); return a ? a.ponte : ponteGuardada(d); })();
    return { estado: m.estado, codigo: m.codigo, expira: m.expira, lidos: m.lidos, erro: m.erro, pendentes: p ? p.contarCifradosPendentes() : null };
  }
  /**
   * «Mudar frase» without the current one: the old copies can only be checked with their passphrase. They
   * leave the channel only if this PC opens every encrypted file of the disk (so none of them can be the
   * only copy of another key); otherwise they stay, harmless, and the restore tries them all.
   */
  function podeApagarCopiasSemFrase(d) {
    const aberta = pontesAbertas().find((o) => o.id === String(d.id));
    const p = aberta ? aberta.ponte : ponteGuardada(d);
    return !!(p && !p.contarCifradosPendentes());
  }
  setInterval(() => { try { if (tg) aplicarCifraPorOmissao(); } catch (e) { log('[Telegram] Cifra por omissão:', e.message); } }, 60000).unref();
  const ctrlCifra = {
    async cifraEstado() {
      // Espera pela data do canal no máximo 3 s (senão fica a deste PC até à próxima leitura).
      await Promise.race([dataDaChaveDoCanal(), new Promise((r) => setTimeout(r, 3000))]);
      const omissao = tg ? aplicarCifraPorOmissao() : { ligados: [], pedirFrase: [] };
      const abertas = new Map(pontesAbertas().map((o) => [o.id, o.ponte]));
      return {
        ligado: !!tg,
        temChave: chaveiro.temChave(),
        chaveDesde: chaveiro.temChave() ? (chaveiro.dados.chaveDesde || null) : null,
        discosTeldra: chaveiro.discosComChavePropria(),
        iteracoes: cifra.ITERACOES,
        maxDica: cifra.MAX_DICA,
        tarefa: motorCifra ? motorCifra.estado() : null,
        discos: listaCanais.discos.map((d) => {
          // Disco fechado no painel: conta pelo índice guardado (pode estar um pouco atrasado).
          const p = abertas.get(d.id) || ponteGuardada(d);
          return {
            id: d.id, nome: d.nome, title: d.title, ativo: d.id === idAtivo(),
            cifrar: chaveiro.cifrarEnvios(d.id),
            // Disco com encriptação e sem escolha feita neste PC: a cifra fica ligada assim que houver a frase.
            pedirFrase: omissao.pedirFrase.includes(d.id),
            aberto: abertas.has(d.id),
            contado: !!p,
            pendentes: p ? p.contarCifradosPendentes() : null,
            cifrados: p ? p.listarCifrados().length : null,
            chaveAntiga: p ? p.contarChaveAntiga() : null,
            chavePropria: chaveiro.temChavePropria(d.id),
            chaveDesde: chaveiro.desdeDaChave(d.id),
            chaves: p ? chavesDoDisco(d, p) : null,
            copiaTeldra: p ? !!(p.estado && p.estado.copiaTeldraMsgId) : null,
            porChave: p ? p.contarPorChave() : null,
            compativel: d.compativel !== false,
          };
        }),
      };
    },
    /** Diz se o disco já tem cópia da chave no Telegram (e a dica, se houver). */
    async cifraCopia(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      if (body.teldra) {
        // Cópia da Chave Teldra deste disco (mensagem de texto): a mais recente.
        const t = (await copiasDoCanal(d, true))[0] || null;
        return { ok: true, existe: !!t, dica: t ? t.dica : null, data: t ? t.data : null };
      }
      const c = await copiaDoCanal(d);
      if (!c && body.outros) {
        // Disco sem cópia: a dica da cópia de outro disco com a mesma Chave TeleDrive, para sugerir.
        for (const o of listaCanais.discos) {
          if (String(o.id) === String(d.id) || chaveiro.temChavePropria(o.id)) continue;
          try {
            const oc = await copiaDoCanal(o);
            if (oc && oc.dica) return { ok: true, existe: false, dica: null, dicaSugerida: oc.dica, data: null };
          } catch {}
        }
      }
      return { ok: true, existe: !!c, dica: c ? c.dica : null, data: c ? c.data : null };
    },
    /** "Restaurar chave": lê a cópia da chave do disco com a frase e passa a abrir os ficheiros cifrados. */
    async cifraRestaurar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const c = await copiaDoCanal(d);
      if (!c) throw erroCanal('Este disco não tem cópia da chave no Telegram (teledrive.keybackup).', 'ENOENT');
      const ok = await restaurarDaCopia(c, body.frase, !!body.substituir, { procurarNosOutros: true });
      // Primeira vez neste PC: quem restaura a chave de um disco cifrado quer os envios cifrados (pode desligar).
      for (const x of [d, ok.disco]) {
        if (!chaveiro.decidiuCifra(x.id)) { chaveiro.definirCifrarEnvios(x.id, true); log(`[Telegram] Envios cifrados ligados por omissão no disco "${x.title}".`); }
      }
      const lidos = await relerCifrados();
      log(`[Telegram] Chave de encriptação restaurada a partir do disco "${ok.disco.title}" (${lidos} ficheiro(s) cifrado(s) passaram a abrir).`);
      return { ok: true, lidos, variante: ok.variante, discoCopia: ok.disco.id !== d.id ? (ok.disco.nome || ok.disco.title) : null, ...(await ctrlCifra.cifraEstado()) };
    },
    /**
     * Liga "Cifrar envios" num disco. Se o disco já tem cópia da chave, pede a frase dessa cópia (como o
     * TeleDrive). Se não tem, cria a chave (se preciso) e guarda no canal uma cópia protegida pela frase nova.
     */
    async cifraLigar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      if (chaveiro.temChavePropria(d.id)) {
        // Disco com Chave Teldra: a chave já cá está, só volta a ligar os envios cifrados.
        chaveiro.definirCifrarEnvios(d.id, true);
        log(`[Telegram] Envios cifrados ligados no disco "${d.title}" (Chave Teldra).`);
        return { ok: true, criouCopia: false, lidos: 0, ...(await ctrlCifra.cifraEstado()) };
      }
      const frase = String(body.frase || '');
      const c = await copiaDoCanal(d);
      if (c) {
        await restaurarDaCopia(c, frase, !!body.substituir);
      } else {
        if (Array.from(frase).length < 8) throw erroCanal('A frase de recuperação tem de ter pelo menos 8 caracteres.', 'EINVAL');
        const chave = chaveiro.obterOuCriar();
        const blob = await cifra.codificarCopia(chave, frase, String(body.dica || ''));
        const enviada = await tg.uploadBuffer(blob, cifra.ARQ_COPIA, cifra.MARCA_COPIA, refDoDisco(d));
        lembrarCopia(d.id, enviada && enviada.msgId);
        log(`[Telegram] Cópia da chave guardada no disco "${d.title}" (teledrive.keybackup).`);
      }
      chaveiro.definirCifrarEnvios(d.id, true);
      const lidos = await relerCifrados();
      log(`[Telegram] Envios cifrados ligados no disco "${d.title}".`);
      // New key: the recovery code is shown once, now (the Teldra never keeps it).
      const extra = !c ? await codigoAoCriarChave(d) : {};
      return { ok: true, criouCopia: !c, lidos, ...extra, ...(await ctrlCifra.cifraEstado()) };
    },
    /**
     * Apaga a chave deste PC. Só a chave local: a cópia no canal (teledrive.keybackup) fica, e com a
     * frase volta-se a restaurar. Recusa se nenhum disco tiver cópia, porque aí a chave perdia-se de vez.
     */
    async cifraApagarChave(body = {}) {
      if (!chaveiro.temChave()) return { ok: true, ...(await ctrlCifra.cifraEstado()) };
      if (!canais.confirmacaoValida(body.confirmacao)) throw erroCanal(`Escreve ${canais.PALAVRA_APAGAR} para confirmar.`, 'EINVAL');
      if (tg && !body.semCopia) {
        let temCopia = false;
        for (const d of listaCanais.discos) {
          try { if ((await procurarCopias(d)).length) { temCopia = true; break; } } catch {}
        }
        if (!temCopia) throw erroCanal('Nenhum disco tem cópia desta chave no Telegram. Se a apagares, os ficheiros cifrados ficam perdidos de vez. Liga "Cifrar envios" num disco para criar a cópia primeiro.', 'ECONFLICT');
      }
      chaveiro.apagar();
      let tirados = 0;
      const abertas = pontesAbertas();
      const idsAbertos = new Set(abertas.map((o) => o.id));
      for (const o of abertas) { tirados += o.ponte.esquecerCifrados(); o.reaplicar(); }
      for (const d of listaCanais.discos) {
        if (idsAbertos.has(d.id)) continue;
        try { tirados += new PonteTeleDrive({ storage: tg, dadosDir: DIR, tmpDir, log: logCanal(d), canal: d }).esquecerCifrados(); } catch {}
      }
      // Volta a varrer os discos abertos em segundo plano, para os cifrados ficarem à espera da chave.
      (async () => {
        for (const o of abertas) {
          try { await o.ponte.varreduraTotal(); o.reaplicar(); } catch (e) { log('[Telegram] Varredura depois de apagar a chave:', e.message); }
        }
      })();
      log(`[Telegram] Chave de encriptação apagada deste PC (${tirados} ficheiro(s) cifrado(s) deixaram de abrir aqui; a cópia no canal ficou).`);
      return { ok: true, tirados, ...(await ctrlCifra.cifraEstado()) };
    },
    /**
     * "Mudar frase": a mesma chave, protegida por outra frase. Envia uma cópia nova (teledrive.keybackup,
     * igual à do TeleDrive) e apaga as antigas que a frase atual abre. Sem a frase atual, as antigas ficam.
     */
    async cifraMudarFrase(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      if (!chaveiro.temChave()) throw erroCanal('Este PC não tem chave. Restaura-a primeiro com a frase atual.', 'ENOENT');
      const nova = String(body.fraseNova || '');
      if (Array.from(nova).length < 8) throw erroCanal('A frase nova tem de ter pelo menos 8 caracteres.', 'EINVAL');
      if (body.fraseNova2 !== undefined && String(body.fraseNova2) !== nova) throw erroCanal('As duas frases novas não são iguais.', 'EINVAL');
      const fraseAtual = String(body.fraseAtual || '');
      const d = acharDisco(body.id);
      const alvos = await copiasVerificadas(fraseAtual, body.todos === false ? d : null);
      if (!alvos.some((a) => a.disco.id === d.id)) alvos.unshift({ disco: d, todas: [], verificadas: [] });
      if (fraseAtual && !alvos.some((a) => a.verificadas.length)) {
        throw erroCanal('A frase atual não abre nenhuma cópia desta chave. Confirma-a, ou deixa o campo vazio (as cópias antigas ficam no canal).', 'EACCES');
      }
      const blob = await cifra.codificarCopia(chaveiro.chave(), nova, String(body.dica || ''));
      let apagadas = 0; let ficaram = 0;
      const nomes = [];
      for (const a of alvos) {
        const ref = refDoDisco(a.disco);
        const r = await tg.uploadBuffer(blob, cifra.ARQ_COPIA, cifra.MARCA_COPIA, ref);
        lembrarCopia(a.disco.id, r && r.msgId);
        const [ok] = await tg.mensagensExistem(ref, [r.msgId]);
        if (!ok) throw erroCanal(`O Telegram não confirmou a cópia nova no disco "${a.disco.title}"; as antigas ficaram.`, 'EIO');
        // Without the current passphrase the old copies cannot be checked: they go only if this PC opens
        // every encrypted file of the disk (forgotten passphrase, 20/12).
        const sair = !fraseAtual && a.todas.length && podeApagarCopiasSemFrase(a.disco) ? a.todas.filter((x) => x !== r.msgId) : a.verificadas;
        if (sair.length) { await tg.deleteMessages(sair, ref); apagadas += sair.length; }
        ficaram += a.todas.length - sair.length;
        nomes.push(a.disco.nome || a.disco.title);
      }
      log(`[Telegram] Frase da chave mudada em ${nomes.length} disco(s): ${nomes.join(', ')} (${apagadas} cópia(s) antiga(s) apagada(s), ${ficaram} ficaram).`);
      return { ok: true, discos: nomes, apagadas, ficaram, ...(await ctrlCifra.cifraEstado()) };
    },
    /** Quanto há para tratar antes de "Trocar chave" ou "Tirar a cifra". */
    async cifraEstimar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const tipo = body.tipo === 'tirar' ? 'tirar' : 'trocar';
      const r = await itensDaTarefa(tipo, body.id);
      return { ok: true, tipo, ficheiros: r.itens.length, bytes: r.itens.reduce((s, i) => s + i.bytes, 0), pendentes: r.pendentes, falhas: r.falhas };
    },
    /**
     * Arranca "Trocar chave" (todos os discos; pede a frase para guardar a chave nova no canal) ou
     * "Tirar a cifra" (um disco; desliga os envios cifrados nesse disco).
     */
    async cifraTarefaIniciar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      if (!chaveiro.temChave()) throw erroCanal('Este PC não tem chave de encriptação.', 'ENOENT');
      if (motorCifra.ocupado()) throw erroCanal('Já há uma tarefa de cifra em curso.', 'ECONFLICT');
      if (!canais.confirmacaoValida(body.confirmacao)) throw erroCanal(`Escreve ${canais.PALAVRA_APAGAR} para confirmar.`, 'EINVAL');
      const tipo = body.tipo === 'tirar' ? 'tirar' : 'trocar';
      if (tipo === 'tirar') {
        const d = acharDisco(body.id);
        const { itens } = await itensDaTarefa('tirar', d.id);
        chaveiro.definirCifrarEnvios(d.id, false);
        return { ok: true, tarefa: motorCifra.iniciar({ tipo, disco: d.id, discoNome: d.nome || d.title, itens }) };
      }
      // Trocar: confirma a frase numa cópia atual, cria a chave nova e guarda-a já no canal.
      const frase = String(body.frase || '');
      const fraseNova = fraseNovaDaTroca(body, frase);
      const alvos = await copiasVerificadas(frase);
      if (!alvos.some((a) => a.verificadas.length)) throw erroCanal('A frase atual não abre nenhuma cópia da chave atual. Confirma-a e tenta outra vez.', 'EACCES');
      const comCopia = alvos.filter((a) => a.todas.length);
      const nova = crypto.randomBytes(32);
      const dica = String(body.dica || '');
      const blob = await cifra.codificarCopia(nova, fraseNova, dica);
      const copiasAntigas = {};
      const enviadas = [];
      try {
        for (const a of comCopia) {
          const ref = refDoDisco(a.disco);
          const r = await tg.uploadBuffer(blob, cifra.ARQ_COPIA, cifra.MARCA_COPIA, ref);
          enviadas.push({ ref, msgId: r.msgId });
          lembrarCopia(a.disco.id, r && r.msgId);
          const [ok] = await tg.mensagensExistem(ref, [r.msgId]);
          if (!ok) throw erroCanal(`O Telegram não confirmou a cópia da chave nova no disco "${a.disco.title}".`, 'EIO');
          copiasAntigas[a.disco.id] = a.todas;
        }
      } catch (e) {
        for (const x of enviadas) await tg.deleteMessages([x.msgId], x.ref).catch(() => {});
        throw e;
      }
      const chaveiroAntes = chaveiro.chave();
      chaveiro.definir(nova); // a chave anterior fica guardada em chavesAntigas
      const kidNova = cifra.idChave(nova);
      const { itens } = await itensDaTarefa('trocar', null, kidNova);
      log(`[Cifra] Chave nova criada (${kidNova}) e guardada em ${comCopia.length} disco(s).`);
      const kidAntiga = cifra.idChave(chaveiroAntes);
      const tarefa = motorCifra.iniciar({ tipo, itens, extra: { kidNova, copiasAntigas, kidAntiga } });
      // New key: new recovery code (the old code opened the old key and leaves the channel).
      const dCodigo = (body.id && listaCanais.discos.find((x) => String(x.id) === String(body.id) && !chaveiro.temChavePropria(x.id)))
        || (comCopia[0] && comCopia[0].disco);
      return { ok: true, tarefa, ...(dCodigo ? await codigoAoCriarChave(dCodigo) : {}) };
    },
    /**
     * "Atualizar cifra": volta a cifrar com a chave atual os ficheiros que estão numa chave antiga, para o
     * TeleDrive os voltar a abrir. `itens` = [{ disco, id }] (disco vazio = disco de destino) ou `todos`.
     * Usa o mesmo motor da troca: um de cada vez, o original só sai depois de a cópia nova estar no canal.
     */
    async cifraAtualizar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      if (motorCifra.ocupado()) throw erroCanal('Já há uma tarefa de cifra em curso. Espera que acabe ou cancela-a em Encriptação.', 'ECONFLICT');
      const itens = [];
      const falhas = [];
      let jaAtuais = 0;
      // Cada disco vai para a chave dele: a Chave Teldra, se tiver, senão a Chave TeleDrive.
      const juntar = (discoId, f) => {
        const alvo = chaveiro.chaveDoDisco(discoId);
        if (!alvo) { falhas.push(`${discoId}: este PC não tem a chave deste disco`); return; }
        const kidNova = cifra.idChave(alvo);
        if (f.kid === kidNova) { jaAtuais++; return; }
        itens.push({ disco: discoId, id: f.id, nome: f.nome, bytes: f.bytes, msgIds: f.msgIds, kidNova });
      };
      const pedidos = Array.isArray(body.itens) ? body.itens.slice(0, 20000) : [];
      const porDisco = new Map();
      if (body.todos) {
        // «Atualizar cifra retirada»: em todos os discos, só os ficheiros com uma chave retirada.
        for (const d of listaCanais.discos) porDisco.set(d.id, 'retirada');
      } else if (body.disco) {
        // «Passar tudo para a Chave Teldra»: os ficheiros do disco que não estão na chave dele.
        porDisco.set(String(body.disco), 'todos');
      } else {
        for (const p of pedidos) {
          const d = String((p && p.disco) || idAtivo());
          if (!porDisco.has(d)) porDisco.set(d, new Set());
          if (p && p.id) porDisco.get(d).add(String(p.id));
        }
      }
      for (const [discoId, filtro] of porDisco) {
        let o;
        try { acharDisco(discoId); o = await ponteParaTarefa(discoId); } catch (e) { falhas.push(`${discoId}: ${e.message}`); continue; }
        for (const f of o.ponte.listarCifrados()) {
          if (filtro === 'retirada') { if (chaveiro.tipoChave(f.kid, discoId) === 'retirada') juntar(discoId, f); }
          else if (filtro === 'todos') { if (f.kid) juntar(discoId, f); }
          else if (filtro.has(f.id)) juntar(discoId, f);
        }
      }
      if (!itens.length) {
        const extra = falhas.length ? ` ${falhas.join('; ')}.` : '';
        throw erroCanal((jaAtuais ? 'Esses ficheiros já estão com a chave do disco.' : 'Não há ficheiros para atualizar.') + extra, 'ENOENT');
      }
      log(`[Cifra] Atualizar cifra: ${itens.length} ficheiro(s) para a chave de cada disco.`);
      return { ok: true, ficheiros: itens.length, jaAtuais, falhas, tarefa: motorCifra.iniciar({ tipo: 'atualizar', itens }) };
    },

    // ---------- Chave Teldra: chave própria de um disco (sem compatibilidade com o TeleDrive) ----------
    /**
     * "Separar chave": cria a Chave Teldra do disco, guarda a cópia no canal (mensagem de texto #teldra-keybackup, para o
     * TeleDrive não a confundir com a dele) e liga os envios cifrados. Os ficheiros que já lá estão ficam
     * como estão (na Chave TeleDrive, continuam a abrir no telemóvel).
     */
    async cifraSeparar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      if (chaveiro.temChavePropria(d.id)) throw erroCanal('Este disco já tem Chave Teldra.', 'ECONFLICT');
      if (!body.percebo) throw erroCanal('Confirma que percebes que a app TeleDrive original deixa de abrir os ficheiros cifrados novos deste disco.', 'EINVAL');
      const frase = String(body.frase || '');
      if (Array.from(frase).length < 8) throw erroCanal('A frase tem de ter pelo menos 8 caracteres.', 'EINVAL');
      if (body.frase2 !== undefined && String(body.frase2) !== frase) throw erroCanal('As duas frases não são iguais.', 'EINVAL');
      const chave = crypto.randomBytes(32);
      await guardarCopiaTeldra(d, chave, frase, String(body.dica || ''));
      chaveiro.definirPropria(d.id, chave);
      chaveiro.definirCifrarEnvios(d.id, true);
      log(`[Cifra] Disco "${d.title}" separado: Chave Teldra própria (${cifra.idChave(chave)}). Os envios novos deixam de abrir na app TeleDrive original.`);
      return { ok: true, ...(await codigoAoCriarChave(d)), ...(await ctrlCifra.cifraEstado()) };
    },
    /**
     * "Voltar à Chave TeleDrive": o disco volta a cifrar com a chave partilhada e os ficheiros da Chave
     * Teldra são cifrados de novo com ela, em segundo plano. A Chave Teldra fica guardada como retirada
     * até ao fim, e as cópias dela no canal só saem quando tudo terminar bem.
     */
    async cifraVoltar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      if (!chaveiro.temChavePropria(d.id)) throw erroCanal('Este disco já usa a Chave TeleDrive.', 'ENOENT');
      if (!chaveiro.temChave()) throw erroCanal('Este PC não tem a Chave TeleDrive. Restaura-a primeiro (cartão de cima).', 'ENOENT');
      if (motorCifra.ocupado()) throw erroCanal('Já há uma tarefa de cifra em curso. Espera que acabe ou cancela-a.', 'ECONFLICT');
      const kidPropria = cifra.idChave(chaveiro.chavePropria(d.id));
      const kidNova = cifra.idChave(chaveiro.chave());
      const o = await ponteParaTarefa(d.id);
      const itens = o.ponte.listarCifrados().filter((f) => f.kid === kidPropria)
        .map((f) => ({ disco: d.id, id: f.id, nome: f.nome, bytes: f.bytes, msgIds: f.msgIds, kidNova }));
      let copias = [];
      try { copias = (await copiasDoCanal(d, true)).map((c) => c.msgId); } catch {}
      try {
        // The recovery code of the Chave Teldra no longer has a use: its copies go with the key copies.
        for (const c of await copiasEspeciais(d, cifra.MARCA_RECUPERACAO)) if (c.ambito === 'teldra') copias.push(c.msgId);
      } catch {}
      chaveiro.removerPropria(d.id, { guardarComoRetirada: true });
      log(`[Cifra] Disco "${d.title}" volta à Chave TeleDrive: ${itens.length} ficheiro(s) a cifrar de novo.`);
      if (!itens.length) {
        if (copias.length) await tg.deleteMessages(copias, refDoDisco(d)).catch(() => {});
        return { ok: true, ficheiros: 0, ...(await ctrlCifra.cifraEstado()) };
      }
      const tarefa = motorCifra.iniciar({ tipo: 'atualizar', disco: d.id, discoNome: d.nome || d.title, itens, extra: { copiasAntigas: { [d.id]: copias } } });
      return { ok: true, ficheiros: itens.length, tarefa, ...(await ctrlCifra.cifraEstado()) };
    },
    /** "Restaurar" a Chave Teldra de um disco a partir da cópia (#teldra-keybackup) desse canal. */
    async cifraRestaurarPropria(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const todas = await copiasDoCanal(d, true);
      if (!todas.length) throw erroCanal('Este disco não tem cópia da Chave Teldra no Telegram (teldra.keybackup).', 'ENOENT');
      let achado = null;
      for (const c of todas) { const r = await cifra.abrirCopia(c.blob, body.frase); if (r) { achado = { ...r, copia: c }; break; } }
      if (!achado) throw erroCanal('A frase não abre a cópia da Chave Teldra deste disco.', 'EACCES');
      const atual = chaveiro.chavePropria(d.id);
      if (atual && !atual.equals(achado.chave) && !body.substituir) throw erroCanal('Este disco já tem outra Chave Teldra neste PC. Confirma a troca para continuar.', 'ECONFLICT');
      // Cópia #drivekey do TeleDrive 1.8+: o disco fica no formato dele (tdk1:), para continuar a abrir lá.
      chaveiro.definirPropria(d.id, achado.chave, { formatoTeleDrive: !!achado.copia.doTeleDrive });
      const lidos = await relerCifrados();
      log(`[Cifra] Chave Teldra do disco "${d.title}" restaurada (${lidos} ficheiro(s) passaram a abrir).`);
      return { ok: true, lidos, variante: achado.variante, ...(await ctrlCifra.cifraEstado()) };
    },
    /** "Mudar frase" da Chave Teldra de um disco: cópia nova no canal, as antigas que a frase atual abre saem. */
    async cifraMudarFrasePropria(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const chave = chaveiro.chavePropria(d.id);
      if (!chave) throw erroCanal('Este disco não tem Chave Teldra neste PC.', 'ENOENT');
      const nova = String(body.fraseNova || '');
      if (Array.from(nova).length < 8) throw erroCanal('A frase nova tem de ter pelo menos 8 caracteres.', 'EINVAL');
      if (body.fraseNova2 !== undefined && String(body.fraseNova2) !== nova) throw erroCanal('As duas frases novas não são iguais.', 'EINVAL');
      const verificadas = await copiasTeldraVerificadas(d, chave, String(body.fraseAtual || ''));
      if (body.fraseAtual && !verificadas.length) throw erroCanal('A frase atual não abre nenhuma cópia desta Chave Teldra. Confirma-a, ou deixa o campo vazio (as cópias antigas ficam no canal).', 'EACCES');
      let semFrase = [];
      if (!body.fraseAtual && podeApagarCopiasSemFrase(d)) {
        // Forgotten passphrase (20/12): this PC opens every encrypted file of the disk, so the old copies
        // (that only the forgotten passphrase opens) can leave the channel.
        try { semFrase = (await copiasDoCanal(d, true)).map((c) => c.msgId); } catch {}
      }
      const novaId = await guardarCopiaTeldra(d, chave, nova, String(body.dica || ''));
      const sair = [...new Set([...verificadas, ...semFrase])].filter((x) => x !== novaId);
      if (sair.length) await tg.deleteMessages(sair, refDoDisco(d));
      log(`[Cifra] Frase da Chave Teldra do disco "${d.title}" mudada (${sair.length} cópia(s) antiga(s) apagada(s)).`);
      return { ok: true, apagadas: sair.length, ...(await ctrlCifra.cifraEstado()) };
    },
    /** "Trocar chave" só neste disco: Chave Teldra nova e os ficheiros dela cifrados de novo, em segundo plano. */
    async cifraTrocarPropria(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const antiga = chaveiro.chavePropria(d.id);
      if (!antiga) throw erroCanal('Este disco não tem Chave Teldra neste PC.', 'ENOENT');
      if (motorCifra.ocupado()) throw erroCanal('Já há uma tarefa de cifra em curso.', 'ECONFLICT');
      if (!canais.confirmacaoValida(body.confirmacao)) throw erroCanal(`Escreve ${canais.PALAVRA_APAGAR} para confirmar.`, 'EINVAL');
      const frase = String(body.frase || '');
      const fraseNova = fraseNovaDaTroca(body, frase);
      const verificadas = await copiasTeldraVerificadas(d, antiga, frase);
      if (!verificadas.length) throw erroCanal('A frase atual não abre a cópia da Chave Teldra deste disco. Confirma-a e tenta outra vez.', 'EACCES');
      let todas = [];
      try { todas = (await copiasDoCanal(d, true)).map((c) => c.msgId); } catch {}
      const nova = crypto.randomBytes(32);
      await guardarCopiaTeldra(d, nova, fraseNova, String(body.dica || ''));
      const kidAntiga = cifra.idChave(antiga);
      chaveiro.definirPropria(d.id, nova); // a anterior fica como retirada
      const kidNova = cifra.idChave(nova);
      const o = await ponteParaTarefa(d.id);
      const itens = o.ponte.listarCifrados().filter((f) => f.kid === kidAntiga)
        .map((f) => ({ disco: d.id, id: f.id, nome: f.nome, bytes: f.bytes, msgIds: f.msgIds, kidNova }));
      log(`[Cifra] Chave Teldra nova no disco "${d.title}" (${kidNova}); ${itens.length} ficheiro(s) a cifrar de novo.`);
      if (!itens.length) {
        if (todas.length) await tg.deleteMessages(todas, refDoDisco(d)).catch(() => {});
        esquecerChaveSeLivre(kidAntiga);
        return { ok: true, ficheiros: 0, ...(await codigoAoCriarChave(d)), ...(await ctrlCifra.cifraEstado()) };
      }
      const tarefa = motorCifra.iniciar({ tipo: 'trocar-disco', disco: d.id, discoNome: d.nome || d.title, itens, extra: { copiasAntigas: { [d.id]: todas }, kidAntiga } });
      return { ok: true, ficheiros: itens.length, tarefa, ...(await codigoAoCriarChave(d)), ...(await ctrlCifra.cifraEstado()) };
    },
    /** "Apagar" a Chave Teldra deste PC (só se o canal tiver cópia dela). */
    async cifraApagarPropria(body = {}) {
      const d = acharDisco(body.id);
      if (!chaveiro.temChavePropria(d.id)) return { ok: true, ...(await ctrlCifra.cifraEstado()) };
      if (!canais.confirmacaoValida(body.confirmacao)) throw erroCanal(`Escreve ${canais.PALAVRA_APAGAR} para confirmar.`, 'EINVAL');
      if (tg) {
        let tem = false;
        try { tem = (await procurarCopias(d, true)).length > 0; } catch {}
        if (!tem) throw erroCanal('Este disco não tem cópia da Chave Teldra no Telegram. Se a apagares, os ficheiros cifrados com ela ficam perdidos de vez.', 'ECONFLICT');
      }
      chaveiro.removerPropria(d.id, { guardarComoRetirada: false });
      chaveiro.definirCifrarEnvios(d.id, false);
      const o = pontesAbertas().find((x) => x.id === d.id);
      if (o) {
        o.ponte.esquecerCifrados(); o.reaplicar();
        (async () => { try { await o.ponte.varreduraTotal(); o.reaplicar(); } catch (e) { log('[Cifra] Varredura depois de apagar a Chave Teldra:', e.message); } })();
      }
      log(`[Cifra] Chave Teldra do disco "${d.title}" apagada deste PC (a cópia no canal ficou).`);
      return { ok: true, ...(await ctrlCifra.cifraEstado()) };
    },
    /** «Código de recuperação»: a new code for the key of this disk (the previous one stops working). */
    async cifraRecuperacaoCriar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const r = await criarCodigoRecuperacao(d);
      return { ok: true, ...r, disco: d.nome || d.title };
    },
    /** «Passar para outro aparelho»: one-time code, valid for 10 minutes. */
    async cifraPassarCriar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      return { ok: true, ...(await criarTransferencia(d)), disco: d.nome || d.title };
    },
    /** Cancels a transfer code before it expires. */
    async cifraPassarCancelar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const id = Number(body.msgId);
      if (Number.isInteger(id)) {
        const c = (await copiasEspeciais(d, cifra.MARCA_TRANSFERENCIA)).find((x) => x.msgId === id);
        if (c) await tg.deleteMessages([id], refDoDisco(d)).catch(() => {});
      }
      return { ok: true };
    },
    /** «Usar código»: recovery code or code from another device. */
    async cifraCodigoUsar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      const r = await usarCodigo(d, body.codigo, !!body.substituir);
      return { ok: true, ...r, ...(await ctrlCifra.cifraEstado()) };
    },
    /** «Pedir a outro aparelho»: request posted in the disk's channel; the panel then asks for its state. */
    async cifraPedidoCriar(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      const d = acharDisco(body.id);
      return { ok: true, ...(await criarPedido(d)), disco: d.nome || d.title };
    },
    async cifraPedidoEstado(body = {}) {
      const d = acharDisco(body.id);
      const r = await estadoPedido(d);
      if (r.estado === 'aceite') return { ok: true, ...r, ...(await ctrlCifra.cifraEstado()) };
      return { ok: true, ...r };
    },
    async cifraPedidoCancelar(body = {}) {
      const d = acharDisco(body.id);
      await cancelarPedido(d);
      return { ok: true };
    },
    /** Answer to a request from another device (Accept / Decline). */
    async cifraPedidoResponder(body = {}) {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      return await responderPedido(String(body.id || ''), body.msgId, body.aceitar === true);
    },
    pedidosChave() { try { return pedidosPorResponder(); } catch { return []; } },
    async cifraTarefaPausar() { return { ok: true, tarefa: motorCifra.pausar() }; },
    async cifraTarefaRetomar() {
      if (!tg) throw erroCanal('Liga primeiro a conta Telegram.');
      return { ok: true, tarefa: motorCifra.retomar() };
    },
    async cifraTarefaCancelar() { return { ok: true, tarefa: motorCifra.cancelar() }; },
    async cifraTarefaLimpar() { return { ok: true, tarefa: motorCifra.limpar() }; },
    async cifraDesligar(body = {}) {
      const d = acharDisco(body.id);
      chaveiro.definirCifrarEnvios(d.id, false);
      log(`[Telegram] Envios cifrados desligados no disco "${d.title}" (os ficheiros já cifrados continuam a abrir).`);
      return { ok: true, ...(await ctrlCifra.cifraEstado()) };
    },
  };

  // ---- Uploads rclone still held from a previous session (e.g. the Teldra was restarted midway) ----
  // They never go up by themselves: on mounting, rclone-mount moves them aside (cache-manager
  // reterPendentes) and the panel asks «Enviar agora» / «Descartar» until the user decides (Bruno, 18/12).
  let pendCache = { em: 0, lista: [] };
  function pendentesAgora(forcar = false) {
    if (forcar || Date.now() - pendCache.em > 15000) pendCache = { em: Date.now(), lista: pendentesRclone(DIR, locaisCache()) };
    return pendCache.lista;
  }
  function discoDoPendente(sub) {
    if (sub === 'telegram') return { montado: !!montagens.telegram, ponto: montagens.telegram ? montagens.telegram.ponto : '', nome: nomeDiscoAtivo() || 'Telegram', ponte, index: server && server.index, pode: !!ponte };
    if (sub === 'gdrive') return { montado: !!montagens.gdrive, ponto: montagens.gdrive ? montagens.gdrive.ponto : '', nome: 'Google Drive', pode: gdrive.estaConectado() };
    const id = sub.slice('telegram-'.length);
    const x = extras.get(id);
    const base = painel.get(id);
    const d = (listaCanais.discos || []).find((k) => k.id === id);
    return { id, montado: !!x, ponto: x && x.mount ? x.mount.ponto : '', nome: d ? (d.nome || d.title) : id, ponte: (x && x.ponte) || (base && base.ponte), index: (x && x.index) || (base && base.index), pode: !!(ponte && d && id !== String(idAtivo() || '')) };
  }
  /** What is waiting for the user's choice: held files, plus rclone's own if that disk is not mounted
   *  (a mounted disk's own dirty files are uploads going on now). */
  function pendentesDe(p, d) {
    const ficheiros = p.ficheiros.filter((f) => f.retido || !d.montado);
    return { ficheiros, bytes: ficheiros.reduce((t, f) => t + f.bytes, 0) };
  }
  async function montarPendente(sub) {
    if (sub === 'telegram' || sub === 'gdrive') return montarDisco(undefined, sub);
    const id = sub.slice('telegram-'.length);
    return montarCanalExtra(id, ultimoPontoCanal(id, false) || 'auto');
  }
  const aEnviarPendentes = new Set();
  const ctrlPendentes = {
    pendentesResumo() {
      const out = [];
      for (const p of pendentesAgora()) {
        if (aEnviarPendentes.has(p.sub)) continue;
        // Drive desativado temporariamente: as cópias ficam guardadas e a pergunta volta quando ele for reativado.
        if (p.sub === 'gdrive' && gdrive.auth.pausado) continue;
        const d = discoDoPendente(p.sub);
        const r = pendentesDe(p, d);
        if (r.ficheiros.length) out.push({ sub: p.sub, nome: d.nome, bytes: r.bytes, ficheiros: r.ficheiros.length, nomes: r.ficheiros.slice(0, 3).map((f) => f.rel.split('/').pop()), montado: d.montado, podeEnviar: d.pode });
      }
      return out;
    },
    /** «Enviar agora»: mounts the disk if needed and copies the held files into it, as a copy in File
     *  Explorer would (the Teldra then resumes from the parts already in the channel). */
    async pendentesEnviar(sub) {
      if (aEnviarPendentes.has(sub)) return { ok: true };
      let d = discoDoPendente(sub);
      if (!d.montado) { await naFilaDiscos(() => montarPendente(sub), () => (d.id ? lerDiscoNovo(d.id, 'montar') : null)); d = discoDoPendente(sub); }
      if (!d.montado || !d.ponto) throw new Error('O disco não ficou montado.');
      const p = pendentesAgora(true).find((x) => x.sub === sub);
      const lista = p ? p.ficheiros.filter((f) => f.retido) : [];
      if (!lista.length) return { ok: true, nada: true };
      aEnviarPendentes.add(sub);
      const raizDisco = /^[A-Za-z]:$/.test(d.ponto) ? d.ponto + '\\' : d.ponto;
      (async () => {
        for (const f of lista) {
          const destino = path.join(raizDisco, ...f.rel.split('/').filter(Boolean));
          try {
            if (!fs.existsSync(f.dados)) throw new Error('a cópia guardada desapareceu');
            await fs.promises.mkdir(path.dirname(destino), { recursive: true }).catch(() => {});
            log(`Upload now: copying the held ${f.rel} (${(f.bytes / 1073741824).toFixed(2)} GB) into "${d.nome}".`);
            await fs.promises.copyFile(f.dados, destino);
            descartarPendentes([f]);
          } catch (e) { log(`Upload now: ${f.rel} failed (${e.message}); it stays held.`); }
        }
      })().finally(() => { aEnviarPendentes.delete(sub); pendentesAgora(true); });
      return { ok: true };
    },
    async pendentesDescartar(sub) {
      const p = pendentesAgora(true).find((x) => x.sub === sub);
      if (!p) return { ok: true, nada: true };
      const d = discoDoPendente(sub);
      const r = pendentesDe(p, d);
      descartarPendentes(r.ficheiros);
      // Parts that had already gone up (incomplete file in the channel): delete them too.
      if (d.ponte && d.index) {
        for (const f of r.ficheiros) {
          const sr = d.ponte.subRaiz && d.ponte.subRaiz !== '/' ? d.ponte.subRaiz : '';
          const cam = sr + f.rel;
          const nd = d.index.get(cam);
          if (nd && nd.incompleto) {
            try { await d.ponte.apagar(cam, { lixo: false, index: d.index }); } catch (e) { log(`Discard: could not delete the incomplete ${cam}: ${e.message}`); }
          }
        }
      }
      log(`Discarded ${(r.bytes / 1073741824).toFixed(2)} GB waiting to be sent to "${d.nome}" (${r.ficheiros.map((f) => f.rel).join(', ')}).`);
      pendentesAgora(true);
      return { ok: true, bytes: r.bytes };
    },
  };

  /** Para o painel: a pasta em uso, a escolhida, e se falta reiniciar ou ligar o disco. */
  function estadoPastaCache() {
    const escolhida = pastaCache.normalizar(cfg.pastaCache).pasta;
    const emUso = locais.pasta || DIR;
    return { emUso, padrao: DIR, escolhida, falta: locais.falta && locais.falta === escolhida ? escolhida : '', reiniciar: escolhida !== (locais.falta || locais.pasta), livre: pastaCache.espacoLivre(emUso) };
  }

  const ctrl = {
    ...ctrlCanais,
    ...ctrlJanela,
    ...ctrlCifra,
    ...ctrlPendentes,
    async getSettings() {
      const k = chaveApi(cfg);
      const tdPt = montagens.telegram ? montagens.telegram.ponto : pontoConfigurado('telegram');
      const gdPt = montagens.gdrive ? montagens.gdrive.ponto : pontoConfigurado('gdrive');
      const [freeLettersTelegram, freeLettersGdrive, livresSistema] = await Promise.all([
        listarLetrasWindows(tdPt, [gdPt]),
        listarLetrasWindows(gdPt, [tdPt]),
        listarLetrasWindows('', []).catch(() => []),
      ]);
      // Os outros discos do Telegram, cada um com as suas letras (para o cartão em Discos & Arranque).
      const idA = idAtivo();
      const outrosTd = ponte ? listaCanais.discos.filter((d) => d.id !== idA) : [];
      const pontoDe = (d) => { const x = extras.get(d.id); return x && x.mount ? x.mount.ponto : ''; };
      const guardadoDe = (d) => pontoDe(d) || ultimoPontoCanal(d.id, false);
      const livresSet = new Set(livresSistema.map((l) => l.letter));
      const discosTelegram = outrosTd.map((d) => {
        const meu = String(guardadoDe(d) || '').toUpperCase();
        const ocupadas = new Set([tdPt, gdPt, ...outrosTd.filter((o) => o.id !== d.id).map(guardadoDe)]
          .filter(Boolean).map((p) => String(p).toUpperCase()));
        const letras = process.platform !== 'win32' ? [] : 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => l + ':')
          .filter((L) => L === meu || (livresSet.has(L) && !ocupadas.has(L)))
          .map((L) => ({ letter: L, current: L === meu && !!pontoDe(d) }));
        return { id: d.id, nome: d.nome || d.title, ponto: pontoDe(d), pontoGuardado: guardadoDe(d), arranque: arranqueDisco(d.id), letras };
      });
      const tdMount = {
        active: !!montagens.telegram,
        point: montagens.telegram ? montagens.telegram.ponto : '',
        configuredPoint: pontoConfigurado('telegram'),
        autoMount: ponte ? arranqueDisco(idAtivo()) : autoMountAtivo('telegram'),
        available: !!ponte,
      };
      const gdMount = {
        active: !!montagens.gdrive,
        point: montagens.gdrive ? montagens.gdrive.ponto : '',
        configuredPoint: pontoConfigurado('gdrive'),
        autoMount: autoMountAtivo('gdrive'),
        available: gdrive.estaConectado(),
      };
      return {
        loggedIn: !!(ponte || gdrive.estaConectado()),
        telegramLoggedIn: !!ponte,
        gdriveLoggedIn: gdrive.estaConectado(),
        account: metaInfo.account || '',
        channel: ponte?.estado?.canal ? { id: ponte.estado.canal.id, title: ponte.estado.canal.title } : null,
        hasCustomApi: !!(cfg.apiId && cfg.apiHash),
        hasKey: !!k,
        keySource: k ? k.origem : '',
        dataDir: DIR,
        apiIdMasked: k ? mascaraApiId(k.apiId) : '',
        gdrive: gdrive.infoSegura(),
        gdriveRedirectUri: `http://127.0.0.1:${server.port}/_api/gdrive/oauth/callback`,
        platform: process.platform,
        mount: tdMount,
        mounts: { telegram: tdMount, gdrive: gdMount },
        freeLetters: freeLettersTelegram,
        freeLettersTelegram,
        freeLettersGdrive,
        discosTelegram,
        autoStart: estadoArranqueAutomatico(),
        syncPaused: !!cfg.syncPaused,
        aoFecharJanela: cfg.aoFecharJanela === 'sair' ? 'sair' : 'bandeja',
        atualizacoesAuto: cfg.atualizacoesAuto !== false,
        atualizacoesDescarregar: cfg.atualizacoesDescarregar === true,
        atualizacoesPodeInstalar: fs.existsSync(path.join(__dirname, 'instalado.txt')) && !quiosque.emQuiosque(),
        miniaturasVideo: cfg.miniaturasVideo !== false,
        conversaoVideo: conversaoVideo.obterPreferencia(),
        conversaoGuardar: conversaoVideo.obterGuardar(),
        idioma: require('./src/idiomas').IDIOMAS.includes(cfg.idioma) ? cfg.idioma : 'auto',
        bandejaAtiva: !!bandeja,
        quiosque: quiosque.emQuiosque(),
        componentes: {
          ffmpeg: !!encontrarFerramentaMedia('ffmpeg'), vlc: encontrarVlc() ? encontrarVlc().nome : '',
          winfsp: process.platform === 'win32'
            ? [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).some((p) => fs.existsSync(path.join(p, 'WinFsp', 'bin', 'winfsp-x64.dll')))
            : null,
        },
        cache: { ...estatisticasCache(DIR, cfg.cache, locaisCache()), pendentes: ctrlPendentes.pendentesResumo(), pasta: estadoPastaCache() },
        telegramRate: tg ? tg.rateInfo() : normalizarRate(cfg.telegram),
        proxy: estadoProxy(),
      };
    },

    // Definições > Telegram > Proxy (igual à app Android). Só o Telegram passa pelo proxy.
    async proxyAcao(body = {}) {
      const atual = proxyTg.normalizarConfigProxy(cfg.proxy);
      const antes = JSON.stringify(proxyTg.proxyAtivo(atual));
      const resposta = {};
      const guardar = (srv) => {
        const i = atual.servidores.findIndex((x) => x.id === srv.id);
        if (i >= 0) atual.servidores[i] = srv; else atual.servidores.push(srv);
        if (!atual.ativo) atual.ativo = srv.id;
      };
      switch (body.acao) {
        case 'guardar': guardar(proxyTg.normalizarServidor(body.servidor || {})); break;
        case 'importar': {
          const lido = proxyTg.lerLinkProxy(body.link);
          if (!lido) { const e = new Error('Esse link não é um link de proxy válido'); e.status = 400; throw e; }
          const srv = proxyTg.normalizarServidor(lido);
          guardar(srv);
          resposta.guardado = proxyTg.nomeServidor(srv);
          break;
        }
        case 'apagar':
          atual.servidores = atual.servidores.filter((x) => x.id !== body.id);
          if (atual.ativo === body.id) atual.ativo = atual.servidores[0] ? atual.servidores[0].id : '';
          break;
        case 'escolher':
          if (atual.servidores.some((x) => x.id === body.id)) atual.ativo = body.id;
          break;
        case 'ligar':
          if (body.ligado && !atual.servidores.length) { const e = new Error('Guarda um proxy antes de ligar esta opção'); e.status = 400; throw e; }
          atual.ligado = !!body.ligado;
          break;
        case 'testar': {
          const srv = body.servidor ? body.servidor : atual.servidores.find((x) => x.id === body.id);
          if (!srv) { const e = new Error('Esse proxy já não existe.'); e.status = 404; throw e; }
          const k = chaveApi(cfg);
          resposta.teste = await proxyTg.testarProxy(srv, k ? { apiId: k.apiId, apiHash: k.apiHash } : {});
          log(`[Proxy] Teste de ${proxyTg.nomeServidor(proxyTg.normalizarServidor(srv))}: ${resposta.teste}.`);
          return { ...estadoProxy(), ...resposta };
        }
        default: { const e = new Error('Ação de proxy desconhecida.'); e.status = 400; throw e; }
      }
      cfg.proxy = proxyTg.normalizarConfigProxy(atual);
      gravarConfig(cfg);
      const novo = proxyTg.proxyAtivo(cfg.proxy);
      if (JSON.stringify(novo) !== antes) {
        log(novo ? `[Proxy] O Telegram passa a ir por ${novo.tipo.toUpperCase()} ${novo.host}:${novo.porta}.` : '[Proxy] O Telegram passa a ligar-se diretamente.');
        // Religa já o cliente atual pelo caminho novo. O painel espera até 25 s («Aguarde…»);
        // se o proxy for lento, o gramJS continua a tentar em segundo plano.
        if (tg) {
          const t = tg;
          const religar = t.aplicarProxy(novo)
            .then(() => { log('[Proxy] Telegram religado.'); return 'ok'; })
            .catch((e) => { log('[Proxy] Não foi possível religar o Telegram:', e.message || e); resposta.erroReligar = e.message || String(e); return 'erro'; });
          resposta.religado = await Promise.race([religar, new Promise((r) => setTimeout(() => r('a-tentar'), 25000))]);
        }
      }
      return { ...estadoProxy(), ...resposta };
    },

    async updateSettings(body) {
      if (typeof body.autoStart === 'boolean') definirArranqueAutomatico(body.autoStart);
      if (body.aoFecharJanela === 'sair' || body.aoFecharJanela === 'bandeja') {
        cfg.aoFecharJanela = body.aoFecharJanela;
        gravarConfig(cfg);
      }
      if (['perguntar', 'converter', 'assim'].includes(body.conversaoVideo)) conversaoVideo.definirPreferencia(body.conversaoVideo);
      if (body.conversaoGuardar && typeof body.conversaoGuardar === 'object') {
        const g = body.conversaoGuardar;
        if (typeof g.pasta === 'string' && g.pasta.trim() && !path.isAbsolute(g.pasta.trim())) {
          throw new Error('A pasta para as cópias do MP4 tem de ser um caminho completo (ex.: C:\\Users\\…\\Videos).');
        }
        conversaoVideo.definirGuardar({ modo: g.modo, pasta: typeof g.pasta === 'string' ? g.pasta : undefined });
      }
      if (typeof body.atualizacoesAuto === 'boolean') {
        cfg.atualizacoesAuto = body.atualizacoesAuto;
        gravarConfig(cfg);
        if (body.atualizacoesAuto) vigiaAtualizacoes.procurar().catch(() => {});
      }
      if (typeof body.atualizacoesDescarregar === 'boolean') {
        cfg.atualizacoesDescarregar = body.atualizacoesDescarregar;
        gravarConfig(cfg);
        log(`[Atualizações] Descarregar automaticamente: ${body.atualizacoesDescarregar ? 'ligado' : 'desligado'}.`);
        if (body.atualizacoesDescarregar) vigiaAtualizacoes.descarregarSeFor();
      }
      if (typeof body.miniaturasVideo === 'boolean') {
        cfg.miniaturasVideo = body.miniaturasVideo;
        gravarConfig(cfg);
        miniaturas.configurarVideo({ ligado: body.miniaturasVideo });
      }
      // Idioma escolhido no painel: o ícone da bandeja recomeça já no idioma novo.
      if ((body.idioma === 'auto' || require('./src/idiomas').IDIOMAS.includes(body.idioma)) && body.idioma !== (cfg.idioma || 'auto')) {
        const linguaAntes = idiomaBandeja(cfg.idioma || 'auto');
        cfg.idioma = body.idioma;
        gravarConfig(cfg);
        // Avisos dos discos no Telegram (título, descrição, mensagem fixada) passam para a língua nova, em segundo plano
        const linguaNova = idiomaBandeja(cfg.idioma);
        canais.definirLingua(linguaNova);
        if (linguaNova !== linguaAntes && tg) {
          const tgAgora = tg;
          canais.mudarLinguaDiscos(tgAgora, linguaNova, { log })
            .then((r) => { log(`[Discos] Avisos no Telegram em «${linguaNova}» (${r.mudados} título(s) de ${r.discos} disco(s)).`); atualizarListaCanais().catch(() => {}); })
            .catch((e) => log(`[Discos] Não foi possível mudar a língua dos avisos: ${e.message || e}`));
        }
        if (bandeja) {
          const antiga = bandeja;
          bandeja = null;
          antiga.once('exit', () => { if (!aSair && !reiniciando) bandeja = iniciarBandeja(__dirname, log, DIR, cfg.idioma); });
          try { antiga.kill(); } catch {}
        }
      }
      if (typeof body.syncPaused === 'boolean') {
        cfg.syncPaused = body.syncPaused;
        metaInfo.syncPaused = body.syncPaused;
        gravarConfig(cfg);
      }
      if (typeof body.autoMount === 'boolean') {
        cfg.autoMount = body.autoMount;
        cfg.autoMountTelegram = body.autoMount;
        gravarConfig(cfg);
      }
      if (typeof body.autoMountTelegram === 'boolean') {
        cfg.autoMountTelegram = body.autoMountTelegram;
        const idA = String(idAtivo() || '');
        if (idA) cfg.discosArranque = Object.assign({}, cfg.discosArranque || {}, { [idA]: body.autoMountTelegram });
        gravarConfig(cfg);
      }
      if (typeof body.autoMountGdrive === 'boolean') { cfg.autoMountGdrive = body.autoMountGdrive; gravarConfig(cfg); }
      if (body.telegramRate) {
        const novo = normalizarRate(body.telegramRate);
        cfg.telegram = novo;
        gravarConfig(cfg);
        if (tg) tg.applyRate(novo); // aplicado em tempo real, sem reiniciar
      }
      const novoTd = typeof body.mountPointTelegram === 'string' && body.mountPointTelegram.trim()
        ? body.mountPointTelegram.trim()
        : (typeof body.mountPoint === 'string' && body.mountPoint.trim() ? body.mountPoint.trim() : '');
      if (novoTd) {
        guardarPonto('telegram', novoTd);
        const novo = pontoConfigurado('telegram');
        if (montagens.telegram && !mesmoPonto(path.resolve(expandirCasa(novo)), path.resolve(montagens.telegram.ponto)) && !mesmoPonto(novo, montagens.telegram.ponto)) {
          await desmontarDisco('telegram');
          await new Promise((r) => setTimeout(r, 500));
          await montarDisco(novo, 'telegram');
        }
      }
      if (typeof body.mountPointGdrive === 'string' && body.mountPointGdrive.trim()) {
        guardarPonto('gdrive', body.mountPointGdrive.trim());
        const novo = pontoConfigurado('gdrive');
        if (montagens.gdrive && !mesmoPonto(path.resolve(expandirCasa(novo)), path.resolve(montagens.gdrive.ponto)) && !mesmoPonto(novo, montagens.gdrive.ponto)) {
          await desmontarDisco('gdrive');
          await new Promise((r) => setTimeout(r, 500));
          await montarDisco(novo, 'gdrive');
        }
      }
      return await this.getSettings();
    },

    mountStart(point, target) { return naFilaDiscos(async () => {
      const alvoTipo = (target === 'telegram' || target === 'gdrive') ? target : (ponte ? 'telegram' : 'gdrive');
      if (point && typeof point === 'string' && point.trim()) guardarPonto(alvoTipo, point);
      // Linux: uma pasta automática é recalculada (nome atual do disco) em vez de usar a que veio do painel.
      const r = await montarDisco(ehPontoAutoLinux(point) ? undefined : point, alvoTipo);
      return { ok: true, ...r, settings: await this.getSettings() };
    }); },
    mountStop(target) { return naFilaDiscos(async () => {
      const r = await desmontarDisco(target);
      return { ok: true, ...r, settings: await this.getSettings() };
    }); },
    setSyncPaused(paused) {
      cfg.syncPaused = !!paused;
      metaInfo.syncPaused = !!paused;
      gravarConfig(cfg);
      log(cfg.syncPaused ? 'Sincronização automática PAUSADA pelo utilizador.' : 'Sincronização automática RETOMADA.');
      return { ok: true, syncPaused: cfg.syncPaused };
    },

    // ---- Cache ----
    getCache() { return { ...estatisticasCache(DIR, cfg.cache, locaisCache()), pendentes: ctrlPendentes.pendentesResumo(), pasta: estadoPastaCache() }; },
    /** Definições > Cache > Pasta da cache: guarda a escolha ({ pasta }) ou volta à do costume ({ padrao: true }).
     *  Só vale no arranque seguinte; nada se move nem se apaga agora. */
    async cachePastaMudar(body = {}) {
      if (body.padrao) cfg.pastaCache = pastaCache.voltarAoPadrao(cfg.pastaCache);
      else {
        cfg.pastaCache = pastaCache.escolher(body.pasta, {
          dadosDir: DIR, cfgPasta: cfg.pastaCache,
          pontos: [
            ...['telegram', 'gdrive'].flatMap((k) => [montagens[k] && montagens[k].ponto, pontoConfigurado(k)]),
            ...pontosExtras(), ...Object.values(cfg.canaisMontados || {}), ...Object.values(cfg.canaisUltimoPonto || {}),
          ].filter((p) => p && typeof p === 'string' && p !== 'auto').map(expandirCasa),
          sincronizadas: ((server.sincronizacao && server.sincronizacao.dados.pares) || []).map((p) => p.local),
        });
      }
      gravarConfig(cfg);
      const e = estadoPastaCache();
      log(`[Cache] Pasta da cache: ${e.escolhida || 'a do costume'}${e.reiniciar ? ' (a partir do próximo arranque)' : ''}.`);
      return this.getCache();
    },
    async updateCacheSettings(body) {
      const novo = normalizarConfigCache({ ...(cfg.cache || {}), ...(body || {}) });
      const mudouVfs = (cfg.cache?.vfsMaxSize !== novo.vfsMaxSize) || (cfg.cache?.vfsMaxAge !== novo.vfsMaxAge);
      cfg.cache = novo;
      gravarConfig(cfg);
      if (tg?.previas) {
        tg.previas.limite = novo.previasMaxMb * 1024 * 1024;
        if (tg.previas.total > tg.previas.limite) await tg.previas._enxugar().catch(() => {});
      }
      require('./src/fila-miniaturas').configurar({ maxBytes: novo.miniaturasMaxMb * 1024 * 1024 });
      if (novo.miniaturasMaxMb > 0) require('./src/fila-miniaturas').enxugar();
      if (mudouVfs && (montagens.telegram || montagens.gdrive)) {
        const ativos = [
          montagens.telegram ? { k: 'telegram', pt: montagens.telegram.ponto } : null,
          montagens.gdrive ? { k: 'gdrive', pt: montagens.gdrive.ponto } : null,
        ].filter(Boolean);
        await desmontarDisco('all');
        await new Promise((r) => setTimeout(r, 400));
        for (const a of ativos) {
          await montarDisco(a.pt, a.k).catch(() => {});
        }
      }
      return this.getCache();
    },
    // Não toca nas miniaturas (dados/miniaturas): essas só saem com clearMiniaturas().
    async clearCache() {
      return await limparTudoCache(DIR, tg?.previas || null, cfg.cache, locaisCache());
    },
    clearMiniaturas() {
      const r = apagarMiniaturas(DIR);
      log(`[Cache] Miniaturas apagadas pelo utilizador: ${r.removidos} ficheiro(s), ${(r.bytes / 1024 / 1024).toFixed(1)} MB.`);
      return { ok: true, freedBytes: r.bytes, removidos: r.removidos, cache: estatisticasCache(DIR, cfg.cache, locaisCache()) };
    },

    // ---- Telegram Auth ----
    async saveCredentials({ apiId, apiHash, useDefault }) {
      await limparAuthPendente();
      if (tg) { try { await tg.disconnect(); } catch {} tg = null; }
      ponte = null; metaInfo.account = '';
      if (useDefault) { delete cfg.apiId; delete cfg.apiHash; cfg.chaveRemovida = true; }
      else {
        const idClean = String(apiId || '').trim(), hashClean = String(apiHash || '').trim();
        if (!/^\d{4,15}$/.test(idClean)) throw Object.assign(new Error('API ID inválido (apenas dígitos).'), { code: 'EINVAL' });
        if (!/^[a-f0-9]{32}$/i.test(hashClean)) throw Object.assign(new Error('API Hash inválido (32 caracteres hex).'), { code: 'EINVAL' });
        cfg.apiId = idClean; cfg.apiHash = hashClean;
        delete cfg.chaveRemovida;
      }
      cfg.session = '';
      gravarConfig(cfg);
      try { fs.rmSync(path.join(DIR, 'teledrive.json'), { force: true }); } catch {}
      for (const id of [...extras.keys()]) await desmontarCanalExtra(id);
      for (const id of [...painel.keys()]) tirarDoPainel(id);
      reaplicarIndice();
      await desmontarDisco('telegram');
      return { ok: true, needLogin: true, settings: await this.getSettings() };
    },
    async qrStart() {
      await limparAuthPendente();
      const QRCode = require('qrcode');
      const tgQr = novoStorage({ ...cfg, session: '' }, (m) => log('[Auth QR]', m));
      await tgQr.connect();
      const cancel = { cancelled: false };
      authPending = { tg: tgQr, cancel, state: 'waiting', qrDataUrl: '', error: '' };
      let firstQrResolve;
      const firstQr = new Promise((r) => { firstQrResolve = r; });
      tgQr.qrLogin(async (url) => {
        try {
          authPending.qrDataUrl = await QRCode.toDataURL(url, { width: 280, margin: 2 });
          if (firstQrResolve) { firstQrResolve(); firstQrResolve = null; }
        } catch {}
      }, cancel).then(async (r) => {
        if (r.needPassword) { authPending.state = 'need_password'; authPending.qrDataUrl = ''; }
        else await concluirAuthTelegram(tgQr);
      }).catch((e) => {
        if (firstQrResolve) { firstQrResolve(); firstQrResolve = null; }
        if (!cancel.cancelled) { authPending.state = 'error'; authPending.error = e.message || String(e); }
      });
      await Promise.race([firstQr, new Promise((r) => setTimeout(r, 8000))]);
      return this.qrStatus();
    },
    qrStatus() { return { state: authPending.state, qrDataUrl: authPending.qrDataUrl, error: authPending.error }; },
    async qrCancel() { await limparAuthPendente(); return { ok: true }; },
    async phoneSend(phone) {
      await limparAuthPendente();
      const tgPh = novoStorage({ ...cfg, session: '' }, (m) => log('[Auth Tel]', m));
      await tgPh.connect();
      const sent = await tgPh.sendCode(normalizaTelefone(phone));
      authPending = { tg: tgPh, cancel: null, state: 'phone_code', qrDataUrl: '', error: '' };
      return { ok: true, viaApp: !!sent.viaApp };
    },
    async phoneCode(code) {
      if (!authPending.tg) throw Object.assign(new Error('Peça primeiro o código pelo telefone.'), { code: 'EINVAL' });
      const r = await authPending.tg.signIn(String(code || '').trim());
      if (r.needPassword) { authPending.state = 'need_password'; return { ok: true, needPassword: true }; }
      await concluirAuthTelegram(authPending.tg);
      return { ok: true, needPassword: false, loggedIn: true };
    },
    async submit2FA(password) {
      if (!authPending.tg) throw Object.assign(new Error('Nenhum login à espera de 2FA.'), { code: 'EINVAL' });
      await authPending.tg.checkPassword(String(password || ''));
      await concluirAuthTelegram(authPending.tg);
      return { ok: true, loggedIn: true };
    },
    async logout() {
      await limparAuthPendente();
      if (tg) { try { await tg.logout(); } catch {} try { await tg.disconnect(); } catch {} tg = null; }
      ponte = null; metaInfo.account = '';
      cfg.session = ''; delete cfg.canalAtivo; gravarConfig(cfg);
      try { fs.rmSync(path.join(DIR, 'teledrive.json'), { force: true }); } catch {}
      for (const id of [...extras.keys()]) await desmontarCanalExtra(id);
      for (const id of [...painel.keys()]) tirarDoPainel(id);
      reaplicarIndice();
      await desmontarDisco('telegram');
      return { ok: true, loggedIn: gdrive.estaConectado() };
    },

    // ---- Google Drive Auth ----
    async gdriveSaveCredentials(body) {
      gdrive.guardarCredenciais(body || {});
      // Conta já ligada com credenciais próprias: pergunta logo à Google se a chave nova serve para ela, em vez
      // de o painel continuar a dizer «Conectado» até ao próximo envio falhar.
      const verificacao = gdrive.auth.clientSource === 'rclone' ? '' : await gdrive.verificarSessao();
      return { ok: true, verificacao, gdrive: gdrive.infoSegura() };
    },
    gdriveEstado() { return gdrive.estado(); },
    /** Desativar/reativar temporariamente: a conta fica guardada, os ficheiros saem do painel e do explorador. */
    async gdrivePausar(pausar) {
      if (!gdrive.temConta()) throw Object.assign(new Error('Ligue primeiro a conta Google Drive.'), { code: 'EINVAL' });
      if (pausar) {
        if (gdrive.auth.pausado) return { ok: true, ligacao: gdrive.estado() };
        cfg.gdriveRemontar = !!montagens.gdrive;
        gravarConfig(cfg);
        gdrive.definirPausa(true);
        reaplicarIndice();
        await naFilaDiscos(() => desmontarDisco('gdrive'));
        log('[GoogleDrive] Desativado temporariamente: fora do painel e do explorador.');
        return { ok: true, ligacao: gdrive.estado() };
      }
      // Só volta se a Google aceitar a conta (sem rede volta na mesma, como num arranque sem rede).
      if (await gdrive.verificarSessao() === 'recusado') return { ok: false, ligacao: gdrive.estado() };
      gdrive.definirPausa(false);
      reaplicarIndice();
      log('[GoogleDrive] Reativado.');
      const remontar = cfg.gdriveRemontar;
      (async () => {
        if (remontar) await remontarGdrive();
        await gdrive.varreduraIncremental();
        reaplicarIndice('gdrive');
      })().catch((e) => log('[GoogleDrive] Após reativar:', e.message));
      return { ok: true, ligacao: gdrive.estado() };
    },
    async gdriveAuthStart() {
      const redirectUri = `http://127.0.0.1:${server.port}/_api/gdrive/oauth/callback`;
      const url = gdrive.urlAutorizacao(redirectUri);
      // Always in the system's default browser, where the user already has their Google sign-in: the panel
      // window has its own profile. aberta:false (Teldra Live, no browser found) = the panel opens it itself.
      metaInfo.gdriveLoginErro = '';
      const aberta = !quiosque.emQuiosque() && (await abrirNoNavegadorPadrao(url)).ok;
      return { ok: true, url, redirectUri, aberta };
    },
    async gdriveCallback(code, state) {
      const redirectUri = `http://127.0.0.1:${server.port}/_api/gdrive/oauth/callback`;
      const estavaPausado = !!gdrive.auth.pausado;
      const info = await gdrive.trocarCodigoPorTokens(code, state, redirectUri);
      metaInfo.gdriveALer = true;
      // A página de resposta à Google sai já: antes esperava pela leitura de todos os ficheiros
      // (um Drive com 20 000 ficheiros = mais de um minuto com a janela da Google «a carregar»).
      // A leitura continua em segundo plano; o painel espera por ela (/_api/status) e atualiza-se sozinho.
      // O reaplicarIndice faz-se sempre, mesmo que a leitura falhe, para as Definições e o painel
      // nunca discordarem («ligado» vs «LOGIN»).
      (async () => {
        try { await gdrive.varreduraTotal(); } catch (e) {
          log('[GoogleDrive] Conta ligada, mas a primeira leitura falhou:', e.message);
        } finally { metaInfo.gdriveALer = false; }
        reaplicarIndice();
        if (montagens.gdrive) enviarEmEsperaGdrive();
        else if (autoMountAtivo('gdrive') || (estavaPausado && cfg.gdriveRemontar)) await remontarGdrive();
      })().catch((e) => log('[GoogleDrive] Após o login:', e.message));
      return info;
    },
    async gdriveLogout() {
      gdrive.desligar();
      try { fs.rmSync(RCLONE_QUICK_CONF, { force: true }); } catch {}
      reaplicarIndice();
      await desmontarDisco('gdrive');
      return { ok: true, settings: await this.getSettings() };
    },

    // ---- Google Drive: ligação rápida (só login no browser, via rclone authorize) ----
    async gdriveAuthQuick() {
      if (quickAuth.proc) return { started: true, state: 'waiting' };
      const rclone = encontrarRclone();
      if (!rclone) throw new Error('rclone não encontrado (vendor/rclone.exe).');
      quickAuth = { proc: null, state: 'waiting', error: '', warning: '' };
      // rclone abre o browser sozinho, faz o OAuth com o cliente público dele e
      // imprime o token JSON no stdout quando o utilizador autoriza.
      const cp = spawn(rclone, ['authorize', 'drive'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      quickAuth.proc = cp;
      let out = '';
      cp.stdout.on('data', (d) => { out += d.toString(); });
      cp.on('exit', async (code) => {
        quickAuth.proc = null;
        const m = /\{\s*"access_token"[\s\S]*?\}/.exec(out);
        if (code !== 0 || !m) {
          quickAuth.state = 'error';
          quickAuth.error = code === null ? 'Cancelado.' : 'Login cancelado ou falhou.';
          return;
        }
        try {
          const tok = JSON.parse(m[0]);
          const estavaPausado = !!gdrive.auth.pausado;
          guardarTokenNoConfigRclone(tok);
          gdrive.connectFromRcloneToken(tok);
          gdrive.tokenRefresher = refreshViaRclone;
          quickAuth.state = 'syncing';
          try {
            await gdrive.varreduraTotal();
          } catch (syncErr) {
            if (syncErr && syncErr.code === 'EQUOTA') {
              // O login OAuth já foi concluído e o token está guardado; a sincronização será retomada em segundo plano.
              quickAuth.warning = syncErr.message;
              log('[GoogleDrive] Conta ligada, mas varredura inicial adiada por quota temporária do cliente rclone.');
            } else {
              throw syncErr;
            }
          }
          reaplicarIndice();
          if (montagens.gdrive) enviarEmEsperaGdrive();
          else if (autoMountAtivo('gdrive') || (estavaPausado && cfg.gdriveRemontar)) await remontarGdrive();
          quickAuth.state = 'done';
          log(`[GoogleDrive] Ligação rápida concluída: ${gdrive.auth.email || 'conta ligada'}.`);
        } catch (e) {
          quickAuth.state = 'error';
          quickAuth.error = e.message || String(e);
        }
      });
      // Segurança: se ninguém autorizar em 10 min, cancela
      setTimeout(() => { if (quickAuth.proc) { try { quickAuth.proc.kill(); } catch {} } }, 10 * 60 * 1000).unref();
      return { started: true, state: 'waiting' };
    },
    gdriveQuickStatus() {
      return { state: quickAuth.state, error: quickAuth.error, warning: quickAuth.warning || '' };
    },
    gdriveQuickCancel() { return cancelarQuickAuth(); },
  };

  server = new DriveServer({
    index,
    storage: null,
    ponte: null,
    gdrive: null,
    tmpDir,
    previasDir: path.join(DIR, 'previas'),
    token: /^[0-9a-f]{48}$/.test(tokenReinicio) ? tokenReinicio : crypto.randomBytes(24).toString('hex'),
    log: (...m) => log(...m),
    onActivity: () => {},
    metaInfo,
    ctrl,
    onSync: async (body = {}) => {
      const srcs = Array.isArray(body?.sources) && body.sources.length ? new Set(body.sources) : null;
      if (!srcs || srcs.has('telegram')) {
        if (!ponte && cfg.session) {
          await ligarSessaoTelegram(tg || null).catch((e) => log('[Telegram] Falha ao religar:', e.message));
        } else if (ponte) {
          // Atualizar: lê já as novidades (segundos) e relê o canal todo em segundo plano, devagar,
          // como no arranque. A releitura completa a 1 s por página provocava FloodWait (13/12).
          const r = await ponte.varreduraIncremental();
          if (r && !r.ok && r.motivo === 'canal não encontrado') {
            const canal = await ponte.preparar({ criarSeAusente: true });
            if (canal) await ponte.varreduraTotal();
          } else {
            releituraEmSegundoPlano(ponte);
          }
        }
      }
      let recusa = null;
      if (gdrive.estaConectado() && (!srcs || srcs.has('gdrive'))) {
        try { await gdrive.varreduraTotal(); } catch (e) { if (e.code !== 'EGDLOGIN') throw e; recusa = e; }
      }
      reaplicarIndice(); // o Telegram já lido aparece, mesmo com a conta Google recusada
      if (recusa) throw recusa;
      return { ok: true };
    },
  });
  server.aoMudarJanelas = aoMudarJanelas;
  server.subServidor = (id) => { const q = painel.get(String(id)); return q ? q.srv : null; };
  server.subServidoresLista = () => [...painel.entries()].map(([id, q]) => [id, q.srv]);
  // Sincronizar pastas do PC com um disco (/_disco/<id>/... é um disco Telegram secundário do painel).
  const sincronizacao = new Sincronizacao({
    ficheiro: path.join(DIR, 'sincronizacao.json'),
    log: (...m) => log(...m),
    // Cada sincronização guarda o disco Telegram (discoId) onde está o destino. Com vários discos no painel, o disco
    // ativo pode mudar (caso real de 13/12: «/Telegram/Vídeos» passou a apontar para outro disco e a comparação
    // queria reenviar 3 TB). Com discoId, o destino segue sempre o mesmo disco, seja ele o ativo ou um do painel.
    servidorDe: (caminho, discoId) => {
      const c = String(caminho || '/');
      const m = /^\/_disco\/(-?[0-9]+)(\/.*)?$/.exec(c);
      const sr = ponte && ponte.subRaiz && ponte.subRaiz !== '/' ? ponte.subRaiz : '';
      const gsr = gdrive && gdrive.subRaiz && gdrive.subRaiz !== '/' ? gdrive.subRaiz : '';
      const dentroDe = (p, raiz) => (raiz && (p.toLowerCase() === raiz.toLowerCase() || p.toLowerCase().startsWith(raiz.toLowerCase() + '/')) ? (p.slice(raiz.length) || '/') : null);
      const ehDrive = !m && gsr && dentroDe(c, gsr) !== null;
      const dentro = m ? (m[2] || '/') : (dentroDe(c, sr) !== null ? dentroDe(c, sr) : c);
      const idCaminho = m ? String(m[1]) : (ehDrive ? '' : idAtivo());
      const principal = () => ({ srv: server, caminho: sr ? (dentro === '/' ? sr : sr + dentro) : dentro, discoId: idAtivo(), discoNome: ponte?.estado?.canal?.title || '' });
      const doPainel = (id) => { const q = painel.get(String(id)); return q ? { srv: q.srv, caminho: dentro, discoId: String(id), discoNome: q.disco.title || '' } : null; };
      const id = discoId ? String(discoId) : idCaminho;
      if (ehDrive && !discoId) return { srv: server, caminho: c, discoId: '', discoNome: 'Google Drive' };
      if (id && id === idAtivo()) return m ? principal() : { ...principal(), caminho: c };
      if (id) return doPainel(id);
      return { srv: server, caminho: c, discoId: '', discoNome: '' };
    },
    // Todos os discos Telegram abertos, com o mesmo caminho dentro de cada um (para descobrir o disco das sincronizações antigas).
    discosAbertos: () => [idAtivo(), ...painel.keys()].filter(Boolean),
  });
  server.sincronizacao = sincronizacao;
  sincronizacao.iniciarAgendamento();
  // A sincronização aparece numa só linha na caixa do canto (cliente/12-sincronizacao.js), fora do panorama de envios.

  if (cfg.session) {
    try { await ligarSessaoTelegram(null, { arranque: true }); }
    catch (e) { log('Sessão Telegram não ligou automaticamente:', e.message); }
  }
  if (gdrive.estaConectado()) {
    // Aplica imediatamente a cache local (se existir) para NÃO bloquear o arranque da janela Web!
    reaplicarIndice();
  }

  const porta = opts.porta || cfg.porta || 8388;
  try {
    await server.listen(porta);
  } catch (e) {
    if (e && e.code === 'EADDRINUSE') {
      throw new Error(`A porta ${porta} já está em uso (provavelmente existe outra instância do ${TELDRA_NOME} em execução). Feche-a com Parar-Teldra ou use --porta XXXX.`);
    }
    throw e;
  }
  log(`${TELDRA_NOME} v${VERSAO} pronto em http://127.0.0.1:${server.port}/ (apenas 127.0.0.1).`);
  atualizarServidorJson();
  // Só depois de ter a porta (é a única instância): letras que uma sessão anterior deixou penduradas.
  try { limparMontagensOrfas(DIR, log); } catch {}
  // Depois de uma mudança de pasta da cache: liberta a anterior, menos os envios por acabar.
  try {
    const ficam = pastaCache.limparAntigas(DIR, cfg.pastaCache, locais, (m) => log(m));
    if (cfg.pastaCache && ficam.length !== (cfg.pastaCache.anteriores || []).length) { cfg.pastaCache = { ...cfg.pastaCache, anteriores: ficam }; gravarConfig(cfg); }
  } catch (e) { log('[Cache] Limpeza da pasta anterior:', e.message); }

  if (!opts.semMontar) {
    // «--montar auto» (o que os lançadores passam) segue a memória/caixa de cada disco;
    // só uma letra ou pasta explícita (--montar M:) força a montagem do Telegram.
    const forcar = !!(opts.montar && opts.montar !== 'auto');
    const montaAtivo = ponte ? arranqueDisco(idAtivo()) : autoMountAtivo('telegram');
    log(`Arranque: Telegram ${montaAtivo || forcar ? 'monta' : 'fica desligado'}, Google Drive ${autoMountAtivo('gdrive') ? 'monta' : 'fica desligado'} (caixas das Definições).`);
    if (ponte && (forcar || montaAtivo)) {
      try {
        await montarDisco(opts.montar && opts.montar !== 'auto' ? opts.montar : undefined, 'telegram');
      } catch (e) {
        log('Montagem automática Telegram falhou (a janela Web continua operacional):', e.message);
      }
    }
    if (gdrive.estaConectado() && autoMountAtivo('gdrive')) {
      try {
        await montarDisco(undefined, 'gdrive');
      } catch (e) {
        log('Montagem automática Google Drive falhou (a janela Web continua operacional):', e.message);
      }
    }
    // Os outros discos do Telegram com «Montar no arranque», cada um na sua última letra (ou numa livre).
    const idsArranque = new Set([...Object.keys(cfg.canaisMontados || {}), ...Object.keys(cfg.discosArranque || {})]);
    for (const id of idsArranque) {
      if (!ponte || id === String(idAtivo() || '') || !arranqueDisco(id)) continue;
      const pt = ultimoPontoCanal(id, false) || 'auto';
      const leitura = lerDiscoNovo(id, 'montar');
      if (leitura) { // nunca lido neste PC: o painel abre já e o disco monta quando a leitura acabar
        leitura.then(() => naFilaDiscos(() => (id === idAtivo() ? null : montarCanalExtra(id, pt)))).catch((e) => log(`[Telegram] Montagem automática do disco ${id} falhou:`, e.message));
        continue;
      }
      try { await montarCanalExtra(id, pt); }
      catch (e) { log(`[Telegram] Montagem automática do disco ${id} falhou:`, e.message); }
    }
  }

  // Documentos da Google (.gsheet, .gdoc, .gform…): o sistema passa a mostrá-los como «Google Sheets» e a
  // abri-los no navegador (no Windows só se a app oficial da Google não tratar deles). Em segundo plano.
  setTimeout(() => { require('./src/tipos-google').registarNoSistema({ appDir: __dirname, log }); }, 4000).unref();
  if (process.platform === 'win32') {
    setInterval(() => { require('./src/tipos-google').registarNoSistema({ appDir: __dirname, log: () => {} }); }, 2 * 60 * 1000).unref();
  }
  // No Teldra Live (quiosque) não há bandeja: o painel ocupa o ecrã todo
  bandeja = quiosque.emQuiosque() ? null : iniciarBandeja(__dirname, log, DIR, cfg.idioma);
  if (quiosque.emQuiosque()) log('Modo quiosque (Teldra Live): sem bandeja nem gestor de ficheiros.');
  else if (bandeja) log('A pôr o ícone do Teldra na bandeja de notificações...');
  else log('Sem ícone na bandeja neste sistema.');
  log('Ao fechar o painel: ' + (cfg.aoFecharJanela === 'sair' ? 'sair do Teldra (escolhido nas Definições).' : 'fica na bandeja.'));

  vigiaAtualizacoes.iniciar();

  if (opts.abrirUi) {
    abrirPainelUmaVez();
    log('Janela do painel aberta.');
  }

  // Releitura completa e lenta (3 s por página) numa cópia do índice; um disco de cada vez (src/releitura.js).
  function releituraEmSegundoPlano(p) {
    filaReleitura.pedir(p, () => { if (ponte === p) reaplicarIndice(); }, { ativa: () => ponte === p });
  }

  // Releitura completa do canal do Telegram em segundo plano (o arranque usou o índice guardado).
  if (releituraTotalPendente && ponte) {
    releituraTotalPendente = false;
    releituraEmSegundoPlano(ponte);
  }

  // Sincronização inicial do Google Drive em segundo plano (não bloqueia a abertura da janela!)
  let gdSyncing = false;
  if (gdrive.estaConectado()) {
    gdSyncing = true;
    (async () => {
      try {
        log('[GoogleDrive] A sincronizar em segundo plano...');
        if (gdrive.cache.startPageToken) await gdrive.varreduraIncremental();
        else await gdrive.varreduraTotal();
        gdrive.lastError = '';
        reaplicarIndice('gdrive');
        const rz = gdrive.resumo();
        log(`[GoogleDrive] Ativo em "${gdrive.subRaiz}": ${rz.ficheiros} ficheiro(s), ${rz.pastas} pasta(s).`);
      } catch (e) {
        gdrive.lastError = e.message || String(e);
        log('[GoogleDrive] Falha ao sincronizar no arranque:', e.message);
      } finally {
        gdSyncing = false;
      }
    })();
  }

  // Sincronização em tempo real: Google Drive changes.list a cada 15 s (60 s com cliente partilhado rclone); Telegram a cada 2 min.
  let ticks15s = 0;
  const timer = setInterval(async () => {
    if (cfg.syncPaused) {
      // Mesmo com a sincronização desligada: conta recusada pela Google → pergunta de minuto a minuto se já a aceita.
      if (gdrive.estado().estado === 'recusado' && ++ticks15s % 4 === 0) gdrive.verificarSessao().catch(() => {});
      return;
    }
    ticks15s++;
    const gdIntervalTicks = gdrive.auth.clientSource === 'rclone' ? 4 : 1; // 60s para rclone partilhado, 15s para credenciais próprias
    if (gdrive.estaConectado() && !gdSyncing && ticks15s % gdIntervalTicks === 0) {
      gdSyncing = true;
      try {
        const r = await gdrive.varreduraIncremental();
        gdrive.lastError = '';
        if (r.ok && r.mudancas > 0) {
          reaplicarIndice('gdrive');
          log(`[GoogleDrive] Tempo real: +${r.mudancas} alteração(ões) sincronizada(s).`);
        }
      } catch (e) {
        gdrive.lastError = e.message || String(e);
      } finally {
        gdSyncing = false;
      }
    }
    if (ponte && !metaInfo.telegramACarregar && ticks15s % 8 === 0) { // 8 × 15s = 2 min (não durante a 1.ª leitura)
      try {
        const r = await ponte.varreduraIncremental();
        if (r.ok && r.lidas > 0) {
          reaplicarIndice('telegram');
          log(`[Telegram] Novidades detetadas (+${r.lidas} msg); árvore atualizada.`);
        } else if (r && !r.ok && r.motivo === 'canal não encontrado') {
          reaplicarIndice();
          log('[Telegram] Canal TeleDrive foi removido no Telegram; cache local limpa.');
        }
      } catch {}
    }
    if (ticks15s % 8 === 0) {
      for (const x of extras.values()) {
        try {
          const r = await x.ponte.varreduraIncremental();
          if (r && r.ok && r.lidas > 0) reaplicarExtra(x);
        } catch {}
      }
      for (const [id, q] of painel) {
        if (extras.has(id)) continue; // a montagem já sincroniza esta ponte
        try {
          const r = await q.ponte.varreduraIncremental();
          if (r && r.ok && r.lidas > 0) reaplicarExtra(q);
        } catch {}
      }
    }
  }, 15 * 1000);

  let saindo = false;
  // instalarAtualizacao: saída pedida pelo utilizador (Sair, fechar o painel com «sair»); se houver uma versão
  // descarregada à espera, o instalador abre no fim, já com os discos desmontados (nunca nos sinais nem no reiniciar).
  const desligar = async ({ manterJanela = false, codigo = 0, instalarAtualizacao = false } = {}) => {
    if (saindo) return;
    saindo = true;
    aSair = true;
    clearInterval(timer);
    clearTimeout(temporizadorJanela);
    log(`A encerrar ${TELDRA_NOME}...`);
    if (server.avisarJanelas) server.avisarJanelas(manterJanela ? 'reiniciar' : 'sair', {});
    if (!manterJanela) await fecharJanelaPainel(DIR).catch(() => {});
    if (bandeja) { try { bandeja.kill(); } catch {} }
    await limparAuthPendente();
    if (quickAuth.proc) { try { quickAuth.proc.kill(); } catch {} }
    for (const id of [...extras.keys()]) await desmontarCanalExtra(id, { esquecer: false });
    await desmontarDisco();
    try { historico.gravarJa(); offline.gravarJa(); } catch {}
    try { await server.close(); } catch {}
    try { fs.rmSync(ARQ_SERVIDOR, { force: true }); } catch {}
    try { if (tg) await tg.disconnect(); } catch {}
    if (instalarAtualizacao) { try { await vigiaAtualizacoes.instalarAoSair(); } catch {} }
    process.exit(codigo);
  };
  process.on('SIGINT', () => { log('Sinal SIGINT recebido (Ctrl+C ou consola)'); desligar({}); });
  process.on('SIGTERM', () => { log('Sinal SIGTERM recebido'); desligar({}); });
  if (process.platform === 'win32') {
    process.on('SIGBREAK', () => { log('Sinal SIGBREAK recebido (Ctrl+Break)'); desligar({}); });
    process.on('SIGHUP', () => { log('Sinal SIGHUP recebido: a consola do servidor fechou; o Teldra continua'); });
  }
}

// ==================== MODO FAKE (TESTES OFFLINE — TELEGRAM + GOOGLE DRIVE) ====================
async function iniciarFake(opts = {}) {
  const fakeDir = path.join(DIR, 'fake-test');
  fs.mkdirSync(fakeDir, { recursive: true });
  const index = new IndexStore(path.join(fakeDir, 'indice-fake.json'));
  const memMsgs = new Map();
  let nextMsgId = 100;

  const fakeStorage = {
    async canalExiste() { return true; },
    async uploadFile(localPath, displayName, caption) {
      const id = nextMsgId++;
      const buf = fs.readFileSync(localPath);
      memMsgs.set(id, { buf, name: displayName, caption });
      return { msgId: id, size: buf.length };
    },
    async uploadBuffer(buf, displayName, caption) {
      const id = nextMsgId++;
      memMsgs.set(id, { buf: Buffer.from(buf), name: displayName, caption });
      return { msgId: id, size: buf.length };
    },
    async editCaption(msgId, caption) { const m = memMsgs.get(msgId); if (m) m.caption = caption; },
    async downloadMessage(m) { this.contagem.descargas++; const rec = memMsgs.get(m.id); return rec ? rec.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) memMsgs.delete(id); },
    // O falso conta os pedidos para os testes de desempenho (tests/desempenho.test.js) e respeita minId como o verdadeiro.
    contagem: { varrerTotal: 0, varrerDesde: 0, porIds: 0, descargas: 0 },
    async *varrerCanal(ref, minId) {
      if (minId) this.contagem.varrerDesde++; else this.contagem.varrerTotal++;
      for (const [id, rec] of memMsgs.entries()) {
        if (id <= (minId || 0)) continue;
        yield { msg: { id, message: rec.caption }, info: { name: rec.name, size: rec.buf.length } };
      }
    },
    async mensagensPorIds(ids) {
      this.contagem.porIds++;
      return ids.filter((id) => memMsgs.has(id)).map((id) => ({ msg: { id, message: memMsgs.get(id).caption }, info: { name: memMsgs.get(id).name, size: memMsgs.get(id).buf.length } }));
    },
    async *readRange(part, start, end) {
      const rec = memMsgs.get(part.msgId);
      if (!rec) throw Object.assign(new Error('Not found'), { code: 'ENOENT' });
      yield rec.buf.subarray(start, end + 1);
    },
  };

  const ponte = new PonteTeleDrive({ storage: fakeStorage, dadosDir: fakeDir, tmpDir: path.join(fakeDir, 'tmp'), log: (m) => log('[FAKE-TD]', m) });
  ponte.estado.canal = { type: 'channel', id: '999999', hash: '0', title: 'TeleDrive' };
  const demoBuf = Buffer.from('Conteudo de teste raiz TeleDrive');
  memMsgs.set(nextMsgId++, {
    buf: demoBuf,
    name: 'ola.txt',
    caption: codificarManifesto({ id: 'demo-uuid-0001', name: 'ola.txt', folderPath: '', size: demoBuf.length }),
  });
  await ponte.varreduraTotal();

  const gdrive = opts.gdrive || null;
  if (gdrive && gdrive.estaConectado()) {
    ponte.aplicar(index, '/Telegram');
    gdrive.aplicar(index, '/GoogleDrive');
  } else {
    ponte.aplicar(index, '/');
  }

  const server = new DriveServer({
    index,
    storage: fakeStorage,
    ponte,
    gdrive,
    tmpDir: path.join(fakeDir, 'tmp'),
    token: opts.token || crypto.randomBytes(24).toString('hex'),
    log: (m) => log(m),
    metaInfo: { account: 'Teste Offline', mount: 'M:', mounts: { telegram: 'M:', gdrive: gdrive && gdrive.estaConectado() ? 'G:' : '' } },
  });
  await server.listen(opts.porta || 0);
  log(`[FAKE] Servidor em http://127.0.0.1:${server.port}/`);
  return { server, ponte, gdrive, index, memMsgs, fakeStorage };
}

// ==================== CLI ====================
if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    const cmd = argv.find((a) => !a.startsWith('--')) || 'ajuda';
    const argValor = (nome) => { const i = argv.indexOf(nome); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined; };
    const opts = {
      porta: argValor('--porta') ? Number(argValor('--porta')) : 8388,
      montar: argv.includes('--sem-montar') ? null : (argValor('--montar') || (argv.includes('--montar') ? 'auto' : null)),
      semMontar: argv.includes('--sem-montar'),
      abrirUi: argv.includes('--abrir-ui'),
    };
    const cfg = lerConfig();
    if (cmd === 'login' || cmd === 'serve') { try { migrarChaveParaDados(cfg); } catch (e) { log('Não foi possível migrar a chave da API:', e.message); } }

    if (cmd === 'login') { await fazerLoginCli(cfg, argv.includes('--qr')); fecharLeitura(); }
    else if (cmd === 'serve') {
      if (argv.includes('--fake')) await iniciarFake(opts);
      else await iniciarServidor(cfg, opts);
    }
    else if (cmd === 'status') {
      console.log(`${TELDRA_NOME} v${VERSAO}`);
      console.log('Telegram:', cfg.session ? 'sessão guardada' : 'não ligado');
      const gd = new PonteGoogleDrive({ dadosDir: DIR });
      console.log('Google Drive:', gd.estaConectado() ? `ligado (${gd.auth.email})` : 'não ligado');
      console.log('Cache atual:', (estatisticasCache(DIR, cfg.cache, pastaCache.resolver(DIR, cfg.pastaCache)).totalBytes / 1024 / 1024).toFixed(1), 'MB');
      console.log('Arranque automático:', estadoArranqueAutomatico() ? 'Ligado' : 'Desligado');
      try {
        const s = JSON.parse(fs.readFileSync(ARQ_SERVIDOR, 'utf8'));
        const mList = [
          s.mounts?.telegram ? `Telegram=${s.mounts.telegram}` : '',
          s.mounts?.gdrive ? `GoogleDrive=${s.mounts.gdrive}` : '',
        ].filter(Boolean);
        const mTxt = mList.length ? `, montado: ${mList.join(' | ')}` : (s.mount ? `, montado em ${s.mount}` : '');
        console.log(`Servidor ativo: http://127.0.0.1:${s.port}/ (pid ${s.pid}${mTxt})`);
      } catch { console.log('Servidor: parado'); }
    }
    else if (cmd === 'logout') {
      cfg.session = ''; delete cfg.canalAtivo; gravarConfig(cfg);
      new PonteGoogleDrive({ dadosDir: DIR }).desligar();
      console.log('Sessões encerradas.');
    }
    else {
      console.log(`${TELDRA_NOME} v${VERSAO} — Cliente Multi-Nuvem (Google Drive + Telegram)
Uso:
  node server.js serve [--porta 8388] [--montar auto|M:|~/Teldra|--sem-montar] [--abrir-ui]
  node server.js login [--qr]
  node server.js status
  node server.js logout`);
    }
  })().catch((e) => { console.error('Erro:', e.message || e); process.exitCode = 1; });
}

module.exports = { iniciarFake };
