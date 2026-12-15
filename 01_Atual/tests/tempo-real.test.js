'use strict';
// Guarda do tempo real do Telegram (13/12): o que o Bruno apagava no telemóvel continuava no PC, porque a
// leitura rápida só vê mensagens novas e a releitura completa era deitada fora por qualquer outra leitura.
// Estes testes confirmam que:
//  - os avisos do Telegram (apagar, editar legenda, mensagem nova) chegam ao índice sem reler o canal;
//  - as edições feitas pelo próprio PC não refazem nada;
//  - uma releitura em segundo plano não é deitada fora por leituras e repõe os apagamentos avisados a meio;
//  - ler um ficheiro cuja mensagem já não existe tira-o do índice;
//  - o servidor liga os avisos e o painel volta a listar quando o índice muda.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bigInt = require('big-integer');
const { Api } = require('telegram');
const { PonteTeleDrive, codificarManifesto } = require('../src/teledrive');
const { TelegramStorage } = require('../src/telegram');
const { IndexStore } = require('../src/index-store');

const testes = [];
const t = (nome, fn) => testes.push([nome, fn]);
const RAIZ = path.join(__dirname, '..');

function discoFalso() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-tempo-real-'));
  const msgs = new Map();
  let prox = 1;
  const add = (r) => { const id = prox++; msgs.set(id, r); return id; };
  const leg = (id, nome, extra = {}) => codificarManifesto({ id, name: nome, folderPath: 'Música', size: 3, ...extra });
  const ids = {
    a: add({ name: 'a.mp3', caption: leg('fa', 'a.mp3') }),
    b: add({ name: 'b.mp3', caption: leg('fb', 'b.mp3') }),
    c: add({ name: 'c.mp3', caption: leg('fc', 'c.mp3') }),
  };
  const c = { varrerTotal: 0, varrerDesde: 0 };
  let aoLer = null; // gancho chamado a meio de uma releitura completa
  const storage = {
    async *varrerCanal(ref, minId) {
      if (minId) c.varrerDesde++; else c.varrerTotal++;
      let i = 0;
      for (const [id, r] of [...msgs]) {
        if (id <= (minId || 0)) continue;
        if (!minId && i++ === 1 && aoLer) { const f = aoLer; aoLer = null; await f(); }
        yield { msg: { id, message: r.caption }, info: { name: r.name, size: 3 } };
      }
    },
    async mensagensPorIds(l) { return l.filter((id) => msgs.has(id)).map((id) => ({ msg: { id, message: msgs.get(id).caption }, info: { name: msgs.get(id).name, size: 3 } })); },
    async downloadMessage() { return Buffer.alloc(0); },
    async canalExiste() { return true; },
  };
  const p = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal: { id: '99', hash: '1', title: 'TeleDrive Tempo Real' }, log: () => {} });
  p.estado.canal = { type: 'channel', id: '99', hash: '1', title: 'TeleDrive Tempo Real' };
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  const ve = (cam) => { p.aplicar(idx, '/'); return !!idx.get(cam); };
  return { p, c, msgs, ids, leg, ve, set aoLer(f) { aoLer = f; }, apagarDir: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

t('Apagado no telemóvel: o aviso tira o ficheiro do índice sem reler o canal', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  assert.ok(d.ve('/Música/a.mp3'));
  const lidos = d.c.varrerTotal + d.c.varrerDesde;
  d.msgs.delete(d.ids.a);
  const r = d.p.aplicarEventoRemoto({ tipo: 'apagadas', ids: [d.ids.a] });
  assert.strictEqual(r.mudou, true);
  assert.ok(!d.ve('/Música/a.mp3'), 'o ficheiro apagado no telemóvel desaparece');
  assert.ok(d.ve('/Música/b.mp3'), 'os outros ficam');
  assert.strictEqual(d.c.varrerTotal + d.c.varrerDesde, lidos, 'sem pedidos ao canal');
  d.apagarDir();
});

t('Legenda editada no telemóvel (mover para a Reciclagem, mudar o nome) chega ao índice; a mesma legenda não muda nada', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  const novaLeg = d.leg('fb', 'b - novo nome.mp3');
  let r = d.p.aplicarEventoRemoto({ tipo: 'editada', id: d.ids.b, legenda: novaLeg, info: { name: 'b.mp3', size: 3 } });
  assert.strictEqual(r.mudou, true);
  assert.ok(d.ve('/Música/b - novo nome.mp3') && !d.ve('/Música/b.mp3'));
  r = d.p.aplicarEventoRemoto({ tipo: 'editada', id: d.ids.b, legenda: novaLeg, info: { name: 'b.mp3', size: 3 } });
  assert.strictEqual(r.mudou, false, 'uma edição igual (ex.: feita por este PC) não refaz a árvore');
  r = d.p.aplicarEventoRemoto({ tipo: 'editada', id: d.ids.c, legenda: d.leg('fc', 'c.mp3', { trashedAt: Date.now() }), info: { name: 'c.mp3', size: 3 } });
  assert.strictEqual(r.mudou, true);
  assert.ok(!d.ve('/Música/c.mp3'), 'foi para a Reciclagem');
  assert.ok(d.p.estado.lixoFicheiros.fc);
  d.apagarDir();
});

