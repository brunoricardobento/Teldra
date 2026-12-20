// Velocidade no ícone da bandeja (como num programa de torrent): contagem dos bytes e ligações à bandeja.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vel = require('../src/velocimetro');

const raiz = path.join(__dirname, '..');
const ler = (f) => fs.readFileSync(path.join(raiz, f), 'utf8');

// Sem tráfego: tudo a zero e o ícone normal.
vel._repor();
let e = vel.estado();
assert.deepStrictEqual(e, { envio: 0, rececao: 0, ativoEnvio: false, ativoRececao: false });

// 4 MB enviados em 2 s: ~2 MB/s. O primeiro pedaço não dá um pico (divide por pelo menos 1 s).
vel._repor();
const t0 = Date.now();
const realNow = Date.now;
let agora = t0;
Date.now = () => agora;
try {
  vel.enviado(1024 * 1024);
  assert.ok(vel.estado(agora).envio <= 1024 * 1024 + 1, 'primeiro pedaço sem pico');
  for (let i = 1; i <= 3; i++) { agora = t0 + i * 666; vel.enviado(1024 * 1024); }
  e = vel.estado(agora);
  assert.ok(e.ativoEnvio && !e.ativoRececao);
  assert.ok(e.envio > 1.2 * 1024 * 1024 && e.envio < 1.6 * 1024 * 1024, 'média da janela: ' + e.envio);
  vel.recebido(512 * 1024);
  assert.ok(vel.estado(agora).ativoRececao);
  // Parou: a velocidade cai a 0 e o selo do ícone sai pouco depois.
  agora += vel.JANELA_MS + 100;
  e = vel.estado(agora);
  assert.strictEqual(e.envio, 0);
  assert.strictEqual(e.rececao, 0);
  assert.ok(!e.ativoEnvio && !e.ativoRececao);
  vel.enviado(0); vel.enviado(-5);
  assert.ok(!vel.estado(agora).ativoEnvio, 'zero bytes não contam');
} finally { Date.now = realNow; vel._repor(); }

// Onde os bytes passam: pedaços do Telegram (envio e leitura) e blocos do Google Drive.
const tg = ler('src/telegram.js');
assert.ok(/velocimetro\.enviado\(req\.bytes/.test(tg), 'Telegram: SaveFilePart conta no envio');
assert.ok(/velocimetro\.recebido\(r\.bytes\.length\)/.test(tg), 'Telegram: upload.GetFile conta na receção');
const gd = ler('src/gdrive.js');
assert.ok(/velocimetro\.enviado\(len\)/.test(gd), 'Google Drive: blocos do envio contam');
assert.ok(/velocimetro\.recebido\(value\.length\)/.test(gd), 'Google Drive: leitura conta');
assert.ok(/velocidade: Object\.assign\(velocimetro\.estado\(\)/.test(ler('server.js')), 'janela/estado leva a velocidade');

// Bandeja Windows: só ASCII, pergunta a cada segundo, ícones com selo feitos uma vez, dica <= 63.
const ps = fs.readFileSync(path.join(raiz, 'scripts', 'bandeja-windows.ps1'));
assert.ok(ps.every((b) => b < 128), 'bandeja-windows.ps1 só ASCII');
const pst = ps.toString();
assert.ok(pst.includes('$vigia.Interval = 1000'));
assert.ok(pst.includes("foreach ($m in 'up', 'down', 'both')"));
assert.ok(pst.includes('Atualizar-Velocidade $e.velocidade'));

// Bandeja Linux: setas de rede no ícone, velocidade ao lado no Cinnamon (XApp), a cada segundo.
const py = ler('scripts/bandeja-linux.py');
assert.ok(py.includes("'network-transmit-receive'") && py.includes('icone.set_label(rotulo)'));
assert.ok(py.includes('GLib.timeout_add(1000, vigiar)'));

// Nome do ficheiro na dica (15/12): o servidor diz qual sobe e qual desce; as bandejas mostram-no.
const envios = require('../src/envios');
envios._repor();
const t0b = Date.now();
const falso = { _activeList: () => [
  { type: 'enviando (Telegram td1:)', name: 'b.mkv', done: 0, total: 100, started: t0b - 5000 },
  { type: 'enviando (Telegram td1:)', name: 'a.mkv', done: 43, total: 100, started: t0b - 1000 },
  { type: 'sincronização', name: 'c.jpg', done: 1, total: 10, started: t0b },
  { type: 'baixando', name: 'filme.mp4', done: 5, total: 50, started: t0b },
  { type: 'baixando', name: 'filme.mp4', done: 0, total: 50, started: t0b },
  { type: 'recebendo', name: 'nao-conta.bin', done: 5, total: 50, started: t0b - 9000 },
] };
envios.registarServidor(falso);
const fe = envios.ficheirosEmCurso();
assert.deepStrictEqual(fe.envio, { nome: 'a.mkv', mais: 2, pct: 43 }, 'o que já anda, com % e +N');
assert.deepStrictEqual(fe.rececao, { nome: 'filme.mp4', mais: 0 }, 'leituras do mesmo ficheiro contam uma vez, sem %');
envios._repor();
assert.deepStrictEqual(envios.ficheirosEmCurso(), { envio: null, rececao: null });
assert.ok(/ficheiros: \(\(\) => \{ try \{ return envios\.ficheirosEmCurso\(\)/.test(ler('server.js')), 'janela/estado leva os nomes');
const ps2 = ps.toString();
assert.ok(ps2.includes('Linha-Ficheiro $fs.envio') && ps2.includes('Linha-Ficheiro $fs.rececao'), 'Windows: nome na dica');
assert.ok(ps2.includes("GetField('text'") && ps2.includes('$texto.Length -gt 127'), 'Windows: dica até 127 caracteres');
assert.ok(py.includes("linha_ficheiro(fs.get('envio'))") && py.includes("linha_ficheiro(fs.get('rececao'))"), 'Linux: nome na dica');

// 20/12: discos juntos ao painel (sem porta própria) também contam: a sincronização para eles mostrava só a velocidade.
const srvJs = ler('server.js');
assert.ok(/painel\.set\(d\.id, \{[^}]*srv \}\);[\s\S]{0,400}envios\.registarServidor\(srv\)/.test(srvJs), 'disco do painel regista-se nos envios');
assert.ok(/function tirarDoPainel[\s\S]{0,120}envios\.retirarServidor\(q\.srv\)/.test(srvJs) && !/painel\.delete\(String/.test(srvJs), 'e sai ao deixar o painel');

console.log('velocimetro: OK');
