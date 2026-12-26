'use strict';
// Sincronizar pastas com «Converter vídeos para MP4» (13/12): tabela original → MP4, nomes, opções, e uma
// sincronização ponta a ponta com vídeos minúsculos (2 s, 160×120) feitos pelo ffmpeg. Sem ffmpeg, só a parte pura.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { IndexStore } = require('../src/index-store');
const conversao = require('../src/conversao-video');
const { Sincronizacao, aplicarConvertidos, normConversao, nomeMp4Livre, lerPastaLocal, criarFiltro } = require('../src/sincronizacao');
const { encontrarFerramentaMedia } = require('../src/media-subs');
// Os vídeos têm 2 s: um PC com menos de 20 GB livres não pode pôr em pausa os casos que não são sobre o espaço.
const MIN_LIVRE_TESTE = 1;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function ateTerminar(s, ms = 60000) {
  const t0 = Date.now();
  while (s.tarefa && s.tarefa.ativa) { if (Date.now() - t0 > ms) throw new Error('sincronização não terminou'); await esperar(50); }
  return s.estadoTarefa();
}

function criarDisco(dir) {
  const index = new IndexStore(path.join(dir, 'indice.json'));
  index.mkdirp('/Telegram');
  const reg = { enviados: [], lixo: [] };
  const b = {
    async uploadArquivo({ caminhoLocal, caminhoDrive, onProgress, index: idx }) {
      const size = fs.statSync(caminhoLocal).size;
      if (onProgress) onProgress(size, size);
      idx.mkdirp(path.posix.dirname(caminhoDrive));
      idx.putFile(caminhoDrive, { size, parts: [{ msgId: reg.enviados.length + 1 }], mtime: Date.now() });
      reg.enviados.push(caminhoDrive);
      return { size };
    },
    async criarPasta(p, idx) { idx.mkdirp(p); },
    async apagar(p, { index: idx }) { idx.remove(p); reg.lixo.push(p); },
  };
  const srv = {
    index, storage: { floodState: { cooldownUntil: 0 } }, tmpDir: path.join(dir, 'temp'),
    _backendDe: (p) => (p.toLowerCase().startsWith('/telegram') ? { kind: 'teledrive', b } : null),
    _track() { return {}; }, _untrack() {}, onActivity() {},
  };
  return { index, reg, srv };
}

function video(ficheiro, args) {
  const r = spawnSync(encontrarFerramentaMedia('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=d=2:s=160x120:r=10', '-f', 'lavfi', '-i', 'sine=d=2', '-shortest', ...args, ficheiro]);
  if (r.status !== 0) throw new Error('ffmpeg: ' + String(r.stderr));
}

