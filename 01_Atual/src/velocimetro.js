'use strict';
/**
 * Velocímetro: bytes que o Teldra envia e recebe da rede (Telegram e Google Drive), contados onde os
 * pedaços passam (telegram.js: SaveFilePart e upload.GetFile; gdrive.js: blocos do envio e leitura).
 * Serve a bandeja (ícone ao pé do relógio), como num programa de torrent: ↑ e ↓ em tempo real.
 * Média dos últimos JANELA_MS, para não saltar a cada pedaço de 1 MB (ou 8 MB no Google Drive).
 */
const JANELA_MS = 4000;
const RASTO_MS = 4000; // depois do último byte, o ícone ainda mostra atividade este tempo (evita piscar)

const lados = { env: [], rec: [] };
const ultimo = { env: 0, rec: 0 };

function registar(lado, n) {
  n = Number(n) || 0;
  if (n <= 0) return;
  const agora = Date.now();
  const l = lados[lado];
  l.push({ t: agora, n });
  ultimo[lado] = agora;
  while (l.length && agora - l[0].t > JANELA_MS) l.shift();
}

function taxa(lado, agora) {
  const l = lados[lado];
  while (l.length && agora - l[0].t > JANELA_MS) l.shift();
  if (!l.length) return 0;
  const bytes = l.reduce((a, x) => a + x.n, 0);
  // Arranque: com menos de 1 s de dados divide por 1 s, para não dar um pico enorme no primeiro pedaço.
  const span = Math.max(1000, Math.min(JANELA_MS, agora - l[0].t + 1000));
  return Math.round(bytes / (span / 1000));
}

/** { envio, rececao } em B/s, e se houve tráfego há pouco (ativoEnvio/ativoRececao). */
function estado(agora = Date.now()) {
  return {
    envio: taxa('env', agora),
    rececao: taxa('rec', agora),
    ativoEnvio: agora - ultimo.env < RASTO_MS,
    ativoRececao: agora - ultimo.rec < RASTO_MS,
  };
}

function _repor() { lados.env = []; lados.rec = []; ultimo.env = 0; ultimo.rec = 0; }

module.exports = {
  enviado: (n) => registar('env', n),
  recebido: (n) => registar('rec', n),
  estado,
  _repor,
  JANELA_MS,
};