t('Mensagem nova: pede uma leitura das novidades só se o índice ainda não a tiver', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  assert.strictEqual(d.p.aplicarEventoRemoto({ tipo: 'nova', id: d.ids.c + 5 }).novidades, true);
  assert.strictEqual(d.p.aplicarEventoRemoto({ tipo: 'nova', id: d.ids.b }).novidades, false, 'os envios deste PC já estão no índice');
  d.apagarDir();
});

t('Releitura em segundo plano: uma leitura das novidades a meio já não a deita fora, e um apagamento avisado a meio fica apagado', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  d.aoLer = async () => {
    await d.p.varreduraIncremental(); // antes isto deitava a releitura fora («o disco mudou durante a releitura»)
    d.msgs.delete(d.ids.a);
    d.p.aplicarEventoRemoto({ tipo: 'apagadas', ids: [d.ids.a] }); // a cópia já tinha lido a mensagem
  };
  const r = await d.p.varreduraTotalSombra();
  assert.strictEqual(r.ok, true, 'a releitura foi aplicada: ' + (r.motivo || ''));
  assert.ok(!d.ve('/Música/a.mp3'), 'o apagamento avisado a meio não ressuscita');
  assert.ok(d.ve('/Música/b.mp3'));
  d.apagarDir();
});

t('Uma operação deste PC a meio continua a deitar fora a releitura (para não ressuscitar o que o PC apagou)', async () => {
  const d = discoFalso();
  await d.p.varreduraTotal();
  d.aoLer = async () => { d.p.guardar(); };
  const r = await d.p.varreduraTotalSombra();
  assert.strictEqual(r.ok, false);
  d.apagarDir();
});

t('Ler um ficheiro cuja mensagem já não existe avisa quem gere o índice', async () => {
  const s = Object.create(TelegramStorage.prototype);
  s._msgCache = new Map();
  s.client = { async getMessages() { return [undefined]; } };
  s._peerDe = () => ({});
  const avisos = [];
  s.aoSumirMensagem = (ref, id) => avisos.push([ref && ref.id, id]);
  await assert.rejects(() => s._message({ msgId: 42, chat: { type: 'channel', id: '99' } }), (e) => e.code === 'ENOENT');
  assert.deepStrictEqual(avisos, [['99', 42]]);
});

t('Os avisos reais do Telegram (gramJS) são traduzidos para apagadas / editada / nova', async () => {
  const s = Object.create(TelegramStorage.prototype);
  let handler = null;
  s.client = { addEventHandler(h) { handler = h; } };
  const evs = [];
  s.vigiarCanais((e) => evs.push(e));
  s.vigiarCanais((e) => evs.push(e)); // ligar duas vezes não duplica
  handler(new Api.UpdateDeleteChannelMessages({ channelId: bigInt(99), messages: [5, 6], pts: 1, ptsCount: 2 }));
  const msg = new Api.Message({ id: 7, peerId: new Api.PeerChannel({ channelId: bigInt(99) }), date: 0, message: 'td1:{}' });
  handler(new Api.UpdateEditChannelMessage({ message: msg, pts: 2, ptsCount: 1 }));
  handler(new Api.UpdateNewChannelMessage({ message: msg, pts: 3, ptsCount: 1 }));
  assert.deepStrictEqual(evs.map((e) => [e.tipo, e.canalId, e.ids || e.id]), [['apagadas', '99', [5, 6]], ['editada', '99', 7], ['nova', '99', 7]]);
});

t('O servidor liga os avisos ao entrar no Telegram e o painel volta a listar quando o índice muda', async () => {
  const srv = fs.readFileSync(path.join(RAIZ, 'server.js'), 'utf8');
  assert.ok(/await tg\.connect\(\);\s*\n\s*ligarVigiaTelegram\(tg\);/.test(srv), 'ligarVigiaTelegram(tg) depois de ligar');
  assert.ok(/function reaplicarIndice\(so\) \{\s*\n\s*metaInfo\.versaoIndice/.test(srv), 'reaplicarIndice muda a versão do índice');
  const wd = fs.readFileSync(path.join(RAIZ, 'src/webdav.js'), 'utf8');
  assert.ok(wd.includes('versaoIndice: this.metaInfo.versaoIndice'), '/_api/transferencias manda a versão do índice');
  const cl = fs.readFileSync(path.join(RAIZ, 'src/ui/cliente/13-transferencias.js'), 'utf8');
  assert.ok(/vigiaTransf\.versaoIndice !== r\.versaoIndice[\s\S]{0,400}loadList\(\)/.test(cl), 'o painel volta a listar');
});

(async () => {
  let falhas = 0;
  for (const [nome, fn] of testes) {
    try { await fn(); console.log('ok -', nome); } catch (e) { falhas++; console.error('FALHOU -', nome, '\n', e); }
  }
  if (falhas) { console.error(`${falhas} teste(s) falharam`); process.exit(1); }
  console.log(`tempo-real: ${testes.length} testes ok`);
})();
