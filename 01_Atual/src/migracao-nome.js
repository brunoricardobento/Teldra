'use strict';
/**
 * Migração do nome antigo do produto para Teldra (04/12/2026).
 *
 * É o ÚNICO ficheiro do código onde o nome antigo aparece (com os dois scripts
 * scripts/migrar-nome-antigo.*). Pode ser apagado quando todas as instalações
 * (Windows e Linux) já tiverem arrancado uma vez com a versão nova.
 *
 *  - Arranque automático antigo (Startup\<antigo>.lnk no Windows,
 *    ~/.config/autostart/<antigo>.desktop no Linux): é apagado e recriado com o nome Teldra.
 *  - Pontos de montagem antigos no Linux (~/<antigo>, ~/TeleDisco-GoogleDrive) guardados
 *    na configuração passam a ~/Teldra e ~/Teldra-GoogleDrive.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const NOME_ANTIGO = 'TeleDiscoDrive';

function arranqueAntigo() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', NOME_ANTIGO + '.lnk');
  }
  return path.join(os.homedir(), '.config', 'autostart', NOME_ANTIGO.toLowerCase() + '.desktop');
}

/** Se existir o arranque automático com o nome antigo, apaga-o e recria-o com o nome Teldra. */
function migrarArranqueAntigo(definirArranqueAutomatico, log = () => {}) {
  const antigo = arranqueAntigo();
  if (!fs.existsSync(antigo)) return false;
  try { fs.rmSync(antigo, { force: true }); } catch {}
  try {
    definirArranqueAutomatico(true);
    log('[Migração] Arranque automático antigo substituído pelo do Teldra.');
  } catch (e) {
    log('[Migração] Arranque automático antigo removido; volte a ativá-lo nas Definições (' + (e.message || e) + ').');
  }
  return true;
}

/** Traduz um ponto de montagem Linux antigo, guardado na configuração, para o novo. */
function traduzirPontoAntigo(ponto, target = 'telegram') {
  if (!ponto || process.platform === 'win32') return ponto;
  const casa = os.homedir();
  const expandido = String(ponto).replace(/^~(?=$|\/)/, casa);
  const antigo = path.join(casa, target === 'gdrive' ? 'TeleDisco-GoogleDrive' : NOME_ANTIGO);
  if (path.resolve(expandido) !== path.resolve(antigo)) return ponto;
  return path.join(casa, target === 'gdrive' ? 'Teldra-GoogleDrive' : 'Teldra');
}

module.exports = { NOME_ANTIGO, migrarArranqueAntigo, traduzirPontoAntigo };
