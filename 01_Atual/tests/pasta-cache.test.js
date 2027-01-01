'use strict';
/**
 * Pasta da cache escolhida pelo utilizador (src/pasta-cache.js): validação, disco desligado, envios por acabar que
 * ficam na pasta anterior e limpeza que só toca no que é do Teldra. Tudo em pastas temporárias.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pc = require('../src/pasta-cache');
const cm = require('../src/cache-manager');

const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-pasta-cache-')));
let falhas = 0;
async function caso(nome, fn) { try { await fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + (e.stack || e.message)); } }
const nova = (n) => { const p = path.join(T, n); fs.mkdirSync(p, { recursive: true }); return p; };
const semSondas = { sistema: () => 'NTFS', livre: () => 1e12 };
/** Um ficheiro na cache do rclone: sujo = ainda por enviar. */
function naCache(cache, sub, nome, bytes, sujo) {
  const m = path.join(cache, sub, 'vfsMeta', 'r'), d = path.join(cache, sub, 'vfs', 'r');
  fs.mkdirSync(m, { recursive: true }); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, nome), Buffer.alloc(bytes, 7));
  if (sujo !== undefined) fs.writeFileSync(path.join(m, nome), typeof sujo === 'string' ? sujo : JSON.stringify({ Size: bytes, Dirty: sujo }));
  return path.join(d, nome);
}

