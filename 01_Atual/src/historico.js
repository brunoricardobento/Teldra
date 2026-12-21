'use strict';
/**
 * Transfer history for the whole process (all disks), like the Android app's «Transfer history»:
 * finished uploads and downloads, kept in dados/historico-transferencias.json until the user clears them.
 * What counts: every upload (panel, Explorer through the mounted disk, folder sync) and the downloads the
 * user asked for (panel «Download», offline copies). Reads of the mounted disk (pieces of a file) do not.
 */
const fs = require('fs');
const path = require('path');

const MAXIMO = 1000;
const TIPO_SUBIDA = /^(enviando|guardando|sincroniza)/;

let ficheiro = null;
let itens = [];
let temporizador = null;
let seq = 0;

function iniciar(dadosDir) {
  ficheiro = dadosDir ? path.join(dadosDir, 'historico-transferencias.json') : null;
  itens = [];
  if (!ficheiro) return;
  try {
    const j = JSON.parse(fs.readFileSync(ficheiro, 'utf8'));
    if (Array.isArray(j.itens)) itens = j.itens.filter((x) => x && x.nome).slice(0, MAXIMO);
  } catch {}
}

function gravarJa() {
  if (temporizador) { clearTimeout(temporizador); temporizador = null; }
  if (!ficheiro) return;
  try {
    fs.mkdirSync(path.dirname(ficheiro), { recursive: true });
    const tmp = ficheiro + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ versao: 1, itens }));
    fs.renameSync(tmp, ficheiro);
  } catch {}
}
function gravar() {
  if (temporizador || !ficheiro) return;
  temporizador = setTimeout(gravarJa, 2000);
  if (temporizador.unref) temporizador.unref();
}

/**
 * Direction of a tracked transfer (see WebDavServer._track), or null when it does not go to the history.
 * t.historico: 'descarga' marks a download the user asked for; t.semHistorico skips it (sync paused mid-file).
 */
function sentidoDe(t) {
  if (!t || t.semHistorico || t.interno) return null;
  if (t.historico === 'descarga') return 'descarga';
  if (t.historico === 'envio' || TIPO_SUBIDA.test(String(t.type || ''))) return 'envio';
  return null;
}

/** Called when a tracked transfer leaves the list (finished, failed or cancelled). */
function registarTransferencia(t, extra = {}) {
  const sentido = sentidoDe(t);
  if (!sentido) return null;
  const total = Number(t.total) || 0;
  const feito = Number(t.done) || 0;
  let estado;
  if (t.cancelado) estado = 'cancelada';
  else if (t.erro) estado = 'falhada';
  else estado = (total === 0 || feito >= total * 0.99) ? 'concluida' : 'falhada';
  return registar({
    sentido, estado, nome: t.name, bytes: total, feitos: Math.min(feito, total || feito),
    inicio: t.started || Date.now(), erro: t.erro ? String(t.erro) : undefined, ...extra,
  });
}

function registar({ sentido, estado, nome, bytes = 0, feitos, inicio, erro, caminho, disco }) {
  const fim = Date.now();
  const it = {
    id: fim.toString(36) + '-' + (++seq).toString(36),
    sentido: sentido === 'descarga' ? 'descarga' : 'envio',
    estado: ['concluida', 'falhada', 'cancelada'].includes(estado) ? estado : 'falhada',
    nome: String(nome || ''),
    bytes: Number(bytes) || 0,
    inicio: Number(inicio) || fim,
    fim,
  };
  if (feitos != null && it.estado !== 'concluida') it.feitos = Number(feitos) || 0;
  if (erro) it.erro = String(erro).slice(0, 300);
  if (caminho) it.caminho = String(caminho);
  if (disco) it.disco = String(disco);
  itens.unshift(it);
  if (itens.length > MAXIMO) itens.length = MAXIMO;
  gravar();
  return it;
}

function lista() { return itens.slice(); }

/** estados: ['concluida','cancelada'] clears finished ones (as «Clear finished» on Android); none = everything. */
function limpar(estados) {
  const antes = itens.length;
  itens = Array.isArray(estados) && estados.length ? itens.filter((x) => !estados.includes(x.estado)) : [];
  if (itens.length !== antes) gravarJa();
  return antes - itens.length;
}

function _repor() { itens = []; ficheiro = null; if (temporizador) { clearTimeout(temporizador); temporizador = null; } }

module.exports = { iniciar, registarTransferencia, registar, lista, limpar, gravarJa, sentidoDe, _repor };
