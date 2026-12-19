'use strict';
// Vídeos que não converteram (13/12, pedido do Bruno): por omissão não sobem e ficam em «Vídeos com erro»,
// de onde se mandam para a Reciclagem do PC ou se apagam do disco os que já tinham subido.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IndexStore } = require('../src/index-store');
const { Sincronizacao, normConversao } = require('../src/sincronizacao');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-comerro-'));
const pc = path.join(dir, 'pc');
fs.mkdirSync(path.join(pc, 'Serie'), { recursive: true });
fs.writeFileSync(path.join(pc, 'Serie', 'ep4.rmvb'), 'estragado');
fs.writeFileSync(path.join(pc, 'Serie', 'ep5.rmvb'), 'bom');
const index = new IndexStore(path.join(dir, 'idx.json'));
index.mkdirp('/Telegram/Vídeos/Serie');
index.putFile('/Telegram/Vídeos/Serie/velho.avi', { size: 5, parts: [{}], mtime: Date.now() });
const apagados = [];
const b = { async uploadArquivo() {}, async criarPasta(p, idx) { idx.mkdirp(p); }, async apagar(p) { apagados.push(p); index.remove ? index.remove(p) : null; } };
const srv = { index, storage: {}, _backendDe: (p) => (p.startsWith('/Telegram') ? { kind: 'teledrive', b } : null), _track: () => ({}), _untrack() {}, onActivity() {} };
// Registo antigo com um vídeo «vai como está» que já subiu (e já não está no PC).
fs.writeFileSync(path.join(dir, 'servidor.log'), "[16:18:17] [Sincronizar] Não converti Serie/velho.avi (vai como está): o MP4 não passou na verificação: duração diferente (161 s em vez de 1336 s)\n");
const s = new Sincronizacao({ ficheiro: path.join(dir, 's.json'), servidorDe: (c) => ({ srv, caminho: c, discoId: 'A', discoNome: 'A' }) });

