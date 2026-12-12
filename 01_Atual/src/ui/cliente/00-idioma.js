/* Idioma do painel (português / inglês / chinês simplificado).
 * O código e o HTML ficam em português. Em inglês, esta camada troca os textos
 * visíveis pelos de src/ui/idiomas/en.json ou zh.json (I18N_EN / I18N_ZH, postos aqui pelo ui.js):
 * nós de texto, title/placeholder/aria-label/alt, botões e as caixas
 * alert/confirm/prompt. Um MutationObserver apanha o que o painel desenha depois.
 * Chaves com {} são moldes (ex.: "A unidade {} já está em uso."); na tradução, {} segue a ordem
 * e {1}, {2}… escolhem o valor (para trocar a ordem ou repetir/omitir um).
 * O que tiver translate="no" (nomes de ficheiros e pastas) nunca é traduzido.
 * Preferência: localStorage tdd_idioma = auto | pt | en | zh (auto segue o navegador).
 * Em chinês, o que ainda não tiver tradução em zh.json aparece em inglês (nunca em português). */
const IDIOMA_PREF = (function () { try { return localStorage.getItem('tdd_idioma') || 'auto'; } catch { return 'auto'; } })();
const IDIOMA = (function () {
  if (IDIOMA_PREF === 'pt' || IDIOMA_PREF === 'en' || IDIOMA_PREF === 'zh') return IDIOMA_PREF;
  const l = (navigator.languages && navigator.languages[0]) || navigator.language || 'pt';
  return /^pt\b/i.test(l) ? 'pt' : /^zh\b/i.test(l) ? 'zh' : 'en';
})();
const LOCALE = IDIOMA === 'en' ? 'en-GB' : IDIOMA === 'zh' ? 'zh-CN' : 'pt-PT';
document.documentElement.lang = IDIOMA === 'zh' ? 'zh-CN' : IDIOMA;

