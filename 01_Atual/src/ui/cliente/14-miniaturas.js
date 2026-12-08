// ---- Miniaturas em baixa prioridade ----
// O painel nunca espera por miniaturas. As imagens vêm com data-mini="…" (sem src) e este carregador:
//  - só pede as que estão à vista (IntersectionObserver na área dos ficheiros);
//  - no máximo 2 de cada vez (o navegador só abre 6 ligações ao Teldra: sobram 4 para o painel);
//  - espera que o painel pare de deslocar e que não haja pedidos do painel a decorrer (api());
//  - cancela as que deixam de estar à vista e todas ao mudar de pasta, página ou filtro (loadList);
//  - guarda as que chegaram (até ~48 MB), para voltarem logo depois de redesenhar a lista.
// Perder miniaturas é aceitável; travar o painel não.
const MINI_SIMULTANEAS = 2;
const MINI_SOSSEGO_MS = 250;
const MINI_CACHE_MAX = 48 * 1024 * 1024;
const mini = {
  obs: null, mut: null, raiz: null,
  visiveis: new Set(),   // <img> à vista
  observadas: new Set(), // <img> que o IntersectionObserver vigia
  aCarregar: new Map(),  // url -> AbortController
  prontas: new Map(),    // url -> { u: objectURL, b: bytes }  (LRU)
  bytes: 0,
  semMini: new Set(),    // urls que responderam 404 (fica o ícone)
  esperaAte: new Map(),  // url -> hora a partir da qual pode voltar a tentar (503)
  ultimoMexer: 0,
  temporizador: 0,
};

function miniaturasIniciar() {
  const raiz = document.getElementById('content');
  if (!raiz || mini.raiz === raiz) return;
  mini.raiz = raiz;
  const mexeu = () => { mini.ultimoMexer = Date.now(); miniaturasAgendar(MINI_SOSSEGO_MS + 20); };
  raiz.addEventListener('scroll', mexeu, { passive: true });
  raiz.addEventListener('wheel', mexeu, { passive: true });
  raiz.addEventListener('pointerdown', mexeu, { passive: true });
  mini.obs = new IntersectionObserver((entradas) => {
    for (const e of entradas) {
      if (e.isIntersecting) mini.visiveis.add(e.target);
      else { mini.visiveis.delete(e.target); miniaturaTalvezCancelar(e.target.dataset.mini); }
    }
    miniaturasAgendar(0);
  }, { root: raiz, rootMargin: '120px 0px' });
  // Cada vez que a lista é redesenhada (qualquer vista), procura as imagens novas.
  mini.mut = new MutationObserver(() => miniaturasAgendar(0, true));
  mini.mut.observe(raiz, { childList: true, subtree: true });
}

/** Procura as <img data-mini> novas: as já guardadas aparecem logo; as outras ficam à espera de estar à vista. */
function miniaturasProcurar() {
  if (!mini.raiz) return;
  for (const img of [...mini.visiveis]) if (!img.isConnected) mini.visiveis.delete(img);
  for (const img of [...mini.observadas]) if (!img.isConnected) { mini.obs.unobserve(img); mini.observadas.delete(img); }
  for (const img of mini.raiz.querySelectorAll('img[data-mini]')) {
    if (img._miniVista) continue;
    img._miniVista = true;
    const url = img.dataset.mini;
    if (mini.prontas.has(url)) { miniaturaMostrar(img, url); continue; }
    if (mini.semMini.has(url)) { miniaturaFalhou(img); continue; }
    mini.obs.observe(img);
    mini.observadas.add(img);
  }
  // Pedidos de imagens que já não existem (a lista mudou): cancela
  for (const url of [...mini.aCarregar.keys()]) miniaturaTalvezCancelar(url);
}

function miniaturasAgendar(ms, procurar) {
  if (procurar) mini.procurar = true;
  if (mini.temporizador) { if (ms > 0) return; clearTimeout(mini.temporizador); }
  mini.temporizador = setTimeout(miniaturasBombear, ms);
}

function painelOcupado() {
  const agora = Date.now();
  if (typeof apiPendentes !== 'undefined') for (const t of apiPendentes.values()) if (agora - t < 3000) return true;
  return false;
}