(async () => {
  await caso('Sem escolha feita, os caminhos são os de sempre e nada se cria nem se limpa', () => {
    const dados = nova('d0');
    const l = pc.resolver(dados, undefined);
    assert.deepStrictEqual(l, { pasta: '', cache: path.join(dados, 'cache'), temp: path.join(dados, 'temp'), tv: path.join(os.tmpdir(), 'teldra-tv'), falta: '' });
    assert.deepStrictEqual(pc.cachesAntigas(dados, undefined, l), []);
    const f = naCache(l.cache, 'telegram', 'lido.bin', 10, false);
    assert.deepStrictEqual(pc.limparAntigas(dados, undefined, l), []);
    assert.ok(fs.existsSync(f));
    assert.deepStrictEqual(fs.readdirSync(dados), ['cache']);
  });

  await caso('Mudar de pasta: o envio por acabar fica na anterior, listado e enviável; o resto liberta-se', () => {
    const dados = nova('d1'), disco = nova('hdd1');
    const antes = pc.resolver(dados);
    const lido = naCache(antes.cache, 'telegram', 'lido.bin', 100, false);
    const porEnviar = naCache(antes.cache, 'telegram', 'filme.mkv', 300, true);
    const semMeta = naCache(antes.cache, 'telegram', 'duvida.bin', 50);
    const metaPartida = naCache(antes.cache, 'telegram', 'partida.bin', 50, '{"Size":');
    const cfg = pc.escolher(disco, { dadosDir: dados, ...semSondas });
    assert.strictEqual(cfg.pasta, path.join(disco, 'Teldra-cache'));
    assert.ok(fs.existsSync(lido) && fs.existsSync(porEnviar), 'escolher não mexe em nada');
    const l = { ...pc.resolver(dados, cfg) };
    assert.strictEqual(l.cache, path.join(disco, 'Teldra-cache', 'cache'));
    l.antigas = pc.cachesAntigas(dados, cfg, l);
    assert.deepStrictEqual(l.antigas, [antes.cache]);
    pc.limparAntigas(dados, cfg, l);
    assert.ok(!fs.existsSync(lido), 'a cópia de leitura sai do SSD');
    for (const f of [porEnviar, semMeta, metaPartida]) assert.ok(fs.existsSync(f), 'fica: ' + f);
    // Outro envio a meio, já na pasta nova: os dois aparecem, o antigo primeiro e sempre «retido».
    naCache(l.cache, 'telegram', 'novo.zip', 20, true);
    const p = cm.pendentesRclone(dados, l);
    assert.strictEqual(p.length, 1);
    assert.deepStrictEqual(p[0].ficheiros.map((f) => [f.rel, f.retido]), [['/filme.mkv', true], ['/novo.zip', false]]);
    assert.strictEqual(fs.readFileSync(p[0].ficheiros[0].dados).length, 300);
    const e = cm.estatisticasCache(dados, {}, l);
    assert.deepStrictEqual([e.vfsPorEnviarBytes, e.vfsPorEnviarFiles], [320, 2]);
    cm.descartarPendentes([p[0].ficheiros[0]]);
    assert.ok(!fs.existsSync(porEnviar));
  });

  await caso('Voltar à do costume: a pasta escolhida só desaparece quando não tem nada por enviar', () => {
    const dados = nova('d2'), disco = nova('hdd2');
    let cfg = pc.escolher(disco, { dadosDir: dados, ...semSondas });
    const minha = cfg.pasta;
    fs.writeFileSync(path.join(disco, 'foto.jpg'), 'x');
    const f = naCache(path.join(minha, 'cache'), 'gdrive', 'a.zip', 30, true);
    naCache(path.join(minha, 'cache'), 'gdrive', 'b.zip', 30, false);
    cfg = pc.voltarAoPadrao(cfg);
    const l = pc.resolver(dados, cfg);
    assert.strictEqual(l.pasta, ''); assert.strictEqual(l.falta, '');
    l.antigas = pc.cachesAntigas(dados, cfg, l);
    cfg.anteriores = pc.limparAntigas(dados, cfg, l);
    assert.deepStrictEqual(cfg.anteriores, [minha]);
    assert.ok(fs.existsSync(f));
    cm.descartarPendentes(cm.pendentesRclone(dados, l)[0].ficheiros);
    cfg.anteriores = pc.limparAntigas(dados, cfg, l);
    assert.deepStrictEqual(cfg.anteriores, []);
    assert.deepStrictEqual(fs.readdirSync(disco), ['foto.jpg'], 'só sai o que era do Teldra');
  });

  await caso('Um ficheiro do utilizador dentro da «Teldra-cache» trava a remoção da pasta', () => {
    const dados = nova('d3'), disco = nova('hdd3');
    let cfg = pc.escolher(disco, { dadosDir: dados, ...semSondas });
    fs.writeFileSync(path.join(cfg.pasta, 'meu.txt'), 'x');
    const minha = cfg.pasta;
    cfg = pc.voltarAoPadrao(cfg);
    pc.limparAntigas(dados, cfg, pc.resolver(dados, cfg));
    assert.deepStrictEqual(fs.readdirSync(minha), ['meu.txt']);
  });

  await caso('Disco desligado, ou outro disco na mesma letra: usa a do costume, não cria nada e não esquece', async () => {
    const dados = nova('d4'), disco = nova('hdd4');
    const cfg = pc.escolher(disco, { dadosDir: dados, ...semSondas });
    const f = naCache(path.join(cfg.pasta, 'cache'), 'telegram', 'a.zip', 30, true);
    fs.renameSync(disco, disco + '-fora');
    let l = await pc.resolverComEspera(dados, cfg, { esperaMs: 40, passoMs: 10 });
    assert.strictEqual(l.falta, cfg.pasta);
    assert.strictEqual(l.cache, path.join(dados, 'cache'));
    assert.ok(!fs.existsSync(disco), 'não cria a pasta no sítio do disco que falta');
    // Outro disco com uma «Teldra-cache» que não é desta instalação
    fs.mkdirSync(path.join(cfg.pasta, 'temp'), { recursive: true });
    fs.writeFileSync(path.join(cfg.pasta, pc.MARCA), JSON.stringify({ id: 'outra' }));
    fs.writeFileSync(path.join(cfg.pasta, 'temp', 'alheio.bin'), 'x');
    l = pc.resolver(dados, cfg);
    assert.strictEqual(l.falta, cfg.pasta);
    assert.deepStrictEqual(pc.cachesAntigas(dados, cfg, l), []);
    const c2 = pc.voltarAoPadrao(cfg);
    assert.deepStrictEqual(pc.limparAntigas(dados, c2, pc.resolver(dados, c2)), [cfg.pasta]);
    assert.ok(fs.existsSync(path.join(cfg.pasta, 'temp', 'alheio.bin')));
    // O disco certo volta durante a espera
    fs.rmSync(disco, { recursive: true });
    setTimeout(() => fs.renameSync(disco + '-fora', disco), 60);
    l = await pc.resolverComEspera(dados, cfg, { esperaMs: 3000, passoMs: 20 });
    assert.strictEqual(l.pasta, cfg.pasta);
    assert.ok(fs.existsSync(f));
  });

  await caso('Pastas recusadas, sem deixar nada para trás', () => {
    const dados = nova('d5'), disco = nova('hdd5'), ponto = nova('montado5'), sinc = nova('sinc5');
    const o = { dadosDir: dados, pontos: ['T:', ponto], sincronizadas: [sinc], ...semSondas };
    const recusa = (p, re, extra) => assert.throws(() => pc.escolher(p, { ...o, ...extra }), (e) => re.test(e.message) && e.status === 400, String(p));
    recusa('', /caminho completo/); recusa('pasta', /caminho completo/);
    recusa(path.join(T, 'nao-existe'), /não existe/);
    recusa(ponto, /disco da nuvem/); recusa(nova('montado5/dentro'), /disco da nuvem/);
    if (process.platform === 'win32') { recusa('T:\\', /disco da nuvem/); recusa('t:\\Pasta', /disco da nuvem/); }
    recusa(disco, /disco da nuvem/, { sistema: () => 'Teldra' });
    recusa(disco, /disco da nuvem/, { sistema: () => 'fuse.rclone' });
    recusa(disco, /FAT32/, { sistema: () => 'FAT32' });
    recusa(nova('sinc5/sub'), /sincronizada/); recusa(nova('d5/temp'), /dados do Teldra/);
    recusa(disco, /menos de 1 GB/, { livre: () => 1000 });
    // Um atalho (junção) para dentro do disco montado também não passa
    const atalho = path.join(T, 'atalho5');
    fs.symlinkSync(ponto, atalho, 'junction');
    recusa(atalho, /disco da nuvem/);
    assert.deepStrictEqual(fs.readdirSync(disco), []);
    pc.escolher(nova('montado55'), o); // nome parecido com o do ponto de montagem: não é o mesmo
  });

  await caso('«Teldra-cache» alheia fica intacta; a própria volta a servir; as de dentro recusam-se', () => {
    const dados = nova('d6'), disco = nova('hdd6');
    fs.mkdirSync(path.join(disco, 'Teldra-cache')); fs.writeFileSync(path.join(disco, 'Teldra-cache', 'x'), 'x');
    const cfg = pc.escolher(disco, { dadosDir: dados, ...semSondas });
    assert.strictEqual(path.basename(cfg.pasta), 'Teldra-cache-2');
    const o = { dadosDir: dados, cfgPasta: cfg, ...semSondas };
    assert.strictEqual(pc.escolher(disco, o).pasta, cfg.pasta);
    const outra = pc.escolher(cfg.pasta, o);
    assert.deepStrictEqual([outra.pasta, outra.anteriores], [cfg.pasta, []]);
    fs.mkdirSync(path.join(cfg.pasta, 'temp'));
    assert.throws(() => pc.escolher(path.join(cfg.pasta, 'temp'), o), /já é uma cache/);
    assert.throws(() => pc.escolher(cfg.pasta, { dadosDir: dados, ...semSondas }), /já é uma cache/);
    assert.deepStrictEqual(fs.readdirSync(path.join(disco, 'Teldra-cache')), ['x']);
  });

  await caso('O servidor usa a pasta escolhida em todo o lado', () => {
    const ler = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const s = ler('server.js');
    assert.strictEqual(s.split('await montarComRclone({').length - 1, s.split('cacheRaiz: locais.cache').length - 1, 'todas as montagens');
    assert.match(s, /const tmpDir = locais\.temp;/);
    assert.ok(!/(estatisticasCache|pendentesRclone)\(DIR(, cfg\.cache)?\)/.test(s), 'as contas seguem a pasta escolhida');
    assert.ok(!/this\.tmpDir, '\.\.'/.test(ler('src/webdav.js')), 'as prévias não seguem a pasta temporária');
  });

  fs.rmSync(T, { recursive: true, force: true });
  if (falhas) { console.log(`\n${falhas} teste(s) falharam.`); process.exit(1); }
  console.log('\nPasta da cache: tudo certo.');
})();
