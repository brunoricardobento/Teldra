'use strict';
const fs = require('fs');
const path = require('path');
const { TELDRA_NOME, TELDRA_VERSAO, TELDRA_DESCRICAO } = require('../src/app-info');

const readmePath = path.join(__dirname, '..', 'README.md');
const body = [
  `# ${TELDRA_NOME}`,
  '',
  TELDRA_DESCRICAO,
  '',
  `## Destaques (v${TELDRA_VERSAO})`,
  '- **Google Drive nativo (API v3 + `changes.list`)**: sincronização delta em tempo real sem `bisync` nem versões duplicadas, ligação rápida no browser (OAuth público do rclone ou credenciais próprias), upload resumível em 8 MiB, streaming Range, exportação de Google Docs e Reciclagem/Estrelas nativos.',
  '- **Telegram (compatível com o formato TeleDrive `td1:`)**: subpastas aninhadas, vídeos > 2 GB em fatias de 512 MiB, proteção anti-FloodWait e partilha de contas existentes sem alterar os identificadores no disco.',
  '- **Modo adaptativo**: só Telegram → raiz `/`; só Google Drive → raiz `/`; ambos → `/Telegram` + `/GoogleDrive` com transferência direta entre nuvens.',
  '- **Leitor Multimédia + Editor de Documentos**: streaming com legendas externas/embutidas (MKV), troca de áudio, mini-leitor, visualizador e editor de documentos em janelas independentes.',
  '- **Controlo total de Cache (`⚙️ Definições → 🧹 Cache`)**: limpeza automática de temporários órfãos no arranque, `--vfs-cache-max-age 5m`, limites configuráveis e limpeza manual.',
  '',
  'Consulte o guia completo em **[GUIA-DE-USO.md](GUIA-DE-USO.md)**.',
  '',
].join('\n');

fs.writeFileSync(readmePath, body, 'utf8');
console.log(`README.md sincronizado com app-info.js (${TELDRA_NOME} v${TELDRA_VERSAO}).`);
