'use strict';
// Transmitir para a TV (src/transmitir.js): descoberta, protocolo Cast, DLNA, servidor na rede local,
// conversão para o Chromecast e os ganchos no painel. Usa aparelhos falsos (sem rede de verdade).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const tls = require('tls');
const { spawnSync } = require('child_process');
const tx = require('../src/transmitir');
const I = tx._interno;
let falhas = 0;
function caso(nome, fn) {
  return Promise.resolve().then(fn).then(() => console.log('  [PASS] ' + nome), (e) => { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + (e && e.stack || e)); });
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const ouvir = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
function obter(url, cab = {}) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: cab }, (res) => {
      const partes = [];
      res.on('data', (d) => partes.push(d));
      res.on('end', () => resolve({ estado: res.statusCode, cab: res.headers, dados: Buffer.concat(partes) }));
    }).on('error', reject);
  });
}

// ---- mDNS: monta uma resposta como a de um Chromecast ----
function nome(n) { return Buffer.concat([...n.split('.').map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0])]); }
function rr(n, tipo, dados) { const h = Buffer.alloc(10); h.writeUInt16BE(tipo, 0); h.writeUInt16BE(1, 2); h.writeUInt32BE(120, 4); h.writeUInt16BE(dados.length, 8); return Buffer.concat([nome(n), h, dados]); }
function respostaCast({ inst, id, fn, md, ca, ip, porta = 8009 }) {
  const cab = Buffer.alloc(12); cab.writeUInt16BE(0x8400, 2); cab.writeUInt16BE(1, 6); cab.writeUInt16BE(3, 10);
  const srv = Buffer.concat([Buffer.from([0, 0, 0, 0, porta >> 8, porta & 255]), nome(inst + '.local')]);
  const txt = Buffer.concat(['id=' + id, 'fn=' + fn, 'md=' + md, 'ca=' + ca].map((s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)])));
  return Buffer.concat([cab,
    rr('_googlecast._tcp.local', 12, nome(inst + '._googlecast._tcp.local')),
    rr(inst + '._googlecast._tcp.local', 33, srv),
    rr(inst + '._googlecast._tcp.local', 16, txt),
    rr(inst + '.local', 1, Buffer.from(ip.split('.').map(Number))),
  ]);
}