const I18N = (function () {
  const EN = typeof I18N_EN === 'object' && I18N_EN ? I18N_EN : null;
  const ZH = typeof I18N_ZH === 'object' && I18N_ZH ? I18N_ZH : null;
  const ativo = IDIOMA === 'en' ? EN : IDIOMA === 'zh' && (EN || ZH) ? Object.assign({}, EN, ZH) : null;
  const exatos = new Map();
  const moldes = [];
  const soltos = [];
  const feitos = new Set();
  const cache = new Map();
  let reSoltos = null;
  const norm = s => String(s).replace(/\s+/g, ' ').trim();
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const letra = /[\p{L}\p{N}]/u;
  if (ativo) {
    for (const k of Object.keys(ativo)) {
      const v = ativo[k];
      exatos.set(k, v);
      feitos.add(v);
      if (k.indexOf('{}') >= 0) {
        const partes = k.split('{}').map(escRe);
        moldes.push({ re: new RegExp('^' + partes.join('([\\s\\S]+?)') + '$'), v, peso: k.length });
      } else if (k.length >= 2) {
        soltos.push(k);
      }
    }
    moldes.sort((a, b) => b.peso - a.peso);
    soltos.sort((a, b) => b.length - a.length);
  }
  function porMolde(s) {
    for (const m of moldes) {
      const r = m.re.exec(s);
      if (r) {
        // O que entra no {} fica como está (nomes), salvo se for uma frase conhecida (ex.: «concluída»)
        let i = 1;
        return m.v.replace(/\{(\d?)\}/g, (_, n) => { const g = n ? r[Number(n)] : r[i++]; const t = exatos.get(norm(g)); return t === undefined ? g : g.replace(norm(g), t); });
      }
    }
    return null;
  }
  function porPedacos(s) {
    if (!soltos.length) return s;
    if (!reSoltos) {
      reSoltos = new RegExp(soltos.map(k => (letra.test(k[0]) ? '(?<![\\p{L}\\p{N}])' : '') + escRe(k) + (letra.test(k[k.length - 1]) ? '(?![\\p{L}\\p{N}])' : '')).join('|'), 'gu');
    }
    return s.replace(reSoltos, m => exatos.get(m) || m);
  }
  // Traduz um texto; com pedacos=false só aceita frases inteiras ou moldes.
  function traduzir(texto, pedacos) {
    if (!ativo || texto == null) return texto;
    const s = String(texto);
    if (!/[A-Za-zÀ-ÿ]/.test(s) || feitos.has(s)) return s;
    const chave = (pedacos === false ? '1' : '0') + s;
    if (cache.has(chave)) return cache.get(chave);
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    const meio = norm(m[2]);
    let r = exatos.get(meio);
    if (r === undefined) r = porMolde(meio);
    if (r == null && m[2].indexOf('\n') >= 0) {
      // texto em várias linhas (confirm/alert): traduz linha a linha
      r = m[2].split('\n').map(l => traduzir(l, pedacos)).join('\n');
    }
    if (r == null) r = pedacos === false ? meio : porPedacos(meio);
    const out = r === meio ? s : m[1] + r + m[3];
    feitos.add(out);
    if (cache.size > 5000) cache.clear();
    cache.set(chave, out);
    return out;
  }
  const SALTAR = 'script,style,textarea,code,pre,[translate="no"],[contenteditable="true"],[contenteditable=""]';
  const ATRIBUTOS = ['title', 'placeholder', 'aria-label', 'alt'];
  function noTexto(n) {
    const v = n.nodeValue;
    if (!v || feitos.has(v)) return;
    const pai = n.parentElement;
    if (!pai || pai.closest(SALTAR)) return;
    const r = traduzir(v);
    if (r !== v) n.nodeValue = r;
  }
  function atributos(el) {
    if (el.closest('[translate="no"]')) return;
    const comNome = el.hasAttribute('data-path') || el.classList.contains('c-nome') || el.classList.contains('card-name');
    for (const a of ATRIBUTOS) {
      if (a === 'title' && comNome) continue;
      const v = el.getAttribute(a);
      if (v && !feitos.has(v)) {
        const r = traduzir(v, false);
        if (r !== v) el.setAttribute(a, r);
      }
    }
    if (el.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type) && el.value) {
      const r = traduzir(el.value, false);
      if (r !== el.value) el.value = r;
    }
  }
  function percorrer(raiz) {
    if (!raiz) return;
    if (raiz.nodeType === 3) return noTexto(raiz);
    if (raiz.nodeType !== 1 && raiz.nodeType !== 11) return;
    if (raiz.nodeType === 1) {
      if (raiz.closest('[translate="no"]')) return;
      atributos(raiz);
    }
    const w = document.createTreeWalker(raiz, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeType === 1 && (n.getAttribute('translate') === 'no' || /^(SCRIPT|STYLE|TEXTAREA|CODE|PRE)$/.test(n.tagName))) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) noTexto(n); else atributos(n);
    }
  }
  function iniciar() {
    if (!ativo) return;
    percorrer(document.body);
    new MutationObserver(lista => {
      for (const m of lista) {
        if (m.type === 'childList') m.addedNodes.forEach(percorrer);
        else if (m.type === 'characterData') noTexto(m.target);
        else if (m.type === 'attributes' && m.target.nodeType === 1) atributos(m.target);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATRIBUTOS });
    const _alert = window.alert.bind(window), _confirm = window.confirm.bind(window), _prompt = window.prompt.bind(window);
    window.alert = msg => _alert(traduzir(msg));
    window.confirm = msg => _confirm(traduzir(msg));
    window.prompt = (msg, def) => _prompt(traduzir(msg), def == null ? def : traduzir(def, false));
  }
  return { ativo: !!ativo, traduzir, iniciar };
})();
function i18n(s) { return I18N.traduzir(s); }
async function mudarIdioma(v) {
  try { localStorage.setItem('tdd_idioma', v); } catch {}
  // O servidor guarda-o também, para o ícone da bandeja falar o mesmo idioma.
  try { await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idioma: v }) }); } catch {}
  location.reload();
}
I18N.iniciar();
(function () { const sel = document.getElementById('selIdioma'); if (sel) sel.value = IDIOMA_PREF; })();
