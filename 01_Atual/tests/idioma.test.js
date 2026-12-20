'use strict';
// Painel nas 8 línguas (PT, PT-BR, EN, ZH, ES, IT, ID, RU): os dicionários src/ui/idiomas/*.json,
// src/ui/idioma-arranque.js, a camada cliente/00-idioma.js, a rota /_idioma/<l>.js e o seletor.
// Guarda: todo o texto fixo da página (pagina.html) tem tradução. Texto novo no painel => tradução nova.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { renderUi, dicionarioJs } = require('../src/ui');

const UI = path.join(__dirname, '..', 'src', 'ui');
const en = JSON.parse(fs.readFileSync(path.join(UI, 'idiomas', 'en.json'), 'utf8'));
const zh = JSON.parse(fs.readFileSync(path.join(UI, 'idiomas', 'zh.json'), 'utf8'));
// Línguas com as mesmas chaves que en.json (o pt-BR só tem o que muda de PT-PT)
const COMPLETAS = ['zh', 'es', 'it', 'id', 'ru'];
const dic = Object.fromEntries([...COMPLETAS, 'pt-BR'].map((l) => [l, JSON.parse(fs.readFileSync(path.join(UI, 'idiomas', l + '.json'), 'utf8'))]));
let falhas = 0;
function caso(nome, fn) {
  try { fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message); }
}
const norm = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

caso('Dicionários: só textos, e os moldes {} batem certo', () => {
  for (const [k, v] of [...Object.entries(en), ...Object.values(dic).flatMap((d) => Object.entries(d))]) {
    assert.strictEqual(typeof v, 'string', k);
    // Só pedaços de 1–2 letras sem equivalente (ex.: o artigo «O» em russo) podem ficar vazios
    assert.ok(v.trim() || k.length <= 2, 'Tradução vazia: ' + k);
    const n = k.split('{}').length - 1;
    const indices = [...v.matchAll(/\{(\d)\}/g)].map((x) => Number(x[1]));
    if (indices.length) assert.ok(indices.every((i) => i >= 1 && i <= n), 'Moldes {N} fora do intervalo: ' + k);
    else assert.strictEqual(n, v.split('{}').length - 1, 'Moldes {} diferentes: ' + k);
  }
});

caso('zh/es/it/id/ru têm as mesmas chaves que en.json (texto novo => tradução em todas)', () => {
  for (const l of COMPLETAS) {
    const faltam = Object.keys(en).filter((k) => !(k in dic[l]));
    const aMais = Object.keys(dic[l]).filter((k) => !(k in en));
    assert.deepStrictEqual(faltam, [], `Falta a tradução em src/ui/idiomas/${l}.json`);
    assert.deepStrictEqual(aMais, [], `Chaves em ${l}.json que não existem em en.json`);
  }
  const brAMais = Object.keys(dic['pt-BR']).filter((k) => !(k in en));
  assert.deepStrictEqual(brAMais, [], 'Chaves em pt-BR.json que não existem em en.json');
});

caso('/_idioma/<l>.js: só as línguas conhecidas', () => {
  for (const l of [...COMPLETAS, 'pt-BR']) assert.ok(dicionarioJs(l).startsWith('var I18N_EXTRA = {'), l);
  assert.strictEqual(dicionarioJs('pt'), null);
  assert.strictEqual(dicionarioJs('../x'), null);
  assert.ok(!/[^\x00-\x7f]/.test(dicionarioJs('ru')), 'Só ASCII (\\uXXXX)');
});

