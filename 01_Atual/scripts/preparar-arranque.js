// Corre uma vez no fim da instalação (Windows), escondido, antes de «Abrir o Teldra agora».
// Num PC acabado de instalar, o antivírus do Windows verifica cada ficheiro novo na primeira vez que
// é aberto: o node.exe e os milhares de ficheiros de node_modules. Feito no arranque, isso deixava a
// consola preta muito tempo e o servidor parecia não arrancar. Aqui essa verificação acontece com a
// barra de progresso do instalador. Não liga a nada nem escreve nada; falhas são ignoradas.
'use strict';
const fs = require('fs');
const path = require('path');
const raiz = path.join(__dirname, '..');
const limite = Date.now() + 120000;

function lerTudo(dir) {
  let nomes = [];
  try { nomes = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of nomes) {
    if (Date.now() > limite) return;
    const f = path.join(dir, d.name);
    if (d.isDirectory()) lerTudo(f);
    else if (/\.(js|cjs|mjs|json|html|css)$/i.test(d.name)) { try { fs.readFileSync(f); } catch {} }
  }
}

let deps = {};
try { deps = require(path.join(raiz, 'package.json')).dependencies || {}; } catch {}
for (const m of Object.keys(deps)) { try { require(path.join(raiz, 'node_modules', m)); } catch {} }
lerTudo(path.join(raiz, 'src'));
lerTudo(path.join(raiz, 'node_modules'));
try { fs.readFileSync(path.join(raiz, 'server.js')); } catch {}
process.exit(0);
