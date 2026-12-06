'use strict';
const os = require('os');
const pkg = require('../package.json');

const TELDRA_NOME = pkg.productName || 'Teldra';
const TELDRA_VERSAO = pkg.version;
const TELDRA_DESCRICAO = 'Teldra — monta a tua conta Google Drive. Lê, escreve, edita e faz streaming. Multiplataforma; compatível com o formato TeleDrive.';

function sistemaOperativoLegivel() {
  const map = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };
  const base = map[process.platform] || process.platform;
  return `${base} (${os.release()} · ${process.arch})`;
}

module.exports = {
  TELDRA_NOME,
  TELDRA_VERSAO,
  TELDRA_DESCRICAO,
  sistemaOperativoLegivel,
};
