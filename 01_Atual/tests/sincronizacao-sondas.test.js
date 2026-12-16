'use strict';
// Verificações dos vídeos (ffprobe) guardadas entre arranques do Teldra (16/12, pedido do Bruno).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const conversao = require('../src/conversao-video');
const { Sincronizacao } = require('../src/sincronizacao');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-sondas-'));
  const v = path.join(dir, 'a.avi'); fs.writeFileSync(v, 'xxxx');
  let chamadas = 0;
  conversao.analisarParaMp4 = async () => { chamadas++; return { acao: 'converter', duracao: 10 }; };
  const novo = () => { const s = new Sincronizacao({ ficheiro: path.join(dir, 's.json'), servidorDe: () => null }); s.guardarSondasMs = 1; return s; };
  const s1 = novo();
  assert.strictEqual((await s1._sondarVideo(v, 'a.avi')).acao, 'converter');
  await s1._sondarVideo(v, 'a.avi');
  assert.strictEqual(chamadas, 1, 'na mesma sessão não repete');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(path.join(dir, 'sondas-video.json')));
  // Reinício: não volta a verificar.
  const s2 = novo();
  assert.strictEqual((await s2._sondarVideo(v, 'a.avi')).acao, 'converter');
  assert.strictEqual(chamadas, 1, 'depois de reiniciar não repete');
  // Ficheiro mudou: verifica outra vez.
  fs.writeFileSync(v, 'xxxxxx');
  await s2._sondarVideo(v, 'a.avi');
  assert.strictEqual(chamadas, 2);
  // Falha do ffprobe não fica guardada.
  conversao.analisarParaMp4 = async () => { chamadas++; return null; };
  const w = path.join(dir, 'b.avi'); fs.writeFileSync(w, 'y');
  await s2._sondarVideo(w, 'b.avi'); await s2._sondarVideo(w, 'b.avi');
  assert.strictEqual(chamadas, 4);
  console.log('✓ verificações dos vídeos guardadas entre arranques');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
