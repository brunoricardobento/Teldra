'use strict';
// Caso real de 29/12: a pasta do PC « Season 1» (espaço no início) fica «Season 1» no Telegram. A comparação procurava
// o nome com espaço, nunca o encontrava, e cada sincronização enviava tudo outra vez sem substituir (485 cópias a mais).
// Também guarda a limpeza das «Cópias repetidas» e o contador dos vídeos verificados («68 de 46»).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PonteTeleDrive } = require('../src/teledrive');
const { IndexStore } = require('../src/index-store');
const { Sincronizacao, filtroComPastas } = require('../src/sincronizacao');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function ateTerminar(s) { const t0 = Date.now(); while (s.tarefa && s.tarefa.ativa) { if (Date.now() - t0 > 8000) throw new Error('não terminou'); await esperar(20); } return s.estadoTarefa(); }
let passed = 0;
const ok = (m) => { passed++; console.log('ok - ' + m); };

function montar(tmp) {
  const msgs = new Map(); let proximo = 1; const enviados = [];
  const storage = {
    floodState: { cooldownUntil: 0 },
    async uploadFile(local, nome, legenda) { const id = proximo++; msgs.set(id, { buf: fs.readFileSync(local), name: nome, caption: legenda }); enviados.push(nome); return { msgId: id, size: msgs.get(id).buf.length }; },
    async uploadBuffer(buf, nome, legenda) { const id = proximo++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { msgs.get(id).caption = legenda; },
    async downloadMessage(m) { const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) msgs.delete(id); },
    async *varrerCanal(ref, minId) { for (const [id, r] of msgs) if (id > (minId || 0)) yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } }; },
    async canalExiste() { return true; },
    async mensagensExistem(ref, ids) { return ids.map((id) => msgs.has(id)); },
    async descricaoCanal() { return '#teledrive-storage'; },
  };
  const dados = path.join(tmp, 'dados'); fs.mkdirSync(dados, { recursive: true });
  const ponte = new PonteTeleDrive({ storage, dadosDir: dados, tmpDir: path.join(tmp, 't'), canal: { id: '777', hash: '1', title: 'TeleDrive' } });
  ponte.estado.canal = { type: 'channel', id: '777', hash: '1', title: 'TeleDrive' };
  ponte.log = () => {};
  const index = new IndexStore(path.join(tmp, 'indice.json'));
  ponte.aplicar(index, '/');
  const srv = { index, storage, tmpDir: path.join(tmp, 't'), _backendDe: () => ({ kind: 'teledrive', b: ponte }), _track() { return {}; }, _untrack() {}, onActivity() {} };
  return { msgs, enviados, ponte, index, srv };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-espacos-'));
  const pc = path.join(tmp, 'pc');
  const pasta = path.join(pc, 'Fringe', ' Season 1');
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, 'e1.srt'), 'um');
  fs.writeFileSync(path.join(pasta, 'e2.srt'), 'dois');
  const { msgs, enviados, ponte, index, srv } = montar(tmp);
  const ficheiro = path.join(tmp, 'dados', 'sincronizacao.json');
  const criar = () => new Sincronizacao({ ficheiro, servidorDe: (c) => ({ srv, caminho: c }) });
  let s = criar();
  const par = s.guardarPar({ nome: 'V', local: pc, destino: '/Vídeos', modo: 'espelho' });

  s.iniciar(par.id); await ateTerminar(s);
  assert.strictEqual(enviados.length, 2);
  assert.ok(index.get('/Vídeos/Fringe/Season 1/e1.srt'));
  let pl = s.comparar(par.id);
  assert.deepStrictEqual([pl.enviar.length, pl.pastas.length, pl.apagar.length, pl.resumo.iguais], [0, 0, 0, 2], 'a segunda comparação dá tudo igual, também no Espelho');
  ok('pasta com espaço no início: não volta a ser enviada');

  // Memória guardada por uma versão anterior, com o espaço na chave.
  const j = JSON.parse(fs.readFileSync(ficheiro, 'utf8'));
  const mem = j.memoria[par.id]; const velha = {};
  for (const [k, v] of Object.entries(mem)) velha[k.replace('/season', '/ season')] = v;
  j.memoria[par.id] = velha; fs.writeFileSync(ficheiro, JSON.stringify(j));
  s = criar();
  assert.deepStrictEqual(Object.keys(s.dados.memoria[par.id]).sort(), Object.keys(mem).sort());
  assert.strictEqual(s.comparar(par.id).enviar.length, 0);
  ok('memória de uma versão anterior é aproveitada');

  // Alterado no PC: substitui, em vez de criar outra cópia.
  fs.writeFileSync(path.join(pasta, 'e1.srt'), 'um, corrigido');
  s.iniciar(par.id); await ateTerminar(s);
  assert.strictEqual(Object.keys(ponte.estado.ficheiros).length, 2, 'uma só cópia de cada');
  ok('ficheiro alterado substitui o que lá estava');

  // Subpasta desmarcada com espaço no nome: no Espelho, não vai para a Reciclagem.
  assert.ok(filtroComPastas(() => null, ['Fringe/ Season 1'])('Fringe/Season 1'), 'o nome do disco também fica de fora');
  ok('subpasta desmarcada reconhece-se pelo nome do disco');

  // Dois nomes que no disco seriam o mesmo: só um conta, e avisa.
  fs.mkdirSync(path.join(pc, 'Fringe', 'Season 1'));
  fs.writeFileSync(path.join(pc, 'Fringe', 'Season 1', 'e2.srt'), 'outro');
  pl = s.comparar(par.id);
  assert.strictEqual(pl.avisos.length, 1);
  assert.ok(/mesmo nome/.test(pl.avisos[0].aviso));
  fs.rmSync(path.join(pc, 'Fringe', 'Season 1'), { recursive: true });
  ok('nomes que ficavam iguais no disco dão aviso');

  // ---- Cópias repetidas ----
  const orig = Object.values(ponte.estado.ficheiros).find((f) => f.n === 'e2.srt');
  const copia = (id, mt, extra = {}) => {
    const m = 1000 + msgs.size; msgs.set(m, { ...msgs.get(orig.partes[0].msgId) });
    ponte.estado.ficheiros[id] = { ...orig, id, mt, partes: { 0: { ...orig.partes[0], msgId: m } }, ...extra };
  };
  copia('velha-1', orig.mt - 5000); copia('velha-2', orig.mt - 9000);
  copia('outro-tamanho', orig.mt - 9000, { s: 99 }); copia('outra-chave', orig.mt - 9000, { e: true, kid: 'abc' });
  ponte.aplicar(index);
  let l = s.listarRepetidos(par.id).itens;
  assert.strictEqual(l.length, 1);
  assert.strictEqual(l[0].caminho, '/Vídeos/Fringe/Season 1/e2.srt');
  assert.deepStrictEqual(l[0].ids.sort(), ['velha-1', 'velha-2'], 'fica a mais recente; outro tamanho e outra chave não contam');
  assert.strictEqual(s.listarPares()[0].repetidas, 2, 'o botão aparece quando há cópias a mais');
  const r = await s.limparRepetidos(par.id, ['velha-1', 'velha-2', orig.id, 'outro-tamanho', 'nao-existe']);
  assert.strictEqual(r.feitas, 2, 'nunca apaga a que fica, nem o que não é repetido');
  assert.ok(ponte.estado.ficheiros[orig.id] && ponte.estado.ficheiros['outro-tamanho']);
  assert.ok(ponte.estado.lixoFicheiros['velha-1'] && ponte.estado.lixoFicheiros['velha-2'], 'vão para a Reciclagem, podem repor-se');
  assert.strictEqual(index.get('/Vídeos/Fringe/Season 1/e2.srt').tdId, orig.id);
  assert.strictEqual(s.listarRepetidos(par.id).itens.length, 0);
  assert.strictEqual(s.listarPares()[0].repetidas, 0, 'sem cópias a mais, o botão esconde-se');
  // A mais recente está incompleta: não se mexe em nada.
  copia('velha-3', orig.mt - 5000, {}); ponte.estado.ficheiros[orig.id].pc = 2;
  assert.strictEqual(s.listarRepetidos(par.id).itens.length, 0);
  ok('cópias repetidas: lista e manda para a Reciclagem só as que estão a mais');

  // ---- Contador: vídeo visto pelo sondador enquanto o trabalhador esperava por espaço no disco ----
  const item = { rel: 'a.mp4', conv: { estado: 'pendente' } };
  const t = { conv: { opcoes: { guardarAoLado: true, minLivreGB: 1 }, videos: [item], feitos: 0, pastas: new Set(), avisos: [] } };
  s._esperarEspaco = async () => { item.conv = { estado: 'nada' }; t.conv.feitos++; return true; };
  s._sondarVideo = async () => ({ acao: 'nada' });
  fs.writeFileSync(path.join(pc, 'a.mp4'), 'x');
  await s._trabalhadorConversao(par, t, srv);
  assert.strictEqual(t.conv.feitos, 1, 'cada vídeo conta uma vez');
  ok('contador dos vídeos verificados não conta duas vezes');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} testes passaram.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
