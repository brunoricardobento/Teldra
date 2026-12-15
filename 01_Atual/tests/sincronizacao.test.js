'use strict';
// Sincronizar pastas (src/sincronizacao.js): comparação, Espelho/Atualizar, Reciclagem, limite de 10%,
// recuo em FloodWait, pausa/cancelar e rotas /_api/sincronizar-pastas. Tudo simulado, sem Telegram.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const { Sincronizacao, calcularPlano, criarFiltro, lerPastaLocal, sugestoesPastaEspecial } = require('../src/sincronizacao');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function ateTerminar(s, ms = 8000) {
  const t0 = Date.now();
  while (s.tarefa && s.tarefa.ativa) { if (Date.now() - t0 > ms) throw new Error('sincronização não terminou'); await esperar(20); }
  return s.estadoTarefa();
}
function escrever(raiz, rel, conteudo) {
  const f = path.join(raiz, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, conteudo);
  return f;
}

/** Disco simulado: o mesmo contrato que PonteTeleDrive (uploadArquivo, criarPasta, apagar). */
function criarDisco(dir) {
  const index = new IndexStore(path.join(dir, 'indice.json'));
  index.mkdirp('/Telegram');
  const reg = { enviados: [], lixo: [], floodsPorFazer: 0, atraso: 0 };
  const b = {
    async uploadArquivo({ caminhoLocal, caminhoDrive, onProgress, index: idx }) {
      if (reg.floodsPorFazer > 0) { reg.floodsPorFazer--; throw Object.assign(new Error('Telegram em cooldown anti-FloodWait: tenta de novo dentro de 1s.'), { code: 'EBUSY' }); }
      const size = fs.statSync(caminhoLocal).size;
      // Sobe em 5 pedaços; um throw do onProgress interrompe o envio, como no gramjs.
      for (let k = 1; k <= 5; k++) {
        if (reg.atraso) await esperar(reg.atraso / 5);
        if (onProgress) onProgress(Math.floor((size * k) / 5), size);
      }
      idx.mkdirp(path.posix.dirname(caminhoDrive));
      idx.putFile(caminhoDrive, { size, parts: [{ msgId: reg.enviados.length + 1 }], mtime: Date.now() });
      reg.enviados.push(caminhoDrive);
      return { size };
    },
    async criarPasta(p, idx) { idx.mkdirp(p); },
    async criarPastas(lista, idx, prog) { reg.lotesPastas = (reg.lotesPastas || 0) + 1; lista.forEach((p, i) => { idx.mkdirp(p); if (prog) prog(i + 1, lista.length); }); },
    async apagar(p, { lixo, index: idx }) { assert.strictEqual(lixo, true, 'a sincronização só pode mandar para a Reciclagem'); idx.remove(p); reg.lixo.push(p); },
  };
  const srv = {
    index, storage: { floodState: { cooldownUntil: 0 } }, ativos: 0,
    _backendDe: (p) => (p.toLowerCase().startsWith('/telegram') ? { kind: 'teledrive', b } : null),
    _track() { this.ativos++; return {}; }, _untrack() { this.ativos--; }, onActivity() {},
  };
  return { index, reg, srv };
}

