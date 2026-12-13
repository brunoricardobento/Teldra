'use strict';
// Gestão de discos (canais) com um Telegram simulado: nada toca no Telegram verdadeiro.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const canais = require('../src/canais');
const { PonteTeleDrive } = require('../src/teledrive');

function fakeStorage(inicial) {
  const chans = inicial.map((c) => ({ criador: true, publico: false, about: '', ...c }));
  let next = 900;
  return {
    chans,
    apagados: [],
    async canaisProprios() {
      return chans.map((c) => ({ ...c, about: c.criador && !c.publico ? c.about : null }));
    },
    async criarCanalComDescricao(title, about) {
      const c = { id: String(next++), hash: '7', title, about, criador: true, publico: false };
      chans.push(c);
      return { ...c, type: 'channel' };
    },
    async descricaoCanal(ref) { return chans.find((c) => c.id === ref.id).about; },
    async definirDescricaoCanal(ref, about) { chans.find((c) => c.id === ref.id).about = about; },
    async renomearCanal(ref, title) { chans.find((c) => c.id === ref.id).title = title; },
    async apagarCanal(ref) {
      const i = chans.findIndex((c) => c.id === ref.id);
      this.apagados.push(ref.id);
      chans.splice(i, 1);
    },
    async canalExiste(ref) { return chans.some((c) => c.id === ref.id); },
    fixados: {},
    async fixarAviso(ref, texto, marca) {
      const atual = this.fixados[ref.id];
      if (atual && atual.includes(marca) && atual === texto) return false;
      this.fixados[ref.id] = texto;
      return true;
    },
  };
}

const testes = [];
const t = (nome, fn) => testes.push([nome, fn]);

t('Títulos: prefixo TeleDrive como no TeleDrive original', () => {
  const S = canais.SUFIXO;
  assert.strictEqual(S, ' (NÃO APAGAR NO TELEGRAM)');
  assert.strictEqual(canais.tituloDeNome('Root Teldra'), 'TeleDrive Root Teldra' + S);
  assert.strictEqual(canais.tituloDeNome(''), 'TeleDrive' + S);
  assert.strictEqual(canais.tituloDeNome('TeleDrive Fotos'), 'TeleDrive Fotos' + S);
  assert.strictEqual(canais.tituloDeNome('Fotos' + S), 'TeleDrive Fotos' + S, 'sufixo colado não se duplica');
  assert.strictEqual(canais.tituloDeNome('Fotos', false), 'Fotos' + S);
  assert.strictEqual(canais.nomeDeTitulo('TeleDrive Fotos'), 'Fotos');
  assert.strictEqual(canais.nomeDeTitulo('TeleDrive Fotos' + S), 'Fotos');
  assert.strictEqual(canais.nomeDeTitulo('TeleDrive' + S), 'TeleDrive');
  assert.ok(canais.ehTituloDisco('TeleDrive' + S), 'o TeleDrive continua a reconhecer o título');
  assert.ok(canais.ehTituloDisco('TeleDrive'));
  assert.ok(!canais.ehTituloDisco('Fotos'));
});

t('Limite de 128 caracteres: 93 com prefixo, 103 sem', () => {
  assert.strictEqual(canais.MAX_NOME_COMPAT, 93);
  assert.strictEqual(canais.MAX_NOME_LIVRE, 103);
  assert.strictEqual(canais.tituloDeNome('a'.repeat(93)).length, 128);
  assert.strictEqual(canais.tituloDeNome('a'.repeat(103), false).length, 128);
  assert.throws(() => canais.tituloDeNome('a'.repeat(94)), /93/);
  assert.throws(() => canais.tituloDeNome('a'.repeat(104), false), /103/);
  assert.strictEqual(canais.tituloDeNome('a'.repeat(200), true, { truncar: true }).length, 128);
});

