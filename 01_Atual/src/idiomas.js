'use strict';
/**
 * As 8 línguas do Teldra (as mesmas da app Android): português de Portugal e do Brasil, inglês,
 * chinês simplificado, espanhol, italiano, indonésio e russo.
 * O painel escolhe a sua em src/ui/idioma-arranque.js; aqui fica a mesma regra para o servidor
 * (bandeja, avisos dos canais, página do retorno do Google).
 */
const IDIOMAS = ['pt', 'pt-BR', 'en', 'zh', 'es', 'it', 'id', 'ru'];

/** Língua a partir de uma etiqueta do sistema ou do navegador («pt_BR.UTF-8», «es-MX», «zh-CN»…). */
function linguaDe(etiqueta) {
  const l = String(etiqueta || '').trim().toLowerCase();
  if (/^pt[-_]br\b/.test(l)) return 'pt-BR';
  const b = l.slice(0, 2);
  if (b === 'pt') return 'pt';
  if (b === 'in') return 'id';
  return ['zh', 'es', 'it', 'id', 'ru'].includes(b) ? b : 'en';
}

module.exports = { IDIOMAS, linguaDe };
