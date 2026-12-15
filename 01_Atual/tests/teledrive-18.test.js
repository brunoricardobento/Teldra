'use strict';
/**
 * Formato de chaves do TeleDrive 1.8+ (chave própria por disco):
 *   - cópia TDKB versão 2 com byte de âmbito (0 partilhada, 1 do disco), como o KeyBackupCodec dele;
 *   - legendas tdk1: (manifesto com a chave do disco) e cópia «#teledrive-keybackup #drivekey».
 * O Teldra lê tudo isto; as cópias v1 continuam iguais.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const cifra = require('../src/cifra');
const { PonteTeleDrive, codificarManifesto } = require('../src/teledrive');

let passed = 0;
function ok(label) { passed++; console.log(`  [PASS] ${label}`); }

/** Cópia TDKB v2 montada à mão, byte a byte como o KeyBackupCodec.encode do TeleDrive 1.8. */
function copiaV2(chave, frase, dica, ambito, iter = 600000) {
  const sal = crypto.randomBytes(16);
  const kek = crypto.pbkdf2Sync(Buffer.from(frase, 'utf8'), sal, iter, 32, 'sha256');
  const sealed = cifra.cifrarBytes(kek, chave);
  const d = Buffer.from(dica, 'utf8');
  const cab = Buffer.alloc(4 + 2 + 4 + 16 + 2);
  Buffer.from('TDKB').copy(cab, 0);
  cab[4] = 2; cab[5] = ambito;
  cab.writeUInt32BE(iter, 6);
  sal.copy(cab, 10);
  cab.writeUInt16BE(d.length, 26);
  return Buffer.concat([cab, d, sealed]);
}