t('Listar: só aceita como disco canais seus, privados, com título e marca', async () => {
  const s = fakeStorage([
    { id: '1', title: 'TeleDrive', about: '#teledrive-storage' },
    { id: '2', title: 'TeleDrive Feito à mão', about: '' },
    { id: '3', title: 'Notícias', about: '', publico: true },
    { id: '4', title: 'Canal de outro', criador: false },
    { id: '5', title: 'Só Teldra', about: 'x\n#teldra-storage' },
    { id: '6', title: 'Receitas', about: '' },
  ]);
  const r = await canais.listarCanais(s);
  assert.deepStrictEqual(r.discos.map((d) => d.id), ['1', '5']);
  assert.strictEqual(r.discos[0].compativel, true);
  assert.strictEqual(r.discos[1].compativel, false);
  const o = Object.fromEntries(r.outros.map((x) => [x.id, x]));
  assert.ok(o['2'].adotavel && !o['2'].mudaTitulo);
  assert.ok(o['6'].adotavel && o['6'].mudaTitulo && o['6'].tituloNovo === 'TeleDrive Receitas' + canais.SUFIXO);
  assert.ok(!o['3'].adotavel && /público/.test(o['3'].motivo));
  assert.ok(!o['4'].adotavel && /criaste/.test(o['4'].motivo));
});

t('Escolher ativo: o guardado, senão "TeleDrive", senão o primeiro', () => {
  const d = [{ id: 'a', title: 'TeleDrive A', nome: 'A' }, { id: 'b', title: 'TeleDrive (NÃO APAGAR NO TELEGRAM)', nome: 'TeleDrive' }];
  assert.strictEqual(canais.escolherAtivo(d, 'a').id, 'a');
  assert.strictEqual(canais.escolherAtivo(d, 'zz').id, 'b');
  assert.strictEqual(canais.escolherAtivo([d[0]], null).id, 'a');
  assert.strictEqual(canais.escolherAtivo([], 'a'), null);
});

t('Arranque: com disco guardado nunca troca nem cria outro (auditoria A3)', () => {
  const d = [{ id: 'a', title: 'TeleDrive A', nome: 'A' }, { id: 'b', title: 'TeleDrive', nome: 'TeleDrive' }];
  assert.deepStrictEqual(canais.decidirArranque({ discos: d }, 'a'), { acao: 'usar', disco: d[0] });
  assert.deepStrictEqual(canais.decidirArranque({ discos: d }, 'zz'), { acao: 'esperar', motivo: 'guardado-ausente' }, 'guardado sumiu: não salta para "TeleDrive"');
  assert.deepStrictEqual(canais.decidirArranque({ discos: [] }, 'a'), { acao: 'esperar', motivo: 'guardado-ausente' }, 'guardado sumiu e lista vazia: não cria canal');
  assert.deepStrictEqual(canais.decidirArranque(null, 'a'), { acao: 'esperar', motivo: 'lista-falhou' });
  assert.deepStrictEqual(canais.decidirArranque(null, null), { acao: 'esperar', motivo: 'lista-falhou' }, 'lista falhou: não cria canal');
  assert.strictEqual(canais.decidirArranque({ discos: d }, null).disco.id, 'b');
  assert.deepStrictEqual(canais.decidirArranque({ discos: [] }, null), { acao: 'antigo' }, 'primeira vez, sem discos: caminho antigo');
});

t('Criar compatível: "TeleDrive " + nome e #teledrive-storage', async () => {
  const s = fakeStorage([]);
  const c = await canais.criarCanal(s, 'Fotos');
  assert.strictEqual(c.title, 'TeleDrive Fotos' + canais.SUFIXO);
  assert.strictEqual(c.nome, 'Fotos', 'o Teldra não mostra o sufixo');
  assert.strictEqual(c.compativel, true);
  assert.ok(s.chans[0].about.includes('#teledrive-storage'));
  assert.ok(s.chans[0].about.includes(canais.AVISO_DESCRICAO), 'aviso na descrição');
  assert.ok(s.chans[0].about.length <= 255);
  assert.ok(s.fixados[c.id] && s.fixados[c.id].includes('NÃO APAGUES'), 'mensagem fixada');
  await canais.renomearCanal(s, c, 'Fotos 2026');
  assert.strictEqual(s.chans[0].title, 'TeleDrive Fotos 2026' + canais.SUFIXO);
  assert.strictEqual(Object.keys(s.fixados).length, 1, 'não fixa a mensagem duas vezes');
  assert.strictEqual((s.chans[0].about.match(/Não o apagues/g) || []).length, 1, 'aviso não se repete');
  const r = await canais.listarCanais(s);
  assert.strictEqual(r.discos.length, 1);
});

