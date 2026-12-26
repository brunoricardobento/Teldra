'use strict';
// Ligação ao Google Drive: distinguir "há uma conta guardada" de "a Google aceita-a", falhar logo com um motivo claro,
// recuperar sozinho e poder desativar a conta temporariamente.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PonteGoogleDrive } = require('../src/gdrive');
const { Sincronizacao } = require('../src/sincronizacao');

const resposta = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const RECUSAS = {
  chave: [401, { error: 'invalid_client', error_description: 'The provided client secret is invalid.' }],
  sessao: [400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }],
};

/** Uma Google a fingir: g.modo = 'ok' | 'chave' | 'sessao' | 'semRede' | 'api401'. */
function google() {
  const g = { modo: 'ok', email: 'demo@example.com', pedidosToken: 0 };
  g.fetch = async (url) => {
    url = String(url);
    if (g.modo === 'semRede') throw new Error('fetch failed');
    if (url.includes('oauth2.googleapis.com/token')) {
      g.pedidosToken++;
      if (RECUSAS[g.modo]) return resposta(...RECUSAS[g.modo]);
      return resposta(200, { access_token: 'novo', expires_in: 3600, refresh_token: 'ref' });
    }
    if (g.modo === 'api401') return resposta(401, { error: { code: 401, message: 'Invalid Credentials' } });
    if (url.includes('/about')) return resposta(200, { user: { displayName: 'Demo', emailAddress: g.email }, storageQuota: {} });
    if (url.includes('alt=media')) return new Response('hello', { status: 200 });
    return resposta(200, { files: [] });
  };
  return g;
}

