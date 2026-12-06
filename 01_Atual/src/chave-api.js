'use strict';
// Chave do app no Telegram (api_id/api_hash de my.telegram.org), embutida no build.
// Assim o usuário final só faz login (QR Code ou telefone), igual ao TeleDrive.
// Para definir/trocar: node build/definir-chave.js <api_id> <api_hash>
const fs = require('fs');
const path = require('path');

// O ficheiro fica fora do git (decisão do Bruno, 05/12): vive em src/ e há uma cópia de segurança em vendor/,
// porque mudar para um ramo antigo que ainda o tinha no git pode apagá-lo de src/.
const ARQ = path.join(__dirname, 'chave-api.dat');
const ARQ_COPIA = path.join(__dirname, '..', 'vendor', 'chave-api.dat');
const K = Buffer.from('XerifeTech-TeleDisco');
const xor = (b) => Buffer.from(b.map((x, i) => x ^ K[i % K.length]));

/** Chave por variáveis de ambiente: TELDRA_API_ID/HASH (os nomes antigos TELEDISCO_* ainda valem, até sair a migração). */
function chaveDoAmbiente(env = process.env) {
  const id = env.TELDRA_API_ID || env.TELEDISCO_API_ID;
  const hash = env.TELDRA_API_HASH || env.TELEDISCO_API_HASH;
  return id && hash ? { apiId: String(id), apiHash: String(hash) } : null;
}

function lerChaveEmbutida() {
  const e = chaveDoAmbiente();
  if (e) return e;
  try {
    const j = JSON.parse(xor(Buffer.from(fs.readFileSync(fs.existsSync(ARQ) ? ARQ : ARQ_COPIA, 'utf8').trim(), 'base64')).toString('utf8'));
    if (/^\d+$/.test(String(j.apiId)) && /^[a-f0-9]{32}$/i.test(j.apiHash)) return { apiId: String(j.apiId), apiHash: j.apiHash };
  } catch {}
  return null;
}

function gravarChaveEmbutida(apiId, apiHash, destino) {
  fs.writeFileSync(destino || ARQ, xor(Buffer.from(JSON.stringify({ apiId: String(apiId), apiHash: String(apiHash) }))).toString('base64'));
  return destino || ARQ;
}

module.exports = { chaveDoAmbiente, lerChaveEmbutida, gravarChaveEmbutida };