t('Criar só Teldra: nome livre e #teldra-storage; ligar compatibilidade depois', async () => {
  const s = fakeStorage([]);
  const c = await canais.criarCanal(s, 'Arquivo Bruno', { compativel: false });
  assert.strictEqual(c.title, 'Arquivo Bruno' + canais.SUFIXO);
  assert.strictEqual(c.nome, 'Arquivo Bruno');
  assert.ok(s.chans[0].about.includes('#teldra-storage'));
  assert.ok(!s.chans[0].about.includes('#teledrive-storage'));
  let r = await canais.listarCanais(s);
  assert.strictEqual(r.discos[0].compativel, false);
  await canais.tornarCompativel(s, r.discos[0]);
  assert.strictEqual(s.chans[0].title, 'TeleDrive Arquivo Bruno' + canais.SUFIXO);
  r = await canais.listarCanais(s);
  assert.strictEqual(r.discos[0].compativel, true);
  await assert.rejects(() => canais.criarCanal(s, '  ', { compativel: false }));
});

t('Usar como disco: junta prefixo e marca, sem perder a descrição', async () => {
  const s = fakeStorage([{ id: '6', title: 'Receitas', about: 'As minhas receitas' }]);
  const r = await canais.listarCanais(s);
  await canais.adotarCanal(s, r.outros[0]);
  assert.strictEqual(s.chans[0].title, 'TeleDrive Receitas' + canais.SUFIXO);
  assert.strictEqual(s.chans[0].about, 'As minhas receitas\n#teledrive-storage\n' + canais.AVISO_DESCRICAO);
  assert.ok(s.fixados['6']);
  const s2 = fakeStorage([{ id: '7', title: 'Receitas', about: '' }]);
  await canais.adotarCanal(s2, (await canais.listarCanais(s2)).outros[0], { compativel: false });
  assert.strictEqual(s2.chans[0].title, 'Receitas' + canais.SUFIXO);
  assert.strictEqual(s2.chans[0].about, '#teldra-storage\n' + canais.AVISO_DESCRICAO);
  const r2 = await canais.listarCanais(s2);
  assert.strictEqual(r2.discos[0].nome, 'Receitas');
});

t('Apagar: exige APAGAR e recusa o último disco', async () => {
  const s = fakeStorage([{ id: '1', title: 'TeleDrive', about: '#teledrive-storage' }, { id: '2', title: 'TeleDrive B', about: '#teledrive-storage' }]);
  await assert.rejects(() => canais.apagarCanal(s, { id: '2' }, { confirmacao: 'apagar', totalDiscos: 2 }), /APAGAR/);
  await assert.rejects(() => canais.apagarCanal(s, { id: '2' }, { confirmacao: 'APAGAR', totalDiscos: 1 }), /único/);
  assert.strictEqual(s.apagados.length, 0);
  await canais.apagarCanal(s, { id: '2' }, { confirmacao: 'APAGAR', totalDiscos: 2 });
  assert.deepStrictEqual(s.apagados, ['2']);
});

t('Índice por canal: ficheiros separados e migração do teledrive.json antigo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-canais-'));
  fs.writeFileSync(path.join(dir, 'teledrive.json'), JSON.stringify({ canal: { id: '1', hash: '7', title: 'TeleDrive' }, ultimoMsgId: 42, ficheiros: { a: { n: 'x' } } }));
  const s = fakeStorage([{ id: '1', title: 'TeleDrive', about: '#teledrive-storage' }, { id: '2', title: 'TeleDrive B', about: '#teledrive-storage' }]);
  const p1 = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '1', hash: '7', title: 'TeleDrive' } });
  assert.strictEqual(p1.estado.ultimoMsgId, 42, 'índice antigo aproveitado');
  assert.ok(fs.existsSync(path.join(dir, 'teledrive-1.json')));
  const p2 = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '2', hash: '7', title: 'TeleDrive B' } });
  assert.strictEqual(p2.estado.ultimoMsgId, 0, 'outro canal começa vazio');
  assert.strictEqual(p2.estado.canal.id, '2');
  assert.ok(await p2.garantirCanal());
  s.chans.splice(1, 1);
  assert.strictEqual(await p2.garantirCanal(), null, 'canal apagado não é recriado nem trocado');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- Reforço: risco de perder dados ----------