async function run() {
  // ---- 1. Filtros e comparação pura ----
  const exc = criarFiltro(['Thumbs.db', '~$*', '*.tmp', 'cache/*']);
  assert.ok(exc('a/Thumbs.db') && exc('~$doc.docx') && exc('x/y.TMP') && exc('cache/z.bin'));
  assert.ok(!exc('fotos/a.jpg') && !exc('outra/cache/z.bin'));

  const L = (arr) => new Map(arr.map((x) => [x.rel.toLowerCase(), x]));
  let pl = calcularPlano({
    local: L([{ rel: 'a.txt', tipo: 'file', size: 5, mtime: 1000 }, { rel: 'b.txt', tipo: 'file', size: 7, mtime: 9000 }, { rel: 'c.txt', tipo: 'file', size: 3, mtime: 1000 }, { rel: 'vazio.txt', tipo: 'file', size: 0, mtime: 1 }, { rel: 'P', tipo: 'dir' }]),
    remoto: L([{ rel: 'a.txt', tipo: 'file', size: 5, mtime: 5000 }, { rel: 'b.txt', tipo: 'file', size: 7, mtime: 5000 }, { rel: 'c.txt', tipo: 'file', size: 4, mtime: 5000 }, { rel: 'velho.txt', tipo: 'file', size: 1, mtime: 1 }, { rel: 'Q', tipo: 'dir' }, { rel: 'Q/x', tipo: 'file', size: 1, mtime: 1 }]),
    modo: 'espelho',
  });
  assert.deepStrictEqual(pl.enviar.map((x) => x.rel + ':' + x.motivo).sort(), ['b.txt:alterado', 'c.txt:alterado']);
  assert.deepStrictEqual(pl.pastas, ['P']);
  assert.deepStrictEqual(pl.apagar.map((x) => x.rel).sort(), ['Q', 'velho.txt'], 'só a pasta de topo vai para a Reciclagem');
  assert.strictEqual(pl.resumo.apagarFicheiros, 2);
  assert.strictEqual(pl.resumo.vazios, 1);
  assert.strictEqual(pl.resumo.requerConfirmacao, true, '2 de 5 ficheiros é mais de 10%');
  // Com memória da última sincronização, a data do PC decide (mesmo que o disco tenha data mais recente).
  pl = calcularPlano({
    local: L([{ rel: 'a.txt', tipo: 'file', size: 5, mtime: 5000 }]),
    remoto: L([{ rel: 'a.txt', tipo: 'file', size: 5, mtime: 9999 }]),
    memoria: { 'a.txt': { size: 5, mtime: 1000 } },
  });
  assert.strictEqual(pl.enviar.length, 1);
  pl = calcularPlano({ local: L([]), remoto: L([{ rel: 'z', tipo: 'file', size: 1, mtime: 1 }]), modo: 'atualizar' });
  assert.strictEqual(pl.apagar.length, 0, 'Atualizar nunca apaga');
  // Envio cortado a meio (faltam partes no canal): mesmo tamanho, mas volta a ser enviado.
  pl = calcularPlano({
    local: L([{ rel: 'jogo.wux', tipo: 'file', size: 9, mtime: 1000 }]),
    remoto: L([{ rel: 'jogo.wux', tipo: 'file', size: 9, mtime: 5000, incompleto: true }]),
    memoria: { 'jogo.wux': { size: 9, mtime: 1000 } }, modo: 'atualizar',
  });
  assert.deepStrictEqual(pl.enviar.map((x) => x.rel + ':' + x.motivo), ['jogo.wux:alterado'], 'incompleto no disco = enviar outra vez');

  // ---- 2. Ponta a ponta com disco simulado ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-sync-'));
  const pc = path.join(dir, 'pc');
  escrever(pc, 'fotos/a.jpg', 'aaaa');
  escrever(pc, 'fotos/b.jpg', 'bbbbbbbb');
  escrever(pc, 'doc.txt', 'olá');
  escrever(pc, 'Thumbs.db', 'x');
  escrever(pc, 'vazio.bin', '');
  fs.mkdirSync(path.join(pc, 'pasta vazia'));
  const { index, reg, srv } = criarDisco(dir);
  index.mkdirp('/Telegram/Backup/antigo');
  index.putFile('/Telegram/Backup/antigo/x.bin', { size: 1, parts: [], mtime: 1 });
  for (let i = 0; i < 30; i++) index.putFile('/Telegram/Backup/r' + i + '.bin', { size: 1, parts: [], mtime: 1 });
  index.putFile('/Telegram/Backup/teledrive.index.json.gz', { size: 9, parts: [], mtime: 1 });

  const ficheiro = path.join(dir, 'dados', 'sincronizacao.json');
  const s = new Sincronizacao({ ficheiro, servidorDe: (c) => ({ srv, caminho: c }), esperaFloodMinMs: 50 });
  assert.throws(() => s.guardarPar({ local: 'relativo', destino: '/Telegram/x' }), /caminho completo/);
  assert.throws(() => s.guardarPar({ local: pc, destino: '/_recent' }), /Recentes/);
  const naRaiz = s.guardarPar({ nome: 'Raiz', local: pc, destino: '/', modo: 'atualizar' }); // a raiz do disco também serve
  s.apagarPar(naRaiz.id);
  const par = s.guardarPar({ nome: 'Backup', local: pc, destino: '/Telegram/Backup', modo: 'espelho' });
  assert.ok(par.exclusoes.includes('Thumbs.db'));

  let plano = s.comparar(par.id);
  assert.strictEqual(plano.enviar.length, 3);
  assert.strictEqual(plano.resumo.apagarFicheiros, 31, 'antigo/x.bin + 30 r*.bin; o ficheiro interno do TeleDrive nunca conta');
  assert.ok(plano.resumo.requerConfirmacao);
  assert.ok(!plano.apagar.some((x) => /teledrive\./.test(x.rel)));

  // Sem confirmação: envia e adia os apagamentos.
  reg.floodsPorFazer = 1;
  s.iniciar(par.id);
  assert.throws(() => s.iniciar(par.id), /Já há uma sincronização/);
  let t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'concluída');
  assert.strictEqual(t.ficheirosFeitos, 3);
  assert.strictEqual(t.percentagem, 100);
  assert.strictEqual(t.bytesFeitos, 4 + 8 + Buffer.byteLength('olá'));
  assert.strictEqual(reg.enviados.length, 3, 'o FloodWait repete o mesmo ficheiro uma vez, sem duplicar');
  assert.strictEqual(t.apagamentosAdiados, 31, 'pasta antigo + 30 ficheiros soltos');
  assert.strictEqual(reg.lixo.length, 0);
  assert.ok(index.get('/Telegram/Backup/pasta vazia'), 'pastas vazias também são criadas');
  assert.strictEqual(reg.lotesPastas, 1, 'as pastas são criadas de uma vez (uma só publicação no Telegram)');
  assert.strictEqual(t.pastasTotal, 2, 'fotos e pasta vazia');
  assert.ok(!index.get('/Telegram/Backup/Thumbs.db'));
  assert.strictEqual(srv.ativos, 0, 'cada envio entra e sai do registo de transferências');

  // Com confirmação: vai tudo o que sobra para a Reciclagem (pasta de topo + ficheiros soltos).
  s.iniciar(par.id, { confirmarApagar: true });
  t = await ateTerminar(s);
  assert.strictEqual(t.ficheirosTotal, 0, 'nada a reenviar');
  assert.strictEqual(t.apagados, 31);
  assert.ok(reg.lixo.includes('/Telegram/Backup/antigo'));
  assert.ok(index.get('/Telegram/Backup/teledrive.index.json.gz'), 'ficheiro interno intocado');

  // Alteração no PC: só esse ficheiro volta a subir.
  await esperar(30);
  escrever(pc, 'doc.txt', 'olá mundo');
  plano = s.comparar(par.id);
  assert.deepStrictEqual(plano.enviar.map((x) => x.rel + ':' + x.motivo), ['doc.txt:alterado']);
  // Mesmo tamanho, data nova (graças à memória guardada).
  const fB = path.join(pc, 'fotos', 'b.jpg');
  fs.writeFileSync(fB, 'BBBBBBBB');
  const futuro = new Date(Date.now() + 60000); fs.utimesSync(fB, futuro, futuro);
  plano = s.comparar(par.id);
  assert.deepStrictEqual(plano.enviar.map((x) => x.rel).sort(), ['doc.txt', 'fotos/b.jpg']);

  // Pausa e cancelar.
  reg.atraso = 150;
  s.iniciar(par.id);
  s.pausar(true);
  assert.strictEqual(s.estadoTarefa().pausada, true);
  await esperar(250);
  const feitosEmPausa = s.estadoTarefa().ficheirosFeitos;
  await esperar(200);
  assert.strictEqual(s.estadoTarefa().ficheirosFeitos, feitosEmPausa, 'em pausa não avança para o ficheiro seguinte');
  s.cancelar();
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'cancelada');
  assert.ok(t.ficheirosFeitos < 2);
  reg.atraso = 0;

  // Pausa com ficheiro em curso: «A pausar…»; «Pausar já» interrompe e recomeça esse ficheiro do zero.
  reg.atraso = 400;
  const enviadosAntes = reg.enviados.length;
  s.iniciar(par.id);
  const primeiro = s.tarefa.fila[0].rel;
  await esperar(120);
  let e1 = s.pausar(true);
  assert.ok(e1.aPausar && e1.atual && e1.atual.rel === primeiro, 'pausa pedida com envio a decorrer');
  e1 = s.interromperAgora();
  assert.ok(e1.aInterromper);
  await esperar(250);
  e1 = s.estadoTarefa();
  assert.ok(!e1.aPausar && !e1.atual && e1.pausada, 'interrompido: fica em pausa sem ficheiro em curso');
  assert.strictEqual(e1.ficheirosFeitos, 0);
  assert.strictEqual(e1.bytesFeitos, 0, 'os bytes do ficheiro interrompido não contam');
  assert.strictEqual(reg.enviados.length, enviadosAntes, 'nada ficou meio enviado no disco');
  assert.strictEqual(s.tarefa.fila[0].rel, primeiro, 'o ficheiro interrompido volta à cabeça da fila');
  reg.atraso = 0;
  s.pausar(false);
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'concluída');
  assert.ok(reg.enviados.length > enviadosAntes);
  // Cancelar, como Pausar: com um ficheiro a meio, espera que ele acabe de subir («A cancelar…») e para a seguir.
  escrever(pc, 'fotos/a.jpg', 'aaaaa'); escrever(pc, 'fotos/b.jpg', 'bbbbbbbbb'); escrever(pc, 'doc.txt', 'olá mundo!');
  reg.atraso = 400;
  let enviadosC = reg.enviados.length;
  s.iniciar(par.id);
  await esperar(120);
  let ec = s.cancelar();
  assert.ok(ec.aCancelar && !ec.cancelarJa && ec.atual, '«A cancelar…» com o ficheiro em curso');
  assert.ok(!ec.aPausar, 'cancelar não se confunde com pausar');
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'cancelada');
  assert.strictEqual(t.ficheirosFeitos, 1, 'o ficheiro em curso acabou de subir e parou logo a seguir');
  assert.strictEqual(reg.enviados.length, enviadosC + 1);
  // «Não cancelar» desiste e a sincronização vai até ao fim.
  s.iniciar(par.id);
  await esperar(120);
  assert.ok(s.cancelar().aCancelar);
  assert.ok(!s.naoCancelar().aCancelar);
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'concluída');
  // Pausa à espera do ficheiro e depois Cancelar: o cancelamento toma o lugar da pausa.
  escrever(pc, 'fotos/a.jpg', 'aaaaaa'); escrever(pc, 'fotos/b.jpg', 'bbbbbbbbbb');
  s.iniciar(par.id);
  await esperar(120);
  assert.ok(s.pausar(true).aPausar);
  ec = s.cancelar();
  assert.ok(ec.aCancelar && !ec.aPausar && !ec.pausada);
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'cancelada');
  assert.strictEqual(t.ficheirosFeitos, 1);
  // «Cancelar já» a meio de um ficheiro interrompe-o logo (e nada fica meio enviado).
  escrever(pc, 'grande.bin', 'x'.repeat(1000));
  reg.atraso = 2000;
  enviadosC = reg.enviados.length;
  const t0c = Date.now();
  s.iniciar(par.id);
  await esperar(100);
  assert.ok(s.cancelar().aCancelar);
  ec = s.cancelar(true);
  assert.ok(ec.cancelarJa);
  t = await ateTerminar(s);
  assert.strictEqual(t.fase, 'cancelada');
  assert.ok(Date.now() - t0c < 1500, 'não esperou pelo fim do ficheiro');
  assert.strictEqual(reg.enviados.length, enviadosC, 'nada ficou meio enviado');
  reg.atraso = 0;
  s.iniciar(par.id); await ateTerminar(s);

  // Fila para o panorama de envios: só o que falta, no formato combinado.
  escrever(pc, 'fila-a.txt', 'a'); escrever(pc, 'fila-b.txt', 'b');
  reg.atraso = 100;
  s.iniciar(par.id);
  await esperar(20);
  const fila = s.listarFila();
  assert.ok(fila.length >= 1 && fila[0].origem === 'sincronizacao' && fila[0].par === 'Backup' && fila[0].caminho.startsWith('/Telegram/Backup/'));
  await ateTerminar(s);
  assert.deepStrictEqual(s.listarFila(), []);
  reg.atraso = 0;

  // Pasta do PC desaparecida (disco externo desligado): recusa, não apaga nada.
  const par2 = s.guardarPar({ nome: 'USB', local: path.join(dir, 'nao-existe'), destino: '/Telegram/Backup', modo: 'espelho' });
  assert.throws(() => s.comparar(par2.id), /não existe/);

  // Pasta do PC vazia com ficheiros no disco: o Comparar diz isso e a sincronização recusa (nunca esvazia o disco).
  fs.mkdirSync(path.join(dir, 'vazia'));
  const par3 = s.guardarPar({ nome: 'Vazia', local: path.join(dir, 'vazia'), destino: '/Telegram/Backup', modo: 'espelho' });
  const pv = s.comparar(par3.id);
  assert.strictEqual(pv.lidoNoPc.ficheiros, 0);
  assert.ok(pv.resumo.ficheirosRemotos > 0);
  assert.throws(() => s.iniciar(par3.id, { confirmarApagar: true }), /Não encontrei ficheiros/);
  assert.strictEqual(s.comparar(par.id).lidoNoPc.ficheiros, 7, 'a contagem do PC aparece no plano');
  s.apagarPar(par3.id);

  // Pasta especial vazia (Música só com desktop.ini): mostra o que ignorou e sugere a pasta verdadeira.
  {
    const casa = path.join(dir, 'casa');
    escrever(casa, 'Music/desktop.ini', '[.ShellClassInfo]');
    escrever(casa, 'OneDrive/Music/faixa.mp3', 'mp3');
    escrever(casa, 'Lib/Musicas/b.mp3', 'mp3');
    const appdata = path.join(casa, 'AppData');
    escrever(appdata, 'Microsoft/Windows/Libraries/Music.library-ms', '<libraryDescription><searchConnectorDescriptionList><searchConnectorDescription><simpleLocation><url>' + path.join(casa, 'Lib', 'Musicas') + '</url></simpleLocation></searchConnectorDescription></searchConnectorDescriptionList></libraryDescription>');
    const lido = lerPastaLocal(path.join(casa, 'Music'), criarFiltro(['desktop.ini']));
    assert.deepStrictEqual(lido.contagem.ignorados, [{ rel: 'desktop.ini', regra: 'desktop.ini' }]);
    const sug = await sugestoesPastaEspecial(path.join(casa, 'Music'), 'linux', { OneDrive: path.join(casa, 'OneDrive') });
    assert.deepStrictEqual(sug.map((x) => x.origem), ['OneDrive']);
    // A leitura da biblioteca só se faz no Windows; aqui confirma-se que não rebenta e que pastas comuns não sugerem nada.
    assert.deepStrictEqual(await sugestoesPastaEspecial(path.join(casa, 'Lib'), 'linux', {}), []);
  }

  // Persistência: pares e último resultado sobrevivem ao reinício.
  const s2 = new Sincronizacao({ ficheiro, servidorDe: (c) => ({ srv, caminho: c }) });
  assert.strictEqual(s2.listarPares().length, 2);
  assert.ok(s2.listarPares()[0].ultimo && s2.listarPares()[0].ultimo.quando);

  // Agendamento: corre quando passa o intervalo e não volta a correr antes.
  s.apagarPar(par2.id);
  s.guardarPar({ ...s.listarPares()[0], intervaloMin: 5 });
  escrever(pc, 'novo.txt', 'n');
  assert.strictEqual(s._verificarAgenda(Date.now()), null, 'ainda não passaram 5 minutos');
  assert.ok(s._verificarAgenda(Date.now() + 6 * 60000), 'passaram 5 minutos');
  t = await ateTerminar(s);
  assert.ok(t.automatico && reg.enviados.includes('/Telegram/Backup/novo.txt'));

  // Leitura local ignora atalhos simbólicos.
  try { fs.symlinkSync(path.join(pc, 'fotos'), path.join(pc, 'atalho')); } catch {}
  const lido = lerPastaLocal(pc, criarFiltro([]));
  assert.ok(!lido.itens.has('atalho/a.jpg'));

  // ---- 2b. Telegram + Google Drive ligados: o painel mostra /Music, o índice tem /Telegram/Music ----
  {
    const idx = new IndexStore(path.join(dir, 'duplo.json'));
    idx.mkdirp('/Telegram/Music'); idx.mkdirp('/GoogleDrive/Docs');
    const dentro = (r) => (p) => { const n = p.toLowerCase(); return n === r || n.startsWith(r + '/'); };
    const sd = {
      index: idx, ponte: { subRaiz: '/Telegram' }, gdrive: { subRaiz: '/GoogleDrive' },
      _temTelegram: () => true, _temGoogle: () => true,
      _backendDe: (p) => (dentro('/telegram')(p) ? { kind: 'teledrive', b: {} } : dentro('/googledrive')(p) ? { kind: 'gdrive', b: {} } : null),
    };
    assert.strictEqual(Sincronizacao.caminhoReal(sd, '/Music'), '/Telegram/Music');
    assert.strictEqual(Sincronizacao.caminhoReal(sd, '/Docs', 'teledrive'), '/GoogleDrive/Docs', 'a pasta que já existe ganha');
    assert.strictEqual(Sincronizacao.caminhoReal(sd, '/Nova', 'gdrive'), '/GoogleDrive/Nova');
    assert.strictEqual(Sincronizacao.caminhoReal(sd, '/Telegram/Music'), '/Telegram/Music');
    const sx = new Sincronizacao({ ficheiro: path.join(dir, 'duplo-sync.json'), servidorDe: (c) => ({ srv: sd, caminho: c }) });
    const px = sx.guardarPar({ nome: 'Música', local: pc, destino: '/Music', modo: 'atualizar' });
    assert.strictEqual(px.destino, '/Telegram/Music', 'o par guarda o caminho real');
  }

  // ---- 2c. Disco do PC desligado a meio: pausa (sem erros) e retoma sozinha quando volta ----
  {
    const d2 = path.join(dir, 'desligado'); fs.mkdirSync(d2);
    const usb = path.join(d2, 'usb');
    for (let i = 0; i < 6; i++) escrever(usb, 'f' + i + '.bin', 'x'.repeat(100));
    const { reg: r2, srv: srv2 } = criarDisco(d2);
    const logs = [];
    const sd = new Sincronizacao({ ficheiro: path.join(d2, 'sync.json'), servidorDe: (c) => ({ srv: srv2, caminho: c }), log: (...m) => logs.push(m.join(' ')) });
    const pu = sd.guardarPar({ nome: 'USB', local: usb, destino: '/Telegram/USB', modo: 'atualizar' });
    r2.atraso = 150;
    sd.iniciar(pu.id);
    while (r2.enviados.length < 2) await esperar(10);
    fs.renameSync(usb, usb + '-fora'); // «desliga» o disco
    let e2;
    const t1 = Date.now();
    do { await esperar(20); e2 = sd.estadoTarefa(); } while (!(e2.pausada && e2.motivoPausa) && Date.now() - t1 < 3000);
    assert.ok(e2.ativa && e2.pausada, 'a sincronização ficou em pausa');
    assert.strictEqual(e2.motivoPausa.tipo, 'origem');
    assert.ok(/deixou de estar acessível/.test(e2.motivoPausa.texto));
    assert.strictEqual(e2.totalErros, 0, 'o disco desligado não marca ficheiros com erro');
    assert.ok(e2.porEnviar >= 3, 'os ficheiros que faltam continuam na fila');
    assert.ok(e2.percentagem < 100);
    r2.atraso = 0;
    fs.renameSync(usb + '-fora', usb); // volta a ligar
    const tf = await ateTerminar(sd);
    assert.strictEqual(tf.fase, 'concluída');
    assert.strictEqual(tf.enviados, 6);
    assert.strictEqual(new Set(r2.enviados).size, 6, 'todos os ficheiros subiram');
    assert.ok(logs.some((l) => /voltou a estar acessível/.test(l)));

    // Erros de envio: não contam como enviados nem na percentagem; o mesmo erro 10 vezes seguidas pausa.
    for (let i = 0; i < 14; i++) escrever(usb, 'e' + String(i).padStart(2, '0') + '.bin', 'y'.repeat(100));
    const up = srv2._backendDe('/telegram').b.uploadArquivo;
    srv2._backendDe('/telegram').b.uploadArquivo = async () => { throw new Error("EIO: i/o error, read 'X:\\Vídeos\\a.mkv'"); };
    sd.iniciar(pu.id);
    const t2 = Date.now();
    do { await esperar(20); e2 = sd.estadoTarefa(); } while (!e2.pausada && Date.now() - t2 < 3000);
    assert.ok(e2.pausada && e2.motivoPausa && e2.motivoPausa.tipo === 'erros', 'pausou ao fim de 10 erros iguais');
    assert.strictEqual(e2.totalErros, 10);
    assert.strictEqual(e2.enviados, 0);
    assert.strictEqual(e2.ficheirosComErro, 10);
    assert.strictEqual(e2.percentagem, 0, 'erros não contam na percentagem');
    assert.deepStrictEqual(e2.errosResumo, [{ erro: 'EIO: i/o error, read …', n: 10 }], 'erros agrupados sem o caminho');
    sd.cancelar(true);
    const tc = await ateTerminar(sd);
    assert.strictEqual(tc.fase, 'cancelada');
    srv2._backendDe('/telegram').b.uploadArquivo = up;
    assert.strictEqual(sd.listarPares()[0].ultimo.enviados, 0, 'o resumo do par conta só os enviados');
  }

  // ---- 3. Rotas HTTP pelo DriveServer ----
  const token = 'tok-' + Date.now();
  const main = new DriveServer({ index: new IndexStore(path.join(dir, 'i2.json')), tmpDir: dir, token, log: () => {} });
  main.sincronizacao = s;
  const port = await main.listen(0);
  const pedir = (metodo, url, corpo) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: metodo, path: url, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') }));
    });
    r.on('error', reject); if (corpo) r.write(JSON.stringify(corpo)); r.end();
  });
  try {
    let r = await pedir('GET', '/_api/sincronizar-pastas');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.pares.length, 1);
    assert.ok(r.json.exclusoesPadrao.includes('*.tmp'));
    r = await pedir('POST', '/_api/sincronizar-pastas/comparar', { id: r.json.pares[0].id });
    assert.strictEqual(r.status, 200);
    assert.ok(r.json.plano && r.json.plano.resumo && !('_local' in r.json.plano));
    r = await pedir('POST', '/_api/sincronizar-pastas/guardar', { local: 'x', destino: '/Telegram/a' });
    assert.strictEqual(r.status, 400);
    r = await pedir('POST', '/_api/sincronizar-pastas/comparar', { id: 'nao-existe' });
    assert.strictEqual(r.status, 404);
  } finally { await main.close(); }

  s.pararAgendamento();
  await esperar(600); // deixa o índice gravar antes de apagar a pasta
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('✓ sincronizacao: comparação, Espelho/Atualizar, Reciclagem, limite de 10%, FloodWait, pausa, agenda e rotas');
}

run().catch((e) => { console.error(e); process.exit(1); });
