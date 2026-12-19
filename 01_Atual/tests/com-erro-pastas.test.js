'use strict';
// As pastas vazias em .teldra-com-erro não se acumulam (17/12, pedido do Bruno).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const c = require('../src/conversao-video');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-ce-'));
const base = path.join(raiz, c.PASTA_COM_ERRO);
const mk = (rel, txt) => { const f = path.join(base, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); if (txt != null) fs.writeFileSync(f, txt); return f; };
// 1. O MP4 sai: as pastas dele ficam vazias e vão-se, mas a irmã com ficheiro fica.
const a = mk('Filmes/The Ring/a.mp4', 'x');
mk('Filmes/Outro/b.mp4', 'y');
fs.rmSync(a); c.podarComErro(a);
assert.ok(!fs.existsSync(path.join(base, 'Filmes', 'The Ring')));
assert.ok(fs.existsSync(path.join(base, 'Filmes', 'Outro', 'b.mp4')));
// 2. O último sai: vai tudo, até a .teldra-com-erro.
const b = path.join(base, 'Filmes', 'Outro', 'b.mp4');
fs.rmSync(b); c.podarComErro(b);
assert.ok(!fs.existsSync(base));
// 3. Limpeza geral: pastas vazias (ou só com Thumbs.db) vão-se; nada com ficheiros é tocado.
mk('Series/S1/E1/');
mk('Karaoke/Thumbs.db', '');
mk('Nightwish/c.mp4', 'z');
c.limparComErroVazias(raiz);
assert.ok(!fs.existsSync(path.join(base, 'Series')) && !fs.existsSync(path.join(base, 'Karaoke')));
assert.ok(fs.existsSync(path.join(base, 'Nightwish', 'c.mp4')));
// 4. Fora da .teldra-com-erro nunca apaga nada.
const fora = path.join(raiz, 'Videos', 'vazia'); fs.mkdirSync(fora, { recursive: true });
c.podarComErro(path.join(fora, 'x.mp4'));
assert.ok(fs.existsSync(fora));
console.log('✓ pastas vazias da .teldra-com-erro apagadas, nada com ficheiros tocado');

// 5. Nomes em inglês (17/12) e migração dos antigos em português, sem perder ficheiros.
assert.strictEqual(c.PASTA_COM_ERRO, '.teldra-with-errors');
assert.strictEqual(c.PASTA_CONVERSAO, '.teldra-converting');
assert.strictEqual(c.PASTA_ORIGINAIS, 'Teldra - converted originals');
for (const n of ['.teldra-com-erro', '.teldra-conversao', 'Teldra - originais convertidos', '.teldra-with-errors', '.teldra-converting', 'Teldra - converted originals']) assert.ok(c.ehPastaDoTeldra(n), n);
assert.ok(!c.ehPastaDoTeldra('Filmes'));
const r2 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-mig-'));
const w = (rel, txt) => { const f = path.join(r2, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); return f; };
const velho = w('.teldra-com-erro/Serie/ep1.mp4', 'v1');
w('Teldra - originais convertidos/Filmes/a.avi', 'orig');
w('.teldra-conversao/conv-tmp.mp4', 'lixo');
assert.strictEqual(c.caminhoMigrado(velho), path.join(r2, '.teldra-with-errors', 'Serie', 'ep1.mp4'));
assert.strictEqual(c.migrarPastasAntigas(r2), 3);
assert.strictEqual(fs.readFileSync(path.join(r2, '.teldra-with-errors', 'Serie', 'ep1.mp4'), 'utf8'), 'v1');
assert.strictEqual(fs.readFileSync(path.join(r2, 'Teldra - converted originals', 'Filmes', 'a.avi'), 'utf8'), 'orig');
assert.ok(!fs.existsSync(path.join(r2, '.teldra-com-erro')) && !fs.existsSync(path.join(r2, 'Teldra - originais convertidos')) && !fs.existsSync(path.join(r2, '.teldra-conversao')));
// Pasta nova já existe: junta sem escrever por cima; o que colide fica na antiga, intacto.
w('.teldra-com-erro/Serie/ep1.mp4', 'outro');
w('.teldra-com-erro/Serie/ep2.mp4', 'v2');
c.migrarPastasAntigas(r2);
assert.strictEqual(fs.readFileSync(path.join(r2, '.teldra-with-errors', 'Serie', 'ep1.mp4'), 'utf8'), 'v1');
assert.strictEqual(fs.readFileSync(path.join(r2, '.teldra-with-errors', 'Serie', 'ep2.mp4'), 'utf8'), 'v2');
assert.strictEqual(fs.readFileSync(path.join(r2, '.teldra-com-erro', 'Serie', 'ep1.mp4'), 'utf8'), 'outro');
// podarComErro continua a funcionar na pasta antiga.
fs.rmSync(path.join(r2, '.teldra-com-erro', 'Serie', 'ep1.mp4')); c.podarComErro(path.join(r2, '.teldra-com-erro', 'Serie', 'ep1.mp4'));
assert.ok(!fs.existsSync(path.join(r2, '.teldra-com-erro')));
console.log('✓ pastas do Teldra em inglês; as antigas passam para os nomes novos sem perder ficheiros');