async function run() {
  // ---- 1. Partes puras ----
  assert.deepStrictEqual(normConversao({ ativo: true, guardarAoLado: false, original: 'reciclar' }), { ativo: true, guardarAoLado: false, original: 'manter', soConverter: false, minLivreGB: 20, seFalhar: 'nao-enviar' },
    'sem o MP4 na pasta, o original nunca vai para a Reciclagem (o Espelho apagaria o vídeo do disco)');
  assert.deepStrictEqual(normConversao(null), { ativo: false, guardarAoLado: true, original: 'manter', soConverter: false, minLivreGB: 20, seFalhar: 'nao-enviar' });
  assert.strictEqual(normConversao({ ativo: true, guardarAoLado: false, soConverter: true }).soConverter, false, 'só converter obriga a guardar o MP4 na pasta');
  assert.strictEqual(nomeMp4Livre('a/Filme.avi', () => false), 'a/Filme.mp4');
  assert.strictEqual(nomeMp4Livre('a/Filme.mp4', () => false), 'a/Filme (MP4).mp4', 'um .mp4 em HEVC não pode ter o mesmo nome');
  assert.strictEqual(nomeMp4Livre('Filme.mkv', (r) => r === 'Filme.mp4'), 'Filme (MP4).mp4');

  const L = (arr) => new Map(arr.map((x) => [x.rel.toLowerCase(), x]));
  const tabela = { 'f.avi': { mp4: 'f.mp4', size: 100, mtime: 5000, mp4Size: 80, mp4Mtime: 7000 }, 'g.avi': { mp4: 'g.mp4', size: 50, mtime: 1, mp4Size: 40, mp4Mtime: 2 } };
  // MP4 ao lado: o original sai da lista.
  let r = aplicarConvertidos(L([{ rel: 'f.avi', tipo: 'file', size: 100, mtime: 5000 }, { rel: 'f.mp4', tipo: 'file', size: 80, mtime: 7000 }]), tabela);
  assert.deepStrictEqual([...r.local.keys()], ['f.mp4']);
  assert.strictEqual(r.ignorados, 1);
  // MP4 só no disco: o original passa a valer pelo MP4.
  r = aplicarConvertidos(L([{ rel: 'f.avi', tipo: 'file', size: 100, mtime: 5000 }]), tabela);
  assert.deepStrictEqual(r.local.get('f.mp4'), { rel: 'f.mp4', tipo: 'file', size: 80, mtime: 7000, origem: 'f.avi' });
  // Original alterado desde a conversão: volta a valer como está.
  r = aplicarConvertidos(L([{ rel: 'g.avi', tipo: 'file', size: 51, mtime: 1 }]), tabela);
  assert.ok(r.local.has('g.avi') && !r.local.has('g.mp4'));

  // A pasta temporária das conversões nunca entra na sincronização.
  const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-conv0-'));
  fs.mkdirSync(path.join(dir0, conversao.PASTA_CONVERSAO));
  fs.writeFileSync(path.join(dir0, conversao.PASTA_CONVERSAO, 'conv-x.mp4'), 'x');
  fs.writeFileSync(path.join(dir0, 'a.txt'), 'a');
  assert.deepStrictEqual([...lerPastaLocal(dir0, criarFiltro([])).itens.keys()], ['a.txt']);
  // Pasta temporária: na raiz do disco do original, ou a do Teldra se não houver espaço (simulado com 1 PB).
  const raiz = conversao.raizDoDisco(path.join(dir0, 'a.txt'));
  assert.ok(raiz && path.join(dir0, 'a.txt').startsWith(raiz));
  const alt = path.join(dir0, 'alt');
  const semEspaco = conversao.pastaTemporariaPara(path.join(dir0, 'a.txt'), 1e15, alt);
  assert.strictEqual(semEspaco.pasta, alt);
  assert.match(semEspaco.motivo, /sem espaço/);
  assert.strictEqual(conversao.limparPastaConversao(alt), false, 'só apaga pastas com o nome .teldra-conversao');
  assert.ok(fs.existsSync(alt));

  // decidirMp4: o que cada vídeo precisa.
  const v = (codec, extra = {}) => ({ codec_type: 'video', codec_name: codec, ...extra });
  const a = (codec) => ({ codec_type: 'audio', codec_name: codec });
  assert.strictEqual(conversao.decidirMp4([v('h264', { level: 41 }), a('aac')], 'x.mp4').acao, 'nada');
  assert.strictEqual(conversao.decidirMp4([v('h264', { level: 41 }), a('aac')], 'x.mkv').acao, 'remux', 'H.264 em .mkv só muda de contentor');
  assert.strictEqual(conversao.decidirMp4([v('h264', { level: 41 }), a('ac3')], 'x.mp4').acao, 'remux', 'som AC3 num MP4: só o som é convertido');
  assert.strictEqual(conversao.decidirMp4([v('h264', { level: 40 })], 'x.avi').acao, 'remux');
  assert.strictEqual(conversao.decidirMp4([v('hevc'), a('aac')], 'x.mp4').acao, 'converter');
  assert.strictEqual(conversao.decidirMp4([v('h264', { profile: 'High 10', pix_fmt: 'yuv420p10le' })], 'x.mkv').acao, 'converter');

  if (!conversao.disponivel()) { console.log('  (sem ffmpeg: a parte ponta a ponta fica de fora)'); return; }

  // ---- 2. Ponta a ponta: MP4 guardado ao lado, original fica ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-conv-'));
  const pc = path.join(dir, 'pc');
  fs.mkdirSync(path.join(pc, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(pc, 'doc.txt'), 'olá');
  video(path.join(pc, 'sub', 'xvid.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  video(path.join(pc, 'h264.mkv'), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  video(path.join(pc, 'pronto.mp4'), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  const { index, reg, srv } = criarDisco(dir);
  const ficheiro = path.join(dir, 'dados', 'sincronizacao.json');
  const s = new Sincronizacao({ ficheiro, servidorDe: (c) => ({ srv, caminho: c }) });
  s.esperaOrigemMs = 30;
  const par = s.guardarPar({ nome: 'Vídeos', local: pc, destino: '/Telegram/V', modo: 'espelho' });
  s.definirConversao(par.id, { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, original: 'manter' });
  let plano = s.comparar(par.id);
  const analise = await s.analisarVideos(s._par(par.id), plano);
  assert.strictEqual(analise.videos, 3);
  assert.strictEqual(analise.converter, 1, 'o Xvid converte');
  assert.strictEqual(analise.remux, 1, 'o H.264 em .mkv só muda de contentor');
  assert.ok(analise.bytesMp4 > 0 && analise.segundos > 0);
  s.iniciar(par.id);
  let t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'concluída', JSON.stringify(t.erros));
  assert.strictEqual(reg.enviados[0], '/Telegram/V/doc.txt', 'os ficheiros que não são vídeo sobem primeiro');
  assert.deepStrictEqual(reg.enviados.slice().sort(), ['/Telegram/V/doc.txt', '/Telegram/V/h264.mp4', '/Telegram/V/pronto.mp4', '/Telegram/V/sub/xvid.mp4']);
  assert.strictEqual(t.conversao.convertidos, 2);
  assert.ok(fs.existsSync(path.join(pc, 'sub', 'xvid.mp4')) && fs.existsSync(path.join(pc, 'h264.mp4')), 'o MP4 fica ao lado do original');
  assert.ok(fs.existsSync(path.join(pc, 'sub', 'xvid.avi')), 'o original fica');
  const ver = await conversao.verificarMp4(path.join(pc, 'sub', 'xvid.mp4'), 2);
  assert.ok(ver.ok, ver.motivo);
  assert.ok(!fs.existsSync(path.join(conversao.raizDoDisco(path.join(pc, 'doc.txt')), conversao.PASTA_CONVERSAO)) || !fs.readdirSync(path.join(conversao.raizDoDisco(path.join(pc, 'doc.txt')), conversao.PASTA_CONVERSAO)).length,
    'a pasta temporária fica vazia no fim');
  assert.deepStrictEqual(s.dados.pastasConversao, []);
  // Segunda comparação: os originais ficam de fora e os MP4 estão iguais.
  plano = s.comparar(par.id);
  assert.strictEqual(plano.enviar.length, 0, JSON.stringify(plano.enviar));
  assert.strictEqual(plano.apagar.length, 0);
  assert.strictEqual(plano.jaConvertidos, 2);

  // ---- 3. MP4 só no disco (não fica no PC): não reconverte nem apaga do disco no Espelho ----
  const pc2 = path.join(dir, 'pc2');
  fs.mkdirSync(pc2);
  video(path.join(pc2, 'velho.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const par2 = s.guardarPar({ nome: 'Só disco', local: pc2, destino: '/Telegram/W', modo: 'espelho', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: false } });
  s.iniciar(par2.id);
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'concluída', JSON.stringify(t.erros));
  assert.ok(index.get('/Telegram/W/velho.mp4'));
  assert.ok(!fs.existsSync(path.join(pc2, 'velho.mp4')), 'o MP4 não fica no PC');
  for (const p of [srv.tmpDir, path.join(conversao.raizDoDisco(path.join(pc2, 'x')), conversao.PASTA_CONVERSAO)]) assert.ok(!fs.existsSync(p) || !fs.readdirSync(p, { recursive: true }).some((f) => /\.mp4$/.test(f)), 'o MP4 temporário é apagado depois do envio');
  plano = s.comparar(par2.id);
  assert.strictEqual(plano.enviar.length, 0, 'não reconverte');
  assert.strictEqual(plano.apagar.length, 0, 'o MP4 do disco não vai para a Reciclagem');
  // O MP4 desapareceu do disco: volta a converter a partir do original.
  index.remove('/Telegram/W/velho.mp4');
  plano = s.comparar(par2.id);
  assert.deepStrictEqual(plano.enviar.map((x) => x.rel + '<' + x.origem), ['velho.mp4<velho.avi']);
  s.iniciar(par2.id);
  t = await ateTerminar(s);
  assert.ok(index.get('/Telegram/W/velho.mp4'), 'reconvertido e enviado');

  // ---- 4. Original para a Reciclagem do PC (simulada), só depois do envio ----
  const pc3 = path.join(dir, 'pc3');
  fs.mkdirSync(pc3);
  video(path.join(pc3, 'r.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const reciclados = [];
  const original = conversao.paraReciclagemDoPc;
  conversao.paraReciclagemDoPc = async (f) => { assert.ok(index.get('/Telegram/R/r.mp4'), 'o MP4 já estava enviado'); reciclados.push(f); fs.rmSync(f); };
  try {
    const par3 = s.guardarPar({ nome: 'Reciclar', local: pc3, destino: '/Telegram/R', modo: 'espelho', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, original: 'reciclar' } });
    s.iniciar(par3.id);
    t = await ateTerminar(s);
    assert.strictEqual(t.fase, 'concluída', JSON.stringify(t.erros));
    assert.deepStrictEqual(reciclados, [path.join(pc3, 'r.avi')]);
    assert.deepStrictEqual(fs.readdirSync(pc3), ['r.mp4']);
    plano = s.comparar(par3.id);
    assert.strictEqual(plano.enviar.length + plano.apagar.length, 0);
  } finally { conversao.paraReciclagemDoPc = original; }

  // ---- 4b. Disco sem Reciclagem (pen/SD): o original vai para «Teldra - originais convertidos» na raiz do disco ----
  const pc5 = path.join(dir, 'pc5');
  fs.mkdirSync(pc5);
  video(path.join(pc5, 'p.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const movidos = path.join(conversao.raizDoDisco(path.join(pc5, 'p.avi')), conversao.PASTA_ORIGINAIS);
  conversao.paraReciclagemDoPc = async () => { throw Object.assign(new Error('este disco não tem Reciclagem'), { code: 'ESEMRECICLAGEM' }); };
  try {
    const par5 = s.guardarPar({ nome: 'Pen', local: pc5, destino: '/Telegram/P', modo: 'espelho', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, original: 'reciclar' } });
    s.iniciar(par5.id);
    t = await ateTerminar(s);
    assert.deepStrictEqual(fs.readdirSync(pc5), ['p.mp4']);
    const alvo = path.join(movidos, ...path.relative(conversao.raizDoDisco(pc5), path.join(pc5, 'p.avi')).split(path.sep).slice(0, 0), 'p.avi');
    assert.ok(fs.existsSync(path.join(movidos, 'p.avi')) || fs.existsSync(alvo), 'o original foi movido, não apagado');
    assert.ok(t.conversao.avisos.some((x) => /não tem Reciclagem/.test(x)));
  } finally { conversao.paraReciclagemDoPc = original; fs.rmSync(movidos, { recursive: true, force: true }); }

  // ---- 4c. Convertido numa sincronização cancelada antes do envio: o original vai para a Reciclagem quando o MP4 sobe depois ----
  const pc6 = path.join(dir, 'pc6');
  fs.mkdirSync(pc6);
  video(path.join(pc6, 'Q.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const rec6 = [];
  const par6 = s.guardarPar({ nome: 'Depois', local: pc6, destino: '/Telegram/Q', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, original: 'reciclar' } });
  // Simula a sincronização anterior: MP4 já ao lado e registado na tabela, mas nunca enviado.
  video(path.join(pc6, 'Q.mp4'), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  const stQ = fs.statSync(path.join(pc6, 'Q.avi')), stM = fs.statSync(path.join(pc6, 'Q.mp4'));
  s.dados.convertidos[par6.id] = { 'q.avi': { mp4: 'Q.mp4', size: stQ.size, mtime: Math.floor(stQ.mtimeMs), mp4Size: stM.size, mp4Mtime: Math.floor(stM.mtimeMs) } };
  conversao.paraReciclagemDoPc = async (f) => { rec6.push(f); fs.rmSync(f); };
  try {
    s.iniciar(par6.id);
    t = await ateTerminar(s);
    assert.deepStrictEqual(reg.enviados.filter((x) => x.startsWith('/Telegram/Q/')), ['/Telegram/Q/Q.mp4']);
    assert.deepStrictEqual(rec6, [path.join(pc6, 'Q.avi')], 'o original vai para a Reciclagem quando o MP4 sobe');
  } finally { conversao.paraReciclagemDoPc = original; }

  // ---- 6. Fila independente: com o MP4 na pasta, a conversão vai à frente do envio sem limite ----
  const pc7 = path.join(dir, 'pc7');
  fs.mkdirSync(pc7);
  for (const n of ['i1', 'i2', 'i3']) video(path.join(pc7, n + '.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  let todosAntes = null;
  const subirOriginal = srv._backendDe('/Telegram').b.uploadArquivo;
  srv._backendDe('/Telegram').b.uploadArquivo = async function (o) {
    if (todosAntes === null && /\/I\/i\d\.mp4$/.test(o.caminhoDrive)) {
      const t0 = Date.now();
      while (Date.now() - t0 < 20000 && s.tarefa.conv.convertidos < 3) await esperar(50);
      todosAntes = s.tarefa.conv.convertidos === 3;
    }
    return subirOriginal.call(this, o);
  };
  try {
    const par7 = s.guardarPar({ nome: 'Indep', local: pc7, destino: '/Telegram/I', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true } });
    s.iniciar(par7.id);
    t = await ateTerminar(s);
    assert.strictEqual(todosAntes, true, 'os 3 vídeos converteram antes de o primeiro MP4 subir');
    assert.strictEqual(t.conversao.independente, true);
  } finally { srv._backendDe('/Telegram').b.uploadArquivo = subirOriginal; }

  // ---- 7. Pouco espaço livre: a conversão pausa sozinha e o ecrã sabe porquê ----
  const pc8 = path.join(dir, 'pc8');
  fs.mkdirSync(pc8);
  video(path.join(pc8, 'e.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const par8 = s.guardarPar({ nome: 'Espaço', local: pc8, destino: '/Telegram/E', modo: 'atualizar', conversao: { ativo: true, guardarAoLado: true, minLivreGB: 10000 } });
  assert.strictEqual(par8.conversao.minLivreGB, 10000);
  s.esperaEspacoMs = 50;
  s.iniciar(par8.id);
  let st8 = null;
  for (let i = 0; i < 100 && !(st8 && st8.conversao && st8.conversao.semEspaco); i++) { await esperar(30); st8 = s.estadoTarefa(); }
  assert.ok(st8.conversao.semEspaco && st8.conversao.semEspaco.minimoGB === 10000, 'pausa por falta de espaço');
  s.cancelar(true);
  t = await ateTerminar(s);
  assert.ok(!fs.existsSync(path.join(pc8, 'e.mp4')));

  // ---- 8. Só converter: MP4 na pasta, nada sobe; a sincronização seguinte envia só o MP4 ----
  const pc9 = path.join(dir, 'pc9');
  fs.mkdirSync(pc9);
  fs.writeFileSync(path.join(pc9, 'nota.txt'), 'n');
  video(path.join(pc9, 's.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const rec9 = [];
  conversao.paraReciclagemDoPc = async (f) => { rec9.push(f); fs.rmSync(f); };
  try {
    const par9 = s.guardarPar({ nome: 'Só', local: pc9, destino: '/Telegram/S', modo: 'espelho', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, original: 'reciclar', soConverter: true } });
    const pl9 = s.comparar(par9.id);
    const an9 = await s.analisarVideos(s._par(par9.id), pl9);
    assert.strictEqual(an9.soConverter, true);
    assert.strictEqual(an9.converter, 1);
    const antes = reg.enviados.length;
    s.iniciar(par9.id);
    t = await ateTerminar(s);
    assert.strictEqual(t.fase, 'concluída', JSON.stringify(t.erros));
    assert.strictEqual(t.soConverter, true);
    assert.strictEqual(t.percentagem, 100);
    assert.strictEqual(reg.enviados.length, antes, 'só converter não envia nada');
    assert.deepStrictEqual(fs.readdirSync(pc9).sort(), ['nota.txt', 's.mp4']);
    assert.deepStrictEqual(rec9, [path.join(pc9, 's.avi')], 'o original vai para a Reciclagem depois de o MP4 ser verificado');
    s.definirConversao(par9.id, { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, original: 'reciclar', soConverter: false });
    s.iniciar(par9.id);
    t = await ateTerminar(s);
    assert.deepStrictEqual(reg.enviados.slice(antes).sort(), ['/Telegram/S/nota.txt', '/Telegram/S/s.mp4']);
  } finally { conversao.paraReciclagemDoPc = original; }

  // ---- 10. Vídeo estragado (verificação falha): não sobe e fica em «Vídeos com erro»; com «enviar», vai como está ----
  const pc10 = path.join(dir, 'pc10');
  fs.mkdirSync(pc10);
  fs.writeFileSync(path.join(pc10, 'leg.srt'), '1');
  video(path.join(pc10, 'mau.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const verOrig = conversao.verificarMp4;
  conversao.verificarMp4 = async () => ({ ok: false, motivo: 'duração diferente (1 s em vez de 2 s)' });
  try {
    const par10 = s.guardarPar({ nome: 'Estragado', local: pc10, destino: '/Telegram/X', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true } });
    s.iniciar(par10.id);
    t = await ateTerminar(s);
    assert.strictEqual(t.fase, 'concluída', JSON.stringify(t.erros));
    assert.ok(index.get('/Telegram/X/leg.srt') && !index.get('/Telegram/X/mau.avi'), 'o vídeo estragado não sobe');
    assert.strictEqual(t.percentagem, 100, 'a barra chega ao fim sem o vídeo');
    assert.deepStrictEqual(s.listarComErro(par10.id).itens.map((x) => [x.rel, x.enviado]), [['mau.avi', false]]);
    assert.ok(fs.existsSync(path.join(pc10, 'mau.avi')), 'nunca é apagado sozinho');
    const it10 = s.listarComErro(par10.id).itens[0];
    assert.ok(it10.temMp4, 'o MP4 que chumbou fica guardado para o utilizador o ver');
    const raiz10 = conversao.raizDoDisco(path.join(pc10, 'mau.avi'));
    assert.ok(!t.conversao.avisos.some((x) => /mau\.avi/.test(x)), 'sem aviso amarelo: está na janela «Vídeos com erro»');
    assert.strictEqual(t.conversao.seFalhar, 'nao-enviar');
    assert.strictEqual(s.comparar(par10.id).enviar.length, 0, 'não volta a ser tentado');
    s.tentarComErro(par10.id, 'mau.avi');
    const ce10 = path.join(raiz10, conversao.PASTA_COM_ERRO);
    assert.ok(!fs.existsSync(ce10) || !fs.readdirSync(ce10, { recursive: true }).some((f) => /mau\.mp4$/.test(f)), '«Tentar de novo» apaga o MP4 com erro (e a pasta, se ficar vazia)');
    s.definirConversao(par10.id, { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true, seFalhar: 'enviar' });
    s.iniciar(par10.id);
    t = await ateTerminar(s);
    assert.ok(index.get('/Telegram/X/mau.avi'), 'com «enviar como está» sobe');
    assert.deepStrictEqual(s.listarComErro(par10.id).itens.map((x) => [x.rel, x.enviado]), [['mau.avi', true]]);
  } finally { conversao.verificarMp4 = verOrig; }

  // ---- 11. Cancelar (sem ser «já»): não começa conversões nem envios novos e espera que a conversão em curso acabe ----
  const pc11 = path.join(dir, 'pc11');
  fs.mkdirSync(pc11);
  video(path.join(pc11, 'a1.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  video(path.join(pc11, 'a2.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const par11 = s.guardarPar({ nome: 'Cancelar', local: pc11, destino: '/Telegram/C', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true } });
  const antes11 = reg.enviados.length;
  s.iniciar(par11.id);
  let st11 = null;
  for (let i = 0; i < 400 && !(st11 && st11.conversao && st11.conversao.atual); i++) { await esperar(10); st11 = s.estadoTarefa(); }
  assert.ok(st11.conversao.atual, 'há uma conversão em curso');
  st11 = s.cancelar(false);
  assert.ok(st11.aCancelar && st11.cancelarEspera && st11.cancelarEspera.conversao, 'espera pela conversão em curso');
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'cancelada');
  assert.deepStrictEqual(fs.readdirSync(pc11).sort(), ['a1.avi', 'a1.mp4', 'a2.avi'], 'a conversão em curso acabou; a seguinte não começou');
  assert.strictEqual(reg.enviados.length, antes11, 'não começou nenhum envio novo');

  // ---- 12. MP4 já compatível mais abaixo na fila: sobe logo, sem esperar pela conversão dos vídeos de cima ----
  const pc12 = path.join(dir, 'pc12');
  fs.mkdirSync(path.join(pc12, 'a'), { recursive: true }); fs.mkdirSync(path.join(pc12, 'z'), { recursive: true });
  video(path.join(pc12, 'a', 'lento.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  video(path.join(pc12, 'z', 'pronto.mp4'), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  const par12 = s.guardarPar({ nome: 'Ordem', local: pc12, destino: '/Telegram/O', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true } });
  const antes12 = reg.enviados.length;
  const convOrig = conversao.converter;
  let soltarConv; const travao = new Promise((r) => { soltarConv = r; });
  conversao.converter = async (...a) => { await travao; return convOrig(...a); };
  try {
    s.iniciar(par12.id);
    for (let i = 0; i < 500 && !reg.enviados.slice(antes12).includes('/Telegram/O/z/pronto.mp4'); i++) await esperar(10);
    assert.ok(reg.enviados.slice(antes12).includes('/Telegram/O/z/pronto.mp4'), 'o MP4 compatível subiu enquanto o .avi ainda esperava pela conversão');
    soltarConv();
    t = await ateTerminar(s);
    assert.ok(reg.enviados.includes('/Telegram/O/a/lento.mp4'));
  } finally { conversao.converter = convOrig; soltarConv(); }

  // ---- 13. O disco do original desaparece a meio (caso real 20/12, X: USB caiu 58 s): pausa, não marca erro, retoma ----
  const pc13 = path.join(dir, 'pc13'), pc13fora = path.join(dir, 'pc13-fora');
  fs.mkdirSync(pc13);
  video(path.join(pc13, 'v1.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const par13 = s.guardarPar({ nome: 'Disco cai', local: pc13, destino: '/Telegram/D', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true } });
  const conv13 = conversao.converter;
  let caiu = false;
  conversao.converter = async (...a) => {
    if (!caiu) { caiu = true; fs.renameSync(pc13, pc13fora); throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }); }
    return conv13(...a);
  };
  try {
    s.iniciar(par13.id);
    let st13 = null;
    for (let i = 0; i < 500 && !(st13 && st13.pausada); i++) { await esperar(10); st13 = s.estadoTarefa(par13.id); }
    assert.ok(st13.pausada && st13.motivoPausa && st13.motivoPausa.tipo === 'origem', 'pausa por o disco ter desaparecido');
    assert.strictEqual(st13.conversao.falhados, 0, 'não conta como vídeo com erro');
    fs.renameSync(pc13fora, pc13);
    t = await ateTerminar(s);
    assert.ok(reg.enviados.includes('/Telegram/D/v1.mp4'), 'retomou sozinha e o vídeo converteu e subiu');
    assert.strictEqual(s.listarComErro(par13.id).itens.length, 0);
  } finally { conversao.converter = conv13; }

  // ---- 14. Pausar suspende o ffmpeg a meio e retomar continua no mesmo ponto (pedido do Bruno, 20/12) ----
  if (process.platform === 'linux') {
    const pc14 = path.join(dir, 'pc14');
    fs.mkdirSync(pc14);
    const r14 = spawnSync(encontrarFerramentaMedia('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=d=120:s=640x480:r=25',
      '-f', 'lavfi', '-i', 'sine=d=120', '-shortest', '-c:v', 'mpeg4', '-q:v', '2', '-c:a', 'libmp3lame', path.join(pc14, 'longo.avi')]);
    assert.strictEqual(r14.status, 0);
    const par14 = s.guardarPar({ nome: 'Pausa', local: pc14, destino: '/Telegram/P', modo: 'atualizar', conversao: { ativo: true, minLivreGB: MIN_LIVRE_TESTE, guardarAoLado: true } });
    s.iniciar(par14.id);
    const tt = s.tarefas.get(par14.id);
    for (let i = 0; i < 1000 && !(tt.conv.proc.cp && tt.conv.atual && tt.conv.atual.pct > 0); i++) await esperar(10);
    assert.ok(tt.conv.proc.cp, 'há um ffmpeg a correr');
    const estado = () => { try { return fs.readFileSync('/proc/' + tt.conv.proc.cp.pid + '/stat', 'utf8').split(') ')[1][0]; } catch { return '?'; } };
    s.pausar(true, par14.id);
    await esperar(300);
    assert.strictEqual(estado(), 'T', 'o ffmpeg ficou suspenso');
    const pct = tt.conv.atual.pct;
    await esperar(1500);
    assert.strictEqual(tt.conv.atual.pct, pct, 'a conversão não avança em pausa');
    s.pausar(false, par14.id);
    await esperar(300);
    assert.notStrictEqual(estado(), 'T', 'retomou');
    t = await ateTerminar(s, 120000);
    assert.ok(reg.enviados.includes('/Telegram/P/longo.mp4'), 'acabou de converter e subiu');
  }

  // ---- 5. Conversão desligada: os vídeos vão como estão ----
  const pc4 = path.join(dir, 'pc4');
  fs.mkdirSync(pc4);
  video(path.join(pc4, 'n.avi'), ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']);
  const par4 = s.guardarPar({ nome: 'Sem conversão', local: pc4, destino: '/Telegram/N', modo: 'atualizar' });
  s.iniciar(par4.id);
  t = await ateTerminar(s);
  assert.ok(index.get('/Telegram/N/n.avi') && !t.conversao);
}

run().then(() => console.log('✓ sincronização com conversão para MP4: todas as verificações passaram!'), (e) => { console.error('✗', e.stack || e.message); process.exit(1); });
