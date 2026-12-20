'use strict';
// Guarda das traduções do painel (pedido do Bruno, 20/12): todo o texto visível de src/ui/cliente/*.js
// passa por tx('Frase em português com {} nos valores', …) ou txH(…) (em HTML), e cada frase usada
// existe em TODOS os dicionários de src/ui/idiomas/. Assim uma frase nova sem tradução, ou montada
// aos pedaços ('Disco «' + nome + '» separado'), é apanhada aqui e não pelos utilizadores.
// O analisador lê o código (textos '…', "…", `…${}…` e o HTML lá dentro) e ignora o que é dado:
// comparações, chaves de objetos, pedidos ao servidor, registos da consola, nomes com translate="no".
const assert = require('assert');
const fs = require('fs');
const path = require('path');

/* ---------------- Analisador ---------------- */
// Analisador de texto visível em código JavaScript (painel do Teldra).
// tokens(src): pedaços do código (nomes, números, sinais, textos '…' "…" e modelos `…${}…`, regex).
// Os modelos guardam as partes de texto e, para cada ${…}, os pedaços lá de dentro (subs).

const SINAIS = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];
const PALAVRAS_ANTES_DE_REGEX = /^(return|typeof|case|in|of|new|delete|void|throw|else|do|yield|await|instanceof)$/;

function tokens(src, ini = 0, fecho = null) {
  const out = [];
  let i = ini;
  const n = src.length;
  const ehId = (c) => /[\p{L}\p{N}_$]/u.test(c);
  const ultimo = () => out[out.length - 1];
  function podeSerRegex() {
    const u = ultimo();
    if (!u) return true;
    if (u.k === 'id') return PALAVRAS_ANTES_DE_REGEX.test(u.v);
    if (u.k === 'num' || u.k === 's' || u.k === 't' || u.k === 're') return false;
    return !(u.v === ')' || u.v === ']' || u.v === '}');
  }
  let prof = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const f = src.indexOf('*/', i + 2); i = f < 0 ? n : f + 2; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'" || c === '"') {
      const a = i; i++;
      let raw = '';
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') { raw += src.slice(i, i + 2); i += 2; continue; }
        raw += src[i]; i++;
      }
      i++;
      out.push({ k: 's', ini: a, fim: i, q: c, partes: [raw], subs: [] });
      continue;
    }
    if (c === '`') {
      const a = i; i++;
      const partes = [''];
      const subs = [];
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') { partes[partes.length - 1] += src.slice(i, i + 2); i += 2; continue; }
        if (src[i] === '$' && src[i + 1] === '{') {
          const r = tokens(src, i + 2, '}');
          subs.push({ ini: i + 2, fim: r.fim, toks: r.toks });
          i = r.fim + 1;
          partes.push('');
          continue;
        }
        partes[partes.length - 1] += src[i]; i++;
      }
      i++;
      out.push({ k: 't', ini: a, fim: i, partes, subs });
      continue;
    }
    if (c === '/' && podeSerRegex()) {
      const a = i; i++;
      let classe = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') classe = true; else if (src[i] === ']') classe = false;
        else if ((src[i] === '/' && !classe) || src[i] === '\n') break;
        i++;
      }
      i++;
      while (i < n && /[a-z]/.test(src[i])) i++;
      out.push({ k: 're', ini: a, fim: i, v: src.slice(a, i) });
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) {
      let j = i + 1; while (j < n && /[\w.]/.test(src[j])) j++;
      out.push({ k: 'num', ini: i, fim: j, v: src.slice(i, j) }); i = j; continue;
    }
    if (ehId(c)) {
      let j = i; while (j < n && ehId(src[j])) j++;
      out.push({ k: 'id', ini: i, fim: j, v: src.slice(i, j) }); i = j; continue;
    }
    if (fecho && c === '}' && prof === 0) return { toks: out, fim: i };
    if (c === '{') prof++;
    if (c === '}') prof--;
    const s = SINAIS.find((x) => src.startsWith(x, i)) || c;
    out.push({ k: 'p', ini: i, fim: i + s.length, v: s });
    i += s.length;
  }
  return fecho ? { toks: out, fim: i } : out;
}