(async () => {
  assert.strictEqual(normConversao({ ativo: true }).seFalhar, 'nao-enviar', 'por omissão não envia');
  assert.strictEqual(normConversao({ ativo: true, seFalhar: 'enviar' }).seFalhar, 'enviar');

  const par = s.guardarPar({ nome: 'V', local: pc, destino: '/Telegram/Vídeos', modo: 'atualizar' });
  s.definirConversao(par.id, { ativo: true });
  // 1. Vídeo que falhou: sai da comparação.
  s._registarComErro(s._par(par.id), 'Serie/ep4.rmvb', path.join(pc, 'Serie', 'ep4.rmvb'), 'duração diferente');
  let pl = s.comparar(par.id);
  assert.deepStrictEqual(pl.enviar.map((x) => x.rel), ['Serie/ep5.rmvb'], 'o vídeo com erro não volta a ser enviado');
  assert.strictEqual(pl.comErro, 1);

  // 2. O registo antigo entra na lista (já está no disco, já não está no PC).
  let l = s.listarComErro(par.id).itens;
  assert.deepStrictEqual(l.map((x) => [x.rel, x.enviado, x.existe]), [['Serie/ep4.rmvb', false, true], ['Serie/velho.avi', true, false]]);
  assert.strictEqual(s.listarPares()[0].comErro, 2);

  // 3. Apagar do disco: vai para a Reciclagem do Teldra e sai da lista (não está no PC).
  const r = await s.apagarComErroDoDisco(par.id, ['Serie/velho.avi']);
  assert.strictEqual(r.ok, 1);
  assert.deepStrictEqual(apagados, ['/Telegram/Vídeos/Serie/velho.avi']);
  l = s.listarComErro(par.id).itens;
  assert.deepStrictEqual(l.map((x) => x.rel), ['Serie/ep4.rmvb']);

  // 4. Ficheiro mudado no PC: volta a ser tentado.
  fs.writeFileSync(path.join(pc, 'Serie', 'ep4.rmvb'), 'reparado!!');
  pl = s.comparar(par.id);
  assert.ok(pl.enviar.some((x) => x.rel === 'Serie/ep4.rmvb'), 'alterado volta à fila');
  assert.strictEqual(s.listarComErro(par.id).itens.length, 0);

  // 5. «Tentar de novo» tira-o da lista; apagado no PC sem estar no disco também sai.
  s._registarComErro(s._par(par.id), 'Serie/ep4.rmvb', path.join(pc, 'Serie', 'ep4.rmvb'), 'x');
  assert.deepStrictEqual(s.tentarComErro(par.id, 'Serie/ep4.rmvb'), { ok: true });
  s._registarComErro(s._par(par.id), 'Serie/ep4.rmvb', path.join(pc, 'Serie', 'ep4.rmvb'), 'x');
  fs.rmSync(path.join(pc, 'Serie', 'ep4.rmvb'));
  assert.strictEqual(s.listarComErro(par.id).itens.length, 0);
  // O registo antigo só é importado uma vez.
  assert.strictEqual(s.dados.comErroImportado, true);
  // 6. «Enviar o original»: volta à comparação e fica marcado para subir sem conversão.
  fs.writeFileSync(path.join(pc, 'Serie', 'ep6.avi'), 'meio estragado');
  const mp4Erro = path.join(dir, '.teldra-with-errors', 'Serie', 'ep6.mp4');
  fs.mkdirSync(path.dirname(mp4Erro), { recursive: true });
  fs.writeFileSync(mp4Erro, 'mp4 curto');
  s._registarComErro(s._par(par.id), 'Serie/ep6.avi', path.join(pc, 'Serie', 'ep6.avi'), 'duração diferente', false, { mp4Erro, durMp4: 2366, durOrig: 2592 });
  let it = s.listarComErro(par.id).itens.find((x) => x.rel === 'Serie/ep6.avi');
  assert.deepStrictEqual([it.temMp4, it.durMp4, it.durOrig, it.aEnviar], [true, 2366, 2592, false]);
  assert.ok(!s.comparar(par.id).enviar.some((x) => x.rel === 'Serie/ep6.avi'));
  assert.deepStrictEqual(s.enviarOriginalComErro(par.id, ['Serie/ep6.avi']), { agora: 0, depois: 1, erros: [] });
  pl = s.comparar(par.id);
  assert.ok(pl.enviar.some((x) => x.rel === 'Serie/ep6.avi') && pl._semConversao.has('serie/ep6.avi'), 'sobe como está, sem conversão');
  s._depoisDeEnviarOriginal(s._par(par.id), 'Serie/ep6.avi');
  assert.ok(!s.listarComErro(par.id).itens.length && !fs.existsSync(mp4Erro), 'depois de subir sai da lista e o MP4 com erro é apagado');
  assert.ok(!fs.existsSync(path.dirname(mp4Erro)), 'a pasta que ficou vazia em .teldra-with-errors também sai');

  // 7. «Usar o MP4 mesmo assim»: o MP4 vai para a pasta do original e passa a valer por ele.
  fs.mkdirSync(path.dirname(mp4Erro), { recursive: true });
  fs.writeFileSync(mp4Erro, 'mp4 quase completo');
  s._registarComErro(s._par(par.id), 'Serie/ep6.avi', path.join(pc, 'Serie', 'ep6.avi'), 'duração diferente', false, { mp4Erro, durMp4: 2774, durOrig: 2811 });
  assert.deepStrictEqual(s.usarMp4ComErro(par.id, ['Serie/ep6.avi']), { agora: 0, depois: 1, erros: [] });
  assert.ok(fs.existsSync(path.join(pc, 'Serie', 'ep6.mp4')) && !fs.existsSync(mp4Erro));
  pl = s.comparar(par.id);
  assert.ok(pl.enviar.some((x) => x.rel === 'Serie/ep6.mp4') && !pl.enviar.some((x) => x.rel === 'Serie/ep6.avi'), 'sobe o MP4, não o original');
  assert.strictEqual(s.listarComErro(par.id).itens.length, 0);
  // A pasta dos MP4 com erro nunca se sincroniza.
  const { lerPastaLocal } = require('../src/sincronizacao');
  fs.mkdirSync(path.join(pc, '.teldra-with-errors'), { recursive: true }); fs.writeFileSync(path.join(pc, '.teldra-with-errors', 'x.mp4'), 'x');
  assert.ok(![...lerPastaLocal(pc, () => null).itens.keys()].some((k) => k.includes('teldra-with-errors')));

  console.log('✓ vídeos com erro: não sobem, ficam na lista e apagam-se do disco!');
})().catch((e) => { console.error(e); process.exit(1); });