let feitos = 0;
async function t(nome, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-gd-lig-'));
  try { await fn(dir); feitos++; console.log('  [PASS] ' + nome); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Conta com sessão própria já expirada: o primeiro pedido tem de a renovar. */
function ponteCom(dir, g) {
  const gd = new PonteGoogleDrive({ dadosDir: dir, fetchImpl: g.fetch });
  Object.assign(gd.auth, { clientId: 'cid', clientSecret: 'seg', refreshToken: 'ref', accessToken: '', expiryDate: 0, clientSource: 'custom', email: 'demo@example.com' });
  gd._sleep = async () => {};
  return gd;
}

async function run() {
  for (const [modo, frase] of [['chave', /recusou a chave/], ['sessao', /terminou ou foi revogada/]]) {
    await t(`Recusa da Google (${modo}): estado «recusado», motivo certo, e continua assim depois de reiniciar`, async (dir) => {
      const g = google(); const gd = ponteCom(dir, g);
      assert.strictEqual(gd.estado().estado, 'ligado');
      g.modo = modo;
      await assert.rejects(gd.varreduraTotal(), (e) => e.code === 'EGDLOGIN' && frase.test(e.message));
      assert.strictEqual(gd.estado().estado, 'recusado');
      assert.strictEqual(gd.estado().motivo, modo);
      assert.throws(() => gd.exigirSessao(), { code: 'EGDLOGIN' });
      assert.strictEqual(new PonteGoogleDrive({ dadosDir: dir, fetchImpl: g.fetch }).estado().estado, 'recusado');
    });
  }

  await t('401 da API duas vezes seguidas também é recusa', async (dir) => {
    const g = google(); const gd = ponteCom(dir, g);
    g.modo = 'api401';
    assert.strictEqual(await gd.verificarSessao(), 'recusado');
    assert.strictEqual(gd.estado().motivo, 'sessao');
  });

  await t('Falta de rede não é recusa: a conta continua ligada', async (dir) => {
    const g = google(); const gd = ponteCom(dir, g);
    g.modo = 'semRede';
    assert.strictEqual(await gd.verificarSessao(), 'desconhecido');
    assert.strictEqual(gd.estado().estado, 'ligado');
  });

  await t('Depois da recusa os pedidos falham logo, sem insistir com a Google; quando ela aceita, recupera e avisa', async (dir) => {
    const g = google(); const gd = ponteCom(dir, g);
    let avisos = 0; gd.aoRecuperar = () => { avisos++; };
    g.modo = 'chave';
    await gd.verificarSessao();
    const antes = g.pedidosToken;
    for (let i = 0; i < 5; i++) await assert.rejects(gd._getAccessToken(), { code: 'EGDLOGIN' });
    assert.strictEqual(g.pedidosToken, antes);
    g.modo = 'ok';
    assert.strictEqual(await gd.verificarSessao(), 'ligado');
    assert.strictEqual(gd.estado().estado, 'ligado');
    assert.strictEqual(avisos, 1);
  });

  await t('Desativar temporariamente: a conta fica guardada, sai de uso, e volta ao reativar', async (dir) => {
    const gd = ponteCom(dir, google());
    gd.definirPausa(true);
    assert.strictEqual(gd.estado().estado, 'pausado');
    assert.ok(gd.temConta() && !gd.estaConectado());
    const indice = { get: () => assert.fail('não devia mexer no índice') };
    assert.strictEqual(gd.aplicar(indice, '/GoogleDrive').ficheiros, 0);
    gd.definirPausa(false);
    assert.ok(gd.estaConectado());
  });

  await t('Novo login limpa a recusa e a pausa; outra conta não fica com os ficheiros da anterior', async (dir) => {
    const g = google(); const gd = ponteCom(dir, g);
    g.modo = 'sessao'; await gd.verificarSessao(); gd.definirPausa(true);
    g.modo = 'ok';
    const entrar = async () => {
      const estado = new URL(gd.urlAutorizacao('http://127.0.0.1/cb')).searchParams.get('state');
      await gd.trocarCodigoPorTokens('cod', estado, 'http://127.0.0.1/cb');
    };
    gd.cache.items = { a: { id: 'a', name: 'a.txt', parents: ['root'] } };
    await entrar();
    assert.strictEqual(gd.estado().estado, 'ligado');
    assert.ok(gd.infoSegura().loginEm > 0);
    assert.ok(gd.cache.items.a, 'a mesma conta mantém a lista');
    g.email = 'outra@example.com';
    await entrar();
    assert.deepStrictEqual(gd.cache.items, {});
  });

  await t('Sincronização para o Google Drive desativado pára, em vez de enviar para o Telegram', async (dir) => {
    const srv = {
      _temTelegram: () => true, _temGoogle: () => false,
      ponte: { subRaiz: '/Telegram' }, gdrive: null, index: { get: () => null },
      _backendDe: (p) => (/^\/Telegram(\/|$)/.test(p) ? { kind: 'teledrive', b: {} } : null),
    };
    const s = new Sincronizacao({ ficheiro: path.join(dir, 's.json'), servidorDe: (caminho) => ({ srv, caminho }) });
    assert.throws(() => s._resolver({ destino: '/Fotos', nuvem: 'gdrive' }), { code: 'EGDLOGIN' });
    assert.strictEqual(s._resolver({ destino: '/Fotos', nuvem: 'teledrive', discoId: '1' }).caminho, '/Telegram/Fotos');
  });

  await t('Painel: com o servidor lento, o fim do login só é tratado uma vez (uma só caixa «ligado»)', async () => {
    const ui = path.join(__dirname, '..', 'src', 'ui', 'cliente');
    const base = fs.readFileSync(path.join(ui, '01-base.js'), 'utf8');
    const ini = base.indexOf('function repetirAte(');
    const repetirAte = new Function(base.slice(ini, base.indexOf('\n}\n', ini) + 3) + '; return repetirAte;')();
    const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
    let caixas = 0, aoMesmoTempo = 0, max = 0;
    repetirAte(async (v) => {
      max = Math.max(max, ++aoMesmoTempo);
      await dormir(40); // resposta mais lenta do que o intervalo
      aoMesmoTempo--;
      v.parar();
      caixas++;
    }, 5);
    await dormir(200);
    assert.deepStrictEqual([caixas, max], [1, 1]);
    const def = fs.readFileSync(path.join(ui, '03-definicoes.js'), 'utf8');
    assert.ok(!def.includes('setInterval('), 'os logins usam repetirAte');
  });

  await t('Servidor: com a conta recusada, o painel sabe-o e enviar, gravar e abrir respondem 403 com o motivo', async (dir) => {
    const { iniciarFake } = require('../server');
    const g = google(); const gd = ponteCom(dir, g);
    gd.cache.items = { b: { id: 'b', name: 'notas.txt', mimeType: 'text/plain', size: 5, parents: ['root'] } };
    const token = 'tok-ligacao';
    const { server } = await iniciarFake({ token, porta: 0, gdrive: gd });
    try {
      const pedir = (url, o = {}) => fetch(`http://127.0.0.1:${server.port}${url}`, { ...o, headers: { Authorization: `Bearer ${token}` } });
      assert.strictEqual((await (await pedir('/_api/status')).json()).gdriveLigacao.estado, 'ligado');
      g.modo = 'chave';
      await gd.verificarSessao();
      assert.strictEqual((await (await pedir('/_api/status')).json()).gdriveLigacao.estado, 'recusado');
      assert.strictEqual((await (await pedir('/_api/transferencias')).json()).gdriveLigacao.motivo, 'chave');
      const casos = [
        ['/_api/upload?path=' + encodeURIComponent('/GoogleDrive/novo.txt'), { method: 'POST', body: 'x' }],
        ['/GoogleDrive/novo.txt', { method: 'PUT', body: 'x' }],
        ['/GoogleDrive/notas.txt', {}],
      ];
      for (const [url, o] of casos) {
        const r = await pedir(url, o);
        const corpo = await r.text();
        assert.strictEqual(r.status, 403, url + ' ' + corpo);
        assert.match(corpo, /recusou a chave/, url);
      }
      // O Telegram não é afetado.
      assert.strictEqual((await pedir('/Telegram/ola.txt')).status, 200);
    } finally { await server.close(); }
  });

  console.log(`\nLigação ao Google Drive: ${feitos} testes OK`);
}

// A pequena espera evita um erro do Node 24 no Windows ao sair com ligações ainda a fechar (async.c, UV_HANDLE_CLOSING).
const sair = (codigo) => setTimeout(() => process.exit(codigo), 300);
run().then(() => sair(0), (e) => { console.error(e); sair(1); });
