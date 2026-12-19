'use strict';
// Guards for the Tech2AI report (17/12): upload loop through the disk, and sign-in after the channel was deleted.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ler = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// 1. rclone must wait for the Teldra's answer to a PUT (it only answers once the file is in the cloud).
const mount = ler('src/rclone-mount.js');
assert.match(mount, /'--timeout', '24h'/, 'rclone mount without a long --timeout: big uploads loop');

// 1b. A disk PUT whose client already hung up is not uploaded (rclone sends it again itself).
const dav = ler('src/webdav.js');
assert.match(dav, /_receberEEnviar\(req, p, b, \{ largarSeClienteSair: true, aoCancelar:/);
assert.match(dav, /desistir: \(\) => cancelado \|\| \(largarSeClienteSair && !!\(req\.socket && req\.socket\.destroyed\)\)/);
assert.match(ler('src/teledrive.js'), /if \(desistir && desistir\(\)\) throw Object\.assign\(new Error\('Upload dropped/);
assert.match(ler('src/gdrive.js'), /if \(desistir && desistir\(\)\) throw Object\.assign\(new Error\('Upload dropped/);

// 2. Sign-in forgets a saved disk that no longer exists; sign-out forgets the active disk.
const srv = ler('server.js');
assert.match(srv, /if \(login && dec\.acao === 'esperar' && dec\.motivo === 'guardado-ausente'\)/);
assert.match(srv, /ligarSessaoTelegram\(tgAuthed, \{ aoAbrirCanal: \(\) => avisar\(true\), login: true \}\)/);
assert.match(srv, /cfg\.session = ''; delete cfg\.canalAtivo; gravarConfig\(cfg\);/);

// decidirArranque itself keeps audit rule A3 (no silent switch on a normal start).
const canais = require('../src/canais');
assert.deepStrictEqual(canais.decidirArranque({ discos: [] }, '123'), { acao: 'esperar', motivo: 'guardado-ausente' });
assert.strictEqual(canais.decidirArranque({ discos: [] }, null).acao, 'antigo');

console.log('envio-repetido-login: OK');
