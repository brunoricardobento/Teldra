'use strict';
// Versões novas (src/atualizacoes.js, cliente/19-atualizacoes.js): pergunta no arranque, descarga conferida,
// instalador certo por sistema, versão ignorada; e o botão «Apoiar o projeto» no Sobre.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const a = require('../src/atualizacoes');
const { TELDRA_VERSAO } = require('../src/app-info');

const ANEXOS = [
  { nome: 'teldra-ffmpeg_9.0.0_amd64.deb', tamanho: 10, url: 'https://github.com/brunoricardobento/Teldra/releases/download/v9.0.0/teldra-ffmpeg_9.0.0_amd64.deb', digest: '' },
  { nome: 'Teldra-Setup-9.0.0-light.exe', tamanho: 5, url: 'https://github.com/brunoricardobento/Teldra/releases/download/v9.0.0/Teldra-Setup-9.0.0-light.exe', digest: '' },
  { nome: 'Teldra-Setup-9.0.0.exe', tamanho: 9, url: 'https://github.com/brunoricardobento/Teldra/releases/download/v9.0.0/Teldra-Setup-9.0.0.exe', digest: '' },
  { nome: 'teldra_9.0.0_amd64.deb', tamanho: 7, url: 'https://github.com/brunoricardobento/Teldra/releases/download/v9.0.0/teldra_9.0.0_amd64.deb', digest: '' },
];

