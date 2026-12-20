/* Idioma do painel: português (PT e Brasil), inglês, chinês simplificado, espanhol, italiano,
 * indonésio e russo — as mesmas 8 línguas da app Android.
 * O código e o HTML ficam em português. Esta camada troca os textos visíveis pelos de
 * src/ui/idiomas/<língua>.json: nós de texto, title/placeholder/aria-label/alt, botões e as caixas
 * alert/confirm/prompt. Um MutationObserver apanha o que o painel desenha depois.
 * IDIOMA_PREF, IDIOMA e LOCALE vêm de src/ui/idioma-arranque.js (corre antes, numa <script> própria),
 * que também carrega o dicionário da língua escolhida (I18N_EXTRA, rota /_idioma/<língua>.js).
 * O inglês (I18N_EN) vem sempre na página: nas línguas que não sejam PT, o que ainda não tiver
 * tradução aparece em inglês (nunca em português). Em pt-BR, o dicionário só tem o que muda de PT-PT.
 * Chaves com {} são moldes (ex.: "A unidade {} já está em uso."); na tradução, {} segue a ordem
 * e {1}, {2}… escolhem o valor (para trocar a ordem ou repetir/omitir um).
 * O que tiver translate="no" (nomes de ficheiros e pastas) nunca é traduzido.
 * No HTML fixo (pagina.html), uma frase com partes realçadas leva data-tx: traduz-se inteira (ver misto()). */

