'use strict';
// Guarda: as miniaturas nunca podem travar o painel (pedido do Bruno, 07/12).
// Fila de baixa prioridade, cancelável, com limite; miniaturas da Google para o Drive; cache no disco; painel só pede as visíveis.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fila = require('../src/fila-miniaturas');
const { PonteGoogleDrive } = require('../src/gdrive');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const resp = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
  text: async () => (Buffer.isBuffer(body) ? body.toString() : JSON.stringify(body)),
  json: async () => body,
  arrayBuffer: async () => { const b = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); },
});

async function run() {
  // 1. Limite por origem e a mais recente primeiro
  {
    fila._repor();
    const ordem = [];
    const soltas = [];
    const pedidos = [];
    for (let i = 0; i < 6; i++) pedidos.push(fila.vez('telegram').then((s) => { ordem.push(i); soltas.push(s); }));
    await esperar(20);
    assert.strictEqual(ordem.length, fila.LIMITES.telegram, 'só ' + fila.LIMITES.telegram + ' ao mesmo tempo');
    soltas.shift()();
    await esperar(20);
    assert.strictEqual(ordem[ordem.length - 1], 5, 'a seguir vai a mais recente (a que está no ecrã)');
    while (soltas.length) { soltas.shift()(); await esperar(5); }
    await Promise.all(pedidos);
    while (soltas.length) soltas.shift()();
    console.log('  [PASS] Poucas de cada vez e a mais recente primeiro');
  }
  // 2. Cancelar tira da fila; fila cheia descarta as mais antigas
  {
    fila._repor();
    const a = await fila.vez('gdrive'); const b = await fila.vez('gdrive');
    const ctrl = new AbortController();
    const p = fila.vez('gdrive', ctrl.signal);
    ctrl.abort();
    await assert.rejects(p, (e) => e.code === 'ABORT');
    const res = [];
    const ps = [];
    for (let i = 0; i < fila.FILA_MAX + 5; i++) ps.push(fila.vez('gdrive').then((s) => { res.push('ok'); s(); }, (e) => res.push(e.code)));
    await esperar(10);
    assert.strictEqual(res.filter((x) => x === 'DESCARTADA').length, 5, 'acima do máximo, as mais antigas são descartadas');
    a(); b();
    await Promise.all(ps);
    assert.strictEqual(fila.estado().filas.gdrive.espera, 0);
    console.log('  [PASS] Cancelar sai da fila; fila cheia descarta as antigas');
  }
  // 3. Pedido do painel a decorrer: nenhuma miniatura começa; recomeça depois
  {
    fila._repor();
    const fim = fila.inicioPrimeiroPlano();
    let comecou = false;
    const p = fila.vez('telegram').then((s) => { comecou = true; s(); });
    await esperar(200);
    assert.strictEqual(comecou, false, 'o painel passa à frente');
    fim();
    await esperar(700);
    assert.strictEqual(comecou, true, 'depois do painel, a miniatura avança');
    await p;
    console.log('  [PASS] O painel passa à frente das miniaturas');
  }
  // 4. Pausa (limite da Google): larga as que esperavam e recusa novas
  {
    fila._repor();
    const a = await fila.vez('gdrive'); const b = await fila.vez('gdrive');
    const p = fila.vez('gdrive');
    fila.pausar('gdrive', 60000);
    await assert.rejects(p, (e) => e.code === 'PAUSA');
    await assert.rejects(fila.vez('gdrive'), (e) => e.code === 'PAUSA');
    a(); b();
    fila.marcarFalha('x');
    assert.ok(fila.falhou('x') && !fila.falhou('y'), 'falhas recentes ficam lembradas');
    console.log('  [PASS] Pausa da Google e falhas recentes');
  }
  // 5. Cache no disco com tamanho máximo
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-fila-'));
    try {
      fila.configurar({ dir: tmp, maxBytes: 50 * 1024 });
      const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20 * 1024, 7)]);
      fila.guardarNoDisco('a', jpg);
      fila.guardarNoDisco('svg', Buffer.from('<svg/>'));
      const r = fila.lerDoDisco('a');
      assert.ok(r && r.mime === 'image/jpeg' && r.dados.equals(jpg));
      assert.strictEqual(fila.lerDoDisco('svg'), null, 'ícones SVG não vão para o disco');
      for (const k of ['b', 'c', 'd', 'e']) fila.guardarNoDisco(k, jpg);
      fila.enxugar();
      const total = fs.readdirSync(tmp).reduce((t, n) => t + fs.statSync(path.join(tmp, n)).size, 0);
      assert.ok(total <= 50 * 1024, 'a pasta fica abaixo do máximo');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    console.log('  [PASS] Cache no disco, só imagens, com tamanho máximo');
  }
  // 5b. Pedido do Bruno (08/12): por omissão as miniaturas nunca se apagam sozinhas, nem com o
  //     «Limpar Cache Agora»; só o botão «Apagar miniaturas» as remove.
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-mini-sempre-'));
    try {
      const cm = require('../src/cache-manager');
      assert.strictEqual(cm.DEFAULTS.miniaturasMaxMb, 0, 'por omissão: sem limite');
      assert.strictEqual(cm.normalizarConfigCache({}).miniaturasMaxMb, 0);
      assert.strictEqual(cm.normalizarConfigCache({ miniaturasMaxMb: 1024 }).miniaturasMaxMb, 1024);
      const dir = path.join(tmp, 'miniaturas');
      fila.configurar({ dir, maxBytes: 0 });
      const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20 * 1024, 7)]);
      for (let i = 0; i < 120; i++) fila.guardarNoDisco('k' + i, jpg);
      fila.enxugar();
      await esperar(20);
      assert.strictEqual(fs.readdirSync(dir).length, 120, 'sem limite, nenhuma miniatura é apagada');
      fs.mkdirSync(path.join(tmp, 'temp'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'temp', 'x.tmp'), 'x');
      await cm.limparTudoCache(tmp, null, {});
      assert.strictEqual(fs.readdirSync(dir).length, 120, '«Limpar Cache Agora» não toca nas miniaturas');
      const est = cm.estatisticasCache(tmp, {});
      assert.ok(est.miniaturasBytes >= 120 * 20 * 1024 && est.totalBytes < est.miniaturasBytes, 'medidas à parte do total da cache');
      const r = cm.apagarMiniaturas(tmp);
      assert.strictEqual(r.removidos, 120);
      assert.strictEqual(fs.readdirSync(dir).length, 0, '«Apagar miniaturas» apaga-as');
      const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      assert.ok(!/fila-miniaturas'\)\.configurar\(\{[^}]*maxBytes: \d/.test(srv), 'o servidor não fixa um limite às miniaturas');
      const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'pagina.html'), 'utf8');
      assert.ok(html.includes('onclick="apagarMiniaturas()"') && html.includes('<option value="0">Sem limite (Recomendado)</option>'));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); fila.configurar({ maxBytes: 0 }); }
    console.log('  [PASS] Miniaturas guardadas até o utilizador as apagar');
  }
  // 6. Google Drive: miniatura da própria Google, sem descarregar o ficheiro e sem novas tentativas
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-fila-gd-'));
    try {
      const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(500, 1)]);
      const urls = [];
      let quota = false;
      const gd = new PonteGoogleDrive({ dadosDir: tmp, fetchImpl: async (url) => {
        urls.push(String(url));
        if (quota) return resp(429, { error: { message: 'Rate limit' } });
        if (String(url).includes('fields=hasThumbnail')) return resp(200, { hasThumbnail: true, thumbnailLink: 'https://lh3.googleusercontent.com/abc=s220' });
        if (String(url).startsWith('https://lh3.')) return resp(200, jpg, { 'content-type': 'image/jpeg' });
        return resp(500, {});
      } });
      gd.auth.accessToken = 't'; gd.auth.expiryDate = Date.now() + 3600e3;
      const r = await gd.miniatura('ID1');
      assert.ok(r && r.dados.equals(jpg) && r.mime === 'image/jpeg');
      assert.ok(urls[1].endsWith('=s320'), 'pede 320 px');
      assert.ok(!urls.some((u) => u.includes('alt=media')), 'não descarrega o ficheiro');
      quota = true; urls.length = 0;
      await assert.rejects(gd.miniatura('ID2'), (e) => e.code === 'EQUOTA');
      assert.strictEqual(urls.length, 1, 'com limite da Google não insiste');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    console.log('  [PASS] Google Drive: miniatura da Google, sem descarregar e sem insistir');
  }
  // 7. Painel: as miniaturas não usam <img src> direto (o navegador pediria todas); carregador com limite
  {
    const cli = path.join(__dirname, '..', 'src', 'ui', 'cliente');
    const todo = fs.readdirSync(cli).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(cli, f), 'utf8')).join('\n');
    assert.ok(!/src="' \+ esc\(urlMiniatura/.test(todo), 'nenhuma miniatura com src direto');
    assert.ok(/data-mini="' \+ esc\(urlMiniatura/.test(todo));
    const c = fs.readFileSync(path.join(cli, '14-miniaturas.js'), 'utf8');
    assert.ok(/MINI_SIMULTANEAS = [12];/.test(c), 'no máximo 2 de cada vez (sobram ligações para o painel)');
    assert.ok(c.includes('IntersectionObserver') && c.includes('AbortController') && c.includes("priority: 'low'"));
    assert.ok(/async function loadList\(\) \{\s*miniaturasLargar\(\)/.test(fs.readFileSync(path.join(cli, '02-navegacao-listagem.js'), 'utf8')), 'mudar de pasta larga as miniaturas');
    console.log('  [PASS] Painel: só as visíveis, 2 de cada vez, canceláveis');
  }
  fila._repor();
  console.log('✓ Miniaturas em baixa prioridade: todas as guardas passaram!');
}

run().catch((e) => { console.error(e); process.exit(1); });