(async () => {
  // Comparação de versões (3.10.0 > 3.9.0, não por texto)
  assert.ok(a.compararVersoes('3.10.0', '3.9.0') > 0);
  assert.ok(a.compararVersoes('v3.9.1', '3.9.0') > 0);
  assert.strictEqual(a.compararVersoes('v3.9.0', '3.9.0'), 0);
  assert.ok(a.compararVersoes('3.8.1', '3.10.0') < 0);
  assert.ok(a.compararVersoes('4', '3.99.99') > 0);

  // Só o repositório público do Teldra, sem dados pessoais no pedido
  assert.strictEqual(a.URL_API, 'https://api.github.com/repos/brunoricardobento/Teldra/releases/latest');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'atualizacoes.js'), 'utf8');
  assert.ok(/'User-Agent': `Teldra\/\$\{TELDRA_VERSAO\}`/.test(src), 'User-Agent genérico');
  assert.ok(!/setInterval/.test(src), 'Só no arranque: sem verificação diária');

  // Instalador certo: Windows = leve (mantém WinFsp e ffmpeg), Linux = só o teldra .deb (x64)
  assert.strictEqual(a.escolherInstalador(ANEXOS, 'win32').nome, 'Teldra-Setup-9.0.0-light.exe');
  assert.strictEqual(a.escolherInstalador(ANEXOS.filter((x) => !/light/.test(x.nome)), 'win32').nome, 'Teldra-Setup-9.0.0.exe');
  assert.strictEqual(a.escolherInstalador(ANEXOS, 'linux', 'x64').nome, 'teldra_9.0.0_amd64.deb');
  assert.strictEqual(a.escolherInstalador(ANEXOS, 'linux', 'arm64'), null);
  assert.strictEqual(a.escolherInstalador(ANEXOS, 'darwin'), null);

  // Descargas só do GitHub e por https
  await assert.rejects(a.descarregarFicheiro('https://exemplo.com/x.exe', path.join(os.tmpdir(), 'x')), /fora do GitHub/);
  await assert.rejects(a.descarregarFicheiro('http://github.com/x.exe', path.join(os.tmpdir(), 'x')), /fora do GitHub/);

  // Vigia: versão nova, atualizado, erro, desligado
  let resposta = { versao: '99.0.0', url: 'https://github.com/brunoricardobento/Teldra/releases/tag/v99.0.0', notas: 'Novidades', anexos: ANEXOS };
  let ligado = true;
  let pedidos = 0;
  const v = a.criarVigia({ ligado: () => ligado, pedir: async () => { pedidos++; if (resposta instanceof Error) throw resposta; return resposta; } });
  let e = await v.procurar();
  assert.strictEqual(e.novaDisponivel, true);
  assert.strictEqual(e.ultima, '99.0.0');
  assert.strictEqual(e.versaoAtual, a.VERSAO_ATUAL);
  assert.strictEqual(a.VERSAO_ATUAL, process.env.TELDRA_VERSAO_TESTE || TELDRA_VERSAO);
  assert.strictEqual(e.notas, 'Novidades');
  assert.strictEqual(e.perguntar, true, 'Versão nova: o painel pergunta');
  assert.strictEqual(e.podeInstalar, false, 'Portátil (podeInstalar falso): só a página');
  assert.ok(e.verificadoEm > 0 && !e.erro && !e.aVerificar);
  resposta = { versao: a.VERSAO_ATUAL, url: '' };
  e = await v.procurar();
  assert.strictEqual(e.novaDisponivel, false);
  assert.strictEqual(e.perguntar, false);
  assert.strictEqual(e.url, a.URL_PAGINA);
  resposta = new Error('sem rede');
  e = await v.procurar();
  assert.strictEqual(e.erro, 'sem rede');
  ligado = false;
  const antes = pedidos;
  e = await v.procurar();
  assert.strictEqual(pedidos, antes, 'Desligado: a verificação automática não pergunta ao GitHub');
  assert.strictEqual(e.ligado, false);
  resposta = { versao: '99.0.0', url: '', anexos: ANEXOS };
  e = await v.procurar({ manual: true });
  assert.strictEqual(pedidos, antes + 1, '«Procurar atualizações» funciona mesmo com o aviso desligado');
  assert.strictEqual(e.perguntar, false, 'Desligado: não pergunta sozinho');

  // «Mais tarde»: não volta a perguntar neste arranque
  const v2 = a.criarVigia({ pedir: async () => resposta });
  e = await v2.procurar();
  assert.strictEqual(e.perguntar, true);
  e = await v2.responder('depois');
  assert.strictEqual(e.perguntar, false);
  assert.strictEqual(e.novaDisponivel, true, 'O selo continua');

  // «Ignorar esta versão»: fica guardada e não pergunta por ela; uma versão ainda mais nova volta a perguntar
  let ignoradaV = '';
  const mkIgn = () => a.criarVigia({ pedir: async () => resposta, ignorada: () => ignoradaV, ignorar: (x) => { ignoradaV = x; } });
  e = await mkIgn().procurar();
  assert.strictEqual(e.perguntar, true);
  const v3 = mkIgn();
  await v3.procurar();
  await v3.responder('ignorar');
  assert.strictEqual(ignoradaV, '99.0.0');
  e = await mkIgn().procurar();
  assert.strictEqual(e.perguntar, false, 'Próximo arranque: a versão ignorada não pergunta');
  resposta = { versao: '99.1.0', url: '', anexos: ANEXOS };
  e = await mkIgn().procurar();
  assert.strictEqual(e.perguntar, true, 'Versão mais nova do que a ignorada: pergunta');

  // «Atualizar agora» com o Teldra instalado: descarrega o instalador certo para a pasta e abre-o
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-atual-'));
  fs.writeFileSync(path.join(pasta, 'Teldra-Setup-1.0.0.exe'), 'antigo');
  const chamadas = [];
  let falharLanc = null;
  const v4 = a.criarVigia({
    plataforma: 'win32', podeInstalar: () => true, pastaDescargas: pasta,
    pedir: async () => ({ versao: '99.0.0', url: '', anexos: ANEXOS }),
    descarregar: async (url, destino, o) => { chamadas.push(['descarregar', url, destino]); o.progresso(2, 5); fs.writeFileSync(destino, 'x'); return destino; },
    lancar: async (f, o) => { chamadas.push(['lancar', f, o.plataforma]); if (falharLanc) throw falharLanc; return { ok: true, lancado: true }; },
  });
  e = await v4.procurar();
  assert.strictEqual(e.podeInstalar, true);
  assert.deepStrictEqual(e.instalador, { nome: 'Teldra-Setup-9.0.0-light.exe', tamanho: 5 });
  assert.strictEqual(e.plataforma, 'win32');
  await v4.responder('atualizar');
  await new Promise((r) => setTimeout(r, 20));
  e = v4.estado();
  assert.strictEqual(chamadas[0][1], ANEXOS[1].url);
  assert.strictEqual(chamadas[0][2], path.join(pasta, 'Teldra-Setup-9.0.0-light.exe'));
  assert.deepStrictEqual(chamadas[1], ['lancar', path.join(pasta, 'Teldra-Setup-9.0.0-light.exe'), 'win32']);
  assert.strictEqual(e.descarga.fase, 'instalar');
  assert.strictEqual(e.descarga.recebidos, 2);
  assert.ok(!fs.existsSync(path.join(pasta, 'Teldra-Setup-1.0.0.exe')), 'Instaladores antigos saem da pasta');
  // Autorização recusada: fica o erro, e «Tentar outra vez» volta a correr
  falharLanc = new Error('A instalação foi cancelada (o Windows não recebeu autorização).');
  await v4.responder('atualizar');
  await new Promise((r) => setTimeout(r, 20));
  e = v4.estado();
  assert.strictEqual(e.descarga.fase, 'erro');
  assert.ok(/cancelada/.test(e.descarga.erro));
  e = v4.cancelar();
  assert.strictEqual(e.descarga.fase, '');
  fs.rmSync(pasta, { recursive: true, force: true });

  // Cancelar a meio da descarga
  const v5 = a.criarVigia({
    plataforma: 'linux', podeInstalar: () => true, pastaDescargas: os.tmpdir(),
    pedir: async () => ({ versao: '99.0.0', url: '', anexos: ANEXOS }),
    descarregar: (url, destino, o) => new Promise((res, rej) => { const t = setInterval(() => { if (o.sinal.cancelado) { clearInterval(t); rej(new Error('Cancelado.')); } }, 5); }),
    lancar: async () => { throw new Error('não devia lançar'); },
  });
  await v5.procurar();
  await v5.responder('atualizar');
  assert.strictEqual(v5.estado().descarga.fase, 'descarregar');
  assert.strictEqual(v5.estado().instalador.nome, 'teldra_9.0.0_amd64.deb');
  v5.cancelar();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(v5.estado().descarga.fase, '', 'Cancelado sem erro');

  // «Descarregar atualizações automaticamente»: descarrega no arranque, fica pronta e NUNCA instala sozinha
  {
    const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-auto-'));
    const lanc = [];
    let auto = true;
    const mk = () => a.criarVigia({
      plataforma: 'win32', podeInstalar: () => true, pastaDescargas: pasta, descarregarAuto: () => auto,
      pedir: async () => ({ versao: '99.0.0', url: '', anexos: ANEXOS }),
      descarregar: async (url, destino) => { await new Promise((r) => setTimeout(r, 15)); fs.writeFileSync(destino, 'x'); return destino; },
      lancar: async (f, o) => { lanc.push([path.basename(f), o.relancar]); return { ok: true }; },
    });
    // Espera pelo fim da descarga (até 5 s): um tempo fixo falhava com o PC carregado
    const pronta = async (x) => { for (let i = 0; i < 500 && x.estado().descarga.fase !== 'pronto'; i++) await new Promise((r) => setTimeout(r, 10)); };
    const v = mk();
    let e = await v.procurar();
    await new Promise((r) => setTimeout(r, 5));
    e = v.estado();
    assert.strictEqual(e.descarga.fase, 'descarregar');
    assert.strictEqual(e.descarga.auto, true);
    assert.strictEqual(e.perguntar, false, 'Espera pela descarga para perguntar');
    assert.strictEqual(e.descarregarAuto, true);
    await pronta(v);
    e = v.estado();
    assert.strictEqual(e.descarga.fase, 'pronto');
    assert.strictEqual(e.perguntar, true, 'Pronta: pergunta «Instalar agora / Instalar ao sair»');
    assert.strictEqual(lanc.length, 0, 'Nunca instala sozinha');
    // «Instalar agora»: sem nova descarga, abre o instalador e volta a abrir o Teldra no fim
    await v.responder('atualizar');
    await new Promise((r) => setTimeout(r, 5));
    assert.deepStrictEqual(lanc, [['Teldra-Setup-9.0.0-light.exe', true]]);
    // «Instalar ao sair»: o instalador só abre ao sair, sem voltar a abrir o Teldra
    lanc.length = 0;
    const v2 = mk();
    await v2.procurar();
    await pronta(v2);
    await v2.responder('depois');
    assert.strictEqual(lanc.length, 0);
    assert.strictEqual(await v2.instalarAoSair({ esperaMs: 50 }), true);
    assert.deepStrictEqual(lanc, [['Teldra-Setup-9.0.0-light.exe', false]]);
    // «Ignorar esta versão» com ela já descarregada: apaga o ficheiro e não instala ao sair
    lanc.length = 0;
    let ign = '';
    const v3 = a.criarVigia({
      plataforma: 'win32', podeInstalar: () => true, pastaDescargas: pasta, descarregarAuto: () => true, ignorada: () => ign, ignorar: (x) => { ign = x; },
      pedir: async () => ({ versao: '99.0.0', url: '', anexos: ANEXOS }),
      descarregar: async (url, destino) => { fs.writeFileSync(destino, 'x'); return destino; },
      lancar: async (f, o) => { lanc.push(o.relancar); return { ok: true }; },
    });
    await v3.procurar();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(v3.estado().descarga.fase, 'pronto');
    await v3.responder('ignorar');
    assert.ok(!fs.existsSync(path.join(pasta, 'Teldra-Setup-9.0.0-light.exe')));
    assert.strictEqual(await v3.instalarAoSair({ esperaMs: 50 }), false);
    assert.strictEqual(lanc.length, 0);
    // Desligada: não descarrega nada sem o utilizador; ligar depois começa a descarga
    auto = false;
    const v4 = mk();
    await v4.procurar();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(v4.estado().descarga.fase, '');
    assert.strictEqual(await v4.instalarAoSair({ esperaMs: 50 }), false);
    auto = true;
    v4.descarregarSeFor();
    assert.strictEqual(v4.estado().descarga.fase, 'descarregar');
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(v4.estado().descarga.fase, 'pronto');
    fs.rmSync(pasta, { recursive: true, force: true });
  }
  assert.ok(/\$\{relancar \? ",'\/ATUALIZACAO'" : ''\}/.test(src), 'Ao sair: o instalador não volta a abrir o Teldra');
  const srvA = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/if \(instalarAtualizacao\) \{ try \{ await vigiaAtualizacoes\.instalarAoSair\(\); \} catch \{\} \}\n    process\.exit\(codigo\);/.test(srvA), 'Instala ao sair só depois de desmontar tudo');
  assert.ok(/desligar\(\{ instalarAtualizacao: true \}\)/.test(srvA) && !/SIGTERM[^\n]*instalarAtualizacao/.test(srvA), 'Só nas saídas pedidas pelo utilizador');
  assert.ok(/descarregarAuto: \(\) => cfg\.atualizacoesDescarregar === true/.test(srvA), 'Desligada por omissão');

  // Lançamento: Windows com Start-Process (UAC), /SILENT e /ATUALIZACAO; Linux com pkexec e volta a abrir
  assert.ok(/Start-Process -FilePath .*'\/SILENT','\/NORESTART'/.test(src));
  assert.ok(/pkexec env DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades "\$1"/.test(src));
  assert.ok(/Iniciar-Teldra-Linux\.sh/.test(src) && /xdg-open "\$1"/.test(src));
  await assert.rejects(a.lancarInstalador('/tmp/x', { plataforma: 'darwin' }), /página da versão/);
  const iss = fs.readFileSync(path.join(__dirname, '..', '..', '03_Instaladores', 'teldra.iss'), 'utf8');
  assert.ok(/Check: EmAtualizacao/.test(iss) && /CompareText\(ParamStr\(I\), '\/ATUALIZACAO'\)/.test(iss), 'O instalador volta a abrir o Teldra no fim da atualização');

  // Painel: pergunta, selo, caixa no Sobre, opção nas Definições, Ko-fi
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'pagina.html'), 'utf8');
  for (const id of ['avisoVersao', 'sobreAtual', 'btnDescarregarVersao', 'btnProcurarAtual', 'chkAtualizacoes',
    'atualizarModal', 'chkAtualizarAuto', 'chkAtualizacoesDescarregar', 'atualizarTitulo', 'atualizarNovidadesTit', 'atualizarNotas', 'atualizarProg', 'btnAtualizarSim', 'btnAtualizarDepois', 'btnAtualizarIgnorar', 'btnAtualizarCancelar']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.ok(html.includes('href="https://ko-fi.com/brunoricardobento"') && html.includes('☕ Apoiar o projeto'));
  const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '19-atualizacoes.js'), 'utf8');
  assert.ok(/if \(e\.perguntar\) abrirPerguntaAtualizar\(\)/.test(cli), 'Pergunta no arranque');
  assert.ok(/abrirFora\(atualizacoesEstado\.url/.test(cli), 'Portátil: abre a página da release');
  // Como o aviso do TeleDrive: «Atualizar para X», instalada vs disponível, notas em HTML seguro
  assert.ok(cli.includes("tx('Atualizar para {}', e.ultima)") && cli.includes("tx('Instalada a {}, disponível a {}', e.versaoAtual, e.ultima)"));
  const vm = require('vm');
  const ctx = {};
  vm.runInNewContext(cli.slice(cli.indexOf('function notasVersaoHtml'), cli.indexOf('function mbAtual')), ctx);
  const h = ctx.notasVersaoHtml('## Fixed\n- **a** <script>x</script> [i](https://github.com/x) [m](https://mau.example)\ntexto');
  assert.strictEqual(h, '<h4>Fixed</h4><ul><li><b>a</b> &lt;script&gt;x&lt;/script&gt; <a href="https://github.com/x" target="_blank" rel="noopener">i</a> m</li></ul><p>texto</p>');
  assert.ok(!/setInterval\(lerAtualizacoes, 60 \* 60/.test(cli), 'Sem leituras de hora a hora');
  const web = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
  for (const r of ["'/_api/atualizacoes/procurar': 'atualizacoesProcurar'", "'/_api/atualizacoes/responder': 'atualizacoesResponder'", "'/_api/atualizacoes/cancelar': 'atualizacoesCancelar'", "p === '/_api/atualizacoes'"]) {
    assert.ok(web.includes(r), r);
  }
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/podeInstalar: \(\) => fs\.existsSync\(path\.join\(__dirname, 'instalado\.txt'\)\) && !quiosque\.emQuiosque\(\)/.test(srv), 'Só instala quando o Teldra foi instalado');
  console.log('atualizacoes: tudo certo');
})().catch((e) => { console.error(e); process.exit(1); });