caso('Todo o texto fixo de pagina.html tem tradução', () => {
  const html = fs.readFileSync(path.join(UI, 'pagina.html'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
  const textos = new Set();
  // Partes com translate="no" (nomes, o próprio seletor de idioma) ficam de fora
  const semNo = html.replace(/<(\w+)[^>]*translate="no"[^>]*>[\s\S]*?<\/\1>/g, '<x>');
  for (const t of semNo.split(/<[^>]*>/)) textos.add(norm(t));
  for (const m of semNo.matchAll(/\s(?:title|placeholder|aria-label|alt)="([^"]*)"/g)) textos.add(norm(m[1]));
  const naoTraduzidos = [...textos].filter((t) => /[a-zà-ÿ]{3,}/i.test(t) && !/^[\w.-]+\.[a-z]{2,}$/.test(t)
    && /[ãõçáéíóúâêôà]|\b(de|do|da|não|para|com|ficheiros?|pasta|disco|ligar|abrir|guardar)\b/i.test(t)
    && !(t in en)
    && !(t.replace(/\{\{APP_NOME\}\}/g, 'Teldra') in en));
  assert.deepStrictEqual(naoTraduzidos, [], 'Falta a tradução em src/ui/idiomas/en.json');
});

caso('A página leva o dicionário, a camada de idioma e o seletor nas Definições', () => {
  const html = renderUi();
  assert.ok(html.includes('const I18N_EN = {'));
  assert.ok(!html.includes('I18N_ZH'), 'Só o inglês vai na página; as outras línguas vêm por /_idioma/');
  for (const l of ['pt', 'pt-BR', 'en', 'zh', 'es', 'it', 'id', 'ru']) assert.ok(html.includes(`<option value="${l}">`), 'Seletor sem ' + l);
  assert.ok(html.indexOf('const IDIOMA = ') < html.indexOf('const I18N = '), 'A escolha da língua vem antes');
  assert.ok(html.includes('id="selIdioma"') && html.includes('mudarIdioma(this.value)'));
  assert.ok(html.indexOf('const I18N = ') < html.indexOf('function loadSavedUiSources'), 'A camada de idioma vem antes do resto do código');
});

caso('Tradução: frases inteiras, moldes, pedaços e nada em português', () => {
  const html = renderUi();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const arranque = /<script id="idioma-arranque">([\s\S]*?)<\/script>/.exec(html)[1];
  const corpo = script.slice(0, script.indexOf('function loadSavedUiSources'));
  const fazer = (lingua) => {
    const pedidos = [];
    const ctx = {
      navigator: { languages: [lingua], language: lingua },
      localStorage: { getItem: () => null, setItem() {} },
      document: { documentElement: {}, body: null, getElementById: () => null, write: (t) => pedidos.push(t) },
      window: { alert() {}, confirm() {}, prompt() {} },
      MutationObserver: function () { this.observe = () => {}; },
      location: { reload() {} },
    };
    vm.createContext(ctx);
    vm.runInContext(arranque, ctx);
    // O navegador carregaria /_idioma/<l>.js aqui
    const m = pedidos.length && /src="\/_idioma\/([\w-]+)\.js"/.exec(pedidos[0]);
    if (m) vm.runInContext(dicionarioJs(m[1]), ctx);
    vm.runInContext(corpo + '\nthis.i18n = i18n; this.IDIOMA = IDIOMA; this.LOCALE = LOCALE;', ctx);
    ctx.pedidos = pedidos;
    return ctx;
  };
  const e = fazer('en-GB');
  assert.strictEqual(e.IDIOMA, 'en');
  assert.strictEqual(e.LOCALE, 'en-GB');
  assert.strictEqual(e.i18n('Nova pasta'), 'New folder');
  assert.strictEqual(e.i18n('  Cancelar '), '  Cancel ');
  assert.strictEqual(e.i18n('A unidade T: já está em uso.'), 'Drive T: is already in use.');
  assert.strictEqual(e.i18n('Erro ao mover: Destino existe'), 'Error moving: Destination exists');
  assert.strictEqual(e.i18n('3 de 10 ficheiros'), '3 of 10 files');
  assert.strictEqual(e.i18n('Teldra'), 'Teldra');
  assert.strictEqual(e.i18n('⏱ Automática de 30 em 30 min, com o Teldra aberto.'), '⏱ Automatic every 30 min, while Teldra is open.');
  assert.strictEqual(e.i18n('Trocar chave do NAS Drive e do Teldra Drive'), 'Change the key of NAS Drive and Teldra Drive');
  assert.strictEqual(e.i18n('Separar chave do Fotos de casa…'), 'Separate the key of Fotos de casa…');
  assert.strictEqual(e.i18n('Sincronização «Fotos» concluída.'), 'Sync «Fotos» completed.');
  assert.strictEqual(e.i18n('Legenda:'), 'Subtitle:');
  const p = fazer('pt-PT');
  assert.strictEqual(p.IDIOMA, 'pt');
  assert.strictEqual(p.i18n('Nova pasta'), 'Nova pasta');
  assert.strictEqual(p.pedidos.length, 0, 'Em PT não se carrega dicionário');
  const b = fazer('pt-BR');
  assert.strictEqual(b.IDIOMA, 'pt-BR');
  assert.strictEqual(b.LOCALE, 'pt-BR');
  assert.strictEqual(b.i18n('Nova pasta'), 'Nova pasta');
  assert.strictEqual(b.i18n('3 de 10 ficheiros'), '3 de 10 arquivos');
  assert.strictEqual(fazer('pt').IDIOMA, 'pt');
  for (const [nav, l, loc, t] of [['es-ES', 'es', 'es-ES', 'Nueva carpeta'], ['es-MX', 'es', 'es-ES', 'Nueva carpeta'], ['it-IT', 'it', 'it-IT', 'Nuova cartella'],
    ['id-ID', 'id', 'id-ID', dic.id['Nova pasta']], ['in', 'id', 'id-ID', dic.id['Nova pasta']], ['ru-RU', 'ru', 'ru-RU', dic.ru['Nova pasta']]]) {
    const c = fazer(nav);
    assert.strictEqual(c.IDIOMA, l, nav);
    assert.strictEqual(c.LOCALE, loc, nav);
    assert.strictEqual(c.i18n('Nova pasta'), t, nav);
    assert.strictEqual(c.i18n('Teldra'), 'Teldra');
    assert.ok(!/[ãõç]/.test(c.i18n('Vídeo que a TV não consegue mostrar')), 'Nada em português: ' + nav);
  }
  assert.strictEqual(fazer('de-DE').IDIOMA, 'en');
  const z = fazer('zh-CN');
  assert.strictEqual(z.IDIOMA, 'zh');
  assert.strictEqual(z.LOCALE, 'zh-CN');
  assert.strictEqual(fazer('zh-TW').IDIOMA, 'zh');
  assert.strictEqual(z.i18n('Nova pasta'), zh['Nova pasta']);
  assert.strictEqual(z.i18n('A unidade T: já está em uso.'), '盘符 T: 已被占用。');
  assert.strictEqual(z.i18n('3 de 10 ficheiros'), '3 / 10 个文件');
  assert.strictEqual(z.i18n('Converter para MP4'), '转换为 MP4');
  assert.strictEqual(z.i18n('Teldra'), 'Teldra');
  assert.ok(!/[ãõçáéíóúâêô]/.test(z.i18n('Vídeo que a TV não consegue mostrar')), 'Nada em português');
});

caso('Converter para MP4: a caixa de confirmação tem tradução linha a linha', () => {
  const js = fs.readFileSync(path.join(UI, 'cliente', '16-conversao.js'), 'utf8');
  for (const k of ['Converter «{}» para MP4?', 'Converter {} vídeos para MP4?',
    'O Teldra baixa o vídeo, converte-o neste PC para H.264 (a TV, o Chromecast e os telemóveis passam a mostrar a imagem) e envia o MP4 para a mesma pasta. O original vai para a Reciclagem.',
    'Pode demorar (minutos por vídeo, conforme o PC) e usa muito o processador.']) {
    assert.ok(k in en && k in zh, 'Falta: ' + k);
    if (k.indexOf('{}') < 0) assert.ok(js.includes(k), 'O texto mudou em 16-conversao.js: ' + k);
  }
});

if (falhas) { console.log(`✗ ${falhas} verificação(ões) do idioma falharam.`); process.exit(1); }
console.log('✓ Idioma do painel (8 línguas): todas as verificações passaram!');