function miniaturasBombear() {
  mini.temporizador = 0;
  if (mini.procurar) { mini.procurar = false; miniaturasProcurar(); }
  if (document.hidden) return miniaturasAgendar(1000);
  const sossego = Date.now() - mini.ultimoMexer;
  if (sossego < MINI_SOSSEGO_MS) return miniaturasAgendar(MINI_SOSSEGO_MS - sossego + 10);
  if (painelOcupado()) return miniaturasAgendar(200);
  let falta = false;
  // Pela ordem em que aparecem (de cima para baixo)
  const candidatas = [...mini.visiveis].filter((img) => img.isConnected && img.dataset.mini && !mini.aCarregar.has(img.dataset.mini))
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
  for (const img of candidatas) {
    const url = img.dataset.mini;
    if (mini.aCarregar.has(url)) continue;
    const espera = mini.esperaAte.get(url) || 0;
    if (espera > Date.now()) { falta = true; continue; }
    if (mini.aCarregar.size >= MINI_SIMULTANEAS) { falta = true; break; }
    miniaturaCarregar(url);
  }
  if (falta) miniaturasAgendar(1000);
}

async function miniaturaCarregar(url) {
  const ctrl = new AbortController();
  mini.aCarregar.set(url, ctrl);
  try {
    const r = await fetch(url, { signal: ctrl.signal, priority: 'low', credentials: 'same-origin' });
    if (r.status === 503) { mini.esperaAte.set(url, Date.now() + 3000); return; } // agora não: volta a tentar se ainda estiver à vista
    if (!r.ok) { mini.semMini.add(url); miniaturaParaTodas(url, miniaturaFalhou); return; }
    const blob = await r.blob();
    const u = URL.createObjectURL(blob);
    mini.prontas.set(url, { u, b: blob.size });
    mini.bytes += blob.size;
    while (mini.bytes > MINI_CACHE_MAX && mini.prontas.size > 1) {
      const [k, v] = mini.prontas.entries().next().value;
      mini.prontas.delete(k); mini.bytes -= v.b;
      // Uma <img> que já a mostra continua a mostrá-la; se a lista for redesenhada, volta a vir (da cache do navegador).
      try { URL.revokeObjectURL(v.u); } catch {}
    }
    miniaturaParaTodas(url, (img) => miniaturaMostrar(img, url));
  } catch (e) {
    // Cancelada (deixou de estar à vista / mudou de pasta) ou erro de rede: fica o ícone, sem barulho
  } finally {
    if (mini.aCarregar.get(url) === ctrl) mini.aCarregar.delete(url);
    miniaturasAgendar(0);
  }
}

function miniaturaParaTodas(url, fn) {
  if (!mini.raiz) return;
  for (const img of mini.raiz.querySelectorAll('img[data-mini]')) if (img.dataset.mini === url) fn(img);
}
function miniaturaMostrar(img, url) {
  const p = mini.prontas.get(url);
  if (!p) return;
  mini.prontas.delete(url); mini.prontas.set(url, p); // LRU
  img.removeAttribute('data-mini');
  if (mini.obs) mini.obs.unobserve(img);
  mini.observadas.delete(img);
  mini.visiveis.delete(img);
  img.src = p.u; // dispara o onload da imagem (ex.: o fotograma do vídeo tapa o ícone)
}
function miniaturaFalhou(img) {
  img.removeAttribute('data-mini');
  if (mini.obs) mini.obs.unobserve(img);
  mini.observadas.delete(img);
  mini.visiveis.delete(img);
  img.dispatchEvent(new Event('error')); // corre o onerror da imagem (fica o ícone)
}

/** Cancela o pedido de `url` se nenhuma imagem com ele estiver à vista. */
function miniaturaTalvezCancelar(url) {
  const ctrl = url && mini.aCarregar.get(url);
  if (!ctrl) return;
  for (const img of mini.visiveis) if (img.isConnected && img.dataset.mini === url) return;
  mini.aCarregar.delete(url);
  ctrl.abort();
}

/** Mudou de pasta, página ou filtro: larga todas as miniaturas que estavam a caminho. */
function miniaturasLargar() {
  for (const ctrl of mini.aCarregar.values()) ctrl.abort();
  mini.aCarregar.clear();
  mini.visiveis.clear();
  mini.esperaAte.clear();
  // As imagens que continuarem na página voltam a ser vigiadas (o observador volta a dizer se estão à vista)
  for (const img of mini.observadas) { if (mini.obs) mini.obs.unobserve(img); img._miniVista = false; }
  mini.observadas.clear();
  miniaturasAgendar(0, true);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', miniaturasIniciar);
  else miniaturasIniciar();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) miniaturasAgendar(0, true); });
}
