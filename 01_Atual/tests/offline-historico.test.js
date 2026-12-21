'use strict';
// «Ficheiros off-line» e «Histórico de transferências» do PC, iguais aos da app Android (21/12).
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { DriveServer } = require('../src/webdav');
const { IndexStore } = require('../src/index-store');
const offline = require('../src/offline');
const historico = require('../src/historico');

let ok = 0;
const verificar = (cond, msg) => { assert.ok(cond, msg); ok++; };

function pedir(port, metodo, url, token, corpo) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: metodo, path: url, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject);
    if (corpo) r.write(corpo);
    r.end();
  });
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-offline-'));
  historico.iniciar(dir);
  offline.iniciar(dir);
  const token = 'tok-' + Date.now();
  const index = new IndexStore(path.join(dir, 'i.json'));
  const ponte = {
    subRaiz: '/',
    ehCaminhoTeleDrive: () => true,
    idDisco: () => '-100777',
    async mover(from, to, { index: idx }) { const n = idx.get(from); idx.remove(from); idx.putFile(to, { size: n.size, parts: n.parts }); return { ok: true }; },
  };
  const srv = new DriveServer({ index, storage: {}, ponte, tmpDir: path.join(dir, 'tmp'), token, log: () => {} });
  const conteudo = { 5: 'ola mundo', 6: 'OLA MUNDO NOVO', 7: 'dentro' };
  let semRede = false;
  srv._readPartRange = async function* (part, s, e) {
    if (semRede) throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
    yield Buffer.from(conteudo[part.msgId].slice(s, e + 1));
  };
  const parte = (msgId) => ({ chat: { type: 'channel', id: 777 }, msgId, size: conteudo[msgId].length });
  index.mkdirp('/Docs', true);
  index.mkdirp('/Pasta', true);
  index.putFile('/Docs/a.txt', { size: conteudo[5].length, parts: [parte(5)] });
  index.putFile('/Pasta/b.txt', { size: conteudo[7].length, parts: [parte(7)] });
  const port = await srv.listen(0);
  try {
    // Marcar um ficheiro e uma pasta (como no Android: a pasta cobre o que tem dentro).
    let r = await pedir(port, 'POST', '/_api/batch', token, JSON.stringify({ action: 'offline', paths: ['/Docs/a.txt', '/Pasta'], offline: true }));
    verificar(r.status === 200 && JSON.parse(r.body).done === 2, 'batch offline marca 2 itens');
    verificar(offline.estaMarcado('-100777', '/Pasta/b.txt'), 'ficheiro dentro de pasta marcada conta como off-line');
    await offline.verificar('-100777');
    const n = index.get('/Docs/a.txt');
    verificar(!!offline.copiaValida('-100777', n, srv.tagParte), 'cópia descarregada e válida');
    verificar(!!offline.copiaValida('-100777', index.get('/Pasta/b.txt'), srv.tagParte), 'ficheiro da pasta também descarregado');
    // Sem internet: o painel e o disco montado leem a cópia do PC.
    semRede = true;
    r = await pedir(port, 'GET', '/Docs/a.txt', token);
    verificar(r.status === 200 && r.body === 'ola mundo', 'GET serve a cópia off-line sem rede');
    // Lista /_offline e estado no item.
    r = await pedir(port, 'GET', '/_api/list?path=' + encodeURIComponent('/_offline'), token);
    const lista = JSON.parse(r.body);
    verificar(lista.items.length === 2 && lista.items.some((i) => i.path === '/Docs/a.txt' && i.offline === 'ok'), 'vista /_offline mostra o marcado com estado ok');
    // O ficheiro muda noutro aparelho: a cópia antiga deixa de valer e volta a ser descarregada sozinha.
    semRede = false;
    index.putFile('/Docs/a.txt', { size: conteudo[6].length, parts: [parte(6)] });
    verificar(!offline.copiaValida('-100777', index.get('/Docs/a.txt'), srv.tagParte), 'cópia antiga deixa de valer quando o ficheiro muda');
    await offline.verificar('-100777');
    r = await pedir(port, 'GET', '/Docs/a.txt', token);
    verificar(r.body === 'OLA MUNDO NOVO', 'nova versão descarregada de novo sozinha');
    // Renomear mantém a marca e a cópia (mesmas mensagens do Telegram).
    await srv._moverMulti('/Docs/a.txt', '/Docs/c.txt');
    verificar(offline.estaMarcado('-100777', '/Docs/c.txt') && !!offline.copiaValida('-100777', index.get('/Docs/c.txt'), srv.tagParte), 'renomear leva a marca e a cópia');
    // Tirar a marca apaga a cópia.
    await pedir(port, 'POST', '/_api/batch', token, JSON.stringify({ action: 'offline', paths: ['/Pasta'], offline: false }));
    await offline.verificar('-100777');
    verificar(!offline.estaMarcado('-100777', '/Pasta/b.txt') && offline.espaco().ficheiros === 1, 'tirar a marca apaga a cópia');
    // Resumo e apagar tudo.
    r = await pedir(port, 'GET', '/_api/offline', token);
    verificar(JSON.parse(r.body).resumo.ok === 1, 'resumo conta 1 ficheiro no PC');
    r = await pedir(port, 'POST', '/_api/offline/apagar-tudo', token);
    verificar(offline.espaco().ficheiros === 0 && offline.marcas('-100777').length === 0, 'apagar tudo limpa cópias e marcas');

    // Histórico: as descargas off-line ficaram registadas; «Descarregar» do painel também.
    r = await pedir(port, 'GET', '/Docs/c.txt?download=1', token);
    const h = JSON.parse((await pedir(port, 'GET', '/_api/historico', token)).body).itens;
    verificar(h.filter((x) => x.sentido === 'descarga' && x.estado === 'concluida').length >= 4, 'descargas no histórico');
    // Leituras do disco montado (sem ?download=1) não entram.
    const antes = historico.lista().length;
    await pedir(port, 'GET', '/Docs/c.txt', token);
    verificar(historico.lista().length === antes, 'leituras do disco montado não entram no histórico');
    // Envio que não chega ao fim = falhada; cancelado = cancelada; sincronização em pausa = nada.
    const t1 = srv._track('enviando (Telegram td1:)', 'x.bin', 100); t1.done = 100; srv._untrack(t1);
    const t2 = srv._track('enviando (Telegram td1:)', 'y.bin', 100); t2.done = 10; srv._untrack(t2);
    const t3 = srv._track('sincronização', 'z.bin', 100); t3.semHistorico = true; srv._untrack(t3);
    const t4 = srv._track('enviando (Telegram td1:)', 'w.bin', 100, () => {});
    await pedir(port, 'POST', '/_api/transfer/cancel', token, JSON.stringify({ id: t4.id }));
    const h2 = historico.lista();
    verificar(h2.find((x) => x.nome === 'x.bin').estado === 'concluida' && h2.find((x) => x.nome === 'y.bin').estado === 'falhada', 'envio concluído e falhado');
    verificar(!h2.find((x) => x.nome === 'z.bin') && h2.find((x) => x.nome === 'w.bin').estado === 'cancelada', 'pausa fora, cancelado como cancelada');
    // Limpar concluídas deixa as falhadas; fica gravado em disco.
    await pedir(port, 'POST', '/_api/historico/limpar', token, JSON.stringify({ estados: ['concluida'] }));
    historico.gravarJa();
    historico.iniciar(dir);
    verificar(historico.lista().length === 2 && historico.lista().every((x) => x.estado !== 'concluida'), 'limpar concluídas e o histórico sobrevive a reiniciar');
    console.log(`offline-historico: ${ok} verificações OK`);
  } finally {
    await srv.close();
    offline._repor();
    historico._repor();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch((e) => { console.error(e); process.exit(1); });