const I18N = (function () {
  const EN = typeof I18N_EN === 'object' && I18N_EN ? I18N_EN : null;
  const EXTRA = typeof I18N_EXTRA === 'object' && I18N_EXTRA ? I18N_EXTRA : null;
  const ativo = IDIOMA === 'pt' ? null : IDIOMA === 'en' ? EN : IDIOMA === 'pt-BR' ? EXTRA
    : (EN || EXTRA) ? Object.assign({}, EN, EXTRA) : null;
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
        moldes.push({ re: new RegExp('^' + partes.join('([\\s\\S]+?)') + '$'), v, peso: k.length, forte: (k.replace(/\{\}/g, '').match(/\p{L}/gu) || []).length >= 10 });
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
  // Frase com partes realçadas (<b>, <a>, <code>…) num elemento com data-tx: a chave é a frase inteira,
  // com {} no lugar de cada elemento ("Carrega em {} e espera."). A tradução volta a arrumar os mesmos
  // elementos (com id, ligações…) na ordem dela; o texto de cada um traduz-se como chave própria.
  function misto(el) {
    if (el.__tx) return;
    el.__tx = true;
    const els = [];
    let chave = '';
    for (const k of el.childNodes) {
      if (k.nodeType === 3) chave += k.nodeValue;
      else if (k.nodeType === 1) { chave += '{}'; els.push(k); }
    }
    const v = frase(chave);
    if (v === norm(chave)) return;
    const frag = document.createDocumentFragment();
    const usados = new Set();
    let i = 0;
    for (const p of v.split(/(\{\d?\})/)) {
      const m = /^\{(\d?)\}$/.exec(p);
      if (m) {
        const e = m[1] ? els[Number(m[1]) - 1] : els[i++];
        if (e && !usados.has(e)) { usados.add(e); frag.appendChild(e); }
      } else if (p) {
        feitos.add(p);
        frag.appendChild(document.createTextNode(p));
      }
    }
    // Um elemento que a tradução não use fica no fim (escondido), para o código que o procura por id
    for (const e of els) if (!usados.has(e)) { e.style.display = 'none'; frag.appendChild(e); }
    el.textContent = '';
    el.appendChild(frag);
  }
  function percorrer(raiz) {
    if (!raiz) return;
    if (raiz.nodeType === 3) return noTexto(raiz);
    if (raiz.nodeType !== 1 && raiz.nodeType !== 11) return;
    if (raiz.nodeType === 1) {
      if (raiz.closest('[translate="no"]')) return;
      atributos(raiz);
      if (raiz.hasAttribute('data-tx')) misto(raiz);
    }
    const w = document.createTreeWalker(raiz, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeType === 1 && (n.getAttribute('translate') === 'no' || /^(SCRIPT|STYLE|TEXTAREA|CODE|PRE)$/.test(n.tagName))) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) noTexto(n); else { atributos(n); if (n.hasAttribute('data-tx')) misto(n); }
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
  // Texto de uma chave (frase em português) na língua do painel: a tradução, senão o inglês, senão a chave.
  function frase(chave) {
    // Texto em várias linhas (confirm/alert): cada linha é uma chave
    if (String(chave).trim().indexOf('\n') >= 0 && !(ativo && exatos.has(norm(chave)))) return String(chave).trim().split('\n').map(l => l.trim() ? frase(l) : l).join('\n');
    const k = norm(chave);
    if (!ativo) return k;
    const v = exatos.get(k);
    if (v !== undefined) return v;
    // pt-BR só tem o que muda de PT-PT: o resto troca por pedaços (ficheiro → arquivo…)
    if (IDIOMA === 'pt-BR') return traduzir(k);
    return EN && EN[k] !== undefined ? EN[k] : k;
  }
  function preencher(modelo, vals, fmt) {
    let i = 0;
    return modelo.replace(/\{(\d?)\}/g, (_, n) => { const v = n ? vals[Number(n) - 1] : vals[i++]; return v == null ? '' : fmt(v); });
  }
  // Mensagem do servidor (erro, aviso): frase inteira ou molde; senão, frase a frase
  // (o servidor junta frases com ' ', ex.: «A frase não abre… Confirma maiúsculas…»).
  function mensagem(s) {
    if (feitos.has(s)) return s;
    const r = traduzir(s, false);
    if (r !== s) return r;
    const frases = String(s).split(/(?<=[.!?…])\s+(?=[\p{Lu}«"(])/u);
    return frases.length > 1 ? frases.map(f => traduzir(f, false)).join(IDIOMA === 'zh' ? '' : ' ') : r;
  }
  // Um valor (nome de ficheiro, erro…) só se traduz por um molde com texto próprio que chegue
  // (nunca por «{} de {}»: «Fotos de casa.jpg» é um nome).
  const moldeForte = s => moldes.some(m => m.forte && m.re.test(norm(s)));
  // Valores que são mensagens conhecidas (ex.: erros do servidor) também se traduzem
  const valor = v => {
    if (typeof v !== 'string' || !ativo) return String(v);
    if (exatos.has(norm(v))) return exatos.get(norm(v));
    if (IDIOMA === 'pt-BR') return v;
    const frases = norm(v).split(/(?<=[.!?…])\s+(?=[\p{Lu}«"(])/u);
    return frases.every(f => exatos.has(f) || moldeForte(f)) ? mensagem(v) : v;
  };
  function t(chave, vals) {
    // Sem valores e sem chave exata: mensagem de fora (ex.: erro do servidor), traduzida por molde
    if (!vals.length && ativo && IDIOMA !== 'pt-BR' && !exatos.has(norm(chave)) && String(chave).indexOf('\n') < 0) return feito(mensagem(chave));
    const m = /^(\s*)[\s\S]*?(\s*)$/.exec(String(chave));
    return feito(m[1] + preencher(frase(chave), vals, valor) + m[2]);
  }
  const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function tH(chave, vals) {
    // Em HTML: o texto da tradução é escapado; os valores já vêm escapados pelo código que os passa
    const m = /^(\s*)[\s\S]*?(\s*)$/.exec(String(chave));
    const modelo = escH(frase(chave));
    let i = 0;
    return m[1] + modelo.replace(/\{(\d?)\}/g, (_, n) => { const v = n ? vals[Number(n) - 1] : vals[i++]; return v == null ? '' : String(v); }) + m[2];
  }
  function feito(s) { if (ativo && feitos.size < 50000) feitos.add(s); return s; }
  return { ativo: !!ativo, traduzir, iniciar, t, tH };
})();
/** Texto visível do painel: tx('Frase em português com {} no lugar dos valores', valor1, valor2…).
 *  A frase é a chave de src/ui/idiomas/<língua>.json; tests/textos-visiveis.test.js garante que
 *  todas existem nas 8 línguas e que não há texto visível fora de tx(). Para HTML, txH() (escapa a tradução). */
function tx(chave, ...vals) { return I18N.t(chave, vals); }
function txH(chave, ...vals) { return I18N.tH(chave, vals); }
function i18n(s) { return I18N.traduzir(s); }
async function mudarIdioma(v) {
  try { localStorage.setItem('tdd_idioma', v); } catch {}
  // O servidor guarda-o também, para o ícone da bandeja falar o mesmo idioma.
  try { await api('/_api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idioma: v }) }); } catch {}
  location.reload();
}
I18N.iniciar();
(function () { const sel = document.getElementById('selIdioma'); if (sel) sel.value = IDIOMA_PREF; })();
