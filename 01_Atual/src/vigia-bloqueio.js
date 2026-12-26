'use strict';
/**
 * Diz no registo quando o servidor deixa de responder, e onde.
 *
 * Tudo no servidor corre no mesmo fio: se um passo o prende, o painel, a bandeja e os discos param ao mesmo
 * tempo e não fica rasto nenhum. Este vigia corre noutro fio: recebe um sinal por segundo e, se faltarem
 * AVISAR_MS, escreve no servidor.log há quanto tempo está preso e a lista de funções em curso (pelo
 * depurador do próprio Node, ligado só nessa altura). Não para nem reinicia nada.
 */
const { Worker, isMainThread, workerData } = require('worker_threads');

const AVISAR_MS = 8000;

function iniciarVigiaBloqueio({ avisarMs = AVISAR_MS } = {}) {
  const sinal = new SharedArrayBuffer(8);
  const visto = new BigInt64Array(sinal);
  Atomics.store(visto, 0, BigInt(Date.now()));
  let w;
  try { w = new Worker(__filename, { workerData: { sinal, avisarMs }, env: {}, execArgv: [] }); } catch { return null; }
  w.on('error', () => {});
  w.unref();
  const bater = setInterval(() => Atomics.store(visto, 0, BigInt(Date.now())), 1000);
  bater.unref();
  return { parar() { clearInterval(bater); return w.terminate(); } };
}

function vigiar({ sinal, avisarMs }) {
  const fs = require('fs');
  const visto = new BigInt64Array(sinal);
  // Direto para o ficheiro: o console.log de outro fio passa pelo fio principal, que está preso
  const escrever = (t) => { try { fs.writeSync(1, `[${new Date().toTimeString().slice(0, 8)}] [Vigia] ${t}\n`); } catch {} };
  let presoDesde = 0, ultimaVolta = Date.now();

  function verOnde() {
    let s = null;
    const fim = () => { try { s && s.disconnect(); } catch {} s = null; };
    try {
      const { Session } = require('inspector');
      s = new Session();
      s.connectToMainThread();
      s.on('Debugger.paused', (m) => {
        const onde = (m.params.callFrames || []).slice(0, 12).map((f) => `${f.functionName || '(anónima)'} ${String(f.url || '').split(/[\\/]/).pop()}:${f.location.lineNumber + 1}`);
        s.post('Debugger.resume');
        s.post('Debugger.disable');
        escrever('Estava em: ' + onde.join(' < '));
        setTimeout(fim, 200);
      });
      s.post('Debugger.enable');
      s.post('Debugger.pause');
    } catch (e) { escrever('Não consegui ver onde parou: ' + e.message); fim(); }
  }

  setInterval(() => {
    const agora = Date.now();
    // O PC esteve suspenso: este fio também parou, não é um bloqueio
    if (agora - ultimaVolta > 5000) { ultimaVolta = agora; Atomics.store(visto, 0, BigInt(agora)); presoDesde = 0; return; }
    ultimaVolta = agora;
    const ultimo = Number(Atomics.load(visto, 0));
    const ms = agora - ultimo;
    if (!presoDesde && ms > avisarMs) {
      presoDesde = ultimo;
      escrever(`O servidor não responde há ${Math.round(ms / 1000)} s.`);
      verOnde();
    } else if (presoDesde && ms < 3000) {
      escrever(`O servidor voltou a responder ao fim de ${Math.round((ultimo - presoDesde) / 1000)} s.`);
      presoDesde = 0;
    }
  }, 1000);
}

if (!isMainThread && workerData && workerData.sinal) vigiar(workerData);

module.exports = { iniciarVigiaBloqueio, AVISAR_MS };
