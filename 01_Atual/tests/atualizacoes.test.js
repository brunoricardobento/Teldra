'use strict';
// Aviso de versão nova (src/atualizacoes.js, cliente/19-atualizacoes.js) e botão «Apoiar o projeto» no Sobre.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const a = require('../src/atualizacoes');
const { TELDRA_VERSAO } = require('../src/app-info');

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
  assert.ok(!/spawn|exec|writeFile|createWriteStream/.test(src), 'Nunca descarrega nem instala nada');

  // Vigia: versão nova, atualizado, erro, desligado
  let resposta = { versao: '99.0.0', url: 'https://github.com/brunoricardobento/Teldra/releases/tag/v99.0.0' };
  let ligado = true;
  let pedidos = 0;
  const v = a.criarVigia({ ligado: () => ligado, pedir: async () => { pedidos++; if (resposta instanceof Error) throw resposta; return resposta; } });
  let e = await v.procurar();
  assert.strictEqual(e.novaDisponivel, true);
  assert.strictEqual(e.ultima, '99.0.0');
  assert.strictEqual(e.versaoAtual, TELDRA_VERSAO);
  assert.ok(e.verificadoEm > 0 && !e.erro && !e.aVerificar);
  resposta = { versao: TELDRA_VERSAO, url: '' };
  e = await v.procurar();
  assert.strictEqual(e.novaDisponivel, false);
  assert.strictEqual(e.url, a.URL_PAGINA);
  resposta = new Error('sem rede');
  e = await v.procurar();
  assert.strictEqual(e.erro, 'sem rede');
  ligado = false;
  const antes = pedidos;
  e = await v.procurar();
  assert.strictEqual(pedidos, antes, 'Desligado: a verificação automática não pergunta ao GitHub');
  assert.strictEqual(e.ligado, false);
  resposta = { versao: '99.0.0', url: '' };
  e = await v.procurar({ manual: true });
  assert.strictEqual(pedidos, antes + 1, '«Procurar atualizações» funciona mesmo com o aviso desligado');

  // Painel: selo, caixa no Sobre, opção nas Definições, Ko-fi
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'pagina.html'), 'utf8');
  for (const id of ['avisoVersao', 'sobreAtual', 'btnDescarregarVersao', 'btnProcurarAtual', 'chkAtualizacoes']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('href="https://ko-fi.com/brunoricardobento"') && html.includes('☕ Apoiar o projeto'));
  const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '19-atualizacoes.js'), 'utf8');
  assert.ok(/window\.open\(atualizacoesEstado\.url/.test(cli), 'Descarregar abre a página da release');
  const web = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
  assert.ok(web.includes("'/_api/atualizacoes/procurar': 'atualizacoesProcurar'") && web.includes("p === '/_api/atualizacoes'"));
  console.log('atualizacoes: tudo certo');
})().catch((e) => { console.error(e); process.exit(1); });
