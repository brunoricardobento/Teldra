'use strict';
// Servidor preso: o registo diz onde (src/vigia-bloqueio.js) e a bandeja continua a funcionar (scripts/bandeja-*).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync, execFileSync } = require('child_process');
const VIGIA = path.join(__dirname, '..', 'src', 'vigia-bloqueio.js');
const SCRIPTS = path.join(__dirname, '..', 'scripts');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // Um servidor que fica preso 3 s numa função, e um que nunca fica
  const correr = (corpo) => spawnSync(process.execPath, ['-e', `require(${JSON.stringify(VIGIA)}).iniciarVigiaBloqueio({ avisarMs: 1500 });${corpo}`], { encoding: 'utf8', timeout: 30000 });
  const preso = correr('function lerChromecast(){const f=Date.now()+5000;while(Date.now()<f){Math.sqrt(2)}} setTimeout(lerChromecast,1200);setTimeout(()=>process.exit(0),9000)');
  assert.match(preso.stdout, /\[Vigia\] O servidor não responde há \d+ s\./, preso.stdout + preso.stderr);
  assert.match(preso.stdout, /Estava em: lerChromecast /);
  assert.match(preso.stdout, /voltou a responder/);
  const livre = correr('setTimeout(()=>process.exit(0),4000)');
  assert.strictEqual(livre.stdout, '');
  assert.strictEqual(livre.status, 0);
  // A TV pede duas zonas do vídeo que ainda não chegaram e abandona outra (o Chromecast fá-lo ao trocar de vídeo):
  // o servidor continua a responder, os dois pedidos avançam e o abandonado não fica a disputar a leitura.
  const tampao = spawnSync(process.execPath, ['-e', `
    const http = require('http'), { Tampao } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'tampao.js'))});
    const T = 40e6;
    const o = http.createServer((q, r) => {
      const m = /bytes=(\\d+)-(\\d*)/.exec(q.headers.range), a = +m[1], b = m[2] ? +m[2] : T - 1;
      r.writeHead(206, { 'Content-Length': b - a + 1, 'Content-Range': 'bytes ' + a + '-' + b + '/' + T });
      let n = b - a + 1; const t = setInterval(() => { const k = Math.min(n, 65536); n -= k; r.write(Buffer.alloc(k)); if (!n) { clearInterval(t); r.end(); } }, 20);
      r.on('close', () => clearInterval(t));
    }).listen(0, '127.0.0.1', async () => {
      const t = await new Tampao({ origem: 'http://127.0.0.1:' + o.address().port + '/x' }).iniciar();
      const lidos = [0, 0, 0]; let aberto = true, voltas = 0;
      const ler = async (i, a, vivo) => { for await (const b of t.ler(a, T - 1, vivo)) lidos[i] += b.length; };
      ler(0, 10e6); ler(1, 30e6); const largado = ler(2, 20e6, () => aberto);
      setInterval(() => voltas++, 50);
      setTimeout(() => { aberto = false; }, 500);
      setTimeout(async () => { await largado; console.log(JSON.stringify({ lidos, voltas })); t.fechar(); process.exit(0); }, 7000);
    });`], { encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(tampao.status, 0, 'o servidor ficou preso: ' + tampao.stderr);
  const rt = JSON.parse(tampao.stdout);
  assert.ok(rt.voltas > 80, 'o servidor continuou a responder: ' + tampao.stdout);
  assert.ok(rt.lidos[0] > 1e6 && rt.lidos[1] > 1e6, 'os dois pedidos avançam: ' + tampao.stdout);
  console.log('  [PASS] Dois pedidos do vídeo à espera de zonas diferentes não prendem o servidor');

  console.log('  [PASS] O registo diz que o servidor está preso e em que função');

  assert.ok(/iniciarVigiaBloqueio\(\)/.test(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')));
  const ps = fs.readFileSync(path.join(SCRIPTS, 'bandeja-windows.ps1'), 'utf8');
  assert.ok(!/Invoke-RestMethod|Invoke-WebRequest|\.Wait\(/.test(ps), 'a bandeja (Windows) nunca espera pelo servidor');
  const py = fs.readFileSync(path.join(SCRIPTS, 'bandeja-linux.py'), 'utf8');
  assert.strictEqual((py.match(/urlopen\(/g) || []).length, 1);
  assert.ok(!/lambda \*_: pedir\(|^    pedir\(/m.test(py), 'a bandeja (Linux) só pede noutro fio');

  if (process.platform === 'win32') {
    // Bandeja verdadeira, sem ícone à vista, com um servidor que aceita e nunca responde. O «Parar» é falso.
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-bandeja-'));
    fs.mkdirSync(path.join(raiz, 'scripts')); fs.mkdirSync(path.join(raiz, 'dados'));
    const falso = ps
      .replace(/\$icone\.Visible = \$true/g, '')
      // Carrega em «Sair» ao fim de 1 s e conta quantas vezes o relógio da janela anda: preso, não andava
      .replace("$vigia.Start()", "$script:voltas = 0; $r = New-Object System.Windows.Forms.Timer; $r.Interval = 100; $r.add_Tick({ $script:voltas++; if ($script:voltas -eq 10) { $itSair.PerformClick() }; if ($script:voltas -eq 60) { Set-Content (Join-Path $Raiz 'vivo.txt') 'ok' } }); $r.Start()\n$vigia.Start()");
    fs.writeFileSync(path.join(raiz, 'scripts', 'bandeja-windows.ps1'), falso);
    fs.writeFileSync(path.join(raiz, 'scripts', 'parar-windows.ps1'), `Set-Content '${path.join(raiz, 'parou.txt')}' $env:TELDRA_DIR`);
    const pedidos = [];
    const srv = http.createServer((q) => { pedidos.push(q.url); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const alvo = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)']);
    fs.writeFileSync(path.join(raiz, 'dados', 'servidor.json'), JSON.stringify({ pid: alvo.pid, port: srv.address().port, token: 'x' }));
    let saida = '';
    const b = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(raiz, 'scripts', 'bandeja-windows.ps1'), '-Raiz', raiz, '-PidServidor', String(alvo.pid), '-Dados', path.join(raiz, 'dados')], { windowsHide: true });
    b.stdout.on('data', (d) => { saida += d; }); b.stderr.on('data', (d) => { saida += d; });
    try {
      const t0 = Date.now(); let vivoEm = 0;
      while (Date.now() - t0 < 60000 && !fs.existsSync(path.join(raiz, 'parou.txt'))) { if (!vivoEm && fs.existsSync(path.join(raiz, 'vivo.txt'))) vivoEm = Date.now(); await espera(200); }
      assert.ok(fs.existsSync(path.join(raiz, 'parou.txt')), 'Sair termina o servidor preso: ' + saida);
      assert.ok(vivoEm, 'o menu continuou a andar enquanto esperava');
      assert.ok(pedidos.includes('/_api/servidor/sair'));
      await espera(300);
      assert.strictEqual(fs.readFileSync(path.join(raiz, 'parou.txt'), 'utf8').trim(), path.join(raiz, 'dados'));
      console.log('  [PASS] Bandeja: com o servidor preso o menu anda e «Sair» termina-o');
    } finally { b.kill(); alvo.kill(); srv.closeAllConnections(); srv.close(); await espera(500); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} }
  }
  console.log('✓ Servidor preso: vigia e bandeja OK');
})().catch((e) => { console.error(e); process.exit(1); });
