'use strict';
/**
 * Motor de segundo plano para mudar a cifra de ficheiros já enviados:
 *  - "trocar": volta a cifrar com a chave nova tudo o que foi cifrado com chaves antigas (todos os discos);
 *  - "tirar":  volta a enviar sem cifra os ficheiros cifrados de um disco;
 *  - "atualizar": volta a cifrar com a chave atual os ficheiros escolhidos que ainda estão numa chave antiga
 *    (para o TeleDrive, que só tem a chave atual, os voltar a abrir).
 *
 * Um ficheiro de cada vez: descarrega, envia a cópia nova, confirma no Telegram e só depois apaga o
 * original. A tarefa fica em dados/cifra-tarefas.json, por isso pode ser pausada e continua depois de
 * reiniciar o Teldra. Pausar e cancelar têm efeito entre ficheiros.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ESTADOS_VIVOS = new Set(['a-correr', 'pausada']);
const MAX_ERROS_SEGUIDOS = 3;
/** Tipos que voltam a cifrar com a chave em extra.kidNova. */
const usaChaveNova = (tipo) => tipo === 'trocar' || tipo === 'atualizar' || tipo === 'trocar-disco';

class MotorCifra {
  /**
   * @param {object} o
   * @param {string} o.dadosDir
   * @param {object} o.chaveiro            Chaveiro de cifra.js
   * @param {Function} o.obterPonte        async (discoId) => { ponte, reaplicar, titulo }
   * @param {Function} [o.aoConcluir]      async (tarefa) => void, chamado quando todos os ficheiros ficaram feitos
   * @param {Function} [o.log]
   */
  constructor({ dadosDir, chaveiro, obterPonte, aoConcluir = null, log = () => {} }) {
    this.arq = path.join(dadosDir, 'cifra-tarefas.json');
    this.chaveiro = chaveiro;
    this.obterPonte = obterPonte;
    this.aoConcluir = aoConcluir;
    this.log = log;
    this.tarefa = this._ler();
    this._corrida = null;
    this._ultimaGravacao = 0;
  }

  _ler() {
    try {
      const t = JSON.parse(fs.readFileSync(this.arq, 'utf8'));
      return t && t.id ? t : null;
    } catch { return null; }
  }

