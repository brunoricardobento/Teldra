'use strict';
/**
 * Versões novas do Teldra (aviso a 13/12; pergunta no arranque e instalação a 15/12, pedidos do Bruno).
 * Só no arranque (como os outros programas), pergunta à API pública do GitHub qual é a última release de
 * brunoricardobento/Teldra. Não manda dados pessoais: só um User-Agent genérico («Teldra/<versão>»).
 * Com versão nova, o painel pergunta ao utilizador se quer atualizar. Se disser que sim:
 *  - Teldra instalado (instalado.txt) no Windows: descarrega o Teldra-Setup-<v>-light.exe (as dependências
 *    já cá estão e o instalador leve mantém-nas) e abre-o em modo silencioso; o Windows pede autorização,
 *    o instalador fecha o Teldra (parar-windows.ps1) e volta a abri-lo no fim (/ATUALIZACAO).
 *  - Teldra instalado no Linux: descarrega o teldra_<v>_amd64.deb e instala-o com pkexec (o sistema pede a
 *    palavra-passe); o prerm do pacote fecha o Teldra e o script volta a abri-lo. Sem pkexec, abre o .deb
 *    no instalador de pacotes do sistema.
 *  - Portátil, Teldra Live ou outro sistema: só abre a página da release no navegador.
 * Opção «Descarregar atualizações automaticamente» (desligada por omissão, 15/12): no arranque a versão nova
 * descarrega-se e verifica-se em segundo plano e fica pronta; NUNCA se instala sozinha. Instala quando o
 * utilizador carregar em «Instalar agora», ou ao sair do Teldra (Sair / fechar o painel com «sair»), depois de
 * os discos estarem desmontados, sem voltar a abrir o Teldra; o Windows/Linux pedem sempre autorização.
 * O ficheiro descarregado é conferido com o tamanho e o SHA-256 que o GitHub publica (campo digest).
 * Nada se descarrega nem instala sem o utilizador carregar em «Atualizar agora».
 */
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { TELDRA_VERSAO } = require('./app-info');

const REPO = 'brunoricardobento/Teldra';
const URL_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const URL_PAGINA = `https://github.com/${REPO}/releases/latest`;
const ESPERA_ARRANQUE_MS = 8 * 1000;
// Para testar a pergunta sem publicar uma versão nova: TELDRA_VERSAO_TESTE=3.0.0 faz de conta que esta é a 3.0.0
const VERSAO_ATUAL = process.env.TELDRA_VERSAO_TESTE || TELDRA_VERSAO;
// Descargas só destes servidores (o GitHub redireciona os anexos das releases para o seu armazenamento)
const HOSTS_OK = /^(github\.com|[a-z0-9-]+\.githubusercontent\.com)$/i;

/** «v3.10.0» → [3, 10, 0]. Partes que não sejam números contam como 0. */
function partesVersao(v) {
  return String(v || '').trim().replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
}

