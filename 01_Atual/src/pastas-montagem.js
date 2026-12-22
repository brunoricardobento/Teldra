'use strict';
/**
 * Linux: manter viva a pasta que o explorador (Thunar, Nemo, Ficheiros) tem aberta num disco montado.
 *
 * O rclone deita fora da memória as pastas que não são lidas há 2 × --dir-cache-time (2 min no Google
 * Drive, 30 s no Telegram). Quando a pasta volta a ser usada, o rclone cria-a de novo com outra
 * identidade; o explorador continua a vigiar a antiga (inotify) e deixa de saber do que muda: um
 * ficheiro apagado, criado ou renomeado só aparece depois de atualizar a janela.
 *
 * Por isso no Linux o rclone monta com um --dir-cache-time longo e é o Teldra que marca cada pasta como
 * desatualizada, ao fim do mesmo tempo de sempre (1 min / 15 s). O vfs/forget de um FICHEIRO só manda
 * reler a pasta onde ele está, sem a deitar fora; o de uma pasta apagava-a da memória, com o mesmo erro.
 */
const crypto = require('crypto');
const envios = require('./envios');

const CABECALHO = 'x-teldra-montagem';
const CACHE_LONGA = '24h';
const REPETIR_MS = 5000;
const MAX_POR_PEDIDO = 200;

const vigias = new Map(); // id da montagem → VigiaPastas

class VigiaPastas {
  /** rc: { porta, user, pass }; prefixo: caminho do disco no servidor («/_dav/gdrive»); validadeMs: tempo até reler. */
  constructor({ rc, prefixo = '', validadeMs, pedidoRc = envios.pedidoRc }) {
    this.id = crypto.randomBytes(8).toString('hex');
    this.rc = rc;
    this.prefixo = prefixo;
    this.validadeMs = validadeMs;
    this.pedidoRc = pedidoRc;
    this.pastas = new Map(); // pasta → hora a que tem de ser relida
    this.relogio = null;
    this.parada = false;
    vigias.set(this.id, this);
  }

  /** O rclone acabou de listar esta pasta. url: o endereço do pedido, tal como chegou. */
  listada(url) {
    let p;
    try { p = decodeURIComponent(String(url).split('?')[0]); } catch { return; }
    if (this.parada || !p.startsWith(this.prefixo)) return;
    this._marcar(p.slice(this.prefixo.length).replace(/^\/+|\/+$/g, ''), this.validadeMs);
  }

  _marcar(pasta, ms) {
    this.pastas.set(pasta, Date.now() + ms);
    this._agendar();
  }

  _agendar() {
    if (this.relogio || this.parada || !this.pastas.size) return;
    let proxima = Infinity;
    for (const quando of this.pastas.values()) if (quando < proxima) proxima = quando;
    this.relogio = setTimeout(() => {
      this.relogio = null;
      this._expirar().finally(() => this._agendar());
    }, Math.max(200, proxima - Date.now()));
    this.relogio.unref();
  }

  async _expirar() {
    const agora = Date.now();
    const vencidas = [...this.pastas].filter(([, quando]) => quando <= agora).slice(0, MAX_POR_PEDIDO).map(([p]) => p);
    if (!vencidas.length) return;
    const corpo = {};
    vencidas.forEach((p, i) => {
      this.pastas.delete(p);
      corpo['file' + i] = (p ? p + '/' : '') + '_'; // um nome qualquer dentro da pasta
    });
    try { await this.pedidoRc(this.rc, 'vfs/forget', corpo); } catch {
      // O rclone não respondeu: tentar outra vez, senão a pasta ficava com a lista antiga.
      for (const p of vencidas) if (!this.pastas.has(p)) this.pastas.set(p, Date.now() + REPETIR_MS);
    }
  }

  parar() {
    this.parada = true;
    clearTimeout(this.relogio);
    this.pastas.clear();
    vigias.delete(this.id);
  }
}

/** Chamado pelo servidor WebDAV em cada listagem de pasta. */
function pastaListada(req) {
  const v = vigias.get(req.headers[CABECALHO]);
  if (v) v.listada(req.url);
}

module.exports = { VigiaPastas, pastaListada, CABECALHO, CACHE_LONGA };
