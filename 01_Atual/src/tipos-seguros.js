'use strict';
/**
 * Os ficheiros dos discos saem do mesmo endereço que o painel. Se um deles corresse código nesse endereço, mandava no
 * painel (apagar, enviar, ler tudo). O tipo que a nuvem diz é escolhido por quem enviou o ficheiro: não serve de garantia.
 *  - o tipo vem da extensão, quando é conhecida, e só depois da nuvem;
 *  - o que o navegador mostra sem correr código (vídeo, som, fotos, PDF, texto) sai como sempre;
 *  - tudo o resto (HTML, SVG, XML…) leva CSP «sandbox»: abre, mas sem código e fora do endereço do painel.
 * O PDF fica sem CSP porque o visor do Chrome e do Edge não abre dentro de «sandbox»; o visor já isola o PDF.
 */
const { mimePorNome } = require('./teledrive');

const OMISSO = 'application/octet-stream';
// Extensões que o painel mostra e que não estão no mapa da nuvem (com «nosniff» o tipo tem de ir certo)
const EXTRA = {
  '.htm': 'text/html', '.jfif': 'image/jpeg', '.avif': 'image/avif', '.ico': 'image/x-icon', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heif': 'image/heif',
  '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.mts': 'video/mp2t', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.ogv': 'video/ogg', '.flv': 'video/x-flv',
  '.oga': 'audio/ogg', '.mka': 'audio/x-matroska', '.m4b': 'audio/mp4', '.wma': 'audio/x-ms-wma',
};
const CSP_FICHEIRO = "sandbox; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** Tipo com que o ficheiro sai: extensão conhecida, depois o da nuvem (se estiver bem escrito). */
function tipoDoFicheiro(nome, daNuvem) {
  const porNome = mimePorNome(nome);
  if (porNome !== OMISSO) return porNome;
  const ext = (/\.[^./\\]+$/.exec(String(nome || '')) || [''])[0].toLowerCase();
  if (Object.hasOwn(EXTRA, ext)) return EXTRA[ext];
  const m = String(daNuvem || '').split(';')[0].trim().toLowerCase();
  // multipart e message trazem outros documentos lá dentro, com o tipo que quiserem
  return /^[a-z0-9.+-]+\/[a-z0-9.+_-]+$/.test(m) && !/^(multipart|message)\//.test(m) ? m : OMISSO;
}
/** Tipos que o navegador mostra sem correr código. Qualquer «+xml» (SVG incluído) pode trazê-lo. */
function semCodigo(tipo) {
  return tipo === 'application/pdf' || tipo === 'text/plain' || (/^(video|audio|image)\//.test(tipo) && !tipo.endsWith('+xml') && !tipo.endsWith('/xml'));
}
function cabecalhosDoFicheiro(nome, daNuvem) {
  const tipo = tipoDoFicheiro(nome, daNuvem);
  return Object.assign({ 'Content-Type': tipo }, semCodigo(tipo) ? {} : { 'Content-Security-Policy': CSP_FICHEIRO });
}

module.exports = { tipoDoFicheiro, semCodigo, cabecalhosDoFicheiro, CSP_FICHEIRO };
