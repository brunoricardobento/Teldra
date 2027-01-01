#!/usr/bin/env node
'use strict';
// Starts an installed Teldra without drives and waits for its panel. Usage: check-panel.js <node> <folder of Teldra> <version>
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [node, dir, version] = process.argv.slice(2);
const found = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
if (found !== version) { console.log(`::error::Installed ${found}, expected ${version}`); process.exit(1); }
const PORT = 8399;
const child = spawn(node, [path.join(dir, 'server.js'), 'serve', '--porta', String(PORT), '--sem-montar'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
// An installed Teldra keeps its data here; the panel only answers with the token written in servidor.json (never printed)
const data = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'Teldra') : path.join(os.homedir(), '.local', 'share', 'teldra');
const token = () => JSON.parse(fs.readFileSync(path.join(data, 'servidor.json'), 'utf8')).token;
let out = '';
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
let gone = null;
child.on('exit', (code) => { gone = code; });

(async () => {
  let last = 'no answer';
  for (let i = 0; i < 60 && gone === null; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const url = `http://127.0.0.1:${PORT}/`;
      const r = await fetch(url, { headers: { authorization: `Bearer ${token()}` } });
      const body = await r.text();
      last = `HTTP ${r.status}, ${body.length} bytes`;
      if (r.ok && /<title>[^<]*Teldra/i.test(body)) {
        const closed = (await fetch(url)).status;
        if (closed !== 401) { last = `without the token it answered HTTP ${closed}`; break; }
        console.log(`The panel of ${version} opened: ${last}, after ${i + 1} s`); child.kill(); process.exit(0);
      }
    } catch (e) { last = e.message; }
  }
  console.log(`::error::The panel did not open (${gone === null ? last : 'the server ended with code ' + gone})`);
  console.log(out.slice(-3000));
  child.kill();
  process.exit(1);
})();
