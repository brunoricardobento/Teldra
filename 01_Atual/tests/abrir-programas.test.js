'use strict';
/** «Abrir no programa do sistema» abre filmes, fotos e documentos; nunca corre um programa ou script guardado num disco. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ehPrograma } = require('../src/programas');
for (const n of ['/a/jogo.exe', '/A.EXE', '/a.exe.', '/a.exe . ', '/x.js', '/x.bat', '/fatura.pdf.scr', '/x.lnk', '/x.url', '/x.hta', '/x.msi', '/x.ps1', '/x.sh', '/x.desktop']) assert.ok(ehPrograma(n), n);
for (const n of ['/filme.mkv', '/foto.jpg', '/conta.pdf', '/carta.docx', '/folha.xlsx', '/notas.txt', '/jogo.iso', '/rom.bin', '/a.exe/foto.jpg', '/exe', '/pagina.html', '/legendas.srt', '/x.zip', '/faixa.ts']) assert.ok(!ehPrograma(n), n);
const s = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const fn = s.slice(s.indexOf('async abrirNoSistema('), s.indexOf('async caminhoNoSistema('));
assert.ok(fn.indexOf('if (ehPrograma(caminho)) throw') > 0 && fn.indexOf('if (ehPrograma(caminho)) throw') < fn.indexOf('spawn(cmd, [alvo.ficheiro]'), 'a recusa vem antes de abrir');
console.log('  [PASS] Abrir no sistema: filmes, fotos e documentos sim; programas e scripts não');
