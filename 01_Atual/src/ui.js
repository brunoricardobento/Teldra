'use strict';
/**
 * Interface Web do Teldra — 100% embutida, sem CDNs nem build step.
 *
 * A página é montada a partir de ficheiros normais em `src/ui/`:
 *   estilos.css        o CSS todo
 *   pagina.html        o corpo da página (barra lateral, listagem, janelas)
 *   idiomas/en.json    os textos em inglês (ver cliente/00-idioma.js)
 *   idiomas/zh.json    os textos em chinês simplificado (mesmas chaves que en.json)
 *   cliente/NN-*.js    o JavaScript do navegador, por assunto, juntado por ordem
 *                      numa única <script> (os testes validam a sintaxe dessa tag).
 * Nos três, {{APP_NOME}}, {{APP_VERSAO}}, {{APP_DESCRICAO}} e {{APP_SO}} são
 * trocados aqui pelos valores de app-info, já escapados para HTML.
 */
const fs = require('fs');
const path = require('path');
const {
  TELDRA_NOME,
  TELDRA_VERSAO,
  TELDRA_DESCRICAO,
  sistemaOperativoLegivel,
} = require('./app-info');

const PASTA_UI = path.join(__dirname, 'ui');

function escServerHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function ler(rel) {
  return fs.readFileSync(path.join(PASTA_UI, rel), 'utf8');
}

function scriptCliente() {
  const pasta = path.join(PASTA_UI, 'cliente');
  return fs.readdirSync(pasta)
    .filter(f => /^\d+-.+\.js$/.test(f))
    .sort()
    .map(f => fs.readFileSync(path.join(pasta, f), 'utf8'))
    .join('');
}

// Textos em inglês e em chinês simplificado (chave = texto em português). Ver cliente/00-idioma.js.
function dicionario(ficheiro) {
  try {
    // Tudo o que não é ASCII vai como \uXXXX: o dicionário não repete textos da página à letra.
    return JSON.stringify(JSON.parse(ler(ficheiro)))
      .replace(/[<\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  } catch {
    return '{}';
  }
}

function renderUi() {
  const valores = {
    APP_NOME: escServerHtml(TELDRA_NOME),
    APP_VERSAO: escServerHtml(TELDRA_VERSAO),
    APP_DESCRICAO: escServerHtml(TELDRA_DESCRICAO),
    APP_SO: escServerHtml(sistemaOperativoLegivel()),
  };
  const html = `<!doctype html>
<html lang="pt">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{APP_NOME}}</title>
<style>
${ler('estilos.css')}</style>${ler('pagina.html')}<script>
const I18N_EN = ${dicionario('idiomas/en.json')};
const I18N_ZH = ${dicionario('idiomas/zh.json')};
${scriptCliente()}</script>
</body>
</html>`;
  return html.replace(/\{\{(APP_NOME|APP_VERSAO|APP_DESCRICAO|APP_SO)\}\}/g, (_, k) => valores[k]);
}

module.exports = { renderUi };
