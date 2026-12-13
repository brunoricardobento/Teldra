/* Escolha da língua do painel, antes do resto do código (ver cliente/00-idioma.js).
 * Preferência: localStorage tdd_idioma = auto | pt | pt-BR | en | zh | es | it | id | ru.
 * auto segue o navegador: pt-BR → português do Brasil, outro pt-* → português, zh/es/it/id/ru
 * pelo prefixo, o resto → inglês. O dicionário da língua (fora PT e EN, que já vem na página)
 * é carregado aqui de forma síncrona, para estar pronto quando o painel começa a desenhar. */
const IDIOMAS_UI = ['pt', 'pt-BR', 'en', 'zh', 'es', 'it', 'id', 'ru'];
const IDIOMA_PREF = (function () { try { return localStorage.getItem('tdd_idioma') || 'auto'; } catch { return 'auto'; } })();
const IDIOMA = (function () {
  if (IDIOMAS_UI.indexOf(IDIOMA_PREF) >= 0) return IDIOMA_PREF;
  const l = String((navigator.languages && navigator.languages[0]) || navigator.language || 'pt');
  if (/^pt[-_]br\b/i.test(l)) return 'pt-BR';
  const b = l.slice(0, 2).toLowerCase();
  if (b === 'pt') return 'pt';
  if (b === 'in') return 'id';
  return ['zh', 'es', 'it', 'id', 'ru'].indexOf(b) >= 0 ? b : 'en';
})();
const LOCALE = { pt: 'pt-PT', 'pt-BR': 'pt-BR', en: 'en-GB', zh: 'zh-CN', es: 'es-ES', it: 'it-IT', id: 'id-ID', ru: 'ru-RU' }[IDIOMA];
document.documentElement.lang = IDIOMA === 'zh' ? 'zh-CN' : IDIOMA;
if (IDIOMA !== 'pt' && IDIOMA !== 'en' && typeof document.write === 'function') {
  document.write('<script src="/_idioma/' + IDIOMA + '.js"><\/script>');
}
