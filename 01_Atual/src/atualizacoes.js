'use strict';
/**
 * Aviso de versão nova do Teldra (pedido do Bruno, 13/12).
 * Pergunta à API pública do GitHub qual é a última release de brunoricardobento/Teldra, no arranque
 * e uma vez por dia. Não manda dados pessoais: só um User-Agent genérico («Teldra/<versão>»).
 * Não instala nada: os instaladores são .exe/.deb, por isso o painel só mostra o aviso e o botão
 * «Descarregar», que abre a página da release no navegador.
 */
const https = require('https');
const { TELDRA_VERSAO } = require('./app-info');

const REPO = 'brunoricardobento/Teldra';
const URL_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const URL_PAGINA = `https://github.com/${REPO}/releases/latest`;
const DIA_MS = 24 * 60 * 60 * 1000;
const ESPERA_ARRANQUE_MS = 20 * 1000;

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

/** Pede a última release ao GitHub. Devolve { versao, url, publicadaEm }. */
function pedirUltimaRelease({ timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(URL_API, {
      headers: { 'User-Agent': `Teldra/${TELDRA_VERSAO}`, Accept: 'application/vnd.github+json' },
      timeout: timeoutMs,
    }, (res) => {
      let corpo = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (corpo.length < 1024 * 1024) corpo += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`O GitHub respondeu ${res.statusCode}.`));
        try {
          const j = JSON.parse(corpo);
          if (!j || !j.tag_name) return reject(new Error('Resposta do GitHub sem versão.'));
          const url = typeof j.html_url === 'string' && j.html_url.startsWith(`https://github.com/${REPO}/`) ? j.html_url : URL_PAGINA;
          resolve({ versao: String(j.tag_name).replace(/^v/i, ''), url, publicadaEm: j.published_at || '' });
        } catch (e) { reject(new Error('Resposta do GitHub ilegível.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('O GitHub não respondeu a tempo.')));
    req.on('error', reject);
  });
}

/**
 * Vigia de atualizações. opcoes: { ligado(): boolean, log, pedir (para os testes) }.
 * estado() é o que o painel recebe em /_api/atualizacoes.
 */
function criarVigia({ ligado = () => true, log = () => {}, pedir = pedirUltimaRelease, agora = () => Date.now() } = {}) {
  const st = { versaoAtual: TELDRA_VERSAO, ultima: '', url: URL_PAGINA, novaDisponivel: false, verificadoEm: 0, erro: '', aVerificar: false };
  let emCurso = null;
  let tArranque = null;
  let tDiario = null;

  async function procurar({ manual = false } = {}) {
    if (emCurso) return emCurso;
    if (!manual && !ligado()) return estado();
    st.aVerificar = true;
    emCurso = (async () => {
      try {
        const r = await pedir();
        st.ultima = r.versao;
        st.url = r.url || URL_PAGINA;
        st.novaDisponivel = compararVersoes(r.versao, TELDRA_VERSAO) > 0;
        st.erro = '';
        if (st.novaDisponivel) log(`[Atualizações] Há uma versão nova do Teldra: ${r.versao} (esta é a ${TELDRA_VERSAO}).`);
        else if (manual) log(`[Atualizações] O Teldra está atualizado (${TELDRA_VERSAO}).`);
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

  function estado() {
    return Object.assign({ ligado: !!ligado() }, st);
  }

  function iniciar() {
    parar();
    tArranque = setTimeout(() => { procurar().catch(() => {}); }, ESPERA_ARRANQUE_MS);
    tDiario = setInterval(() => { procurar().catch(() => {}); }, DIA_MS);
    if (tArranque.unref) tArranque.unref();
    if (tDiario.unref) tDiario.unref();
  }

  function parar() {
    if (tArranque) clearTimeout(tArranque);
    if (tDiario) clearInterval(tDiario);
    tArranque = tDiario = null;
  }

  return { procurar, estado, iniciar, parar };
}

module.exports = { compararVersoes, partesVersao, pedirUltimaRelease, criarVigia, URL_PAGINA, URL_API, DIA_MS };