  _gravar(forcar = true) {
    if (!this.tarefa) return;
    const agora = Date.now();
    if (!forcar && agora - this._ultimaGravacao < 2000) return;
    this._ultimaGravacao = agora;
    const tmp = `${this.arq}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.tarefa, null, 1));
    fs.renameSync(tmp, this.arq);
  }

  /** Resumo para a janela (sem a lista inteira de ficheiros). */
  estado() {
    const t = this.tarefa;
    if (!t) return null;
    const conta = { feitos: 0, erros: 0, porFazer: 0 };
    for (const it of t.itens) {
      if (it.estado === 'feito') conta.feitos++;
      else if (it.estado === 'erro') conta.erros++;
      else conta.porFazer++;
    }
    return {
      id: t.id, tipo: t.tipo, disco: t.disco || null, discoNome: t.discoNome || null, estado: t.estado,
      criadaEm: t.criadaEm, terminadaEm: t.terminadaEm || null,
      ficheiros: t.itens.length, ...conta,
      bytesTotal: t.bytesTotal, bytesFeitos: Math.min(t.bytesFeitos, t.bytesTotal),
      atual: t.atual || null, mensagem: t.mensagem || null,
      listaErros: t.itens.filter((i) => i.estado === 'erro').slice(0, 20).map((i) => ({ nome: i.nome, erro: i.erro })),
    };
  }

  ocupado() { return !!(this.tarefa && ESTADOS_VIVOS.has(this.tarefa.estado)); }

  /**
   * Cria e arranca uma tarefa. `itens` = [{ disco, id, nome, bytes, msgIds }].
   * `extra` guarda dados do tipo (ex.: as cópias antigas da chave a apagar no fim da troca).
   */
  iniciar({ tipo, disco = null, discoNome = null, itens, extra = {} }) {
    if (this.ocupado()) throw Object.assign(new Error('Já há uma tarefa de cifra em curso. Termina-a ou cancela-a primeiro.'), { code: 'ECONFLICT' });
    this.tarefa = {
      id: crypto.randomUUID(), tipo, disco, discoNome, estado: 'a-correr', criadaEm: Date.now(),
      itens: itens.map((i) => ({ disco: String(i.disco), id: i.id, nome: i.nome, bytes: Number(i.bytes) || 0, msgIds: i.msgIds || [], estado: 'por-fazer', ...(i.kidNova ? { kidNova: i.kidNova } : {}) })),
      bytesTotal: itens.reduce((s, i) => s + (Number(i.bytes) || 0), 0),
      bytesFeitos: 0,
      extra,
    };
    this._gravar();
    this.log(`[Cifra] Tarefa "${tipo}" iniciada: ${itens.length} ficheiro(s), ${this.tarefa.bytesTotal} B.`);
    this._arrancar();
    return this.estado();
  }

  /** Ao arrancar o Teldra: se havia uma tarefa a correr, continua. */
  retomarSeInterrompida() {
    if (this.tarefa && this.tarefa.estado === 'a-correr') {
      this.log('[Cifra] A continuar a tarefa interrompida.');
      this._arrancar();
    }
  }

  pausar() {
    if (!this.ocupado()) return this.estado();
    this.tarefa.estado = 'pausada';
    this.tarefa.mensagem = 'Pausada. Para depois do ficheiro em curso.';
    this._gravar();
    return this.estado();
  }

  retomar() {
    if (!this.tarefa || !['pausada', 'erro'].includes(this.tarefa.estado)) return this.estado();
    // Volta a tentar os ficheiros que deram erro.
    for (const it of this.tarefa.itens) if (it.estado === 'erro') { it.estado = 'por-fazer'; delete it.erro; }
    this.tarefa.estado = 'a-correr';
    this.tarefa.mensagem = null;
    delete this.tarefa.terminadaEm;
    this._gravar();
    this._arrancar();
    return this.estado();
  }

  cancelar() {
    if (!this.tarefa) return null;
    if (ESTADOS_VIVOS.has(this.tarefa.estado) || this.tarefa.estado === 'erro') {
      this.tarefa.estado = 'cancelada';
      this.tarefa.terminadaEm = Date.now();
      this.tarefa.mensagem = 'Cancelada. Os ficheiros já tratados ficam como estão; os outros continuam a abrir como antes.';
      this._gravar();
      this.log(`[Cifra] Tarefa "${this.tarefa.tipo}" cancelada.`);
    }
    return this.estado();
  }

  /** Esquece uma tarefa já terminada (deixa de aparecer na janela). */
  limpar() {
    if (this.ocupado()) return this.estado();
    this.tarefa = null;
    try { fs.rmSync(this.arq, { force: true }); } catch {}
    return null;
  }

  /** Promise da corrida atual (para os testes esperarem). */
  esperar() { return this._corrida || Promise.resolve(); }

  _arrancar() {
    if (this._corrida) return;
    this._corrida = this._correr()
      .catch((e) => {
        this.log('[Cifra] A tarefa parou com erro:', e && e.message);
        if (this.tarefa && this.tarefa.estado === 'a-correr') {
          this.tarefa.estado = 'erro';
          this.tarefa.mensagem = e && e.message;
          this._gravar();
        }
      })
      .finally(() => { this._corrida = null; });
  }

  /** Chave nova de um item: a dele (kidNova: cada disco tem a sua) ou a da tarefa. */
  _novaChave(it = null) {
    if (!usaChaveNova(this.tarefa.tipo)) return null;
    const kid = (it && it.kidNova) || (this.tarefa.extra && this.tarefa.extra.kidNova);
    const c = kid ? this.chaveiro.chavePorId(kid) : null;
    if (!c) throw new Error('A chave nova desapareceu deste PC; a troca não pode continuar. Restaura a chave e retoma.');
    return c;
  }

  async _correr() {
    const t = this.tarefa;
    const pontes = new Map();
    let errosSeguidos = 0;
    for (const it of t.itens) {
      if (this.tarefa !== t || t.estado !== 'a-correr') return;
      if (it.estado !== 'por-fazer') continue;
      t.atual = it.nome;
      this._gravar();
      const base = this._bytesFeitosSem(it);
      try {
        let p = pontes.get(it.disco);
        if (!p) { p = await this.obterPonte(it.disco); pontes.set(it.disco, p); }
        await this._tratarItem(p, it, (n, total) => {
          t.bytesFeitos = base + Math.round(it.bytes * (total ? n / total : 1));
          this._gravar(false);
        });
        it.estado = 'feito';
        delete it.erro;
        errosSeguidos = 0;
      } catch (e) {
        it.estado = 'erro';
        it.erro = (e && e.message) || String(e);
        errosSeguidos++;
        this.log(`[Cifra] Falhou "${it.nome}":`, it.erro);
        if (errosSeguidos >= MAX_ERROS_SEGUIDOS) {
          t.estado = 'erro';
          t.mensagem = `Parei depois de ${errosSeguidos} erros seguidos (último: ${it.erro}). Verifica a ligação e carrega em Retomar.`;
          t.atual = null;
          t.bytesFeitos = this._bytesFeitosSem(null);
          this._gravar();
          return;
        }
      }
      t.bytesFeitos = this._bytesFeitosSem(null);
      this._gravar();
    }
    if (this.tarefa !== t || t.estado !== 'a-correr') return;
    t.atual = null;
    const erros = t.itens.filter((i) => i.estado === 'erro').length;
    if (erros) {
      t.estado = 'erro';
      t.mensagem = `${erros} ficheiro(s) não foram tratados. Carrega em Retomar para tentar outra vez.`;
    } else {
      t.estado = 'concluida';
      t.terminadaEm = Date.now();
      t.mensagem = null;
      if (this.aoConcluir) {
        try { await this.aoConcluir(t); } catch (e) { t.mensagem = `Terminado, mas: ${e.message}`; this.log('[Cifra] Fim da tarefa:', e.message); }
      }
      this.log(`[Cifra] Tarefa "${t.tipo}" concluída (${t.itens.length} ficheiro(s)).`);
    }
    this._gravar();
  }

  _bytesFeitosSem(excluir) {
    return this.tarefa.itens.reduce((s, i) => s + (i !== excluir && i.estado === 'feito' ? i.bytes : 0), 0);
  }

  async _tratarItem({ ponte, reaplicar }, it, onProgress) {
    const F = ponte.estado.ficheiros || {};
    const L = ponte.estado.lixoFicheiros || {};
    const temOriginal = !!(F[it.id] || L[it.id]);
    const novo = it.novoId ? (F[it.novoId] || L[it.novoId]) : null;
    if (it.novoId && novo && !temOriginal) {
      // Interrompido depois de registar a cópia nova: só falta apagar o que restou do original.
      await ponte.apagarMensagensRestantes(it.msgIds);
      return;
    }
    if (!temOriginal) {
      // O ficheiro foi apagado ou mudado entretanto: nada a fazer.
      it.nota = 'já não estava no disco';
      return;
    }
    const f = F[it.id] || L[it.id];
    const kidNova = usaChaveNova(this.tarefa.tipo) ? (it.kidNova || this.tarefa.extra.kidNova) : null;
    if (kidNova && f.e && f.kid === kidNova) return; // já está com a chave nova
    if (this.tarefa.tipo === 'tirar' && !f.e) return; // já está sem cifra
    // Restos de uma tentativa anterior (a cópia nova chegou a entrar no índice por uma varredura).
    const restos = novo ? Object.values(novo.partes || {}).map((pt) => pt.msgId) : [];
    if (!it.novoId) it.novoId = crypto.randomUUID();
    it.msgIds = Object.values(f.partes || {}).map((pt) => pt.msgId);
    this._gravar();
    await ponte.reenviarFicheiro(it.id, { cifrarCom: this._novaChave(it), novoId: it.novoId, onProgress });
    if (restos.length) await ponte.apagarMensagensRestantes(restos).catch(() => {});
    if (reaplicar) { try { reaplicar(); } catch {} }
  }
}

module.exports = { MotorCifra };
