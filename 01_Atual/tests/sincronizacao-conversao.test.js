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
  assert.deepStrictEqual(normConversao({ ativo: true, guardarAoLado: false, original: 'reciclar' }), { ativo: true, guardarAoLado: false, original: 'manter' },
    'sem o MP4 na pasta, o original nunca vai para a Reciclagem (o Espelho apagaria o vídeo do disco)');
  assert.deepStrictEqual(normConversao(null), { ativo: false, guardarAoLado: true, original: 'manter' });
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
  s.definirConversao(par.id, { ativo: true, guardarAoLado: true, original: 'manter' });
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
  const par2 = s.guardarPar({ nome: 'Só disco', local: pc2, destino: '/Telegram/W', modo: 'espelho', conversao: { ativo: true, guardarAoLado: false } });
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
    const par3 = s.guardarPar({ nome: 'Reciclar', local: pc3, destino: '/Telegram/R', modo: 'espelho', conversao: { ativo: true, guardarAoLado: true, original: 'reciclar' } });
    s.iniciar(par3.id);
    t = await ateTerminar(s);
    assert.strictEqual(t.fase, 'concluída', JSON.stringify(t.erros));
    assert.deepStrictEqual(reciclados, [path.join(pc3, 'r.avi')]);
    assert.deepStrictEqual(fs.readdirSync(pc3), ['r.mp4']);
    plano = s.comparar(par3.id);
    assert.strictEqual(plano.enviar.length + plano.apagar.length, 0);
  } finally { conversao.paraReciclagemDoPc = original; }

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
