#!/usr/bin/env node
'use strict';
// Says how two installed copies of Teldra differ. Usage: compare-trees.js <built here> <published>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function tree(root, rel = '', out = new Map()) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = path.posix.join(rel, e.name);
    if (e.isDirectory()) tree(root, r, out);
    else if (e.isFile()) out.set(r, fs.readFileSync(path.join(root, r)));
  }
  return out;
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const isText = (b) => !b.subarray(0, 8000).includes(0);
const noCr = (b) => b.toString('latin1').replace(/\r\n/g, '\n');

const [a, b] = process.argv.slice(2, 4).map((d) => tree(d));
const only = (x, y) => [...x.keys()].filter((k) => !y.has(k)).sort();
const eol = []; const changed = []; let same = 0;
for (const [k, v] of a) {
  const w = b.get(k);
  if (!w) continue;
  if (sha(v) === sha(w)) same++;
  else if (isText(v) && isText(w) && noCr(v) === noCr(w)) eol.push(k);
  else changed.push(`${k} (${v.length} / ${w.length} bytes)`);
}
const show = (title, list) => { console.log(`${title}: ${list.length}`); for (const l of list.slice(0, 40)) console.log('   ' + l); };
console.log(`Built here: ${a.size} files. Published: ${b.size}. Identical: ${same}`);
show('Only the line endings differ', eol);
show('Different content', changed);
show('Only in the one built here', only(a, b));
show('Only in the published one', only(b, a));