(async () => {
  await caso('mDNS: a pergunta pede _googlecast._tcp.local (PTR, resposta direta)', () => {
    const q = I.perguntaMdns('_googlecast._tcp.local');
    assert.strictEqual(q.readUInt16BE(4), 1);
    assert.ok(q.includes(Buffer.from('_googlecast')));
    assert.strictEqual(q.readUInt16BE(q.length - 4), 12);
    assert.strictEqual(q.readUInt16BE(q.length - 2), 0x8001);
  });

  await caso('mDNS: Chromecast (com imagem) e Nest Mini (só som) lidos da resposta', () => {
    const cc = I.aparelhosCastDe(I.lerRespostaDns(respostaCast({ inst: 'Chromecast-abc', id: 'abc', fn: 'Sala', md: 'Chromecast', ca: '201221', ip: '192.168.1.40' })), '192.168.1.40')[0];
    assert.strictEqual(cc.id, 'cast:abc');
    assert.strictEqual(cc.nome, 'Sala');
    assert.strictEqual(cc.ip, '192.168.1.40');
    assert.strictEqual(cc.porta, 8009);
    assert.strictEqual(cc.video, true);
    assert.strictEqual(cc.hevc, false, 'o Chromecast v2 não lê HEVC');
    const mini = I.aparelhosCastDe(I.lerRespostaDns(respostaCast({ inst: 'Google-Nest-Mini-x', id: 'x', fn: 'Cozinha', md: 'Google Nest Mini', ca: '199172', ip: '192.168.1.41' })), '192.168.1.41')[0];
    assert.strictEqual(mini.nome, 'Cozinha');
    assert.strictEqual(mini.video, false, 'o Nest Mini só tem som');
    assert.strictEqual(mini.audio, true);
    const grupo = I.aparelhosCastDe(I.lerRespostaDns(respostaCast({ inst: 'grupo', id: 'g', fn: 'Casa toda', md: 'Google Cast Group', ca: '2084', ip: '192.168.1.41', porta: 32187 })), '')[0];
    assert.strictEqual(grupo.porta, 32187);
    assert.strictEqual(grupo.video, false);
  });

  await caso('DLNA: descrição UPnP com AVTransport e RenderingControl (URLs relativas)', () => {
    const xml = '<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>[TV] Samsung &amp; Cia</friendlyName><manufacturer>Samsung</manufacturer><modelName>UE50</modelName><UDN>uuid:1234</UDN><serviceList>'
      + '<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc/control</controlURL></service>'
      + '<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>upnp/av</controlURL></service></serviceList></device></root>';
    const a = I.aparelhoDlnaDe(xml, 'http://192.168.1.50:9197/dmr/desc.xml');
    assert.strictEqual(a.id, 'dlna:1234');
    assert.strictEqual(a.nome, '[TV] Samsung & Cia');
    assert.strictEqual(a.avTransport, 'http://192.168.1.50:9197/dmr/upnp/av');
    assert.strictEqual(a.renderingControl, 'http://192.168.1.50:9197/rc/control');
    assert.strictEqual(a.video, true);
    assert.strictEqual(I.aparelhoDlnaDe('<root><friendlyName>Só servidor</friendlyName></root>', 'http://x/'), null, 'sem AVTransport não é recetor');
  });

  await caso('Cast: mensagens protobuf vão e voltam iguais', () => {
    const b = I.codificarMensagem('sender-0', 'receiver-0', 'urn:x-cast:com.google.cast.receiver', { type: 'LAUNCH', appId: 'CC1AD845', requestId: 7, nome: 'Música «á»' });
    assert.strictEqual(b.readUInt32BE(0), b.length - 4);
    const m = I.descodificarMensagem(b.slice(4));
    assert.strictEqual(m.origem, 'sender-0');
    assert.strictEqual(m.destino, 'receiver-0');
    assert.strictEqual(m.ns, 'urn:x-cast:com.google.cast.receiver');
    assert.deepStrictEqual(m.dados, { type: 'LAUNCH', appId: 'CC1AD845', requestId: 7, nome: 'Música «á»' });
  });

  await caso('DLNA: metadados DIDL-Lite (escapados, classe certa, legendas Samsung)', () => {
    const d = I.didl({ url: 'http://1.2.3.4:8390/t/x/a&b.mkv', mime: 'video/x-matroska', tipo: 'video', titulo: 'Filme <1>', duracao: 3725, legendaSrt: 'http://1.2.3.4:8390/t/y/l.srt' });
    assert.ok(d.includes('http://1.2.3.4:8390/t/x/a&amp;b.mkv'));
    assert.ok(d.includes('Filme &lt;1&gt;'));
    assert.ok(d.includes('object.item.videoItem'));
    assert.ok(d.includes('duration="01:02:05.000"'));
    assert.ok(d.includes('DLNA.ORG_OP=01'));
    assert.ok(d.includes('sec:CaptionInfoEx'));
    assert.ok(I.didl({ url: 'u', mime: 'audio/mpeg', tipo: 'audio', vivo: true }).includes('DLNA.ORG_OP=00;DLNA.ORG_CI=1'));
    assert.ok(I.didl({ url: 'u', mime: 'image/jpeg', tipo: 'imagem' }).includes('object.item.imageItem.photo'));
  });

  await caso('Legendas: WebVTT → SRT e deslocamento no tempo', () => {
    const vtt = 'WEBVTT\n\n00:00:01.500 --> 00:00:03.000 line:90%\n<i>Olá</i>\n\n01:02.000 --> 01:04.250\nAdeus\n';
    const srt = I.vttParaSrt(vtt);
    assert.ok(srt.startsWith('1\n00:00:01,500 --> 00:00:03,000\nOlá'), srt);
    assert.ok(srt.includes('2\n00:01:02,000 --> 00:01:04,250\nAdeus'), srt);
    const d = I.deslocar(vtt, -1);
    assert.ok(d.includes('00:00:00.500 --> 00:00:02.000'), d);
    assert.strictEqual(I.tempoUpnp(3725), '01:02:05');
    assert.strictEqual(I.lerTempoUpnp('0:01:05.500'), 65);
  });

  // ---- Origem falsa: o painel a dar o ficheiro com Range (como o /_abrir/<bilhete>/) ----
  const conteudo = Buffer.alloc(200000);
  for (let i = 0; i < conteudo.length; i++) conteudo[i] = i % 251;
  const origemSrv = http.createServer((req, res) => {
    // /video/<nome>: um vídeo verdadeiro (feito com o ffmpeg); o resto: bytes de teste. Os dois com Range.
    const dados = req.url.startsWith('/video/') ? fs.readFileSync(path.join(os.tmpdir(), 'teldra-tx-teste', decodeURIComponent(req.url.slice(7)))) : conteudo;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : dados.length - 1;
      res.writeHead(206, { 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${dados.length}`, 'Accept-Ranges': 'bytes', 'Content-Type': 'application/octet-stream' });
      return res.end(req.method === 'HEAD' ? undefined : dados.slice(a, b + 1));
    }
    res.writeHead(200, { 'Content-Length': dados.length, 'Accept-Ranges': 'bytes' });
    res.end(req.method === 'HEAD' ? undefined : dados);
  });
  const portaOrigem = await ouvir(origemSrv);
  const origem = (n) => `http://127.0.0.1:${portaOrigem}/_abrir/abc/${encodeURIComponent(n)}`;

  // ---- TV DLNA falsa ----
  const acoes = [];
  let estadoTv = 'STOPPED';
  const tvSrv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const acao = /#(\w+)"/.exec(req.headers.soapaction || '');
      const nomeAcao = acao ? acao[1] : '?';
      acoes.push({ acao: nomeAcao, corpo: b });
      if (nomeAcao === 'Play') estadoTv = 'PLAYING';
      if (nomeAcao === 'Pause') estadoTv = 'PAUSED_PLAYBACK';
      if (nomeAcao === 'Stop') estadoTv = 'STOPPED';
      let resp = '';
      if (nomeAcao === 'GetTransportInfo') resp = '<CurrentTransportState>' + estadoTv + '</CurrentTransportState>';
      if (nomeAcao === 'GetPositionInfo') resp = '<RelTime>0:00:42</RelTime><TrackDuration>0:10:00</TrackDuration>';
      if (nomeAcao === 'GetVolume') resp = '<CurrentVolume>30</CurrentVolume>';
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<s:Envelope><s:Body><u:' + nomeAcao + 'Response>' + resp + '</u:' + nomeAcao + 'Response></s:Body></s:Envelope>');
    });
  });
  const portaTv = await ouvir(tvSrv);
  const aparelhoTv = { id: 'dlna:tv', tipo: 'dlna', nome: 'TV da sala', ip: '127.0.0.1', avTransport: `http://127.0.0.1:${portaTv}/av`, renderingControl: `http://127.0.0.1:${portaTv}/rc`, video: true, audio: true, visto: Date.now() };
  I.aparelhos.set('dlna:tv', aparelhoTv);

  let urlTv = '';
  await caso('DLNA: transmite um vídeo tal como está e a TV recebe um endereço da rede local', async () => {
    const r = await tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('Filme.avi'), nome: 'Filme.avi', caminho: '/Filme.avi' } });
    assert.strictEqual(r.ativo, true);
    assert.strictEqual(r.aparelho.nome, 'TV da sala');
    const set = acoes.find((a) => a.acao === 'SetAVTransportURI');
    assert.ok(set, 'SetAVTransportURI enviado');
    urlTv = /<CurrentURI>([^<]+)<\/CurrentURI>/.exec(set.corpo)[1];
    assert.match(urlTv, /^http:\/\/[\d.]+:\d+\/t\/[0-9a-f]{32}\/Filme\.avi$/);
    assert.ok(acoes.some((a) => a.acao === 'Play'));
    assert.strictEqual(r.convertido, '', 'para a TV DLNA vai sem conversão');
    assert.strictEqual(r.volume, 0.3);
  });

  await caso('Servidor na rede local: dá o ficheiro com Range, cabeçalhos DLNA e CORS', async () => {
    const u = urlTv.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:');
    const tudo = await obter(u);
    assert.strictEqual(tudo.estado, 200);
    assert.strictEqual(tudo.dados.length, conteudo.length);
    assert.strictEqual(tudo.cab['content-type'], 'video/x-msvideo');
    assert.strictEqual(tudo.cab['transfermode.dlna.org'], 'Streaming');
    assert.match(tudo.cab['contentfeatures.dlna.org'], /DLNA\.ORG_OP=01/);
    assert.strictEqual(tudo.cab['access-control-allow-origin'], '*');
    const parte = await obter(u, { Range: 'bytes=1000-1999' });
    assert.strictEqual(parte.estado, 206);
    assert.strictEqual(parte.dados.length, 1000);
    assert.strictEqual(parte.dados[0], 1000 % 251);
    assert.strictEqual(parte.cab['content-range'], 'bytes 1000-1999/' + conteudo.length);
    const nada = await obter(u.replace(/\/t\/[0-9a-f]{32}/, '/t/' + '0'.repeat(32)));
    assert.strictEqual(nada.estado, 404, 'só os bilhetes da transmissão');
  });

  await caso('DLNA: Pausa, Saltar, Volume e o estado (tempo e duração da TV)', async () => {
    await tx.comando('pausa');
    assert.strictEqual(acoes[acoes.length - 1].acao, 'Pause');
    await tx.comando('saltar', 125);
    const seek = acoes[acoes.length - 1];
    assert.strictEqual(seek.acao, 'Seek');
    assert.ok(seek.corpo.includes('<Target>00:02:05</Target>'));
    await tx.comando('volume', 0.55);
    assert.ok(acoes[acoes.length - 1].corpo.includes('<DesiredVolume>55</DesiredVolume>'));
    await tx.comando('tocar');
    await espera(2300);
    const e = tx.estado();
    assert.ok(e.tempo >= 42 && e.tempo < 46, 'tempo ' + e.tempo);
    assert.strictEqual(e.duracao, 600);
    assert.strictEqual(e.estado, 'a-tocar');
  });

  await caso('Pausa automática: só quando a TV engasga mesmo (≥ 3 s parada), nunca por estimativa; retoma; «Continuar já»', async () => {
    const S = I.sessaoAtual(), T = I.tampaoAtual();
    assert.ok(T && T.tampao.tamanho === conteudo.length, 'a TV lê pelo tampão (leitura antecipada)');
    S.duracaoTotal = 600; S.carregadoEm = 0; S.continuarAte = 0;
    S.cliente.st.estado = 'a-tocar'; S.cliente.st.tempo = 100; S.cliente.st.atualizado = Date.now();
    const houve = (n0, a) => acoes.slice(n0).some((x) => x.acao === a);
    const tamanhoReal = T.tampao.tamanho;
    T.tampao.tamanho = 1e12; // finge um ficheiro grande ainda por ler
    T.tampao.bps = 1e9; // vídeo «pesadíssimo»: quase nada guardado à frente
    let n0 = acoes.length;
    I.vigiarCarga(); I.vigiarCarga();
    await espera(300);
    assert.ok(!houve(n0, 'Pause'), 'a tocar bem: não pausa só porque a estimativa diz que há pouco guardado');
    // A TV fica a carregar: só ao fim de 3 s é que conta como engasgo
    S.cliente.st.estado = 'a-carregar';
    I.vigiarCarga(); await espera(100);
    assert.ok(!houve(n0, 'Pause'), 'parou há pouco: ainda não');
    S.engasgoDesde = Date.now() - 3500;
    I.vigiarCarga();
    await espera(300);
    assert.ok(houve(n0, 'Pause'), 'pausou para carregar');
    let e = tx.estado();
    assert.ok(e.carga !== null && e.quedas === 1, JSON.stringify(e));
    T.tampao.bps = 1; // agora sobra: retoma
    S.cliente.st.estado = 'pausa';
    n0 = acoes.length;
    I.vigiarCarga();
    await espera(300);
    assert.ok(houve(n0, 'Play'), 'retomou com o suficiente guardado');
    assert.strictEqual(tx.estado().carga, null);
    // «Continuar já»: toca e não volta a pausar logo a seguir
    T.tampao.bps = 1e9; S.cliente.st.estado = 'a-carregar'; S.engasgoDesde = Date.now() - 3500;
    I.vigiarCarga(); await espera(200);
    e = await tx.comando('continuarJa');
    assert.strictEqual(e.carga, null);
    n0 = acoes.length;
    I.vigiarCarga(); await espera(200);
    assert.ok(!houve(n0, 'Pause'), 'não volta a pausar nos 90 s seguintes');
    T.tampao.bps = 0; S.continuarAte = 0; T.tampao.tamanho = tamanhoReal;
  });

  await caso('DLNA: a TV para sozinha depois de tocar → «terminou» (o painel passa à seguinte)', async () => {
    estadoTv = 'STOPPED';
    await espera(2300);
    assert.strictEqual(tx.estado().terminou, true);
  });

  await caso('Legendas embutidas: o vídeo começa logo sem elas e recomeça com elas quando ficam prontas', async () => {
    let cancelado = false;
    const antes = acoes.filter((x) => x.acao === 'SetAVTransportURI').length;
    await tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('Filme.mkv'), nome: 'Filme.mkv', caminho: '/Filme.mkv', legendaNome: 'Português',
      legendaEmbutida: { chave: 'Filme.mkv#0', atraso: 0, extrair: (sinal) => new Promise((r) => { sinal.addEventListener('abort', () => { cancelado = true; }); setTimeout(() => r('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOlá\n'), 300); }) } } });
    const sets1 = acoes.filter((x) => x.acao === 'SetAVTransportURI');
    assert.strictEqual(sets1.length, antes + 1);
    assert.ok(!sets1[sets1.length - 1].corpo.includes('CaptionInfoEx'), 'a primeira vez vai sem legendas');
    assert.match(tx.estado().aviso, /legendas embutidas/);
    await espera(900);
    const sets2 = acoes.filter((x) => x.acao === 'SetAVTransportURI');
    assert.strictEqual(sets2.length, antes + 2, 'recarregou');
    assert.ok(sets2[sets2.length - 1].corpo.includes('CaptionInfoEx'), 'agora com legendas');
    assert.strictEqual(cancelado, false);
    // Da segunda vez (mesmo filme) já estão guardadas: vai logo com elas
    await tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('Filme.mkv'), nome: 'Filme.mkv', caminho: '/Filme.mkv', legendaEmbutida: { chave: 'Filme.mkv#0', atraso: 0, extrair: () => { throw new Error('não devia extrair'); } } } });
    assert.ok(acoes.filter((x) => x.acao === 'SetAVTransportURI').pop().corpo.includes('CaptionInfoEx'));
    // Parar a meio da extração cancela o ffmpeg
    await tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('Outro.mkv'), nome: 'Outro.mkv', caminho: '/Outro.mkv', legendaEmbutida: { chave: 'Outro.mkv#0', atraso: 0, extrair: (sinal) => new Promise((r, j) => { sinal.addEventListener('abort', () => { cancelado = true; j(new Error('Cancelado')); }); }) } } });
    await tx.comando('parar');
    assert.strictEqual(cancelado, true, 'parar a transmissão para a leitura das legendas');
    await tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('Filme.avi'), nome: 'Filme.avi', caminho: '/Filme.avi' } });
  });

  await caso('Parar: a TV recebe Stop e os endereços deixam de valer', async () => {
    await tx.comando('parar');
    assert.strictEqual(acoes[acoes.length - 1].acao, 'Stop');
    assert.strictEqual(tx.estado().ativo, false);
    const r = await obter(urlTv.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:'));
    assert.strictEqual(r.estado, 404);
  });

  // ---- Chromecast falso (TLS na porta do aparelho) ----
  const recebidas = [];
  let faixasCc = [], ccLe = 'ativa'; // 'ativa', 'tudo' (lê todas ao carregar) ou 'nada' (diz que sim e não vem buscar)
  // Cada faixa lê-se uma vez só: fica o que lá estava nesse momento
  const lidoCc = new Map();
  const buscarFaixa = (t) => { if (lidoCc.has(t.trackContentId)) return; lidoCc.set(t.trackContentId, ''); obter(t.trackContentId.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:')).then((r) => lidoCc.set(t.trackContentId, r.dados.toString()), () => {}); };
  /** O texto da legenda que a TV está mesmo a mostrar. */
  const legendaNoEcra = () => {
    const pedidos = recebidas.map((m) => m.dados).filter((d) => d && (d.type === 'LOAD' || (d.type === 'EDIT_TRACKS_INFO' && d.activeTrackIds)));
    const id = (pedidos.pop() || {}).activeTrackIds || [];
    const t = faixasCc.find((x) => x.trackId === id[0]);
    return (t && lidoCc.get(t.trackContentId)) || '';
  };
  let socketCc = null;
  let estadoCc = 'IDLE';
  const enviarCc = (s, origemM, destino, ns, dados) => s.write(I.codificarMensagem(origemM, destino, ns, dados));
  const ccSrv = tls.createServer({ key: fs.readFileSync(path.join(__dirname, 'fixtures', 'cast-teste-chave.pem')), cert: fs.readFileSync(path.join(__dirname, 'fixtures', 'cast-teste-cert.pem')) }, (s) => {
    socketCc = s;
    let resto = Buffer.alloc(0);
    s.on('data', (d) => {
      resto = Buffer.concat([resto, d]);
      while (resto.length >= 4 && resto.length >= 4 + resto.readUInt32BE(0)) {
        const len = resto.readUInt32BE(0);
        const m = I.descodificarMensagem(resto.slice(4, 4 + len));
        resto = resto.slice(4 + len);
        recebidas.push(m);
        const d2 = m.dados || {};
        const status = (extra = {}) => [Object.assign({ mediaSessionId: 9, playerState: estadoCc, currentTime: 10, media: { duration: 200 } }, extra)];
        if (d2.type === 'LAUNCH') enviarCc(s, 'receiver-0', m.origem, m.ns, { type: 'RECEIVER_STATUS', requestId: d2.requestId, status: { volume: { level: 0.4, muted: false }, applications: [{ appId: 'CC1AD845', transportId: 'web-5', sessionId: 'sess-1' }] } });
        if (d2.type === 'LOAD') { estadoCc = 'PLAYING'; enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() }); }
        if (d2.type === 'PAUSE') { estadoCc = 'PAUSED'; enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() }); }
        if (d2.type === 'PLAY') { estadoCc = 'PLAYING'; enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() }); }
        if (d2.type === 'SEEK') enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status({ currentTime: d2.currentTime }) });
        // Como o aparelho verdadeiro: vem buscar a faixa que se ativa (ou, em alguns, todas logo ao carregar)
        if (d2.type === 'LOAD') { faixasCc = d2.media.tracks || []; faixasCc.filter((t) => ccLe === 'tudo' || (d2.activeTrackIds || []).includes(t.trackId)).forEach((t) => buscarFaixa(t)); }
        if (d2.type === 'EDIT_TRACKS_INFO' && ccLe !== 'nada') faixasCc.filter((t) => (d2.activeTrackIds || []).includes(t.trackId)).forEach((t) => buscarFaixa(t));
        if (d2.type === 'EDIT_TRACKS_INFO') enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() });
        if (d2.type === 'GET_STATUS') enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() });
        if (d2.type === 'SET_VOLUME' || d2.type === 'STOP') enviarCc(s, 'receiver-0', m.origem, m.ns, { type: 'RECEIVER_STATUS', requestId: d2.requestId, status: { volume: d2.volume || { level: 0.4 }, applications: d2.type === 'STOP' ? [] : [{ appId: 'CC1AD845', transportId: 'web-5', sessionId: 'sess-1' }] } });
      }
    });
    s.on('error', () => {});
  });
  const portaCc = await new Promise((r) => ccSrv.listen(0, '127.0.0.1', () => r(ccSrv.address().port)));
  const aparelhoCc = { id: 'cast:cc', tipo: 'chromecast', nome: 'Chromecast da sala', modelo: 'Chromecast', ip: '127.0.0.1', porta: portaCc, video: true, audio: true, visto: Date.now() };
  I.aparelhos.set('cast:cc', aparelhoCc);

  await caso('Chromecast: abre o recetor de multimédia e carrega a música com capa e etiquetas', async () => {
    const r = await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'audio', fonte: { origem: origem('faixa.mp3'), nome: 'faixa.mp3', caminho: '/faixa.mp3', capaDados: { mime: 'image/png', dados: Buffer.from('png') } }, titulo: 'Canção', artista: 'Banda', album: 'Disco' });
    assert.strictEqual(r.ativo, true);
    const tipos = recebidas.map((m) => (m.dados || {}).type);
    assert.ok(tipos.includes('CONNECT'));
    const launch = recebidas.find((m) => m.dados && m.dados.type === 'LAUNCH');
    assert.strictEqual(launch.dados.appId, 'CC1AD845');
    const load = recebidas.find((m) => m.dados && m.dados.type === 'LOAD');
    assert.strictEqual(load.destino, 'web-5');
    assert.strictEqual(load.dados.media.contentType, 'audio/mpeg');
    assert.strictEqual(load.dados.media.metadata.metadataType, 3);
    assert.strictEqual(load.dados.media.metadata.title, 'Canção');
    assert.strictEqual(load.dados.media.metadata.artist, 'Banda');
    assert.match(load.dados.media.metadata.images[0].url, /\/capa\.jpg$/);
    const capa = await obter(load.dados.media.metadata.images[0].url.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:'));
    assert.strictEqual(capa.dados.toString(), 'png');
    assert.strictEqual(r.estado, 'a-tocar');
    assert.strictEqual(r.volume, 0.4);
  });

  await caso('Chromecast: Pausa, Saltar, Volume e fim da faixa', async () => {
    let e = await tx.comando('pausa');
    assert.strictEqual(e.estado, 'pausa');
    e = await tx.comando('saltar', 50);
    assert.ok(recebidas.some((m) => m.dados && m.dados.type === 'SEEK' && m.dados.currentTime === 50 && m.dados.mediaSessionId === 9));
    await tx.comando('volume', 0.7);
    assert.ok(recebidas.some((m) => m.dados && m.dados.type === 'SET_VOLUME' && m.dados.volume.level === 0.7));
    // Menu CC do painel: tamanho/cor/fundo mudam na TV na hora
    await tx.comando('estiloLegendas', { tamanho: 2, cor: '#ffd400', fundo: 'transparent', linha: 18 });
    const ed = recebidas.filter((m) => m.dados && m.dados.type === 'EDIT_TRACKS_INFO').pop();
    assert.ok(ed, 'EDIT_TRACKS_INFO enviado');
    assert.deepStrictEqual([ed.dados.textTrackStyle.fontScale, ed.dados.textTrackStyle.foregroundColor, ed.dados.textTrackStyle.backgroundColor, ed.dados.textTrackStyle.edgeType], [0.58, '#FFD400FF', '#00000000', 'OUTLINE']);
    await tx.comando('tocar');
    enviarCc(socketCc, 'web-5', '*', 'urn:x-cast:com.google.cast.media', { type: 'MEDIA_STATUS', requestId: 0, status: [{ mediaSessionId: 9, playerState: 'IDLE', idleReason: 'FINISHED' }] });
    await espera(200);
    assert.strictEqual(tx.estado().terminou, true);
  });

  await caso('Chromecast: o servidor responde aos PING do aparelho (senão ele desliga)', async () => {
    enviarCc(socketCc, 'receiver-0', 'sender-0', 'urn:x-cast:com.google.cast.tp.heartbeat', { type: 'PING' });
    await espera(150);
    assert.ok(recebidas.some((m) => m.dados && m.dados.type === 'PONG'));
  });

  await caso('Chromecast: Parar fecha a app no aparelho', async () => {
    await tx.parar();
    assert.ok(recebidas.some((m) => m.dados && m.dados.type === 'STOP' && m.dados.sessionId === 'sess-1'));
    assert.strictEqual(tx.estado().ativo, false);
  });

  // ---- Conversão real (precisa de ffmpeg) ----
  const ffmpeg = require('../src/media-subs').encontrarFerramentaMedia('ffmpeg');
  if (ffmpeg) {
    const pasta = path.join(os.tmpdir(), 'teldra-tx-teste');
    fs.mkdirSync(pasta, { recursive: true });
    const avi = path.join(pasta, 'xvid.avi');
    const mp4 = path.join(pasta, 'h264.mp4');
    spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:v', 'mpeg4', '-c:a', 'libmp3lame', avi]);
    spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mp4]);
    const cc = I.aparelhos.get('cast:cc');
    await caso('Chromecast: Xvid (.avi) é convertido para H.264; H.264 em .mp4 vai como está', async () => {
      const d1 = await I.decidir(cc, { tipo: 'video', nome: 'xvid.avi', origem: `http://127.0.0.1:${portaOrigem}/video/xvid.avi`, inicio: 0 });
      assert.strictEqual(d1.bilhete.modo, 'video');
      assert.strictEqual(d1.convertido, 'H.264');
      assert.strictEqual(d1.bilhete.copiarImagem, false);
      assert.strictEqual(d1.bilhete.copiarSom, true, 'o som MP3 estéreo copia-se');
      assert.ok(d1.duracao > 2.5);
      const d2 = await I.decidir(cc, { tipo: 'video', nome: 'h264.mp4', origem: `http://127.0.0.1:${portaOrigem}/video/h264.mp4`, inicio: 0 });
      assert.strictEqual(d2.bilhete.modo, 'direto');
      assert.strictEqual(d2.mime, 'video/mp4');
      const dl = await I.decidir(I.aparelhos.get('dlna:tv'), { tipo: 'video', nome: 'xvid.avi', origem: `http://127.0.0.1:${portaOrigem}/video/xvid.avi`, inicio: 0 });
      assert.strictEqual(dl.bilhete.modo, 'direto', 'DLNA: as TVs leem o .avi');
    });
    await caso('DLNA: outra faixa de som vai sozinha, com a imagem copiada, e saltar mantém-na', async () => {
      const duas = path.join(pasta, 'duas.mkv');
      spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-f', 'lavfi', '-i', 'sine=frequency=880', '-t', '6',
        '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a:0', 'aac', '-c:a:1', 'ac3', duas]);
      const pedir = (faixaAudio, inicio) => tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', faixaAudio, inicio, fonte: { origem: `http://127.0.0.1:${portaOrigem}/video/duas.mkv`, nome: 'duas.mkv', caminho: '/duas.mkv' } });
      const ultimo = () => acoes.filter((x) => x.acao === 'SetAVTransportURI').pop().corpo;
      const url = () => /<CurrentURI>([^<]+)</.exec(ultimo())[1];
      I.aparelhos.set('dlna:tv', aparelhoTv);
      await pedir(0, 0);
      assert.match(url(), /\/duas\.mkv$/, 'a faixa principal vai no ficheiro original');
      const r = await pedir(1, 2);
      assert.match(url(), /\/duas\.ts$/);
      assert.match(ultimo(), /video\/mpeg:/);
      assert.ok(r.tempo >= 1 && r.tempo < 3 && r.duracao > 5, 'o painel continua a ver o tempo do filme: ' + r.tempo + ' de ' + r.duracao);
      const t = await obter(url().replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:'));
      const ts = path.join(pasta, 'recebido.ts');
      fs.writeFileSync(ts, t.dados);
      const p = spawnSync(ffmpeg, ['-hide_banner', '-i', ts], { encoding: 'utf8' }).stderr;
      assert.strictEqual((p.match(/Audio:/g) || []).length, 1, p);
      assert.match(p, /Audio: ac3/, 'é a segunda faixa, sem conversão');
      assert.match(p, /Video: h264/);
      await tx.comando('saltar', 4);
      assert.match(url(), /\/duas\.ts$/);
      assert.ok(tx.estado().tempo >= 3, 'conta da imagem completa anterior: ' + tx.estado().tempo);
      await tx.comando('parar');
    });
    await caso('Chromecast: a meio de um filme convertido, as legendas contam-se de onde a imagem começa mesmo (.mkv, 26/12)', async () => {
      // Imagens completas só de 5 em 5 s: pedir aos 8 s dá um fluxo que começa nos 5
      spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '16',
        '-c:v', 'libx264', '-g', '125', '-keyint_min', '125', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', path.join(pasta, 'longo.mkv')]);
      const vtt = async () => 'WEBVTT\n\n00:00:10.000 --> 00:00:11.000\nAos dez\n';
      await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', inicio: 8, fonte: { origem: `http://127.0.0.1:${portaOrigem}/video/longo.mkv`, nome: 'longo.mkv', caminho: '/longo.mkv', legendaVtt: vtt } });
      const conferir = async (ponto) => {
        const l = recebidas.filter((m) => m.dados && m.dados.type === 'LOAD').pop().dados;
        const daqui = (u) => u.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:');
        const saida = path.join(pasta, 'longo-saida.mp4');
        fs.writeFileSync(saida, (await obter(daqui(l.media.contentId))).dados);
        const p = spawnSync(ffmpeg.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', saida], { encoding: 'utf8' }).stdout;
        const completas = p.split('\n').filter((x) => /,K/.test(x)).map(parseFloat);
        const aosDez = completas[(10 - ponto) / 5]; // onde ficou, no fluxo, a imagem dos 10 s do filme
        const fala = /([\d:.]+) -->/.exec((await obter(daqui(l.media.tracks[0].trackContentId))).dados.toString())[1].split(':').reduce((t, x) => t * 60 + Number(x), 0);
        assert.ok(Math.abs(fala - aosDez) < 0.3, `a fala dos 10 s aparece com a imagem dos 10 s: ${fala} e ${aosDez}`);
        assert.ok(Math.abs(I.sessaoAtual().desvio - ponto) < 0.3, 'o tempo do painel também: ' + I.sessaoAtual().desvio);
      };
      await conferir(5);
      await tx.comando('saltar', 4);
      await conferir(0);
      await tx.comando('parar');
    });
    await caso('Conversão em tempo real: o servidor dá MP4 fragmentado com H.264 legível', async () => {
      await I.iniciarServidorLan();
      const t = I.novoBilhete({ modo: 'video', mime: 'video/mp4', origem: `http://127.0.0.1:${portaOrigem}/video/xvid.avi`, inicio: 1, copiarImagem: false, copiarSom: true });
      const porta = require('http') && (await I.iniciarServidorLan());
      const r = await obter(`http://127.0.0.1:${porta}/t/${t}/xvid.mp4`);
      assert.strictEqual(r.estado, 200);
      assert.strictEqual(r.cab['content-type'], 'video/mp4');
      assert.ok(r.dados.length > 5000, 'tamanho ' + r.dados.length);
      assert.strictEqual(r.dados.slice(4, 8).toString(), 'ftyp');
      // O Chromecast abre o endereço duas vezes seguidas: o primeiro pedido fecha e o Teldra não pode cair
      const t2 = I.novoBilhete({ modo: 'video', mime: 'video/mp4', origem: `http://127.0.0.1:${portaOrigem}/video/xvid.avi`, inicio: 0, copiarImagem: false, copiarSom: true });
      const [p1, p2] = [obter(`http://127.0.0.1:${porta}/t/${t2}/a.mp4`).catch((e) => ({ erro: e })), (await espera(150), obter(`http://127.0.0.1:${porta}/t/${t2}/a.mp4`))];
      const r2 = await p2; await p1;
      assert.strictEqual(r2.dados.slice(4, 8).toString(), 'ftyp', 'o segundo pedido recebe o vídeo inteiro');
      const saida = path.join(pasta, 'saida.mp4');
      fs.writeFileSync(saida, r.dados);
      const probe = spawnSync(require('../src/media-subs').encontrarFerramentaMedia('ffprobe'), ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', saida], { encoding: 'utf8' });
      const j = JSON.parse(probe.stdout);
      assert.strictEqual(j.streams.find((s) => s.codec_type === 'video').codec_name, 'h264');
      assert.ok(Number(j.format.duration) > 1.5 && Number(j.format.duration) < 2.6, 'começa no segundo 1: ' + j.format.duration);
    });
  } else console.log('  [SKIP] conversão real (sem ffmpeg)');

  await caso('Painel: botão 📺 nos leitores, no mini-leitor e no visor de fotos; o leitor comanda a TV', () => {
    const { renderUi } = require('../src/ui');
    const html = renderUi();
    assert.ok(/id="pvCast"[^>]*onclick="abrirTransmitir\(event\)"/.test(html));
    assert.ok(/id="mpCastBtn"/.test(html));
    assert.ok(html.includes("title=\"${txH('Transmitir para a TV (Chromecast ou DLNA)')}\">${ICONE_CAST} <span>${txH('Transmitir')}</span></button>` : '')"), 'visor de fotos em janela própria');
    assert.ok(/class="vid-ov-btn cast-ico-btn" data-cast-btn[^>]*>(' \+ ICONE_CAST|\$\{ICONE_CAST\})/.test(html), 'ícone Cast transparente nos controlos por cima do vídeo (janela e ecrã inteiro)');
    assert.ok(html.includes('.player-stage.casting'), 'o palco não encolhe durante a transmissão');
    for (const f of ['playerTogglePlay() { if (transmitirAtivo()) return transmitirTocarPausa();', 'playerSeekInput(val) { if (transmitirAtivo())', 'playerSetVol(v) { if (transmitirAtivo())', 'playerSkip(delta) { if (transmitirAtivo())']) assert.ok(html.includes(f), f);
    assert.ok(html.includes('return transmitirItemAtual(it);'), 'Seguinte/Anterior passam para a TV');
    assert.ok(html.includes('if (opcoes && opcoes.pararTv) transmitirParar(false); else transmitirLargar();'), 'o ✕ fecha o leitor e a TV continua; só o ⏹ a para');
    assert.ok(html.includes('function closePreview() { stopPlayer(); }'), '✕ a transmitir fecha o leitor e fica a barra «A transmitir para…»');
    assert.ok(html.includes('function playerStopVideo() { stopPlayer({ pararTv: true }); }'), '⏹ para a TV');
    assert.strictEqual((html.match(/stop-red stop-tv" onclick="playerStopVideo\(\)"/g) || []).length, 2);
    assert.ok(html.includes('#previewModal:not(.a-transmitir) .stop-tv{display:none}'), 'o ⏹ Stop só aparece a transmitir');
    assert.ok(html.includes('function barraTransmitirAbrir()') && html.includes("cast.retomar === it.path"), 'barra «A transmitir para…» reabre o leitor sem recomeçar');
    assert.ok(!html.includes("keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'parar' })"), 'fechar a janela da foto não para a TV');
    assert.ok(html.includes("emCurso(tx('A ligar a «{}»'"), 'tarefas demoradas com emCurso, não toast');
    assert.ok(html.includes('transmitir\\/estado)\\b'), 'o vigia não conta como pedido pendente');
  });

  await caso('Legendas: a da pasta e a escolhida do PC vão para a TV; um só ficheiro na pasta é escolhido sozinho', () => {
    const web = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
    assert.ok(web.includes('body.legendaCaminho ? { caminho: String(body.legendaCaminho) }'), 'o servidor lê a legenda da pasta');
    assert.ok(web.includes('body.legendaTexto'), 'o servidor aceita a legenda escolhida do PC');
    const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '17-transmitir.js'), 'utf8');
    assert.ok(cli.includes('corpo.legendaTexto = player.localSubVtt'));
    const leitor = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '05-leitor.js'), 'utf8');
    const ini = leitor.indexOf('function legendasExternasUnicas');
    const fn = new Function(leitor.slice(ini, leitor.indexOf('\n}\n', ini) + 3) + '; return legendasExternasUnicas;')();
    const L = (n) => ({ name: n, ext: n.slice(n.lastIndexOf('.')).toLowerCase(), path: '/v/' + n });
    assert.strictEqual(fn([L('qualquer-nome.srt')]).length, 1, 'um só ficheiro, nome diferente do vídeo → automático');
    assert.strictEqual(fn([L('a.pt.srt'), L('a.en.srt')]).length, 2, 'dois → nada automático');
    assert.strictEqual(fn([L('f.idx'), L('f.sub')]).length, 0, 'VobSub (imagem) não conta: não se mostra no painel nem na TV');
    assert.strictEqual(fn([L('f.idx'), L('f.sub'), L('f.srt')]).length, 1, 'srt + VobSub → o srt é o único');
    assert.ok(/const autoExt = externos\.length === 1 \? externos\[0\] : null;/.test(leitor));
    assert.ok(leitor.includes('sincronizarMenuLegendas(player.activeSubPath);'), 'o menu mostra a legenda ativa (também a do PC)');
    assert.ok(cli.includes("${txH('🔊 Áudio')} <select class=\"vid-ov-sel\" onchange=\"selectAudioTrack(this.value)\">"), 'faixa de som escolhida na capa da transmissão');
    assert.ok(leitor.includes("if (transmitirAtivo()) { player.activeAudio = val; return transmitirRecarregar(); }"), 'trocar a faixa recarrega na TV');
  });

  await caso('Legendas na TV: estilo do menu CC (tamanho, cores, posição)', () => {
    assert.strictEqual(I.estiloCast({}).fontScale, 0.8, 'Médio na TV já não é grande demais');
    assert.strictEqual(I.corCast('rgba(0,0,0,.78)'), '#000000C7');
    assert.strictEqual(I.corCast('#fff'), '#FFFFFFFF');
    const v = I.vttComPosicao('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOlá\n', 20);
    assert.ok(v.includes('00:00:02.000 line:20%,end'), v);
    assert.strictEqual(I.vttComPosicao('x --> y', 88), 'x --> y', '88 = omissão');
    const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '17-transmitir.js'), 'utf8');
    assert.ok(cli.includes('corpo.legendaEstilo = estiloLegendasTv();'));
    const leitor = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '05-leitor.js'), 'utf8');
    assert.ok((leitor.match(/transmitirEstiloLegendas\(\)/g) || []).length >= 4 && (leitor.match(/transmitirLegendasRecarregar\(\)/g) || []).length >= 1, 'tamanho/cor/fundo/posição na hora; o atraso recarrega');
    assert.strictEqual(I.POSICOES_LEGENDA[I.faixaDaPosicao(I.POSICOES_LEGENDA, 88) - 1], 88);
    assert.strictEqual(I.POSICOES_LEGENDA[I.faixaDaPosicao(I.POSICOES_LEGENDA, 50) - 1], 48, 'posição escrita à mão → a faixa mais próxima');
    assert.ok(cli.includes('(document.fullscreenElement || document.webkitFullscreenElement || document.body).appendChild(pop)'), 'a lista de aparelhos aparece em ecrã inteiro');
    assert.ok(/data-cast-btn onclick="abrirTransmitir\(event\)"[^\n]*(\n[^\n]*)?playerFullscreen\(\)" title="\$\{txH\('Ecrã inteiro \(F\)'\)\}">⛶<\/button>` : ''\)\}<\/div>/.test(leitor), 'ecrã inteiro sempre o último à direita');
  });

  await caso('Reiniciar: o painel só recarrega quando responder o servidor novo', () => {
    const jan = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '09-janela.js'), 'utf8');
    assert.ok(jan.includes('d.arranque !== antigo'), 'compara o «arranque» do servidor');
    assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8').includes('arranque: ARRANQUE_SERVIDOR,'));
  });

  await caso('Durante uma transmissão, abrir outro vídeo/música vai para a TV; «Reproduzir neste PC» toca aqui', () => {
    const leitor = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '05-leitor.js'), 'utf8');
    assert.ok(leitor.includes("if (!(opcoes && opcoes.local) && typeof transmitirAdotarParaAbrir === 'function') await transmitirAdotarParaAbrir(item);"));
    const menus = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '04-selecao-menus.js'), 'utf8');
    assert.ok(menus.includes('reproduzirNestePc(') && menus.includes('transmissaoEmCurso()'));
  });

  await caso('Legenda interna ligada por omissão: vai para o Chromecast; na DLNA só vai se for escolhida', () => {
    const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '17-transmitir.js'), 'utf8').replace(/\r/g, '');
    const tirar = (n) => { const i = cli.indexOf('function ' + n + '('); assert.ok(i > 0, n); return cli.slice(i, cli.indexOf('\n}\n', i) + 3); };
    const player = { activeSubPath: 'embedded:0', subPorOmissao: true, embeddedSubs: [{ subIndex: 0, label: 'PT' }], activeAudio: '', subOffset: 0 };
    const cast = { lista: [{ id: 'd', tipo: 'dlna' }, { id: 'c', tipo: 'chromecast' }], aparelho: null };
    const f = new Function('player', 'cast', 'tx', 'estiloLegendasTv', 'sincronizarMenuLegendas', ['legendaFicaNoPc', 'largarLegendaPorOmissao', 'corpoTransmitir'].map(tirar).join('') + ';return { corpoTransmitir, largarLegendaPorOmissao };')(player, cast, (s) => s, () => ({}), () => {});
    const corpo = (id) => f.corpoTransmitir(id, { tipo: 'video', item: { path: '/F.mkv' } }, 0);
    assert.strictEqual(corpo('c').legenda.embutida, 0);
    assert.strictEqual(corpo('d').legenda, undefined, 'a TV DLNA não a recebe sem ser escolhida');
    assert.strictEqual(corpo('d').painel.legenda, '');
    f.largarLegendaPorOmissao('c'); assert.strictEqual(player.activeSubPath, 'embedded:0');
    f.largarLegendaPorOmissao('d'); assert.strictEqual(player.activeSubPath, '', 'o menu mostra que a TV não a tem');
    Object.assign(player, { activeSubPath: 'embedded:0', subPorOmissao: false });
    assert.strictEqual(corpo('d').legenda.embutida, 0, 'escolhida pelo utilizador: vai');
    Object.assign(player, { activeSubPath: '/F.srt', subPorOmissao: false });
    assert.strictEqual(corpo('d').legendaCaminho, '/F.srt', 'o .srt vai como sempre');
  });

  await caso('Visor de imagens: abre (janela própria e interna) e anda pela lista com ◀/▶', () => {
    const pasta = path.join(__dirname, '..', 'src', 'ui', 'cliente');
    const nomes = fs.readdirSync(pasta).filter((n) => /^\d\d-.*\.js$/.test(n)).sort();
    const ultimo = fs.readFileSync(path.join(pasta, nomes[nomes.length - 1]), 'utf8');
    // O arranque corre no fim: antes, a janela própria das fotos usava as const do 17 antes de existirem
    assert.ok(ultimo.includes('await openStandalonePopup(popMode, popPath);'), 'o arranque tem de estar no último ficheiro');
    for (const n of nomes.slice(0, -1)) assert.ok(!fs.readFileSync(path.join(pasta, n), 'utf8').includes('await openStandalonePopup(popMode, popPath);'), n);
    const cli = fs.readFileSync(path.join(pasta, '17-transmitir.js'), 'utf8');
    assert.ok(cli.includes('function prepararFilaImagens(') && cli.includes('function preCarregarVizinhas('), 'fila só com caminhos e pré-carga das vizinhas');
  });

  // ---- TV pelo IP, lista sempre atualizada e Firewall do Windows ----
  const descricao = (udn, nomeTv, base = '') => `<root>${base}<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>${nomeTv}</friendlyName><UDN>uuid:${udn}</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL></service></serviceList></device></root>`;
  /** Uma rede falsa: endereço → resposta ({ estado, xml } ou { erro }); ssdp = [ip, location] de quem responde à procura. */
  async function comRede(respostas, ssdp, fn) {
    const dgram = require('dgram');
    const { EventEmitter } = require('events');
    const reais = { request: http.request, createSocket: dgram.createSocket, redes: os.networkInterfaces };
    const pedidos = [], registo = [];
    let guardadas = null;
    os.networkInterfaces = () => ({ Ethernet: [{ family: 'IPv4', address: '192.168.1.131', netmask: '255.255.255.0', internal: false }] });
    http.request = (o, cb) => {
      const req = new EventEmitter();
      const url = `http://${o.hostname}:${o.port}${o.path}`;
      pedidos.push(url);
      Object.assign(req, { setTimeout() {}, write() {}, destroy() {}, end() {
        setImmediate(() => {
          const r = respostas[url] || { erro: 'EHOSTUNREACH' };
          if (r.erro) return req.emit('error', Object.assign(new Error(r.erro), { code: r.erro }));
          const res = new EventEmitter(); res.statusCode = r.estado || 200; res.setEncoding = () => {};
          cb(res); res.emit('data', r.xml || ''); res.emit('end');
        });
      } });
      return req;
    };
    dgram.createSocket = () => {
      const s = new EventEmitter();
      Object.assign(s, { setMulticastInterface() {}, setMulticastTTL() {}, addMembership() {}, close() {}, bind(...a) { setImmediate(a[a.length - 1]); },
        send(dados, porta, destino, feito) {
          if (porta === 1900) for (const [ip, loc] of ssdp) s.emit('message', Buffer.from(`HTTP/1.1 200 OK\r\nLOCATION: ${loc}\r\n\r\n`), { address: ip });
          if (porta === 5353 && respostas.erroCast) feito(Object.assign(new Error('x'), { code: 'ENETUNREACH' })); else feito(null);
        } });
      return s;
    };
    I.aparelhos.clear(); I.falhasTv.clear();
    tx.configurar({ log: (t) => registo.push(t), tvs: [], aoMudarTvs: (l) => { guardadas = l; } });
    try { await fn({ pedidos, registo, guardadas: () => guardadas }); } finally {
      http.request = reais.request; dgram.createSocket = reais.createSocket; os.networkInterfaces = reais.redes;
      tx.configurar({ log: () => {}, tvs: [], aoMudarTvs: () => {} }); I.aparelhos.clear(); I.falhasTv.clear();
    }
  }
  const TV = 'http://192.168.1.193:9197/dmr';

  await caso('TV pelo IP: só IPv4 de redes privadas, e o endereço completo tem de ser http no mesmo IP', async () => {
    for (const ip of ['192.168.1.193', '10.0.0.1', '172.16.0.1', '172.31.255.254']) assert.strictEqual(I.ipPrivado(ip), true, ip);
    for (const ip of ['', 'tv', '8.8.8.8', '127.0.0.1', '169.254.1.1', '100.104.40.58', '172.32.0.1', '192.168.1.256', '192.168.1', '192.168.01.1', '192.168.1.1:80', '3232235777', '::1', '192.168.1.1/x']) assert.strictEqual(I.ipPrivado(ip), false, ip);
    assert.strictEqual(I.enderecoDescricao('192.168.1.193'), TV);
    assert.strictEqual(I.enderecoDescricao('192.168.1.60', 'http://192.168.1.60:1400/xml/d.xml'), 'http://192.168.1.60:1400/xml/d.xml');
    for (const u of ['http://192.168.1.61/d.xml', 'https://192.168.1.60/d.xml', 'file:///c:/x', 'http://a:b@192.168.1.60/', 'lixo']) assert.throws(() => I.enderecoDescricao('192.168.1.60', u), /mesmo IP/, u);
    await comRede({}, [], async ({ pedidos }) => {
      await assert.rejects(tx.adicionarTv('8.8.8.8'), /IPv4/);
      assert.deepStrictEqual(pedidos, [], 'um IP inválido não gera pedido nenhum');
    });
  });

  await caso('TV pelo IP: diz porque é que não serve, e não a guarda', async () => {
    const u = (n) => `http://192.168.1.${n}:9197/dmr`;
    await comRede({ [u(2)]: { erro: 'ECONNREFUSED' }, [u(3)]: { estado: 404 }, [u(4)]: { xml: '<root/>' }, [u(5)]: { xml: descricao('x', 'X', '<URLBase>http://192.168.1.99/</URLBase>') } }, [], async ({ guardadas, registo }) => {
      await assert.rejects(tx.adicionarTv('192.168.1.1'), /Nenhum aparelho respondeu/);
      await assert.rejects(tx.adicionarTv('192.168.1.2'), /recusou a ligação/);
      await assert.rejects(tx.adicionarTv('192.168.1.3'), /código 404/);
      await assert.rejects(tx.adicionarTv('192.168.1.4'), /AVTransport/);
      await assert.rejects(tx.adicionarTv('192.168.1.5'), /outro endereço/);
      assert.strictEqual(guardadas(), null);
      assert.strictEqual(tx.listaAparelhos().length, 0);
      assert.strictEqual(registo.filter((t) => t.includes('recusada')).length, 5, 'cada recusa fica no registo');
    });
  });

  await caso('TV guardada: uma só vez com a procura, verificada sempre, avisa quando não responde e pode remover-se', async () => {
    const rede = { [TV]: { xml: descricao('tv-1', '[TV] Samsung') } };
    await comRede(rede, [['192.168.1.193', TV]], async ({ guardadas, pedidos, registo }) => {
      await tx.adicionarTv(' 192.168.1.193 ');
      await tx.adicionarTv('192.168.1.193');
      assert.strictEqual(guardadas().length, 1);
      assert.deepStrictEqual(guardadas()[0], { id: 'dlna:tv-1', nome: '[TV] Samsung', modelo: '', video: true, ip: '192.168.1.193', url: TV });
      let l = await tx.procurar(60);
      assert.strictEqual(l.length, 1, 'mesmo UDN: não duplica');
      assert.strictEqual(l[0].guardada, true);
      assert.strictEqual(l[0].semResposta, '');
      assert.ok(registo.some((t) => t.includes('Ethernet 192.168.1.131')), 'placas no registo');
      assert.ok(registo.some((t) => t.includes('192.168.1.193 respondeu (DLNA)') && t.includes(TV)), 'quem respondeu e o endereço');
      // Depois de reiniciar, com a TV desligada: continua na lista e diz porquê
      I.aparelhos.clear();
      tx.configurar({ tvs: JSON.parse(JSON.stringify(guardadas())) });
      assert.strictEqual(tx.listaAparelhos().length, 1, 'aparece logo, antes de procurar');
      delete rede[TV];
      pedidos.length = 0;
      l = await tx.procurar(60);
      assert.ok(pedidos.includes(TV), 'verificada em cada procura');
      assert.ok(/Nenhum aparelho respondeu/.test(l[0].semResposta), l[0].semResposta);
      await assert.rejects(tx.iniciar({ aparelhoId: 'dlna:tv-1', tipo: 'video', fonte: {} }), /Nenhum aparelho respondeu/);
      // Outro aparelho no mesmo IP não passa por ela
      rede[TV] = { xml: descricao('outro', 'Outro') };
      l = await tx.procurar(60);
      assert.ok(/outro aparelho em 192\.168\.1\.193/.test(l.find((a) => a.id === 'dlna:tv-1').semResposta));
      l = tx.removerTv('dlna:tv-1');
      assert.ok(!l.some((a) => a.id === 'dlna:tv-1'));
      assert.deepStrictEqual(guardadas(), []);
    });
  });

  await caso('TV guardada que mudou de IP: a procura encontra-a pelo UDN e guarda o novo', async () => {
    const nova = 'http://192.168.1.77:9197/dmr';
    await comRede({ [nova]: { xml: descricao('tv-1', 'TV') } }, [['192.168.1.77', nova]], async ({ guardadas }) => {
      tx.configurar({ tvs: [{ id: 'dlna:tv-1', nome: 'TV', modelo: '', video: true, ip: '192.168.1.193', url: TV }] });
      const l = await tx.procurar(60);
      assert.strictEqual(l.length, 1);
      assert.strictEqual(l[0].semResposta, '');
      assert.strictEqual(guardadas()[0].ip, '192.168.1.77');
    });
  });

  await caso('TV usada uma vez: fica guardada e aparece sem responder à procura, ao reabrir e desligada; esquecer é até à próxima vez', async () => {
    const rede = { [TV]: { xml: descricao('tv-1', 'Samsung') }, 'http://192.168.1.193:9197/av': { xml: '' }, 'http://192.168.1.60:80/d.xml': { xml: descricao('outra', 'Zebra') } };
    const foto = { aparelhoId: 'dlna:tv-1', tipo: 'imagem', fonte: { origem: origem('f.jpg'), nome: 'f.jpg', caminho: '/f.jpg' } };
    const ssdp = [['192.168.1.193', TV], ['192.168.1.60', 'http://192.168.1.60:80/d.xml']];
    await comRede(rede, ssdp, async ({ guardadas, pedidos }) => {
      await tx.procurar(60);
      assert.strictEqual(guardadas(), null, 'só aparecer na procura não a guarda');
      await tx.iniciar(foto);
      assert.deepStrictEqual(guardadas(), [{ id: 'dlna:tv-1', nome: 'Samsung', modelo: '', video: true, ip: '192.168.1.193', url: TV }]);
      await tx.iniciar(foto);
      assert.strictEqual(guardadas().length, 1, 'usar outra vez não duplica');
      await tx.parar();
      // Reabrir o Teldra: a TV está ligada mas não responde ao multicast
      ssdp.shift();
      I.aparelhos.clear();
      tx.configurar({ tvs: JSON.parse(JSON.stringify(guardadas())) });
      let l = await tx.procurar(60);
      assert.deepStrictEqual(l.map((a) => [a.nome, a.semResposta || '']), [['Samsung', ''], ['Zebra', '']]);
      // Desligada: vai para o fim da lista, e as outras aparecem na mesma
      const ligada = rede[TV]; delete rede[TV];
      l = await tx.procurar(60);
      assert.deepStrictEqual(l.map((a) => a.nome), ['Zebra', 'Samsung']);
      assert.ok(l[1].semResposta && !l[1].outroAparelho);
      // Ligada outra vez: volta sozinha na procura seguinte
      rede[TV] = ligada;
      l = await tx.procurar(60);
      assert.deepStrictEqual(l.map((a) => [a.nome, a.semResposta || '']), [['Samsung', ''], ['Zebra', '']]);
      tx.removerTv('dlna:tv-1');
      assert.deepStrictEqual(guardadas(), []);
      ssdp.push(['192.168.1.193', TV]);
      await tx.procurar(60);
      assert.deepStrictEqual(guardadas(), [], 'esquecida: a procura não a volta a guardar');
      await tx.iniciar(foto);
      assert.strictEqual(guardadas().length, 1, 'usada de novo, volta a ficar guardada');
      await tx.parar();
      assert.ok(!pedidos.some((p) => /10\.9/.test(p)));
    });
  });

  await caso('TV recusada ou sem identificação própria: não fica guardada', async () => {
    const semUdn = descricao('x', 'Sem UDN').replace(/<UDN>.*<\/UDN>/, '');
    await comRede({ [TV]: { xml: semUdn }, 'http://192.168.1.193:9197/av': { xml: '' } }, [['192.168.1.193', TV]], async ({ guardadas }) => {
      const l = await tx.procurar(60);
      const fonte = { origem: origem('f.jpg'), nome: 'f.jpg', caminho: '/f.jpg' };
      await tx.iniciar({ aparelhoId: l[0].id, tipo: 'imagem', fonte });
      await tx.parar();
      assert.strictEqual(guardadas(), null);
    });
    await comRede({ [TV]: { xml: descricao('tv-1', 'TV') }, 'http://192.168.1.193:9197/av': { estado: 500 } }, [['192.168.1.193', TV]], async ({ guardadas }) => {
      await tx.procurar(60);
      await assert.rejects(tx.iniciar({ aparelhoId: 'dlna:tv-1', tipo: 'imagem', fonte: { origem: origem('f.jpg'), nome: 'f.jpg', caminho: '/f.jpg' } }), /recusou/);
      await tx.parar();
      assert.strictEqual(guardadas(), null, 'a TV não aceitou o ficheiro');
    });
  });

  await caso('Outro aparelho com o mesmo UDN não toma o lugar da TV guardada que responde, nem da primeira encontrada', async () => {
    const falsa = 'http://192.168.1.66:80/d.xml';
    const rede = { [TV]: { xml: descricao('tv-1', 'TV') }, [falsa]: { xml: descricao('tv-1', 'Falsa') } };
    await comRede(rede, [['192.168.1.66', falsa]], async ({ guardadas, registo }) => {
      tx.configurar({ tvs: [{ id: 'dlna:tv-1', nome: 'TV', modelo: '', video: true, ip: '192.168.1.193', url: TV }] });
      const l = await tx.procurar(60);
      assert.deepStrictEqual(l.map((a) => a.nome), ['TV']);
      assert.strictEqual(I.aparelhos.get('dlna:tv-1').ip, '192.168.1.193');
      assert.strictEqual(guardadas(), null, 'o endereço guardado não muda');
      assert.ok(registo.some((t) => /192\.168\.1\.66 respondeu .*ignorado/.test(t)), registo.join('\n'));
    });
    await comRede(rede, [['192.168.1.193', TV], ['192.168.1.66', falsa]], async () => {
      const l = await tx.procurar(60);
      assert.strictEqual(l.length, 1);
      assert.strictEqual(I.aparelhos.get('dlna:tv-1').ip, '192.168.1.193');
    });
  });

  await caso('Procura: uma resposta que aponta para outro endereço, ou que manda os comandos para outro, é ignorada', async () => {
    const la = 'http://10.9.9.9:80/x', aqui = 'http://192.168.1.66:80/d.xml';
    await comRede({ [la]: { xml: descricao('a', 'A') }, [aqui]: { xml: descricao('b', 'B', '<URLBase>http://10.9.9.9/</URLBase>') }, [TV]: { xml: descricao('tv-1', 'TV') } },
      [['192.168.1.66', la], ['192.168.1.66', aqui], ['192.168.1.66', TV], ['192.168.1.193', TV]], async ({ pedidos }) => {
        const l = await tx.procurar(60);
        assert.deepStrictEqual(l.map((a) => a.nome), ['TV'], 'e quem anuncia o endereço da TV não a esconde');
        assert.ok(!pedidos.includes(la), 'nem chega a ser pedido');
      });
  });

  await caso('Antes de transmitir confirma que é a mesma TV; se mudou de IP, espera pela procura e usa o novo', async () => {
    const nova = 'http://192.168.1.77:9197/dmr';
    const foto = { aparelhoId: 'dlna:tv-1', tipo: 'imagem', fonte: { origem: origem('f.jpg'), nome: 'f.jpg', caminho: '/f.jpg' } };
    const rede = { [TV]: { xml: descricao('tv-1', 'TV') }, 'http://192.168.1.193:9197/av': { xml: '' } };
    const ssdp = [['192.168.1.193', TV]];
    for (const guardada of [false, true]) {
      rede[TV] = { xml: descricao('tv-1', 'TV') };
      await comRede(rede, ssdp, async ({ pedidos }) => {
        if (guardada) await tx.adicionarTv('192.168.1.193');
        await tx.procurar(60);
        rede[TV] = { xml: descricao('outro', 'Outro') };
        pedidos.length = 0;
        await assert.rejects(tx.iniciar(foto), /outro aparelho em 192\.168\.1\.193/);
        assert.deepStrictEqual(pedidos, [TV], 'nenhum comando chega ao outro aparelho');
      });
    }
    await comRede({ [nova]: { xml: descricao('tv-1', 'TV') }, 'http://192.168.1.77:9197/av': { xml: '' } }, [['192.168.1.77', nova]], async ({ guardadas, pedidos }) => {
      tx.configurar({ tvs: [{ id: 'dlna:tv-1', nome: 'TV', modelo: '', video: true, ip: '192.168.1.193', url: TV }] });
      const p = tx.procurar(150);
      await tx.iniciar(foto);
      await p;
      assert.ok(pedidos.includes('http://192.168.1.77:9197/av'));
      assert.deepStrictEqual(guardadas().map((t) => t.url), [nova]);
      await tx.parar();
    });
  });

  await caso('Um aparelho que responde aos poucos e nunca acaba não prende a procura', async () => {
    const srv = http.createServer((q, res) => { res.writeHead(200); const t = setInterval(() => res.write('x'), 20); res.on('close', () => clearInterval(t)); });
    const porta = await ouvir(srv);
    const t0 = Date.now();
    await assert.rejects(I.httpTexto(`http://127.0.0.1:${porta}/`, { tempo: 5000, limite: 200 }), /Sem resposta/);
    assert.ok(Date.now() - t0 < 2000);
    srv.closeAllConnections(); srv.close();
  });

  await caso('Procura repetida: o registo só recebe o que mudou', async () => {
    const rede = { [TV]: { xml: descricao('tv-1', 'TV') } };
    await comRede(rede, [], async ({ registo }) => {
      tx.configurar({ tvs: [{ id: 'dlna:tv-1', nome: 'TV', modelo: '', video: true, ip: '192.168.1.193', url: TV }] });
      await tx.procurar(60);
      const n = registo.length;
      await tx.procurar(60); await tx.procurar(60);
      assert.strictEqual(registo.length, n, registo.join('\n'));
      delete rede[TV];
      await tx.procurar(60);
      assert.ok(registo.length > n && registo.slice(n).some((t) => /Nenhum aparelho respondeu/.test(t)));
    });
  });

  await caso('Procura: os erros de rede e as recusas ficam no registo', async () => {
    const ma = 'http://192.168.1.9:80/d.xml';
    await comRede({ erroCast: true, [ma]: { estado: 500 } }, [['192.168.1.9', ma]], async ({ registo }) => {
      await tx.procurar(60);
      assert.ok(registo.some((t) => /Erro \(Cast\) na placa Ethernet 192\.168\.1\.131: ENETUNREACH/.test(t)), registo.join('\n'));
      assert.ok(registo.some((t) => /192\.168\.1\.9 respondeu \(DLNA\), mas foi recusado: .*500/.test(t)), registo.join('\n'));
    });
  });

  await caso('DLNA: o formato vai com o nome que a TV conhece (.mkv na Samsung = video/x-mkv)', async () => {
    const samsung = new Set(['video/mp4', 'video/x-mkv', 'video/avi', 'audio/x-flac']);
    assert.strictEqual(I.mimeParaTv('video/x-matroska', samsung), 'video/x-mkv');
    assert.strictEqual(I.mimeParaTv('video/x-msvideo', samsung), 'video/avi');
    assert.strictEqual(I.mimeParaTv('audio/flac', samsung), 'audio/x-flac');
    assert.strictEqual(I.mimeParaTv('video/mp4', samsung), 'video/mp4');
    assert.strictEqual(I.mimeParaTv('video/x-matroska', new Set(['video/x-matroska', 'video/x-mkv'])), 'video/x-matroska', 'se a TV conhece o normal, fica o normal');
    assert.strictEqual(I.mimeParaTv('video/x-matroska', undefined), 'video/x-matroska', 'a TV não respondeu');
    assert.strictEqual(I.mimeParaTv('video/ogg', samsung), 'video/ogg');
    const ap = { nome: 'TV', connectionManager: 'http://x/cm', servicoCm: 'cm' };
    const s = new I.SessaoDlna(ap);
    s.soap = async (sv, url, acao) => (acao === 'GetProtocolInfo' ? '<Sink>http-get:*:video/mp4:*,http-get:*:video/x-mkv:DLNA.ORG_OP=01</Sink>' : '');
    await s.ligar();
    assert.deepStrictEqual([...ap.formatos], ['video/mp4', 'video/x-mkv']);
    assert.deepStrictEqual((await I.decidir(ap, { tipo: 'video', nome: 'Filme.mkv', origem: '' })).bilhete, { modo: 'direto', mime: 'video/x-mkv' });
  });

  const tvDlna = (pedido = true) => {
    const s = new I.SessaoDlna({ nome: 'TV' });
    s.tv = 'STOPPED'; s.rel = '0:00:00'; s.pedidos = [];
    s.av = async (acao, args) => {
      s.pedidos.push(acao + (args && args.Target ? ' ' + args.Target : ''));
      if (acao === 'Play' && s.recusa) throw Object.assign(new Error('Transport is locked'), { codigo: 705 });
      if (acao === 'GetTransportInfo') return `<CurrentTransportState>${s.tv}</CurrentTransportState>`;
      if (acao === 'GetPositionInfo') return `<RelTime>${s.rel}</RelTime><TrackDuration>1:00:00</TrackDuration>`;
      return '';
    };
    s.seguirArranque = () => {}; // aqui pergunta-se à mão
    s.enviar = (inicio, tipo = 'video') => s.carregar({ url: 'http://x/f.mp4', tipo, mime: 'video/mp4', inicio, foiPedido: () => pedido });
    return s;
  };

  await caso('DLNA: a TV à espera de autorização dá um aviso (parada ou em transição), nunca culpa o formato, e arranca quando se aceita', async () => {
    for (const estadoTv of ['STOPPED', 'TRANSITIONING']) {
      const s = tvDlna();
      s.recusa = estadoTv === 'STOPPED'; // 705 «Transport is locked»: não é erro, tenta-se outra vez
      s.tv = estadoTv;
      await s.enviar(0);
      await s.atualizar();
      assert.ok(!s.st.aviso && !s.st.erro, 'dá tempo à TV');
      s.enviadoEm -= I.AVISO_AUTORIZAR_MS; s.playEm -= 5000;
      const antes = s.pedidos.filter((p) => p === 'Play').length;
      await s.atualizar();
      assert.match(s.st.aviso, /permitiste a reprodução deste dispositivo DLNA/);
      assert.ok(!s.st.erro, 'ainda espera');
      assert.strictEqual(s.pedidos.filter((p) => p === 'Play').length, antes + (estadoTv === 'STOPPED' ? 1 : 0), 'repete o Play só quando está parada');
      s.recusa = false; s.tv = 'PLAYING';
      await s.atualizar();
      assert.ok(!s.st.aviso && s.st.estado === 'a-tocar', 'aceitou: o aviso sai');
      s.tv = 'STOPPED'; s.enviadoEm -= I.SEM_ARRANCAR_MS;
      await s.atualizar();
      assert.ok(!s.st.erro && s.st.estado === 'terminado', 'parar depois de tocar é o fim, não um erro');
    }
    for (const [pedido, texto] of [[false, /não veio buscar/], [true, /permitiste a reprodução/]]) {
      const s = tvDlna(pedido);
      s.tv = 'TRANSITIONING';
      await s.enviar(0);
      s.enviadoEm -= I.SEM_ARRANCAR_MS;
      await s.atualizar();
      assert.match(s.st.erro, texto);
    }
    const foto = tvDlna(); foto.recusa = true;
    await foto.enviar(0, 'imagem');
    foto.playEm -= 5000; await foto.atualizar();
    assert.match(foto.st.aviso, /permitiste/);
    foto.recusa = false; foto.playEm -= 5000; await foto.atualizar();
    assert.strictEqual(foto.st.aviso, '');
  });

  await caso('DLNA: retomar no ponto só com a TV já a tocar, e outra vez se ela não ligar ao primeiro salto', async () => {
    const s = tvDlna();
    s.tv = 'TRANSITIONING';
    await s.enviar(1800);
    await s.atualizar();
    assert.ok(!s.pedidos.some((p) => p.startsWith('Seek')), 'a abrir: o salto perdia-se');
    assert.strictEqual(s.estado().tempo, 1800, 'o painel não volta ao zero');
    s.tv = 'PLAYING';
    await s.atualizar(); await s.atualizar();
    assert.strictEqual(s.pedidos.filter((p) => p === 'Seek 00:30:00').length, 2);
    s.tv = 'STOPPED'; await s.atualizar();
    assert.notStrictEqual(s.st.estado, 'terminado', 'parar um instante a meio do salto não é o fim');
    s.tv = 'PLAYING'; s.rel = '0:30:02';
    await s.atualizar(); await s.atualizar();
    assert.strictEqual(s.pedidos.filter((p) => p.startsWith('Seek')).length, 2, 'chegou: não salta mais');
  });

  I.aparelhos.set('dlna:tv', aparelhoTv); I.aparelhos.set('cast:cc', aparelhoCc); // a procura esquece-os
  await caso('DLNA: trocar de legenda recarrega no mesmo ponto; parar a meio não deixa a TV arrancar sozinha', async () => {
    const vtt = (t) => async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n' + t + '\n';
    await tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('L.mp4'), nome: 'L.mp4', caminho: '/L.mp4', legendaVtt: vtt('Um') } });
    await espera(2300);
    const n = acoes.filter((x) => x.acao === 'SetAVTransportURI').length;
    await tx.trocarLegenda('/L.mp4', { legendaNome: 'Dois', legendaVtt: vtt('Dois') }, null, '/L.pt.srt');
    assert.strictEqual(acoes.filter((x) => x.acao === 'SetAVTransportURI').length, n + 1);
    const e = tx.estado();
    assert.ok(e.tempo >= 42 && e.tempo < 60, 'continua no ponto: ' + e.tempo);
    assert.strictEqual(e.legenda, '/L.pt.srt');
    await tx.trocarLegenda('/outro.mp4', {}, null, '');
    assert.strictEqual(acoes.filter((x) => x.acao === 'SetAVTransportURI').length, n + 1, 'legenda de outro vídeo: não mexe');
    // Legendas presas a ler do Telegram: Parar responde logo e o vídeo não vai para a TV
    let soltar;
    const preso = tx.iniciar({ aparelhoId: 'dlna:tv', tipo: 'video', fonte: { origem: origem('P.mp4'), nome: 'P.mp4', caminho: '/P.mp4', caminhoPainel: '/_disco/x/P.mp4', legendaVtt: () => new Promise((r) => { soltar = r; }) } });
    await espera(200);
    assert.deepStrictEqual([tx.estado().ativo, tx.estado().estado, tx.estado().caminho], [true, 'a-preparar', '/_disco/x/P.mp4'], 'o painel vê o envio e pode desligá-lo');
    await tx.comando('parar');
    assert.strictEqual((await preso).ativo, false);
    const m = acoes.filter((x) => x.acao === 'SetAVTransportURI').length;
    soltar(null);
    await espera(200);
    assert.strictEqual(acoes.filter((x) => x.acao === 'SetAVTransportURI').length, m);
    assert.strictEqual(I.tampaoAtual(), null, 'não fica nada a ler do Telegram');
  });

  await caso('Chromecast: trocar, tirar e mover legendas sem recarregar o vídeo', async () => {
    const vtt = (t) => async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n' + t + '\n';
    const loads = () => recebidas.filter((m) => m.dados && m.dados.type === 'LOAD');
    const edita = () => recebidas.filter((m) => m.dados && m.dados.type === 'EDIT_TRACKS_INFO').pop().dados;
    const ler = async (faixa) => (await obter(faixa.trackContentId.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:'))).dados.toString();
    await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', fonte: { origem: origem('C.webm'), nome: 'C.webm', caminho: '/C.webm', legendaVtt: vtt('Um') } });
    const n = loads().length;
    const faixas = loads().pop().dados.media.tracks;
    const faixa = (id) => faixas.find((t) => t.trackId === id);
    const vazias = faixas.slice(I.POSICOES_LEGENDA.length);
    await ler(vazias[0]); // o aparelho já leu esta vazia: não pode ser usada
    await tx.trocarLegenda('/C.webm', { legendaVtt: vtt('Dois') }, { linha: 88 }, 'b');
    const a = edita().activeTrackIds[0];
    assert.notStrictEqual(a, vazias[0].trackId);
    assert.match(await ler(faixa(a)), /Dois/);
    await tx.comando('estiloLegendas', { tamanho: 2, linha: 18 });
    const b = edita().activeTrackIds[0];
    assert.notStrictEqual(b, a);
    assert.match(await ler(faixa(b)), /Dois/);
    assert.match(await ler(faixa(b)), /line:18%/);
    await tx.trocarLegenda('/C.webm', {}, null, '');
    assert.deepStrictEqual(edita().activeTrackIds, []);
    await tx.trocarLegenda('/C.webm', { legendaVtt: vtt('Dois') }, { linha: 88 }, 'b');
    assert.deepStrictEqual(edita().activeTrackIds, [a], 'a mesma legenda volta à mesma faixa');
    // Embutidas: entram quando ficam prontas, também sem recarregar
    await tx.trocarLegenda('/C.webm', { legendaEmbutida: { chave: 'C#1', atraso: 0, extrair: async () => { await espera(100); return 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nTres\n'; } } }, null, 'embedded:1');
    await espera(400);
    assert.match(await ler(faixa(edita().activeTrackIds[0])), /Tres/);
    assert.strictEqual(tx.estado().aviso, '');
    assert.strictEqual(loads().length, n, 'nunca recarregou');
  });

  for (const modo of ['tudo', 'nada']) await caso(`Chromecast que ${modo === 'tudo' ? 'lê todas as faixas ao carregar' : 'aceita a troca e não vem buscar a legenda'}: a interna aparece na mesma (Batman, 26/12)`, async () => {
    const loads = () => recebidas.filter((m) => m.dados && m.dados.type === 'LOAD');
    const naTv = async () => { await espera(150); return legendaNoEcra(); };
    const seg = (t) => new Date(t * 1000).toISOString().slice(11, 23);
    ccLe = modo;
    try {
      const externa = { legendaVtt: async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nExterna\n' };
      await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', fonte: { origem: origem('B.webm'), nome: 'B.webm', caminho: '/B.webm', ...externa } });
      const s = I.sessaoAtual(); Object.defineProperty(s, 'duracaoTotal', { get: () => 5000, set() {} });
      await espera(300); // o aparelho acaba de ler o que lê ao carregar
      let pedidas = 0;
      const emb = (n) => ({ chave: 'B#' + modo + n, atraso: 0, janela: async (sinal, de, dur) => {
        if (++pedidas > 3) await new Promise(() => {}); // o resto demora
        return 'WEBVTT\n\n' + seg(de + 1) + ' --> ' + seg(de + 2) + '\nInterna ' + pedidas + '\n';
      } });
      const n = loads().length;
      await tx.trocarLegenda('/B.webm', { legendaEmbutida: emb(0) }, null, 'embedded:0');
      await espera(modo === 'tudo' ? 600 : 7500);
      assert.match(await naTv(), /Interna 1/, 'da externa para a interna');
      const m = loads().length;
      assert.strictEqual(m, n + 1, 'recarrega uma vez, e não a cada bocado');
      // Perto do fim do que a TV tem: recarrega com o resto que entretanto se leu
      s.cliente.st.tempo = 200; s.cliente.st.atualizado = Date.now(); s.legendaNaTv.partes = [[0, 203]];
      I.vigiarLegenda(s); await espera(500);
      assert.strictEqual(loads().length, m + 1);
      assert.match(await naTv(), /Interna 3/);
      I.vigiarLegenda(s); await espera(200);
      assert.strictEqual(loads().length, m + 1, 'já tem falas de sobra: não mexe');
      // De volta à externa e outra vez à interna
      await tx.trocarLegenda('/B.webm', externa, null, '/B.srt');
      assert.match(await naTv(), /Externa/);
      await espera(300);
      pedidas = 0;
      await tx.trocarLegenda('/B.webm', { legendaEmbutida: emb(1) }, null, 'embedded:0');
      await espera(modo === 'tudo' ? 600 : 7500);
      assert.match(await naTv(), /Interna/, 'e outra vez para a interna');
      // Transmitir já com a interna ligada (o .mkv do Bruno): as falas só ficam prontas depois de o filme estar na TV,
      // ou mesmo a meio de ele carregar
      for (const demora of [400, 0]) {
        pedidas = 0;
        const e = emb('i' + demora), janela = e.janela;
        e.janela = async (...x) => { await espera(demora); return janela(...x); };
        const antes = loads().length;
        const r = await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', fonte: { origem: origem('B.webm'), nome: 'B.webm', caminho: '/B.webm', duracao: 5000, legendaEmbutida: e } });
        assert.ok(r.ativo, 'o painel fica a saber que está a transmitir');
        await espera(modo === 'tudo' ? 1500 : 8000);
        assert.match(await naTv(), /Interna/, 'enviado com a interna, demora ' + demora);
        assert.ok(loads().length - antes <= 2, 'recarrega no máximo uma vez: ' + (loads().length - antes));
        assert.strictEqual(tx.estado().aviso, '');
      }
    } finally { ccLe = 'ativa'; await tx.comando('parar'); }
  });

  await caso('Chromecast: as legendas embutidas entram aos poucos, a partir do ponto onde se está', async () => {
    const loads = () => recebidas.filter((m) => m.dados && m.dados.type === 'LOAD');
    const edita = () => recebidas.filter((m) => m.dados && m.dados.type === 'EDIT_TRACKS_INFO').pop().dados;
    const ler = async () => (await obter(loads().pop().dados.media.tracks.find((t) => t.trackId === edita().activeTrackIds[0]).trackContentId.replace(/^http:\/\/[\d.]+:/, 'http://127.0.0.1:'))).dados.toString();
    await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', fonte: { origem: origem('D.webm'), nome: 'D.webm', caminho: '/D.webm' } });
    I.sessaoAtual().duracaoTotal = 5000;
    const n = loads().length;
    const pedidas = [];
    let soltar = null;
    const seg = (t) => new Date(t * 1000).toISOString().slice(11, 23);
    const emb = { chave: 'D#0', atraso: 0, extrair: async () => { throw new Error('não devia ler o filme inteiro de uma vez'); },
      janela: async (sinal, de, dur) => {
        pedidas.push([de, dur]);
        if (pedidas.length === 2) await new Promise((r) => { soltar = r; }); // o resto demora
        return 'WEBVTT\n\n' + seg(de + 1) + ' --> ' + seg(de + 2) + '\nBocado ' + pedidas.length + '\n';
      } };
    await tx.trocarLegenda('/D.webm', { legendaEmbutida: emb }, null, 'embedded:0');
    await espera(300);
    assert.match(await ler(), /Bocado 1/, 'as primeiras aparecem sem esperar pelo filme inteiro');
    assert.ok(pedidas[0][1] <= 95, 'começa por um bocado curto: ' + pedidas[0]);
    assert.strictEqual(tx.estado().aviso, '');
    soltar();
    await espera(900);
    const total = pedidas.reduce((a, x) => a + x[1], 0);
    assert.ok(total >= 5000 && total < 5100, 'o filme é lido uma vez só: ' + total);
    assert.strictEqual((await ler()).match(/Bocado/g).length, pedidas.length, 'no fim vai a faixa inteira');
    assert.strictEqual(loads().length, n, 'nunca recarregou o vídeo');

    // Saltar para uma parte por ler larga o bocado que estava a ser lido e passa logo para lá
    const pedidos2 = [], largados = [];
    const emb2 = { chave: 'D#1', atraso: 0, extrair: emb.extrair,
      janela: (sinal, de, dur) => new Promise((ok, nao) => {
        pedidos2.push(de);
        if (pedidos2.length === 2) { sinal.addEventListener('abort', () => { largados.push(de); nao(new Error('Cancelado')); }); return; }
        if (pedidos2.length > 3) return; // o resto fica por chegar
        ok('WEBVTT\n\n' + seg(de + 3) + ' --> ' + seg(de + 4) + '\nParte ' + de + '\n');
      }) };
    await tx.trocarLegenda('/D.webm', { legendaEmbutida: emb2 }, null, 'embedded:1');
    await espera(300);
    await tx.comando('saltar', 3000);
    await espera(400);
    assert.strictEqual(largados.length, 1);
    assert.strictEqual(pedidos2[2], 2996, 'lê logo o sítio para onde se saltou: ' + pedidos2);
    assert.match(await ler(), /Parte 2996/);

    // Desligar e voltar a ligar (.mkv do Bruno, 26/12): as falas já lidas aparecem logo, sem as ler outra vez
    const pedidos3 = [];
    const emb3 = { chave: 'D#2', atraso: 0, extrair: emb.extrair,
      janela: (sinal, de) => new Promise((ok, nao) => {
        pedidos3.push(de);
        sinal.addEventListener('abort', () => nao(new Error('Cancelado')));
        if (pedidos3.length === 1) ok('WEBVTT\n\n' + seg(de + 3) + ' --> ' + seg(de + 4) + '\nGuardada\n'); // o resto fica por chegar
      }) };
    await tx.trocarLegenda('/D.webm', { legendaEmbutida: emb3 }, null, 'embedded:2');
    await espera(300);
    await tx.trocarLegenda('/D.webm', {}, null, '');
    assert.deepStrictEqual(edita().activeTrackIds, []);
    await tx.trocarLegenda('/D.webm', { legendaEmbutida: emb3 }, null, 'embedded:2');
    assert.match(await ler(), /Guardada/, 'aparecem logo');
    assert.strictEqual(tx.estado().aviso, '');
    await espera(200);
    assert.strictEqual(pedidos3.length, 3);
    assert.strictEqual(pedidos3[2], pedidos3[1], 'continua de onde ia: ' + pedidos3);
  });

  await caso('Chromecast: se a ligação cair, liga de novo e segue no mesmo ponto; à segunda, diz-o em português', async () => {
    const loads = () => recebidas.filter((m) => m.dados && m.dados.type === 'LOAD');
    await tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', fonte: { origem: origem('R.webm'), nome: 'R.webm', caminho: '/R.webm' } });
    const n = loads().length, s = I.sessaoAtual();
    s.cliente.st.tempo = 77;
    s.cliente.s.destroy(Object.assign(new Error('write ECONNABORTED'), { code: 'ECONNABORTED' }));
    for (let i = 0; i < 70; i++) { // o painel dá a transmissão por acabada se vir «desligado» ou um erro
      const x = tx.estado();
      assert.ok(x.ativo && x.estado !== 'desligado' && !x.erro, JSON.stringify([x.ativo, x.estado, x.erro]));
      await espera(10);
    }
    assert.strictEqual(loads().length, n + 1, 'recarregou uma vez');
    assert.ok(Math.abs(loads().pop().dados.currentTime - 77) < 1, 'no mesmo ponto: ' + loads().pop().dados.currentTime); // o relógio pode ter andado um milissegundo
    let e = tx.estado();
    assert.deepStrictEqual([e.ativo, e.estado, e.erro, e.aviso], [true, 'a-tocar', '', '']);

    // Cai a meio de carregar (trocar a faixa de som): também volta a tentar, sem erro para o painel
    s.religouEm = 0;
    const troca = tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', inicio: 30, fonte: { origem: origem('R.webm'), nome: 'R.webm', caminho: '/R.webm' } });
    s.cliente.s.destroy(Object.assign(new Error('write ECONNABORTED'), { code: 'ECONNABORTED' }));
    e = await troca;
    assert.deepStrictEqual([e.ativo, e.estado, e.erro], [true, 'a-tocar', '']);
    assert.strictEqual(loads().pop().dados.currentTime, 30);

    // Outra queda logo a seguir: desiste, com uma frase que se percebe
    s.cliente.s.destroy(Object.assign(new Error('write ECONNABORTED'), { code: 'ECONNABORTED' }));
    await espera(300);
    e = tx.estado();
    assert.deepStrictEqual([e.estado, e.erro, e.terminadaNaTv], ['desligado', 'A ligação a Chromecast da sala foi perdida.', false]);
    await tx.parar();
  });

  await caso('Chromecast: desligado no próprio aparelho não é «outro aparelho começou a transmitir»', async () => {
    const recetor = (applications) => enviarCc(socketCc, 'receiver-0', '*', 'urn:x-cast:com.google.cast.receiver', { type: 'RECEIVER_STATUS', requestId: 0, status: { applications } });
    const abrir = () => tx.iniciar({ aparelhoId: 'cast:cc', tipo: 'video', fonte: { origem: origem('C.webm'), nome: 'C.webm', caminho: '/C.webm' } });
    for (const [apps, terminada, texto] of [
      [[], true, /foi terminada em Chromecast da sala/],
      [[{ appId: 'E8C28D3C', sessionId: 'z', isIdleScreen: true }], true, /foi terminada em/],
      [[{ appId: 'YOUTUBE', sessionId: 'y' }], false, /Outro aparelho começou/],
    ]) {
      await abrir();
      recetor(apps);
      await espera(150);
      const e = tx.estado();
      assert.deepStrictEqual([e.estado, e.terminadaNaTv], ['desligado', terminada]);
      assert.match(e.erro, texto);
    }
    await tx.comando('parar');
    assert.strictEqual(tx.estado().ativo, false);
  });

  await caso('Painel: ⤢ abre o que a TV está a dar, noutra pasta; botão 📺 no topo; um só botão para parar no leitor', () => {
    const leitor = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '05-leitor.js'), 'utf8');
    const ini = leitor.indexOf('function listaDoLeitor');
    const fn = new Function(leitor.slice(ini, leitor.indexOf('\n}\n', ini) + 3).replace(/\r/g, '') + '; return listaDoLeitor;')();
    const v = (p) => ({ path: p });
    const batman = v('/Batman/f.mp4');
    assert.deepStrictEqual(fn(batman, [v('/Outro/x.mp4')], undefined), [batman], 'nunca o primeiro filme da pasta à vista');
    assert.strictEqual(fn(batman, [v('/Outro/x.mp4')], [v('/a'), batman]).length, 2, 'a lista de onde veio');
    assert.strictEqual(fn(batman, [batman, v('/Batman/g.mp4')], undefined).length, 2);
    const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '17-transmitir.js'), 'utf8');
    assert.ok(cli.includes('startMediaPlayer(it, { fila: cast.fila })'));
    assert.strictEqual((cli.match(/⏹ Parar a transmissão/g) || []).length, 2, 'só no visor de fotos e no menu 📺');
    assert.ok(/id="btnCastTopo" data-cast-btn onclick="abrirTransmitir\(event\)"/.test(require('../src/ui').renderUi()));
  });

  await caso('Transferências: uma transmissão é uma só linha', () => {
    const { DriveServer, WebDavServer, ...m } = require('../src/webdav');
    const C = [WebDavServer, DriveServer, ...Object.values(m)].find((x) => x && x.prototype && x.prototype._activeList);
    const l = C.prototype._activeList.call({ active: new Map([
      ['a', { id: 'a', type: 'a transmitir', name: 'B.mp4', done: 1, total: 100, _cancel() {} }],
      ['b', { id: 'b', type: 'a transmitir', name: 'B.mp4', done: 30, total: 100, _cancel() {} }],
      ['c', { id: 'c', type: 'a descarregar', name: 'B.mp4', done: 0, total: 100 }],
    ]) });
    assert.deepStrictEqual(l.map((t) => [t.id, t.done, t.cancelable]), [['a', 30, true], ['c', 0, false]]);
  });

  await caso('Cast: um nome repetido por outro aparelho, sem porta nem dados, não dá um segundo aparelho', () => {
    const cab = Buffer.alloc(12); cab.writeUInt16BE(0x8400, 2); cab.writeUInt16BE(1, 6);
    const so = Buffer.concat([cab, rr('_googlecast._tcp.local', 12, nome('Box-abc._googlecast._tcp.local'))]);
    assert.deepStrictEqual(I.aparelhosCastDe(I.lerRespostaDns(so), '192.168.1.152'), []);
  });

  await caso('Lista: o servidor responde logo com o que sabe e só procura com procurar=1; o painel faz as duas coisas ao abrir', async () => {
    const web = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
    assert.ok(web.includes("u.searchParams.get('procurar') === '1' ? await transmitir.procurar() : transmitir.listaAparelhos()"));
    const vm = require('vm');
    const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '17-transmitir.js'), 'utf8');
    const pedidos = [], vistos = [];
    const esperas = [];
    let aberto = true, comTv = true;
    const ctx = { setTimeout: (f, ms) => { esperas.push([f, ms]); }, document: { hidden: false, getElementById: () => (aberto ? {} : null) }, tx: (s) => s, txH: (s) => s, api: async (u) => { pedidos.push(u); return u.endsWith('firewall') ? { estado: 'ok' } : { aparelhos: u.includes('procurar=1') && comTv ? ['box', 'tv'] : ['box'] }; } };
    vm.createContext(ctx);
    vm.runInContext(cli.slice(0, cli.indexOf('/** Aviso da Firewall')) + '\nfunction desenharPopTransmitir() { vistos.push(cast.lista.join() + (cast.aProcurar ? " a procurar" : "")); } this.cast = cast;', Object.assign(ctx, { vistos }));
    ctx.cast.lista = ['box'];
    await ctx.atualizarPopTransmitir();
    assert.ok(pedidos.includes('/_api/transmitir/aparelhos?procurar=1'), 'procura mesmo com a lista cheia');
    assert.strictEqual(vistos[0], 'box a procurar', 'a lista guardada aparece logo');
    assert.strictEqual(vistos[vistos.length - 1], 'box,tv');
    // Repete-se com o menu aberto, só desenha quando a lista muda, e acaba ao fechar
    const seguinte = async () => { assert.strictEqual(esperas.length, 1, 'uma só repetição marcada'); const [f, ms] = esperas.shift(); assert.ok(ms > 1000 && ms <= 6000, String(ms)); await f(); };
    let n = vistos.length;
    await seguinte();
    assert.strictEqual(vistos.length, n, 'lista igual: não pisca');
    comTv = false; await seguinte();
    assert.strictEqual(vistos.length, n + 1);
    assert.strictEqual(vistos[n], 'box', 'sem «a procurar»');
    ctx.document.hidden = true; n = pedidos.length; await seguinte();
    assert.strictEqual(pedidos.length, n, 'janela escondida: não procura');
    ctx.document.hidden = false;
    // «↻ Procurar» recomeça: a repetição antiga acaba, fica só a nova
    const [antiga] = esperas.shift();
    await ctx.atualizarPopTransmitir();
    n = pedidos.length; await antiga();
    assert.strictEqual(pedidos.length, n); assert.strictEqual(esperas.length, 1);
    aberto = false; await seguinte();
    assert.strictEqual(pedidos.length, n); assert.strictEqual(esperas.length, 0, 'menu fechado: acaba');
  });

  await caso('Firewall do Windows: falta de regra, bloqueio que ganha à Allow, rede pública e desligada', async () => {
    const fw = require('../src/firewall');
    const { avaliar, scriptPermitir } = fw._interno;
    const base = { atual: 2, ligados: 7, tudo: 0 };
    const sim = { permite: true, perfis: 2, protocolo: 6, portas: '*' };
    const nao = { permite: false, perfis: 3, protocolo: 6, portas: '*' };
    assert.strictEqual(avaliar({ ...base, regras: [sim] }), 'ok');
    assert.strictEqual(avaliar({ ...base, regras: sim }), 'ok', 'o PowerShell pode dar um objeto em vez de uma lista');
    assert.strictEqual(avaliar({ ...base, regras: null }), 'falta');
    assert.strictEqual(avaliar({ ...base, regras: [{ ...sim, protocolo: 17 }] }), 'falta', 'só UDP não chega para ler o vídeo');
    assert.strictEqual(avaliar({ ...base, regras: [{ ...sim, perfis: 4 }] }), 'falta', 'regra só para a rede pública');
    assert.strictEqual(avaliar({ ...base, regras: [{ ...sim, portas: '80,443' }] }), 'falta');
    assert.strictEqual(avaliar({ ...base, regras: [{ ...sim, portas: '8000-9000' }] }), 'ok');
    assert.strictEqual(avaliar({ ...base, regras: [sim, nao] }), 'bloqueio');
    assert.strictEqual(avaliar({ ...base, atual: 4, regras: [sim] }), 'publica');
    assert.strictEqual(avaliar({ ...base, tudo: 2, regras: [sim] }), 'tudo');
    assert.strictEqual(avaliar({ ...base, ligados: 0, regras: [] }), 'ok');
    assert.strictEqual((await fw.estado({ plataforma: 'linux', ler: () => { throw new Error('não'); } })).estado, 'ok');
    const lerFalta = async () => JSON.stringify({ ...base, regras: [] });
    await assert.rejects(fw.permitir({ plataforma: 'win32', elevar: async () => 'recusado\r\n', ler: lerFalta }), /não recebeu a autorização/);
    await assert.rejects(fw.permitir({ plataforma: 'win32', elevar: async () => 'feito\r\n', ler: lerFalta }), /não ficou ativa/, 'relê as regras: não acredita só no código de saída');
    assert.strictEqual((await fw.permitir({ plataforma: 'win32', elevar: async () => 'feito', ler: async () => JSON.stringify({ ...base, regras: [sim] }) })).estado, 'ok');
    const ps = scriptPermitir("C:\\O'Brien\\node.exe");
    assert.ok(ps.includes("'C:\\O''Brien\\node.exe'"), 'plicas escapadas');
    assert.ok(ps.includes('Profiles = 3') && !/FirewallEnabled|netsh|Set-NetFirewallProfile|\.Remove\(/.test(ps), 'só perfis privado e domínio; não desliga a Firewall nem apaga regras');
  });

  tx.desligar();
  origemSrv.close(); tvSrv.close(); ccSrv.close();
  if (falhas) { console.log(`✗ ${falhas} verificação(ões) da transmissão falharam.`); process.exit(1); }
  console.log('✓ Transmitir (Chromecast/DLNA): todas as verificações passaram!');
  process.exit(0);
})();