t('Apagar: sem a palavra exata APAGAR nunca chega ao Telegram', async () => {
  const s = fakeStorage([{ id: '1', title: 'TeleDrive', about: '#teledrive-storage' }, { id: '2', title: 'TeleDrive B', about: '#teledrive-storage' }]);
  for (const c of [undefined, '', 'apagar', 'Apagar', 'APAGA', 'APAGAR!', 'sim', 'APAGAR APAGAR']) {
    await assert.rejects(() => canais.apagarCanal(s, { id: '2' }, { confirmacao: c, totalDiscos: 2 }));
  }
  await assert.rejects(() => canais.apagarCanal(s, { id: '1' }, { confirmacao: 'APAGAR', totalDiscos: 1 }));
  await assert.rejects(() => canais.apagarCanal(s, { id: '1' }, { confirmacao: 'APAGAR', totalDiscos: 0 }));
  assert.strictEqual(s.apagados.length, 0, 'nenhum canal apagado');
  assert.strictEqual(s.chans.length, 2);
});

t('Usar como disco: recusa canais públicos ou de outros, sem tocar no canal', async () => {
  const s = fakeStorage([
    { id: '3', title: 'Notícias', about: 'x', publico: true },
    { id: '4', title: 'Canal de outro', criador: false },
  ]);
  const r = await canais.listarCanais(s);
  for (const c of r.outros) {
    await assert.rejects(() => canais.adotarCanal(s, c), (e) => e.code === 'EPERM');
  }
  assert.strictEqual(s.chans[0].title, 'Notícias');
  assert.strictEqual(s.chans[0].about, 'x');
  assert.deepStrictEqual(s.fixados, {});
});

t('Nome comprido demais é recusado antes de mexer no Telegram', async () => {
  const s = fakeStorage([{ id: '1', title: 'TeleDrive A' + canais.SUFIXO, about: '#teledrive-storage' }]);
  const antes = s.chans.length;
  await assert.rejects(() => canais.criarCanal(s, 'x'.repeat(canais.MAX_NOME_COMPAT + 1)));
  await assert.rejects(() => canais.renomearCanal(s, { id: '1' }, 'x'.repeat(canais.MAX_NOME_COMPAT + 1)));
  assert.strictEqual(s.chans.length, antes, 'nenhum canal criado');
  assert.strictEqual(s.chans[0].title, 'TeleDrive A' + canais.SUFIXO, 'título intacto');
});

t('Sufixo e limite não quebram o reconhecimento dos discos', async () => {
  const S = canais.SUFIXO;
  const longo = 'TeleDrive ' + 'n'.repeat(200);
  const s = fakeStorage([
    { id: '1', title: 'TeleDrive' + S, about: '#teledrive-storage\n' + canais.AVISO_DESCRICAO },
    { id: '2', title: 'TeleDrive Fotos' + S, about: '#teledrive-storage' },
    { id: '3', title: 'Arquivo' + S, about: '#teldra-storage' },
    { id: '4', title: 'TeleDrive Antigo', about: '#teledrive-storage' },
    { id: '5', title: longo, about: '' },
  ]);
  let r = await canais.listarCanais(s);
  assert.deepStrictEqual(r.discos.map((d) => [d.id, d.nome, d.compativel]),
    [['1', 'TeleDrive', true], ['4', 'Antigo', true], ['3', 'Arquivo', false], ['2', 'Fotos', true]]);
  assert.strictEqual(canais.escolherAtivo(r.discos, null).id, '1', 'predefinido com sufixo continua a ser o "TeleDrive"');
  assert.ok(r.discos.every((d) => !d.nome.includes('NÃO APAGAR')), 'o Teldra nunca mostra o sufixo');
  await canais.adotarCanal(s, r.outros.find((c) => c.id === '5'));
  const t5 = s.chans.find((c) => c.id === '5').title;
  assert.ok(t5.length <= 128 && t5.startsWith('TeleDrive') && t5.endsWith(S));
  r = await canais.listarCanais(s);
  assert.ok(r.discos.some((d) => d.id === '5'), 'canal adotado com título cortado é reconhecido');
});

