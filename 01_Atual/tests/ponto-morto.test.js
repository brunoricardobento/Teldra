// Montagem FUSE morta no Linux (ENOTCONN): detetar e desmontar antes de montar outra vez.
const assert = require('assert');
const { linuxPontoMorto, limparPontoMortoLinux, desmontarForcadoLinux } = require('../src/rclone-mount');

const erro = (code) => () => { const e = new Error(code); e.code = code; throw e; };

assert.strictEqual(linuxPontoMorto('/x', { stat: erro('ENOTCONN') }), true);
assert.strictEqual(linuxPontoMorto('/x', { stat: erro('ENOENT') }), false);
assert.strictEqual(linuxPontoMorto('/x', { stat: () => ({}) }), false);

// Pasta normal: não toca em nada.
let chamadas = [];
assert.strictEqual(limparPontoMortoLinux('/x', { stat: () => ({}), executar: (c, a) => chamadas.push(c) }), false);
assert.deepStrictEqual(chamadas, []);

// Ponto morto: fusermount3 falha (não existe), fusermount -uz resolve.
let montado = true; let morto = true; chamadas = [];
const executar = (c, a) => { chamadas.push(`${c} ${a.join(' ')}`); if (c === 'fusermount') { montado = false; morto = false; } };
const ok = limparPontoMortoLinux('/home/b/Google Drive', {
  stat: () => { if (morto) erro('ENOTCONN')(); return {}; }, executar, montado: () => montado, log: () => {},
});
assert.strictEqual(ok, true);
assert.deepStrictEqual(chamadas, ['fusermount3 -uz /home/b/Google Drive', 'fusermount -uz /home/b/Google Drive']);

// Nada consegue desmontar: erro com o comando para o terminal.
assert.throws(() => limparPontoMortoLinux('/home/b/T', {
  stat: erro('ENOTCONN'), executar: () => {}, montado: () => true,
}), /fusermount -uz "\/home\/b\/T"/);

// umount -l como último recurso.
chamadas = []; montado = true;
assert.strictEqual(desmontarForcadoLinux('/m', { executar: (c) => { chamadas.push(c); if (c === 'umount') montado = false; }, montado: () => montado }), true);
assert.deepStrictEqual(chamadas, ['fusermount3', 'fusermount', 'umount']);

console.log('ponto-morto: ok');
