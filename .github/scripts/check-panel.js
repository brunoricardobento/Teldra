#!/usr/bin/env node
'use strict';
// Starts an installed Teldra without drives and waits for its panel. Usage: check-panel.js <node> <folder of Teldra>
const { spawn } = require('child_process');
const path = require('path');

const [node, dir] = process.argv.slice(2);
const PORT = 8399;
const child = spawn(node, [path.join(dir, 'server.js'), 'serve', '--porta', String(PORT), '--sem-montar'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
let gone = null;
child.on('exit', (code) => { gone = code; });

(async () => {
  let last = 'no answer';
  for (let i = 0; i < 60 && gone === null; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/`, { headers: { accept: 'text/html' } });
      const body = await r.text();
      last = `HTTP ${r.status}, ${body.length} bytes`;
      if (r.ok && /<title>[^<]*Teldra/i.test(body)) { console.log(`The panel opened: ${last}, after ${i + 1} s`); child.kill(); process.exit(0); }
    } catch (e) { last = e.message; }
  }
  console.log(`::error::The panel did not open (${gone === null ? last : 'the server ended with code ' + gone})`);
  console.log(out.slice(-3000));
  child.kill();
  process.exit(1);
})();