(async () => {
  const chaveDisco = crypto.randomBytes(32);
  const chavePart = crypto.randomBytes(32);

  // 1. TDKB v2 do TeleDrive
  const v2disco = copiaV2(chaveDisco, 'frase do disco', 'dica D', 1);
  const v2part = copiaV2(chavePart, 'frase partilhada', '', 0);
  const iD = cifra.lerCopia(v2disco);
  assert.strictEqual(iD.versao, 2); assert.strictEqual(iD.ambito, 'disco'); assert.strictEqual(iD.dica, 'dica D'); assert.strictEqual(iD.iteracoes, 600000);
  assert.ok((await cifra.decodificarCopia(v2disco, 'frase do disco')).equals(chaveDisco));
  assert.strictEqual(await cifra.decodificarCopia(v2disco, 'errada'), null);
  const iP = cifra.lerCopia(v2part);
  assert.strictEqual(iP.ambito, 'teledrive'); assert.strictEqual(iP.dica, null);
  assert.ok((await cifra.abrirCopia(v2part, 'frase partilhada ')).chave.equals(chavePart));
  ok('cópias TDKB v2 do TeleDrive 1.8 (âmbito disco e partilhada) abrem com a frase');

  const v1 = await cifra.codificarCopia(chavePart, 'frase partilhada', 'x');
  assert.strictEqual(v1[4], 1);
  assert.strictEqual(cifra.lerCopia(v1).ambito, 'teledrive');
  const nossaV2 = await cifra.codificarCopia(chaveDisco, 'frase do disco', 'dica D', { ambito: 'disco' });
  assert.strictEqual(nossaV2[4], 2); assert.strictEqual(nossaV2[5], 1);
  assert.strictEqual(nossaV2.length, v2disco.length);
  assert.ok((await cifra.decodificarCopia(nossaV2, 'frase do disco')).equals(chaveDisco));
  const v3 = Buffer.from(v2part); v3[4] = 3;
  assert.throws(() => cifra.lerCopia(v3), /Versão/);
  const malAmbito = Buffer.from(v2part); malAmbito[5] = 7;
  assert.throws(() => cifra.lerCopia(malAmbito), /inválida/);
  ok('v1 continua igual; a v2 do Teldra tem o mesmo layout da do TeleDrive; versões e âmbitos desconhecidos são recusados');

  assert.ok(cifra.ehCopiaChaveDisco('#teledrive-keybackup #drivekey'));
  assert.ok(!cifra.ehCopiaChaveDisco('#teledrive-keybackup'));
  assert.ok(!cifra.ehCopiaChaveDisco('#teldra-keybackup'));
  ok('marca #drivekey reconhecida só nas cópias do TeleDrive');

  // 2. Ponte: canal com ficheiros tdk1: e tde1: e as duas cópias
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teldra-td18-'));
  const dados = path.join(tmp, 'dados'); fs.mkdirSync(dados, { recursive: true });
  const ponte = new PonteTeleDrive({ storage: null, dadosDir: dados, tmpDir: path.join(tmp, 't'), log: () => {}, canal: { id: '777', hash: '1', title: 'TeleDrive Fotos' } });
  ponte.estado.canal = { type: 'channel', id: '777', hash: '1', title: 'TeleDrive Fotos' };
  ponte.guardar = () => {};
  const mf = (id, nome) => { const o = JSON.parse(codificarManifesto({ id, name: nome, folderPath: '', size: 10, createdAt: 1, modifiedAt: 2 }).slice(4)); o.e = true; return JSON.stringify(o); };
  const capK = 'tdk1:' + cifra.cifrarBytes(chaveDisco, Buffer.from(mf('u-k', 'k.jpg'))).toString('base64');
  const capE = cifra.cifrarLegenda(chavePart, mf('u-e', 'e.jpg'));
  assert.ok(capE.startsWith('tde1:'));
  const info = { name: 'x.0.part', size: cifra.tamanhoCifrado(10) };
  assert.strictEqual(ponte.processarMensagem({ id: 1, legenda: capK, info }), 'cifrado');
  assert.strictEqual(ponte.processarMensagem({ id: 2, legenda: '#teledrive-keybackup #drivekey', info: { name: 'teledrive.keybackup', size: v2disco.length } }), 'interno');
  assert.strictEqual(ponte.processarMensagem({ id: 3, legenda: '#teledrive-keybackup', info: { name: 'teledrive.keybackup', size: v2part.length } }), 'interno');
  assert.strictEqual(ponte.estado.copiaTeldraMsgId, 2);
  assert.strictEqual(ponte.estado.copiaChaveMsgId, 3);
  ok('sem chave: tdk1: fica à espera (não aparece como .part); a cópia #drivekey conta como Chave Teldra');

  ponte.chaveiro.definir(chavePart);
  ponte.chaveiro.definirPropria('777', chaveDisco, { formatoTeleDrive: true });
  assert.strictEqual(ponte.reprocessarCifrados().lidos, 1);
  assert.strictEqual(ponte.processarMensagem({ id: 4, legenda: capE, info }), 'ficheiro-cifrado');
  const fK = ponte.estado.ficheiros['u-k'], fE = ponte.estado.ficheiros['u-e'];
  assert.ok(fK && fK.e && fK.n === 'k.jpg' && fK.kid === cifra.idChave(chaveDisco));
  assert.ok(fE && fE.e && fE.kid === cifra.idChave(chavePart));
  ok('com as chaves: tdk1: abre com a chave do disco e tde1: com a partilhada');

  const pK = { id: 'u-k', name: 'k2.jpg', folderPath: '', size: 10, createdAt: 1, modifiedAt: 3 };
  const novaK = ponte._legenda(fK, pK);
  assert.ok(novaK.startsWith('tdk1:'));
  assert.strictEqual(JSON.parse(cifra.decifrarLegenda(chaveDisco, novaK)).n, 'k2.jpg');
  assert.ok(ponte._legenda(fE, { ...pK, id: 'u-e' }).startsWith('tde1:'));
  ok('ao renomear, o ficheiro tdk1: continua tdk1: (o TeleDrive 1.8 abre-o) e o tde1: continua tde1:');

  delete ponte.estado.kidsTdk1;
  assert.strictEqual(ponte._prefixoCifrado(cifra.idChave(chaveDisco)), 'tdk1:');
  ponte.chaveiro.definirPropria('777', chaveDisco, { formatoTeleDrive: false });
  assert.strictEqual(ponte._prefixoCifrado(cifra.idChave(chaveDisco)), 'tde1:');
  ponte.chaveiro.definirPropria('777', crypto.randomBytes(32), { formatoTeleDrive: true });
  const outra = crypto.randomBytes(32);
  ponte.chaveiro.definirPropria('777', outra);
  assert.ok(ponte.chaveiro.formatoTeleDrive('777'), 'trocar a chave mantém o formato do disco');
  assert.strictEqual(ponte._prefixoCifrado(cifra.idChave(outra)), 'tdk1:');
  ok('disco restaurado de #drivekey fica no formato tdk1: (também depois de trocar a chave); a Chave Teldra normal continua tde1:');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} testes passaram (TeleDrive 1.8).`);
})().catch((e) => { console.error(e); process.exit(1); });
