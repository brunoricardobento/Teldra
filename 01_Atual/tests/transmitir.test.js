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
  I.aparelhos.set('dlna:tv', { id: 'dlna:tv', tipo: 'dlna', nome: 'TV da sala', ip: '127.0.0.1', avTransport: `http://127.0.0.1:${portaTv}/av`, renderingControl: `http://127.0.0.1:${portaTv}/rc`, video: true, audio: true, visto: Date.now() });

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
        if (d2.type === 'EDIT_TRACKS_INFO') enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() });
        if (d2.type === 'GET_STATUS') enviarCc(s, 'web-5', m.origem, m.ns, { type: 'MEDIA_STATUS', requestId: d2.requestId, status: status() });
        if (d2.type === 'SET_VOLUME' || d2.type === 'STOP') enviarCc(s, 'receiver-0', m.origem, m.ns, { type: 'RECEIVER_STATUS', requestId: d2.requestId, status: { volume: d2.volume || { level: 0.4 }, applications: d2.type === 'STOP' ? [] : [{ appId: 'CC1AD845', transportId: 'web-5', sessionId: 'sess-1' }] } });
      }
    });
    s.on('error', () => {});
  });
  const portaCc = await new Promise((r) => ccSrv.listen(0, '127.0.0.1', () => r(ccSrv.address().port)));
  I.aparelhos.set('cast:cc', { id: 'cast:cc', tipo: 'chromecast', nome: 'Chromecast da sala', modelo: 'Chromecast', ip: '127.0.0.1', porta: portaCc, video: true, audio: true, visto: Date.now() });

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
    assert.ok(html.includes("if (transmitirAtivo() && (player.kind === 'audio' || player.kind === 'video') && !player.minimized) return minimizeMediaModal();"), '✕ a transmitir encolhe para o minileitor');
    assert.ok(html.includes('function playerStopVideo() { if (transmitirAtivo()) return stopPlayer({ pararTv: true });'), '⏹ para a TV');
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

  tx.desligar();
  origemSrv.close(); tvSrv.close(); ccSrv.close();
  if (falhas) { console.log(`✗ ${falhas} verificação(ões) da transmissão falharam.`); process.exit(1); }
  console.log('✓ Transmitir (Chromecast/DLNA): todas as verificações passaram!');
  process.exit(0);
})();
