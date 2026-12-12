'use strict';
const fs = require('fs');
const path = require('path');
const { TELDRA_NOME, TELDRA_VERSAO, TELDRA_DESCRICAO } = require('../src/app-info');

const readmePath = path.join(__dirname, '..', 'README.md');
// O README é publicado em inglês: a descrição vem da tradução em idiomas/en.json.
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'idiomas', 'en.json'), 'utf8'));
const descricao = en[TELDRA_DESCRICAO] || TELDRA_DESCRICAO;
const body = [
  `# ${TELDRA_NOME}`,
  '',
  descricao,
  '',
  `## Highlights (v${TELDRA_VERSAO})`,
  '- **Native Google Drive (API v3 + `changes.list`)**: real-time delta sync without `bisync` or duplicate versions, quick sign-in in the browser (rclone\'s public OAuth or your own credentials), resumable 8 MiB uploads, Range streaming, Google Docs export and native Trash/Starred.',
  '- **Telegram (compatible with the TeleDrive `td1:` format)**: nested subfolders, videos over 2 GB in 512 MiB parts, anti-FloodWait protection and sharing of existing accounts without changing the identifiers on the drive.',
  '- **Adaptive mode**: only Telegram → root `/`; only Google Drive → root `/`; both → `/Telegram` + `/GoogleDrive` with direct transfer between clouds.',
  '- **Media player + document editor**: streaming with external/embedded subtitles (MKV), audio track switching, mini player, document viewer and editor in separate windows, and casting to Chromecast/DLNA (experimental).',
  '- **Full cache control (`⚙️ Settings → 🧹 Cache`)**: automatic cleanup of orphan temporary files on start, `--vfs-cache-max-age 5m`, configurable limits and manual cleanup.',
  '',
  'See the full guide in **[GUIA-DE-USO.md](GUIA-DE-USO.md)**.',
  '',
].join('\n');

fs.writeFileSync(readmePath, body, 'utf8');
console.log(`README.md sincronizado com app-info.js (${TELDRA_NOME} v${TELDRA_VERSAO}).`);