t('Trocar de disco não mistura índices entre canais', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-troca-'));
  const s = fakeStorage([]);
  const p1 = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '1', hash: '7', title: 'TeleDrive' } });
  p1.estado.ficheiros = { f1: { n: 'so-no-disco-1.txt' } };
  p1.estado.ultimoMsgId = 10;
  p1.guardar();
  const p2 = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '2', hash: '7', title: 'TeleDrive B' } });
  assert.deepStrictEqual(p2.estado.ficheiros, {}, 'disco 2 não vê ficheiros do disco 1');
  p2.estado.ficheiros = { f2: { n: 'so-no-disco-2.txt' } };
  p2.guardar();
  const p1b = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '1', hash: '7', title: 'TeleDrive' } });
  assert.deepStrictEqual(Object.keys(p1b.estado.ficheiros), ['f1'], 'voltar ao disco 1 mostra só os dele');
  assert.strictEqual(p1b.estado.ultimoMsgId, 10);
  // Um índice gravado com outro canal lá dentro nunca é aproveitado.
  fs.writeFileSync(PonteTeleDrive.arquivoDoCanal(dir, '3'), JSON.stringify({ canal: { id: '1' }, ficheiros: { intruso: {} } }));
  const p3 = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '3', hash: '7', title: 'TeleDrive C' } });
  assert.deepStrictEqual(p3.estado.ficheiros, {});
  fs.rmSync(dir, { recursive: true, force: true });
});

t('Disco fixo que desapareceu nunca cria nem adota outro canal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-sumiu-'));
  const s = fakeStorage([{ id: '9', title: 'TeleDrive Outro', about: '#teledrive-storage' }]);
  let criados = 0;
  s.criarCanalComDescricao = async () => { criados++; throw new Error('não devia criar'); };
  const p = new PonteTeleDrive({ storage: s, dadosDir: dir, canal: { id: '1', hash: '7', title: 'TeleDrive' } });
  assert.strictEqual(await p.preparar({ criarSeAusente: true }), null);
  assert.strictEqual(criados, 0);
  assert.strictEqual(p.estado.canal.id, '1', 'não salta para o canal 9');
  fs.rmSync(dir, { recursive: true, force: true });
});

t('Criar pastas não relê o canal inteiro (só as mensagens novas e as do folders.json conhecidas)', async () => {
  const { IndexStore } = require('../src/index-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-pastas-rapidas-'));
  const msgs = new Map();
  let prox = 1;
  const leituras = [];
  let descargas = 0;
  for (let i = 0; i < 300; i++) msgs.set(prox++, { buf: Buffer.from('x'), name: 'velho' + i + '.bin', caption: '' });
  const storage = {
    async uploadBuffer(buf, nome, legenda) { const id = prox++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) { descargas++; const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) msgs.delete(id); },
    async mensagensPorIds(ids) { return ids.filter((id) => msgs.has(id)).map((id) => ({ msg: { id, message: msgs.get(id).caption }, info: { name: msgs.get(id).name } })); },
    async *varrerCanal(ref, minId) { leituras.push(minId || 0); for (const [id, r] of msgs) if (id > (minId || 0) && r.name) yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } }; },
    async canalExiste() { return true; },
  };
  const p = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal: { id: '56', hash: '1', title: 'TeleDrive Rápido' } });
  p.estado.canal = { type: 'channel', id: '56', hash: '1', title: 'TeleDrive Rápido' };
  p.estado.ultimoMsgId = 300; // canal já lido
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  p.aplicar(idx, '/');
  await p.criarPasta('/A', idx);
  await p.criarPasta('/B', idx);
  await p.criarPasta('/B/C', idx);
  assert.ok(!leituras.includes(0), 'nunca relê desde o início: ' + leituras.join(','));
  assert.strictEqual(descargas, 0, 'o folders.json publicado por este Teldra não é descarregado outra vez');
  const pastas = [...msgs.values()].filter((m) => m.name === 'teledrive.folders.json');
  assert.strictEqual(pastas.length, 1, 'fica um só folders.json');
  const conteudo = JSON.parse(pastas[0].buf.toString('utf8'));
  assert.deepStrictEqual(conteudo.f.map((x) => x.n).sort(), ['A', 'B', 'C']);
  // O telemóvel publica outro folders.json: é lido e juntado
  const doTelemovel = { f: [...conteudo.f, { id: 'tel-1', n: 'DoTelemovel', ct: Date.now(), mt: Date.now(), ca: Date.now() }] };
  msgs.set(prox++, { buf: Buffer.from(JSON.stringify(doTelemovel)), name: 'teledrive.folders.json', caption: '' });
  await p.criarPasta('/D', idx);
  const final = JSON.parse([...msgs.values()].find((m) => m.name === 'teledrive.folders.json').buf.toString('utf8'));
  assert.deepStrictEqual(final.f.map((x) => x.n).sort(), ['A', 'B', 'C', 'D', 'DoTelemovel']);
  fs.rmSync(dir, { recursive: true, force: true });
});