// Valor de um texto '…' (com as sequências \n, \' … resolvidas)
function cozer(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e.length > 1) return String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ''), 16));
    if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', b: '\b', 0: '\0' }[e] ?? (e === '\n' ? '' : e);
  });
}

const PT_LETRAS = /[ãõçáéíóúâêôàÃÕÇÁÉÍÓÚÂÊÔÀ]/;
const PT_PALAVRAS = /(^|[^\p{L}])(de|do|da|dos|das|não|para|com|um|uma|em|no|na|ao|os|as|é|está|ficheiros?|pastas?|discos?|itens|partes|mensage(m|ns)|erros?|minutos?|segundos?|horas?|dias?|ligar|abrir|guardar|apagar|enviar|tem|ser|já|ou|se|que|por|mais|sem|este|esta|isto)(?![\p{L}])/iu;
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

/** É texto para pessoas (e não nome de classe, rota, código…)? `dic` = en.json (chaves PT). */
function pareceTexto(s, dic) {
  const t = norm(s);
  const semMoldes = t.replace(/\{\d?\}/g, ' ').trim();
  if (!/\p{L}{2}/u.test(semMoldes)) return false;
  if (/^[\w.-]+\.(js|css|json|html|png|svg|mp4|mkv|srt|vtt|exe|deb|txt|log)$/i.test(t)) return false;
  if (/^(https?:|data:|tdd_|_api)/.test(t) || /^[#./][\w\-/.#:]*$/.test(t)) return false; // endereços, rotas, seletores
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(t)) return false; // classes e ids (no-painel, com-selecao)
  if (/=|;(?!\s)|\(\)|\bfunction\b|^\w+\((?!(s|ns|es)\))/.test(t)) return false;
  if (dic && (t in dic) && (/\s/.test(semMoldes) || /[^\p{L}\p{N}\s]/u.test(t) || /^\p{Lu}/u.test(t) || PT_LETRAS.test(t))) return true;
  if (/^\p{L}{3,}\((s|ns|es)\)/u.test(semMoldes)) return true; // «Copiado(s)», «ficheiro(s)»
  if (!/\s/.test(semMoldes) && /^\s|\s$/.test(s) && PT_PALAVRAS.test(semMoldes)) return true; // ' itens', ' ficheiros' colados a números
  if (!/\s/.test(semMoldes)) return /^\p{Lu}\p{Ll}+[:…]?$/u.test(semMoldes) && (PT_LETRAS.test(t) || /[:…]$/.test(semMoldes) || !!(dic && dic[t] && dic[t] !== t));
  return PT_LETRAS.test(t) || PT_PALAVRAS.test(semMoldes) || /\p{L}\((s|ns|es)\)/u.test(t) || /^\p{Lu}\p{Ll}+\s+\p{Ll}{2,}/u.test(semMoldes.replace(/^[^\p{L}]+/u, ''));
}

const ATRIBUTOS_VISIVEIS = /^(title|placeholder|aria-label|alt)$/i;
/** Pedaços de texto visível de um texto/modelo com HTML: [{texto, ini, fim, attr}] no texto «bruto»
 *  (as partes juntas por \u0000 no lugar de cada ${…}). Sem HTML: o texto todo. */
function pedacosHtml(bruto) {
  if (!/<[a-zA-Z/!]/.test(bruto)) return [{ texto: bruto, ini: 0, fim: bruto.length, attr: false }];
  const res = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>|<!--[\s\S]*?-->/g;
  let ult = 0;
  let semTraduzir = 0; // dentro de translate="no", <script>, <style>
  const pilha = [];
  let m;
  while ((m = re.exec(bruto))) {
    if (m.index > ult && !semTraduzir) res.push({ texto: bruto.slice(ult, m.index), ini: ult, fim: m.index, attr: false });
    ult = re.lastIndex;
    if (!m[2]) continue;
    const fechar = !!m[1];
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (!fechar) {
      const no = /translate=\\?["']no/.test(attrs) || tag === 'script' || tag === 'style' || tag === 'textarea' || tag === 'code' || tag === 'pre';
      if (!semTraduzir) {
        const base = m.index + 1 + m[2].length;
        for (const a of attrs.matchAll(/([\w-]+)=(\\?["'])([\s\S]*?)\2/g)) {
          if (!ATRIBUTOS_VISIVEIS.test(a[1])) continue;
          const ini = base + a.index + a[1].length + 1 + a[2].length;
          res.push({ texto: a[3], ini, fim: ini + a[3].length, attr: true });
        }
      }
      const vazio = /\/\s*$/.test(attrs) || /^(br|hr|img|input|meta|link|wbr|source|track)$/.test(tag);
      if (!vazio) { pilha.push({ tag, no }); if (no) semTraduzir++; }
    } else {
      for (let k = pilha.length - 1; k >= 0; k--) {
        if (pilha[k].tag === tag) { const [x] = pilha.splice(k, 1); if (x.no) semTraduzir--; break; }
      }
    }
  }
  if (ult < bruto.length && !semTraduzir) res.push({ texto: bruto.slice(ult), ini: ult, fim: bruto.length, attr: false });
  return res;
}

function textoLegivel(pedaco) {
  return cozer(pedaco).replace(/\u0000/g, '{}').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

const INLINE = /^(b|i|a|code|strong|em|kbd|span|u|small|sup|sub|br|img)$/;
/** Texto visível de pagina.html: [{texto, tipo}] com tipo 'texto' (nó de texto), 'attr', 'frase' (elemento com
 *  data-tx: a frase inteira, {} por cada elemento lá dentro) ou 'partida' (frase com partes realçadas sem data-tx). */
function frasesPagina(html) {
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  const res = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  const pilha = [{ tag: '#raiz', kids: [], no: false, tx: false }];
  const fechar = (x) => {
    const temTexto = x.kids.some((k) => k.t && /\p{L}{2}/u.test(k.t));
    const temEl = x.kids.some((k) => k.el);
    const chave = norm(x.kids.map((k) => (k.el ? '{}' : k.t)).join(''));
    if (x.no) return;
    if (x.tx) return res.push({ texto: chave, tipo: 'frase' });
    if (temTexto && temEl && x.kids.every((k) => !k.el || INLINE.test(k.el))) res.push({ texto: chave, tipo: 'partida', pedacos: x.kids.filter((k) => k.t).map((k) => norm(k.t)) });
    else for (const k of x.kids) if (k.t && norm(k.t)) res.push({ texto: norm(k.t), tipo: 'texto' });
  };
  let ult = 0, m;
  while ((m = re.exec(html))) {
    const topo = pilha[pilha.length - 1];
    if (m.index > ult) topo.kids.push({ t: html.slice(ult, m.index).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"') });
    ult = re.lastIndex;
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (m[1]) {
      for (let k = pilha.length - 1; k > 0; k--) if (pilha[k].tag === tag) { const fora = pilha.splice(k); fora.reverse().forEach(fechar); break; }
      continue;
    }
    topo.kids.push({ el: tag });
    const no = topo.no || /translate="no"/.test(attrs) || /^(script|style|textarea|code|pre)$/.test(tag);
    if (!no) for (const a of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) if (ATRIBUTOS_VISIVEIS.test(a[1]) && norm(a[2])) res.push({ texto: norm(a[2]), tipo: 'attr' });
    if (/^(br|hr|img|input|meta|link|wbr|source|track)$/.test(tag) || /\/\s*$/.test(attrs)) continue;
    if (/^(script|style)$/.test(tag)) { const fim = html.indexOf('</' + tag, re.lastIndex); re.lastIndex = ult = fim; }
    pilha.push({ tag, kids: [], no, tx: /(^|\s)data-tx(\s|=|$)/.test(attrs) });
  }
  pilha.splice(1).reverse().forEach(fechar);
  return res;
}

// Mensagens do servidor que chegam ao painel: 1.º argumento de new Error()/erroCanal(), frasesErro.push(…)
// e o valor de { erro: …, error: …, mensagem: …, motivo: … }. Modelo com {} no lugar de cada ${…}.
const ERROS = /^(Error|TypeError|RangeError|erroCanal)$/;
const CHAVES_MSG = /^(erro|error|mensagem|message|motivo|aviso|detalhe)$/;
function contextoServidor(toks, k) {
  let prof = 0, primeiro = true;
  for (let j = k - 1; j >= 0; j--) {
    const x = toks[j];
    if (x.k !== 'p') continue;
    if (x.v === ')' || x.v === ']' || x.v === '}') { prof++; continue; }
    if (prof > 0) { if (x.v === '(' || x.v === '[' || x.v === '{') prof--; continue; }
    if (x.v === '(') {
      const f = toks[j - 1];
      if (f && f.k === 'id' && ERROS.test(f.v)) return primeiro ? f.v : null;
      if (f && f.k === 'id' && f.v === 'push' && toks[j - 3] && toks[j - 3].v === 'frasesErro') return 'frasesErro';
      if (f && f.k === 'id') return null;
      continue; // agrupamento ( … )
    }
    if (x.v === ',') { primeiro = false; if (j < k - 1) return null; continue; }
    if (x.v === ':') {
      const f = toks[j - 1], a = toks[j - 2];
      if (f && f.k === 'id' && CHAVES_MSG.test(f.v) && a && a.k === 'p' && (a.v === '{' || a.v === ',')) return f.v + ':';
      continue; // ternário
    }
    if (x.v === '?' || x.v === '+' || x.v === '||' || x.v === '??') continue;
    return null;
  }
  return null;
}
function mensagensServidor(src) {
  const res = [];
  const andar = (toks) => {
    for (let k = 0; k < toks.length; k++) {
      const tk = toks[k];
      if (tk.k === 't') for (const s of tk.subs) andar(s.toks);
      if (tk.k !== 's' && tk.k !== 't') continue;
      const ctx = contextoServidor(toks, k);
      if (!ctx) continue;
      let m = cozer(tk.partes[0]);
      for (let i = 1; i < tk.partes.length; i++) m += (/\b(TELDRA_NOME|APP_NOME)\b/.test(src.slice(tk.subs[i - 1].ini, tk.subs[i - 1].fim)) ? 'Teldra' : '{}') + cozer(tk.partes[i]);
      res.push({ texto: norm(m), contexto: ctx, linha: src.slice(0, tk.ini).split('\n').length });
    }
  };
  andar(tokens(src));
  return res;
}
const FRASES = /(?<=[.!?…])\s+(?=[\p{Lu}«"(])/u;

const FUNCOES_T = /^(tx|txH|i18n)$/;
// Contextos onde um texto é dado e não é mostrado (comparações, chaves, pedidos ao servidor, registos)
const METODOS_DADO = /^(includes|startsWith|endsWith|indexOf|lastIndexOf|test|match|replace|replaceAll|split|getItem|setItem|removeItem|querySelector|querySelectorAll|getElementById|closest|matches|log|warn|error|info|debug|add|remove|toggle|contains|has|get|set|delete|api|fetch|RegExp|postMessage|dispatchEvent|addEventListener|createElement|setAttribute|getAttribute)$/;

/**
 * Todos os textos visíveis do código, com o sítio e se estão dentro de t('…')/tH('…').
 * Devolve [{texto, ini, fim, emT, tok, contexto}], percorrendo também o que está dentro de ${…}.
 */
function textosVisiveis(src, dic) {
  const res = [];
  function andar(toks) {
    for (let k = 0; k < toks.length; k++) {
      const tk = toks[k];
      if (tk.k === 't') for (const s of tk.subs) andar(s.toks);
      if (tk.k !== 's' && tk.k !== 't') continue;
      const ctx = contexto(toks, k);
      if (ctx === 'dado') continue;
      const bruto = tk.partes.join('\u0000');
      for (const p of pedacosHtml(bruto)) {
        const texto = textoLegivel(p.texto);
        if (!pareceTexto(texto, dic)) continue;
        res.push({ texto: norm(texto), emT: ctx === 't', tok: tk, contexto: ctx, attr: p.attr });
      }
    }
  }
  andar(tokens(src));
  return res;
}

// 't' = primeiro argumento de t()/tH()/i18n(); 'dado' = comparação, chave, pedido…; 'livre' = o resto
function contexto(toks, k) {
  const ant = toks[k - 1];
  const seg = toks[k + 1];
  if (ant && ant.k === 'p' && /^(===|!==|==|!=)$/.test(ant.v)) return 'dado';
  if (seg && seg.k === 'p' && /^(===|!==|==|!=)$/.test(seg.v)) return 'dado';
  if (ant && ant.k === 'id' && ant.v === 'case') return 'dado';
  if (seg && seg.k === 'p' && seg.v === ':' && ant && ant.k === 'p' && (ant.v === '{' || ant.v === ',')) return 'dado'; // chave de objeto
  if (seg && seg.k === 'id' && seg.v === 'in') return 'dado';
  // Subir pelos parênteses até à chamada que contém o texto
  let prof = 0;
  let primeiroArg = true;
  for (let j = k - 1; j >= 0; j--) {
    const x = toks[j];
    if (x.k !== 'p') continue;
    if (x.v === ')' || x.v === ']' || x.v === '}') { prof++; continue; }
    if (x.v === '(' || x.v === '[' || x.v === '{') {
      if (prof > 0) { prof--; continue; }
      if (x.v !== '(') { primeiroArg = true; continue; } // objeto ou lista: ver a chamada que o recebe
      const f = toks[j - 1];
      if (f && f.k === 'id') {
        if (FUNCOES_T.test(f.v) && !(toks[j - 2] && toks[j - 2].k === 'p' && toks[j - 2].v === '.')) return primeiroArg ? 't' : 'livre';
        if (METODOS_DADO.test(f.v)) return 'dado';
        if (f.v === 'console') return 'dado';
      }
      // chamadas dentro de ( … ) normais: continuar a subir só se for um agrupamento
      if (f && (f.k === 'id' || (f.k === 'p' && (f.v === ')' || f.v === ']')))) return 'livre';
      continue;
    }
    if (prof === 0 && x.v === ',') primeiroArg = false;
    if (prof === 0 && (x.v === ';' || x.v === '=' || x.v === '=>')) return 'livre';
  }
  return 'livre';
}


/** Chamadas tx('…')/txH('…') com a frase escrita no código: [{chave, nArgs, ficheiro}] */
function chamadasT(src) {
  const res = [];
  (function andar(toks) {
    for (let k = 0; k < toks.length; k++) {
      const x = toks[k];
      if (x.k === 't') x.subs.forEach((s) => andar(s.toks));
      if (!(x.k === 'id' && FUNCOES_T.test(x.v) && x.v !== 'i18n')) continue;
      if (toks[k - 1] && toks[k - 1].k === 'p' && (toks[k - 1].v === '.' || toks[k - 1].v === 'function')) continue;
      if (toks[k - 1] && toks[k - 1].k === 'id' && toks[k - 1].v === 'function') continue;
      if (!(toks[k + 1] && toks[k + 1].v === '(')) continue;
      const a = toks[k + 2];
      if (!a || !(a.k === 's' || (a.k === 't' && !a.subs.length))) continue;
      // contar os argumentos (vírgulas ao nível da chamada)
      let prof = 0, n = 0;
      for (let j = k + 2; j < toks.length; j++) {
        const y = toks[j];
        if (y.k !== 'p') continue;
        if (y.v === '(' || y.v === '[' || y.v === '{') prof++;
        else if (y.v === ')' || y.v === ']' || y.v === '}') { if (prof === 0) break; prof--; }
        else if (y.v === ',' && prof === 0) n++;
      }
      res.push({ chave: cozer(a.partes[0]), nArgs: n });
    }
  })(tokens(src));
  return res;
}
// Linhas com texto (as que são só {} ou pontuação não precisam de tradução)
const linhasDaChave = (c) => String(c).trim().split('\n').map(norm).filter((l) => /\p{L}/u.test(l.replace(/\{\d?\}/g, '')));
function nMoldes(c) {
  const idx = [...c.matchAll(/\{(\d?)\}/g)].map((m) => m[1]);
  return idx.some(Boolean) ? Math.max(...idx.map(Number)) : idx.length;
}

/** tx()/txH() em português, para os testes que correm pedaços do painel num vm sem cliente/00-idioma.js:
 *  vm.runInContext(require('./textos-visiveis.test.js').TX_PT, ctx) */
const TX_PT = `
function __preencher(m, vals) { var i = 0; return m.replace(/\\{(\\d?)\\}/g, function (_, n) { var v = n ? vals[Number(n) - 1] : vals[i++]; return v == null ? '' : String(v); }); }
function tx(chave) { return __preencher(String(chave), [].slice.call(arguments, 1)); }
function txH(chave) { var e = String(chave).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); return __preencher(e, [].slice.call(arguments, 1)); }
`;

module.exports = { TX_PT, frasesPagina, mensagensServidor, tokens, cozer, pareceTexto, pedacosHtml, textoLegivel, textosVisiveis, contexto, chamadasT, norm };

if (require.main === module) {
  const UI = path.join(__dirname, '..', 'src', 'ui');
  const PASTA = path.join(UI, 'cliente');
  const ler = (l) => JSON.parse(fs.readFileSync(path.join(UI, 'idiomas', l + '.json'), 'utf8'));
  const en = ler('en');
  const COMPLETAS = ['zh', 'es', 'it', 'id', 'ru'];
  const dic = Object.fromEntries(COMPLETAS.map((l) => [l, ler(l)]));
  const ficheiros = fs.readdirSync(PASTA).filter((f) => /^\d+-.+\.js$/.test(f) && f !== '00-idioma.js').sort();
  let falhas = 0;
  const caso = (nome, fn) => { try { fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message.split('\n').join('\n    ')); } };

  caso('Nenhum texto visível do painel fora de tx()/txH()', () => {
    const fora = [];
    for (const f of ficheiros) {
      const src = fs.readFileSync(path.join(PASTA, f), 'utf8');
      for (const r of textosVisiveis(src, en)) if (!r.emT) fora.push(f + ': «' + r.texto.slice(0, 100) + '»');
    }
    assert.deepStrictEqual(fora, [], 'Texto à vista sem tradução: usa tx(\'Frase com {}\', valor) (ou txH em HTML)');
  });

  caso('Cada frase de tx()/txH() existe em en.json, zh, es, it, id e ru', () => {
    const faltam = [];
    for (const f of ficheiros) {
      const src = fs.readFileSync(path.join(PASTA, f), 'utf8');
      for (const c of chamadasT(src)) {
        const inteira = norm(c.chave);
        if (inteira in en && COMPLETAS.every((l) => inteira in dic[l])) continue; // frase de várias linhas, inteira
        for (const linha of linhasDaChave(c.chave)) {
          const sem = [['en', en], ...COMPLETAS.map((l) => [l, dic[l]])].filter(([, d]) => !(linha in d)).map(([l]) => l);
          if (sem.length) faltam.push(f + ': «' + linha.slice(0, 100) + '» (falta em ' + sem.join(', ') + ')');
        }
      }
    }
    assert.deepStrictEqual([...new Set(faltam)], [], 'Frase sem tradução em src/ui/idiomas/');
  });

  caso('tx()/txH(): um valor por cada {} da frase', () => {
    const erradas = [];
    for (const f of ficheiros) {
      const src = fs.readFileSync(path.join(PASTA, f), 'utf8');
      for (const c of chamadasT(src)) {
        if (nMoldes(c.chave) !== c.nArgs) erradas.push(f + ': «' + norm(c.chave).slice(0, 80) + '» tem ' + nMoldes(c.chave) + ' {} e ' + c.nArgs + ' valor(es)');
      }
    }
    assert.deepStrictEqual(erradas, []);
  });

  caso('pagina.html: frases com partes realçadas levam data-tx e todo o texto fixo existe nas 8 línguas', () => {
    const html = fs.readFileSync(path.join(UI, 'pagina.html'), 'utf8');
    const partidas = [], faltam = [];
    for (const r of frasesPagina(html)) {
      if (r.tipo === 'partida') {
        if (r.pedacos.some((p) => pareceTexto(p, en))) partidas.push('«' + r.texto.slice(0, 90) + '»');
        continue;
      }
      if (r.tipo !== 'frase' && !pareceTexto(r.texto, en)) continue;
      const sem = [['en', en], ...COMPLETAS.map((l) => [l, dic[l]])].filter(([, d]) => !(r.texto in d) && !(r.texto.replace(/\{\{APP_NOME\}\}/g, 'Teldra') in d)).map(([l]) => l);
      if (sem.length) faltam.push('«' + r.texto.slice(0, 90) + '» (falta em ' + sem.join(', ') + ')');
    }
    assert.deepStrictEqual(partidas, [], 'Frase partida por <b>/<a>/<code>: põe data-tx no elemento (a chave é a frase com {} no lugar de cada um)');
    assert.deepStrictEqual([...new Set(faltam)], [], 'Texto de pagina.html sem tradução em src/ui/idiomas/');
  });

  caso('Mensagens do servidor (erros e avisos que o painel mostra) existem nas 8 línguas', () => {
    const RAIZ = path.join(__dirname, '..');
    const fontes = ['server.js', ...fs.readdirSync(path.join(RAIZ, 'src')).filter((f) => f.endsWith('.js') && !/^(ui|idiomas)\.js$/.test(f)).map((f) => 'src/' + f)];
    const faltam = [];
    for (const f of fontes) {
      for (const r of mensagensServidor(fs.readFileSync(path.join(RAIZ, f), 'utf8'))) {
        if (f === 'src/canais.js' && r.contexto === 'aviso:') continue; // aviso no próprio canal do Telegram, já nas 8 línguas (LINGUAS)
        // Só texto português para pessoas (há erros técnicos em inglês, que ficam como estão)
        if (!pareceTexto(r.texto, en) || !(PT_LETRAS.test(r.texto) || PT_PALAVRAS.test(r.texto.replace(/\{\}/g, ' ')))) continue;
        const dics = [['en', en], ...COMPLETAS.map((l) => [l, dic[l]])];
        const tem = (d, t) => t in d || t.replace(/\{\}/g, 'Teldra') in d;
        const sem = dics.filter(([, d]) => !tem(d, r.texto) && !r.texto.split(FRASES).every((x) => tem(d, x))).map(([l]) => l);
        if (sem.length) faltam.push(f + ':' + r.linha + ' «' + r.texto.slice(0, 100) + '» (falta em ' + sem.join(', ') + ')');
      }
    }
    assert.deepStrictEqual(faltam, [], 'Mensagem do servidor sem tradução em src/ui/idiomas/ (chave = a frase, com {} no lugar de cada ${…})');
  });

  caso('O analisador apanha frases montadas aos pedaços e aceita as que estão em tx()', () => {
    const d = { 'Fechar': 'Close' };
    const ver = (src) => textosVisiveis(src, d).map((r) => (r.emT ? 'ok:' : 'fora:') + r.texto).sort();
    assert.deepStrictEqual(ver("toast('Disco «' + nome + '» separado do canal.')"), ['fora:Disco «', 'fora:» separado do canal.'].sort());
    assert.deepStrictEqual(ver("toast(tx('Disco «{}» separado do canal.', nome))"), ['ok:Disco «{}» separado do canal.']);
    assert.deepStrictEqual(ver("el.innerHTML = `<button title=\"Fechar\">${txH('Apagar a pasta')}</button>`"), ['fora:Fechar', 'ok:Apagar a pasta'].sort());
    assert.deepStrictEqual(ver("if (estado === 'Em pausa') x(); console.log('A ler o canal…'); api('/_api/x', { nome: 'Nova pasta' })"), []);
    assert.deepStrictEqual(ver("el.innerHTML = '<b translate=\"no\">Fotos de casa</b>'"), []);
    assert.deepStrictEqual(ver("b.textContent = ligado ? tx('Desligar o disco') : tx('Ligar o disco')"), ['ok:Desligar o disco', 'ok:Ligar o disco'].sort());
  });

  if (falhas) { console.log(`✗ ${falhas} verificação(ões) dos textos do painel falharam.`); process.exit(1); }
  console.log('✓ Textos do painel: todos passam por tx() e têm tradução nas 8 línguas!');
}
