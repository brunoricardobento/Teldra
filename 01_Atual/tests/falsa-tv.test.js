'use strict';
/**
 * Uma falsa TV na rede não pode correr código no painel. Os aparelhos anunciam-se sozinhos (mDNS e SSDP), sem prova de
 * quem são, e o id que escolhem chega ao menu Transmitir. Aqui o menu é desenhado e os botões são «carregados» como o
 * navegador faz: desfaz as entidades do atributo e corre o que lá está.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const tx = require('../src/transmitir');
const I = tx._interno;
const { TX_PT } = require('./textos-visiveis.test.js');
let falhas = 0;
function caso(nome, fn) { try { fn(); console.log('  [PASS] ' + nome); } catch (e) { falhas++; console.log('  [FAIL] ' + nome + '\n    ' + e.message); } }

const MAUS = ["x');globalThis.invadido=1;//", 'x"><img src=x onerror="globalThis.invadido=1">', "x&#39;);globalThis.invadido=1;//", "x\\');globalThis.invadido=1;//", "x\u2028');globalThis.invadido=1;//"];
const escXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tvFalsa = (udn, nome = 'TV') => I.aparelhoDlnaDe(`<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>${escXml(nome)}</friendlyName><UDN>uuid:${escXml(udn)}</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL></service></serviceList></device></root>`, 'http://192.168.1.66:80/d.xml');
const castFalso = (id) => I.aparelhosCastDe([
  { nome: '_googlecast._tcp.local', tipo: 12, valor: 'a._googlecast._tcp.local' },
  { nome: 'a._googlecast._tcp.local', tipo: 33, valor: { porta: 8009, alvo: 'a.local' } },
  { nome: 'a._googlecast._tcp.local', tipo: 16, valor: { id, fn: 'Sala', ca: '5' } },
], '192.168.1.66')[0];

const desfazer = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Desenha o menu com estes aparelhos, carrega em todos os botões das TVs e devolve o que foi chamado. */
function carregar(lista) {
  const cli = path.join(__dirname, '..', 'src', 'ui', 'cliente');
  const pop = { innerHTML: '', contains: () => false };
  const c = { console, URLSearchParams, location: { search: '', href: '', pathname: '/' }, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, api: async () => ({}), toast() {}, player: { playlist: [] },
    document: { body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }, getElementById: (id) => (id === 'castPop' ? pop : null), querySelectorAll: () => [], addEventListener() {}, activeElement: null }, window: { addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} } };
  vm.createContext(c);
  vm.runInContext(TX_PT, c);
  vm.runInContext(fs.readFileSync(path.join(cli, '01-base.js'), 'utf8').match(/const esc = [^\n]+/)[0].replace('const', 'var'), c);
  vm.runInContext(fs.readFileSync(path.join(cli, '17-transmitir.js'), 'utf8'), c);
  c.lista = lista; c.chamadas = [];
  vm.runInContext('cast.lista = lista; desenharPopTransmitir(); transmitirPara = (id) => chamadas.push(id); removerTvGuardada = (id) => chamadas.push(id);', c);
  assert.ok(!/<img/i.test(pop.innerHTML), 'o texto da TV não vira HTML');
  for (const [, attrs] of pop.innerHTML.matchAll(/<button((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>/g)) {
    const a = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], desfazer(m[2])]));
    if (!/transmitirPara|removerTvGuardada/.test(a.onclick || '')) continue;
    c.botao = { dataset: { castId: a['data-cast-id'] } };
    try { vm.runInContext('(function () {' + a.onclick + '\n}).call(botao)', c); } catch {} // código partido: o navegador também só o ignora
  }
  return { chamadas: [...c.chamadas], invadido: c.invadido, html: pop.innerHTML };
}

caso('Menu Transmitir: o id de uma falsa TV nunca corre como código (mesmo sem a limpeza do servidor)', () => {
  for (const mau of MAUS) {
    const r = carregar([{ id: 'dlna:' + mau, tipo: 'dlna', nome: mau, modelo: mau, video: true, guardada: true }]);
    assert.strictEqual(r.invadido, undefined, 'correu: ' + mau);
    assert.deepStrictEqual(r.chamadas, ['dlna:' + mau, 'dlna:' + mau], 'os dois botões recebem o id inteiro');
  }
});

caso('Procura: ids com outros caracteres são trocados por um resumo estável (DLNA e Cast)', () => {
  for (const mau of MAUS) {
    for (const a of [tvFalsa(mau), castFalso(mau)]) assert.ok(/^(dlna|cast):[0-9a-f]{32}$/.test(a.id), a.id);
    assert.strictEqual(tvFalsa(mau).id, tvFalsa(mau).id);
  }
  assert.notStrictEqual(tvFalsa(MAUS[0]).id, tvFalsa(MAUS[1]).id);
});

caso('TVs verdadeiras ficam com o mesmo id e continuam a abrir e a remover-se', () => {
  const samsung = tvFalsa('0d1cef00-00c8-1000-9d53-7c0a3f1b2c3d', "TV d'avó & <sala>"), cc = castFalso('5b1f0c9e8a7d4e3f');
  assert.deepStrictEqual([samsung.id, cc.id], ['dlna:0d1cef00-00c8-1000-9d53-7c0a3f1b2c3d', 'cast:5b1f0c9e8a7d4e3f']);
  assert.deepStrictEqual(carregar([Object.assign(samsung, { guardada: true }), cc]).chamadas, [samsung.id, samsung.id, cc.id]);
});

caso('Menu Transmitir: TV sem resposta apagada e discreta; só o «outro aparelho» leva aviso', () => {
  const base = { id: 'dlna:a', tipo: 'dlna', nome: 'TV', modelo: '', video: true, guardada: true };
  const off = carregar([Object.assign({}, base, { semResposta: 'Nenhum"><img src=x>', outroAparelho: false })]).html;
  assert.ok(/cast-off/.test(off) && /DLNA · sem resposta/.test(off) && /Esquecer esta TV/.test(off) && !/cast-erro/.test(off), off);
  assert.ok(/cast-erro/.test(carregar([Object.assign({}, base, { semResposta: 'Agora está outro', outroAparelho: true })]).html));
});

caso('TVs guardadas: o id já guardado passa pela mesma regra que o da procura', () => {
  const g = (id) => ({ id, nome: 'TV', modelo: '', video: true, ip: '192.168.1.66', url: 'http://192.168.1.66:9197/dmr' });
  tx.configurar({ tvs: [g('dlna:tv-1'), g('dlna:' + MAUS[0])] });
  assert.deepStrictEqual(tx.listaAparelhos().map((a) => a.id).sort(), ['dlna:tv-1', tvFalsa(MAUS[0]).id].sort());
  tx.configurar({ tvs: [] });
});

caso('Painel: nenhum texto vindo de fora dentro de um onclick com o &#39; à mão', () => {
  const dir = path.join(__dirname, '..', 'src', 'ui', 'cliente');
  for (const f of fs.readdirSync(dir)) assert.ok(!/replace\(\/'\/g, '&#39;'\)/.test(fs.readFileSync(path.join(dir, f), 'utf8')), f + ': usa data-… e this.dataset');
});

if (falhas) { console.log(`\n${falhas} falha(s)`); process.exit(1); }
console.log('Falsa TV: tudo certo.');
process.exit(0);