/** > 0 se a for mais recente do que b, < 0 se for mais antiga, 0 se for igual. */
function compararVersoes(a, b) {
  const pa = partesVersao(a);
  const pb = partesVersao(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** O instalador certo para este sistema, entre os anexos da release (ou null). */
function escolherInstalador(anexos, plataforma = process.platform, arq = process.arch) {
  const lista = Array.isArray(anexos) ? anexos : [];
  const por = (re) => lista.find((a) => a && re.test(a.nome || ''));
  if (plataforma === 'win32') {
    // O leve chega para atualizar: o WinFsp e o ffmpeg já instalados ficam como estão
    return por(/^Teldra-Setup-\d+(\.\d+)*-light\.exe$/i) || por(/^Teldra-Setup-\d+(\.\d+)*\.exe$/i) || null;
  }
  if (plataforma === 'linux' && arq === 'x64') return por(/^teldra_\d+(\.\d+)*_amd64\.deb$/) || null;
  return null;
}

/** Pede a última release ao GitHub. Devolve { versao, url, publicadaEm, notas, anexos }. */
function pedirUltimaRelease({ timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(URL_API, {
      headers: { 'User-Agent': `Teldra/${TELDRA_VERSAO}`, Accept: 'application/vnd.github+json' },
      timeout: timeoutMs,
    }, (res) => {
      let corpo = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (corpo.length < 2 * 1024 * 1024) corpo += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`O GitHub respondeu ${res.statusCode}.`));
        try {
          const j = JSON.parse(corpo);
          if (!j || !j.tag_name) return reject(new Error('Resposta do GitHub sem versão.'));
          const url = typeof j.html_url === 'string' && j.html_url.startsWith(`https://github.com/${REPO}/`) ? j.html_url : URL_PAGINA;
          const anexos = (Array.isArray(j.assets) ? j.assets : [])
            .filter((a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string'
              && a.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/`))
            .map((a) => ({ nome: a.name, tamanho: Number(a.size) || 0, url: a.browser_download_url, digest: typeof a.digest === 'string' ? a.digest : '' }));
          resolve({ versao: String(j.tag_name).replace(/^v/i, ''), url, publicadaEm: j.published_at || '', notas: String(j.body || '').slice(0, 6000), anexos });
        } catch (e) { reject(new Error('Resposta do GitHub ilegível.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('O GitHub não respondeu a tempo.')));
    req.on('error', reject);
  });
}

/**
 * Descarrega url para destino, seguindo os redirecionamentos do GitHub. Confere o tamanho e o SHA-256.
 * progresso(recebidos, total). sinal = { cancelado: boolean, req }.
 */
function descarregarFicheiro(url, destino, { tamanho = 0, digest = '', progresso = () => {}, sinal = {}, saltos = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new Error('Endereço de descarga inválido.')); }
    if (u.protocol !== 'https:' || !HOSTS_OK.test(u.hostname)) return reject(new Error('Endereço de descarga fora do GitHub.'));
    if (sinal.cancelado) return reject(new Error('Cancelado.'));
    const req = https.get(u, { headers: { 'User-Agent': `Teldra/${TELDRA_VERSAO}`, Accept: 'application/octet-stream' }, timeout: 30000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (saltos >= 5) return reject(new Error('Demasiados redirecionamentos.'));
        return resolve(descarregarFicheiro(new URL(res.headers.location, u).toString(), destino, { tamanho, digest, progresso, sinal, saltos: saltos + 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`O GitHub respondeu ${res.statusCode}.`)); }
      const total = tamanho || Number(res.headers['content-length']) || 0;
      const parte = destino + '.parte';
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      const out = fs.createWriteStream(parte);
      const hash = crypto.createHash('sha256');
      let recebidos = 0;
      let falhou = null;
      const falhar = (e) => { if (falhou) return; falhou = e; try { res.destroy(); } catch {} out.destroy(); fs.rm(parte, { force: true }, () => reject(e)); };
      res.on('data', (c) => {
        if (sinal.cancelado) return falhar(new Error('Cancelado.'));
        recebidos += c.length;
        hash.update(c);
        progresso(recebidos, total);
      });
      res.on('aborted', () => falhar(new Error(sinal.cancelado ? 'Cancelado.' : 'A descarga foi interrompida.')));
      res.on('error', (e) => falhar(sinal.cancelado ? new Error('Cancelado.') : e));
      out.on('error', falhar);
      res.pipe(out);
      out.on('finish', () => {
        if (falhou) return;
        if (tamanho && recebidos !== tamanho) return falhar(new Error('A descarga ficou incompleta.'));
        const esperado = /^sha256:([0-9a-f]{64})$/i.exec(digest || '');
        if (esperado && hash.digest('hex') !== esperado[1].toLowerCase()) return falhar(new Error('O ficheiro descarregado não confere com o do GitHub.'));
        try { fs.renameSync(parte, destino); } catch (e) { return falhar(e); }
        resolve(destino);
      });
    });
    sinal.req = req;
    req.on('timeout', () => req.destroy(new Error('O GitHub deixou de responder.')));
    req.on('error', (e) => reject(sinal.cancelado ? new Error('Cancelado.') : e));
  });
}

/** Aspas para uma lista de argumentos do PowerShell ('...' com '' por dentro). */
const psAspas = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/**
 * Abre o instalador descarregado. Com sucesso no Windows, termina logo que o instalador abre (é ele que
 * fecha este Teldra); no Linux, o prerm do pacote fecha este Teldra a meio, por isso a promessa só
 * termina se a instalação for cancelada ou falhar. appDir = pasta da app (Linux: voltar a abrir).
 */
function lancarInstalador(ficheiro, { plataforma = process.platform, appDir = path.join(__dirname, '..'), log = () => {}, relancar = true } = {}) {
  return new Promise((resolve, reject) => {
    let filho;
    if (plataforma === 'win32') {
      // Start-Process usa o ShellExecute: o Windows mostra o pedido de autorização (UAC) do instalador.
      // /SILENT: só a barra de progresso, com as escolhas da instalação anterior; /ATUALIZACAO: volta a abrir o Teldra no fim.
      // Ao sair do Teldra (relancar falso) não se passa /ATUALIZACAO: o Teldra não volta a abrir no fim
      const cmd = `Start-Process -FilePath ${psAspas(ficheiro)} -ArgumentList '/SILENT','/NORESTART'${relancar ? ",'/ATUALIZACAO'" : ''}`;
      filho = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true, stdio: 'ignore' });
      filho.on('error', reject);
      filho.on('exit', (codigo) => {
        if (codigo === 0) { log('[Atualizações] Instalador aberto: ' + path.basename(ficheiro)); return resolve({ ok: true, lancado: true }); }
        reject(new Error('A instalação foi cancelada (o Windows não recebeu autorização).'));
      });
      return;
    }
    if (plataforma === 'linux') {
      // pkexec pede a palavra-passe numa janela do sistema. O prerm do pacote fecha este Teldra; este script,
      // que corre à parte, volta a abri-lo no fim. Sem pkexec: abre o .deb no instalador de pacotes do sistema.
      const iniciar = relancar ? path.join(appDir, 'Iniciar-Teldra-Linux.sh') : '';
      const script = [
        'if command -v pkexec >/dev/null 2>&1; then',
        '  pkexec env DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades "$1" || exit $?',
        '  if [ -x "$2" ]; then nohup "$2" >/dev/null 2>&1 & fi',
        '  exit 0',
        'fi',
        'xdg-open "$1" >/dev/null 2>&1 && exit 3',
        'exit 4',
      ].join('\n');
      filho = spawn('/bin/sh', ['-c', script, 'teldra-atualizar', ficheiro, iniciar], { detached: true, stdio: 'ignore' });
      filho.on('error', reject);
      filho.on('exit', (codigo) => {
        if (codigo === 0) return resolve({ ok: true, instalado: true });
        if (codigo === 3) return resolve({ ok: true, abertoNoSistema: true });
        if (codigo === 4) return reject(new Error('Não encontrei maneira de instalar o pacote (falta o pkexec e o xdg-open).'));
        if (codigo === 126 || codigo === 127) return reject(new Error('A instalação foi cancelada (palavra-passe de administrador não confirmada).'));
        reject(new Error(`A instalação do pacote falhou (código ${codigo}).`));
      });
      filho.unref();
      return;
    }
    reject(new Error('Neste sistema a atualização é feita pela página da versão.'));
  });
}

/**
 * Vigia de atualizações. opcoes:
 *   ligado(): aviso ligado nas Definições; podeInstalar(): Teldra instalado (não portátil nem Teldra Live);
 *   ignorada()/ignorar(v): versão que o utilizador mandou ignorar (fica no config.json);
 *   pastaDescargas; log; pedir/descarregar/lancar (para os testes).
 * estado() é o que o painel recebe em /_api/atualizacoes.
 */
function criarVigia({
  ligado = () => true, podeInstalar = () => false, ignorada = () => '', ignorar = () => {}, descarregarAuto = () => false,
  pastaDescargas = '', log = () => {}, plataforma = process.platform,
  pedir = pedirUltimaRelease, descarregar = descarregarFicheiro, lancar = lancarInstalador,
  agora = () => Date.now(),
} = {}) {
  const st = { versaoAtual: VERSAO_ATUAL, ultima: '', url: URL_PAGINA, notas: '', novaDisponivel: false, verificadoEm: 0, erro: '', aVerificar: false };
  let anexos = [];
  let respondida = false; // já se perguntou (e respondeu) nesta sessão: só se pergunta uma vez por arranque
  // fase: '', 'descarregar', 'pronto' (descarregada e verificada, à espera de instalar), 'instalar', 'aberto', 'erro'
  const desc = { fase: '', recebidos: 0, total: 0, erro: '', ficheiro: '', auto: false, versao: '', caminho: '' };
  let sinal = null;
  let emCurso = null;
  let tArranque = null;

  async function procurar({ manual = false } = {}) {
    if (emCurso) return emCurso;
    if (!manual && !ligado()) return estado();
    st.aVerificar = true;
    emCurso = (async () => {
      try {
        const r = await pedir();
        st.ultima = r.versao;
        st.url = r.url || URL_PAGINA;
        st.notas = r.notas || '';
        anexos = Array.isArray(r.anexos) ? r.anexos : [];
        st.novaDisponivel = compararVersoes(r.versao, VERSAO_ATUAL) > 0;
        st.erro = '';
        if (st.novaDisponivel) log(`[Atualizações] Há uma versão nova do Teldra: ${r.versao} (esta é a ${VERSAO_ATUAL}).`);
        // Descarregar automaticamente: só descarrega e verifica (instalar é sempre com o utilizador)
        if (st.novaDisponivel && descarregarAuto() && ligado() && r.versao !== ignorada() && instalador()
          && !['descarregar', 'instalar'].includes(desc.fase) && !(desc.fase === 'pronto' && desc.versao === r.versao)) {
          setTimeout(() => { correrAtualizacao({ soDescarregar: true }).catch(() => {}); }, 0);
        }
        else if (manual) log(`[Atualizações] O Teldra está atualizado (${VERSAO_ATUAL}).`);
      } catch (e) {
        st.erro = e && e.message ? e.message : String(e);
        log('[Atualizações] Não consegui saber a última versão:', st.erro);
      } finally {
        st.verificadoEm = agora();
        st.aVerificar = false;
        emCurso = null;
      }
      return estado();
    })();
    return emCurso;
  }

  function instalador() {
    return podeInstalar() ? escolherInstalador(anexos, plataforma) : null;
  }

  function estado() {
    const inst = st.novaDisponivel ? instalador() : null;
    return Object.assign({ ligado: !!ligado() }, st, {
      // O painel mostra a pergunta quando isto é true (uma vez por arranque, nunca para a versão ignorada);
      // com a descarga automática em curso, espera que fique pronta
      perguntar: !!(st.novaDisponivel && ligado() && !respondida && st.ultima !== ignorada() && !(desc.auto && desc.fase === 'descarregar')),
      descarregarAuto: !!descarregarAuto(),
      ignorada: ignorada() || '',
      plataforma,
      podeInstalar: !!inst,
      instalador: inst ? { nome: inst.nome, tamanho: inst.tamanho } : null,
      descarga: { fase: desc.fase, recebidos: desc.recebidos, total: desc.total, erro: desc.erro, ficheiro: desc.ficheiro, auto: desc.auto },
    });
  }

  async function correrAtualizacao({ soDescarregar = false } = {}) {
    const inst = instalador();
    if (!inst || !pastaDescargas) {
      Object.assign(desc, { fase: 'erro', erro: 'Não há instalador desta versão para este sistema.', recebidos: 0, total: 0 });
      return;
    }
    const destino = path.join(pastaDescargas, path.basename(inst.nome));
    // Já descarregada (automaticamente): instala logo, sem descarregar outra vez
    if (!soDescarregar && desc.fase === 'pronto' && desc.versao === st.ultima && fs.existsSync(destino)) {
      return instalarFicheiro(destino, { relancar: true });
    }
    Object.assign(desc, { fase: 'descarregar', recebidos: 0, total: inst.tamanho || 0, erro: '', ficheiro: inst.nome, auto: soDescarregar, versao: st.ultima, caminho: '' });
    sinal = { cancelado: false };
    try {
      // Restos de descargas antigas saem (instaladores de outras versões)
      try { for (const f of fs.readdirSync(pastaDescargas)) if (f !== path.basename(destino)) fs.rmSync(path.join(pastaDescargas, f), { force: true }); } catch {}
      log(`[Atualizações] A descarregar ${inst.nome} (${Math.round((inst.tamanho || 0) / 1048576)} MB)…`);
      await descarregar(inst.url, destino, {
        tamanho: inst.tamanho, digest: inst.digest, sinal,
        progresso: (r, t) => { desc.recebidos = r; if (t) desc.total = t; },
      });
      if (sinal.cancelado) throw new Error('Cancelado.');
      desc.caminho = destino;
      if (soDescarregar && desc.auto) {
        desc.fase = 'pronto';
        log(`[Atualizações] Versão ${st.ultima} descarregada e conferida; fica pronta a instalar (agora ou ao sair).`);
        return;
      }
      sinal = null;
      await instalarFicheiro(destino, { relancar: true });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      // A descarga automática que falha não mostra erro: a pergunta normal aparece e «Atualizar agora» tenta de novo
      const calar = msg === 'Cancelado.' || desc.auto;
      Object.assign(desc, { fase: calar ? '' : 'erro', erro: calar ? '' : msg, auto: false });
      if (msg !== 'Cancelado.') log('[Atualizações] A atualização falhou:', msg);
    } finally {
      sinal = null;
    }
  }

  async function instalarFicheiro(destino, { relancar }) {
    try {
      desc.fase = 'instalar';
      desc.erro = '';
      log('[Atualizações] Descarga conferida; a abrir o instalador.');
      const r = await lancar(destino, { plataforma, log, relancar });
      desc.fase = r && r.abertoNoSistema ? 'aberto' : 'instalar';
    } catch (e) {
      Object.assign(desc, { fase: 'erro', erro: e && e.message ? e.message : String(e) });
      log('[Atualizações] A atualização falhou:', desc.erro);
    }
  }

  /**
   * Ao sair do Teldra (pelo utilizador): se há uma versão descarregada à espera, abre o instalador sem voltar
   * a abrir o Teldra no fim. Espera no máximo esperaMs pela resposta ao pedido de autorização.
   */
  async function instalarAoSair({ esperaMs = 90000 } = {}) {
    if (desc.fase !== 'pronto' || !desc.caminho || !fs.existsSync(desc.caminho) || desc.versao === ignorada()) return false;
    log(`[Atualizações] A sair: a abrir o instalador da versão ${desc.versao}.`);
    try {
      await Promise.race([lancar(desc.caminho, { plataforma, log, relancar: false }), new Promise((r) => setTimeout(r, esperaMs))]);
    } catch (e) { log('[Atualizações] Ao sair, a instalação não arrancou:', e && e.message ? e.message : String(e)); }
    return true;
  }

  /** Resposta à pergunta: 'atualizar', 'depois' ou 'ignorar'. */
  async function responder(acao) {
    respondida = true;
    if (acao === 'ignorar' && st.ultima) {
      ignorar(st.ultima);
      if (desc.fase === 'pronto') { try { fs.rmSync(desc.caminho, { force: true }); } catch {} Object.assign(desc, { fase: '', caminho: '', versao: '' }); }
      log(`[Atualizações] O utilizador ignorou a versão ${st.ultima}.`);
    } else if (acao === 'atualizar') {
      if (desc.fase !== 'descarregar') correrAtualizacao().catch(() => {}); // depois de um erro (ou do instalador fechado): tentar outra vez
      else desc.auto = false; // já a descarregar sozinha: no fim instala
    }
    return estado();
  }

  function cancelar() {
    if (sinal) { sinal.cancelado = true; try { if (sinal.req) sinal.req.destroy(new Error('Cancelado.')); } catch {} }
    if (desc.fase === 'erro' || desc.fase === 'aberto') Object.assign(desc, { fase: '', erro: '' });
    return estado();
  }

  /** Só no arranque, como os outros programas (já não há verificação diária). */
  function iniciar() {
    parar();
    tArranque = setTimeout(() => { procurar().catch(() => {}); }, ESPERA_ARRANQUE_MS);
    if (tArranque.unref) tArranque.unref();
  }

  function parar() {
    if (tArranque) clearTimeout(tArranque);
    tArranque = null;
  }

  /** Ligar a opção já com uma versão nova conhecida: começa a descarga em segundo plano. */
  function descarregarSeFor() {
    if (st.novaDisponivel && descarregarAuto() && st.ultima !== ignorada() && instalador() && !desc.fase) {
      correrAtualizacao({ soDescarregar: true }).catch(() => {});
    }
    return estado();
  }

  return { procurar, estado, responder, cancelar, iniciar, parar, instalarAoSair, descarregarSeFor };
}

module.exports = {
  compararVersoes, partesVersao, pedirUltimaRelease, escolherInstalador, descarregarFicheiro, lancarInstalador, criarVigia,
  URL_PAGINA, URL_API, VERSAO_ATUAL,
};