t('Formatar disco apaga os ficheiros e a Reciclagem, mantém o canal, o aviso e (por omissão) a cópia da chave', async () => {
  const { IndexStore } = require('../src/index-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-formatar-'));
  const msgs = new Map();
  let prox = 1;
  const apagadasNoTelegram = [];
  const storage = {
    async uploadFile(local, nome, legenda) { const id = prox++; msgs.set(id, { buf: fs.readFileSync(local), name: nome, caption: legenda }); return { msgId: id, size: msgs.get(id).buf.length }; },
    async uploadBuffer(buf, nome, legenda) { const id = prox++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) { const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) { msgs.delete(id); apagadasNoTelegram.push(id); } },
    async *varrerCanal(ref, minId) { for (const [id, r] of msgs) if (id > (minId || 0) && r.name) yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } }; },
    async canalExiste() { return true; },
    async descricaoCanal() { return '#teledrive-storage'; },
  };
  const p = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal: { id: '55', hash: '1', title: 'TeleDrive Fotos' } });
  p.estado.canal = { type: 'channel', id: '55', hash: '1', title: 'TeleDrive Fotos' };
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  p.aplicar(idx, '/');
  for (const n of ['a.txt', 'b.txt']) {
    const f = path.join(dir, n); fs.writeFileSync(f, 'conteudo ' + n);
    await p.uploadArquivo({ caminhoLocal: f, caminhoDrive: '/' + n, index: idx });
  }
  await p.apagar('/b.txt', { lixo: true, index: idx });
  msgs.set(prox++, { buf: Buffer.from('copia'), name: 'teledrive.keybackup', caption: '#teledrive-keybackup' });
  msgs.set(prox++, { buf: Buffer.alloc(0), name: '', caption: '📌 Este canal é um DISCO' }); // aviso fixado (só texto)
  await p.varreduraTotal();
  assert.ok(Object.keys(p.estado.ficheiros).length >= 1, 'antes: há ficheiros');
  const r = await p.formatar();
  assert.ok(r.apagadas >= 2 && r.copiasChaveMantidas === 1, JSON.stringify(r));
  assert.deepStrictEqual(Object.keys(p.estado.ficheiros), [], 'depois: sem ficheiros');
  assert.strictEqual(p.resumo().lixo, 0, 'Reciclagem vazia');
  const restam = [...msgs.values()].map((m) => m.name || m.caption);
  assert.deepStrictEqual(restam.sort(), ['teledrive.keybackup', '📌 Este canal é um DISCO'].sort());
  assert.strictEqual(p.estado.canal.id, '55', 'o canal fica');
  const r2 = await p.formatar({ apagarCopiaChave: true });
  assert.strictEqual(r2.apagadas, 1);
  assert.deepStrictEqual([...msgs.values()].map((m) => m.caption), ['📌 Este canal é um DISCO']);
  fs.rmSync(dir, { recursive: true, force: true });
});

t('Arranque rápido: releitura completa em segundo plano não esvazia o índice e apanha apagados de fora', async () => {
  const { IndexStore } = require('../src/index-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-sombra-'));
  const msgs = new Map();
  let prox = 1;
  const storage = {
    async uploadFile(local, nome, legenda) { const id = prox++; msgs.set(id, { buf: fs.readFileSync(local), name: nome, caption: legenda }); return { msgId: id, size: msgs.get(id).buf.length }; },
    async uploadBuffer(buf, nome, legenda) { const id = prox++; msgs.set(id, { buf: Buffer.from(buf), name: nome, caption: legenda }); return { msgId: id, size: buf.length }; },
    async editCaption(id, legenda) { const m = msgs.get(id); if (m) m.caption = legenda; },
    async downloadMessage(m) { const r = msgs.get(m.id); return r ? r.buf : Buffer.alloc(0); },
    async deleteMessages(ids) { for (const id of ids) msgs.delete(id); },
    async *varrerCanal(ref, minId) {
      for (const [id, r] of [...msgs]) {
        if (id > (minId || 0) && r.name) { await new Promise((ok) => setImmediate(ok)); yield { msg: { id, message: r.caption }, info: { name: r.name, size: r.buf.length } }; }
      }
    },
    async canalExiste() { return true; },
    async descricaoCanal() { return '#teledrive-storage'; },
  };
  const canal = { id: '66', hash: '1', title: 'TeleDrive' };
  const p = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal });
  const idx = new IndexStore(path.join(dir, 'indice.json'));
  p.aplicar(idx, '/');
  for (const n of ['a.txt', 'b.txt', 'c.txt']) {
    const f = path.join(dir, n); fs.writeFileSync(f, 'x ' + n);
    await p.uploadArquivo({ caminhoLocal: f, caminhoDrive: '/' + n, index: idx });
  }
  await p.varreduraTotal();
  const total = Object.keys(p.estado.ficheiros).length;
  assert.strictEqual(total, 3);
  // b.txt apagado "no telemóvel": a mensagem desaparece sem o Teldra saber.
  const idB = [...msgs].find(([, r]) => r.name === 'b.txt')[0];
  msgs.delete(idB);
  const p2 = new PonteTeleDrive({ storage, dadosDir: dir, tmpDir: path.join(dir, 't'), canal });
  await p2.varreduraIncremental();
  assert.strictEqual(Object.keys(p2.estado.ficheiros).length, 3, 'incremental não vê apagados');
  const vivo = p2.estado.ficheiros;
  const prom = p2.varreduraTotalSombra();
  await new Promise((ok) => setImmediate(ok));
  assert.strictEqual(p2.estado.ficheiros, vivo, 'durante a releitura o índice em uso fica intacto');
  assert.strictEqual(Object.keys(p2.estado.ficheiros).length, 3);
  const r = await prom;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(Object.keys(p2.estado.ficheiros).length, 2, 'b.txt saiu depois da releitura');
  assert.ok(p2.estado.varridoTotalEm > 0);
  // Se o disco mudar durante a releitura, a cópia é deitada fora.
  const prom2 = p2.varreduraTotalSombra();
  p2.guardar();
  const r2 = await prom2;
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(Object.keys(p2.estado.ficheiros).length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

t('Telegram > Dispositivos mostra o Teldra com a versão e o sistema reais (não «Xerife TeleDisco 0.9.2»)', async () => {
  const { identificacaoDispositivo } = require('../src/telegram');
  const pkg = require('../package.json');
  const d = identificacaoDispositivo();
  assert.ok(d.deviceModel.startsWith('Teldra'), d.deviceModel);
  assert.strictEqual(d.appVersion, pkg.version);
  assert.ok(/^(Windows|Linux|macOS|\w+) /.test(d.systemVersion), d.systemVersion);
  assert.ok(!/Xerife|TeleDisco/i.test(JSON.stringify(d)));
});

t('Língua dos avisos: reconhece o sufixo nas 8 línguas; mudar a língua reescreve título, descrição e fixada (prefixo e marcas intactos)', async () => {
  assert.deepStrictEqual(Object.keys(canais.LINGUAS).sort(), require('../src/idiomas').IDIOMAS.slice().sort(), 'Avisos em todas as línguas do Teldra');
  for (const l of Object.keys(canais.LINGUAS)) {
    const suf = canais.LINGUAS[l].sufixo;
    assert.ok(canais.LINGUAS[l].aviso.length + 40 < 255, 'Aviso comprido demais: ' + l);
    assert.strictEqual(canais.nomeDeTitulo('TeleDrive Fotos' + suf), 'Fotos', l);
    assert.strictEqual(canais.semSufixo('Arquivo' + suf), 'Arquivo', l);
  }
  const P = canais.LINGUAS.pt, E = canais.LINGUAS.en, Z = canais.LINGUAS.zh;
  const s = fakeStorage([
    { id: '1', title: 'TeleDrive' + P.sufixo, about: '#teledrive-storage\n' + P.aviso },
    { id: '2', title: 'TeleDrive Fotos' + P.sufixo, about: 'As minhas fotos\n#teledrive-storage\n' + P.aviso },
    { id: '3', title: 'Só meu' + P.sufixo, about: '#teldra-storage\n' + P.aviso },
    { id: '4', title: 'TeleDrive ' + 'x'.repeat(98) + P.sufixo, about: '#teledrive-storage' },
  ]);
  for (const id of ['1', '2', '3']) s.fixados[id] = canais.textoFixado('pt');
  const r = await canais.mudarLinguaDiscos(s, 'en', { pausaMs: 0 });
  assert.strictEqual(r.discos, 4);
  assert.strictEqual(s.chans[0].title, 'TeleDrive' + E.sufixo);
  assert.strictEqual(s.chans[1].title, 'TeleDrive Fotos' + E.sufixo);
  assert.strictEqual(s.chans[1].about, 'As minhas fotos\n#teledrive-storage\n' + E.aviso, 'texto do utilizador e marca ficam, aviso troca');
  assert.strictEqual(s.chans[2].title, 'Só meu' + E.sufixo);
  assert.ok(s.chans[2].about.includes('#teldra-storage') && !s.chans[2].about.includes(P.aviso));
  assert.ok(s.chans[3].title.length <= 128 && s.chans[3].title.startsWith('TeleDrive ') && s.chans[3].title.endsWith(E.sufixo), 'nome comprido encurtado');
  assert.strictEqual(s.fixados['2'], canais.textoFixado('en'));
  assert.ok(s.fixados['2'].includes(canais.MARCA_AVISO_FIXADO));
  const lista = await canais.listarCanais(s);
  const nomes = lista.discos.map((d) => d.nome);
  assert.ok(['Fotos', 'Só meu', 'TeleDrive'].every((n) => nomes.includes(n)) && nomes.some((n) => n.startsWith('xxx')), 'o Teldra mostra os nomes sem o aviso: ' + nomes)
  await canais.mudarLinguaDiscos(s, 'zh', { pausaMs: 0 });
  assert.strictEqual(s.chans[1].title, 'TeleDrive Fotos' + Z.sufixo);
  assert.ok(s.chans[1].about.endsWith(Z.aviso) && !s.chans[1].about.includes(E.aviso));
  // Discos novos na língua escolhida
  const c = await canais.criarCanal(s, 'Música');
  assert.strictEqual(c.title, 'TeleDrive Música' + Z.sufixo);
  assert.strictEqual(c.nome, 'Música');
  canais.definirLingua('pt');
});

(async () => {
  let falhas = 0;
  for (const [nome, fn] of testes) {
    try { await fn(); console.log('  [PASS]', nome); }
    catch (e) { falhas++; console.log('  [FAIL]', nome, '\n   ', e.stack); }
  }
  if (falhas) { console.log(`${falhas} teste(s) de discos falharam.`); process.exit(1); }
  console.log(`✓ Todos os ${testes.length} testes de gestão de discos passaram!`);
})();
