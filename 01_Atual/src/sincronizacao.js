'use strict';
/**
 * Sincronizar pastas: uma pasta do PC ↔ uma pasta de um disco do Teldra, ao estilo do FreeFileSync.
 *
 * Modos (05/12, desenho aprovado pelo Bruno):
 *   espelho   PC → Teldra. O disco fica igual à pasta; o que sobra no disco vai para a Reciclagem.
 *   atualizar PC → Teldra. Só envia ficheiros novos e alterados; nunca apaga nada.
 *
 * Deteção: tamanho + data de modificação, contra o índice local do disco e contra o estado
 * guardado da última sincronização (dados/sincronizacao.json). Não gasta pedidos ao Telegram.
 * Os envios passam por backend.uploadArquivo, por isso respeitam os Limites de Taxa (token bucket,
 * rajada, workers e recuo em FloodWait) e a encriptação do disco. Um ficheiro de cada vez.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { norm, baseOf } = require('./index-store');
const { ehProtegido } = require('./teledrive');
const conversao = require('./conversao-video');

const EXCLUSOES_PADRAO = ['Thumbs.db', 'desktop.ini', '.DS_Store', '~$*', '*.tmp', '.~lock.*'];
const LIMITE_APAGAR = 0.10;      // acima de 10% dos ficheiros do disco, pede confirmação
const FOLGA_MTIME_MS = 2000;     // FAT/exFAT guardam a data com 2 s de resolução
const MAX_TENTATIVAS_FLOOD = 6;
const MAX_ERROS_SEGUIDOS = 10;   // o mesmo erro 10 vezes seguidas: pausa em vez de marcar o resto com erro
const MAX_ITENS_PLANO = 400;     // itens mostrados na pré-visualização
const CONVERSAO_A_FRENTE = 2;    // vídeos convertidos à espera de envio, no máximo (poupa espaço no disco)
const ORCAMENTO_ANALISE_MS = 20000; // na comparação, o ffprobe corre no máximo 20 s (o resto estima-se pela amostra)

const chave = (rel) => rel.toLowerCase();
/** Tira os caminhos entre aspas das mensagens do sistema (ENOENT: …, stat 'X:\\…'), para as agrupar. */
const semCaminho = (msg) => String(msg || '').replace(/'[^']*'/g, '…');
/** Agrupa os erros pela mensagem (as 5 mais comuns), para uma lista de milhares caber no painel. */
function resumirErros(erros) {
  const m = new Map();
  for (const x of erros) { const k = semCaminho(x.erro); m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([erro, n]) => ({ erro, n }));
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Converte um padrão simples (* e ?) numa expressão regular, sem diferenciar maiúsculas. */
function padraoParaRegex(p) {
  const s = String(p).trim().replace(/\\/g, '/').replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + s + '$', 'i');
}

function criarFiltro(padroes) {
  const lista = (padroes || []).map((p) => String(p || '').trim()).filter(Boolean).map((p) => ({ p, temBarra: p.includes('/') || p.includes('\\'), re: padraoParaRegex(p) }));
  // Devolve o padrão que apanhou o caminho (para mostrar porque foi ignorado), ou null.
  return (rel) => {
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    const x = lista.find((y) => y.re.test(y.temBarra ? rel : base));
    return x ? x.p : null;
  };
}

/**
 * Percorre a pasta local. Devolve Map(chave → { rel, tipo, size, mtime }). Não segue atalhos simbólicos.
 * No Windows, o libuv marca como «link» qualquer ponto de reanálise, incluindo os ficheiros do OneDrive
 * («Ficheiros a pedido») e da desduplicação. Por isso, nessas entradas confirma-se com lstat: só se saltam
 * os atalhos verdadeiros (symlink e junção).
 */
function lerPastaLocal(raiz, excluido) {
  const out = new Map();
  const erros = [];
  const contagem = { ficheiros: 0, pastas: 0, atalhos: 0, excluidos: 0, ignorados: [] };
  const pilha = [''];
  while (pilha.length) {
    const relPasta = pilha.pop();
    let ents;
    try { ents = fs.readdirSync(path.join(raiz, relPasta), { withFileTypes: true }); }
    catch (e) { erros.push({ rel: relPasta || '/', erro: e.message }); continue; }
    for (const d of ents) {
      if (d.name === conversao.PASTA_CONVERSAO) continue; // pasta temporária das conversões: nunca se sincroniza
      const rel = relPasta ? relPasta + '/' + d.name : d.name;
      const regra = excluido(rel);
      if (regra) { contagem.excluidos++; if (contagem.ignorados.length < 30) contagem.ignorados.push({ rel, regra }); continue; }
      const completo = path.join(raiz, rel);
      let ehPasta = d.isDirectory(), ehFicheiro = d.isFile();
      if (!ehPasta && !ehFicheiro) {
        try {
          const ls = fs.lstatSync(completo);
          if (ls.isSymbolicLink()) { contagem.atalhos++; if (contagem.ignorados.length < 30) contagem.ignorados.push({ rel, regra: 'atalho' }); continue; }
          ehPasta = ls.isDirectory(); ehFicheiro = ls.isFile();
        } catch (e) { erros.push({ rel, erro: e.message }); continue; }
      }
      if (ehPasta) { contagem.pastas++; out.set(chave(rel), { rel, tipo: 'dir' }); pilha.push(rel); continue; }
      if (!ehFicheiro) continue;
      try {
        const st = fs.statSync(completo);
        contagem.ficheiros++;
        out.set(chave(rel), { rel, tipo: 'file', size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch (e) { erros.push({ rel, erro: e.message }); }
    }
  }
  return { itens: out, erros, contagem };
}

/** Percorre o índice do disco a partir de `destino`. Devolve Map(chave → { rel, tipo, size, mtime }). */
function lerPastaRemota(index, destino, excluido) {
  const out = new Map();
  const raiz = norm(destino);
  const pilha = [raiz];
  while (pilha.length) {
    const atual = pilha.pop();
    for (const n of index.list(atual)) {
      if (!n || !n.path) continue;
      const rel = n.path.slice(raiz === '/' ? 1 : raiz.length + 1);
      if (!rel || excluido(rel) || ehProtegido(baseOf(n.path), '')) continue;
      if (n.type === 'dir') { out.set(chave(rel), { rel, tipo: 'dir' }); pilha.push(n.path); continue; }
      if (n.placeholder) continue; // ficheiro vazio só local, nunca chegou ao canal
      out.set(chave(rel), { rel, tipo: 'file', size: n.size || 0, mtime: n.mtime || 0 });
    }
  }
  return out;
}

/**
 * Compara as duas árvores. Função pura (os testes usam-na diretamente).
 * `memoria` = { [chave]: { size, mtime } } do PC na última sincronização bem sucedida.
 */
function calcularPlano({ local, remoto, memoria = {}, modo = 'espelho' }) {
  const enviar = [], pastas = [], apagar = [], avisos = [];
  let iguais = 0, vazios = 0;
  for (const [k, l] of local) {
    const r = remoto.get(k);
    if (l.tipo === 'dir') {
      if (!r) pastas.push(l.rel);
      else if (r.tipo !== 'dir') avisos.push({ rel: l.rel, aviso: 'No PC é pasta e no disco é ficheiro: fica como está.' });
      continue;
    }
    if (!l.size) { vazios++; continue; }
    if (r && r.tipo === 'dir') { avisos.push({ rel: l.rel, aviso: 'No PC é ficheiro e no disco é pasta: fica como está.' }); continue; }
    const extra = l.origem ? { origem: l.origem } : {};
    if (!r) { enviar.push({ rel: l.rel, bytes: l.size, motivo: 'novo', ...extra }); continue; }
    const m = memoria[k];
    let alterado = r.size !== l.size;
    if (!alterado) {
      if (m) alterado = m.size !== l.size || Math.abs((m.mtime || 0) - l.mtime) > FOLGA_MTIME_MS;
      else alterado = l.mtime > (r.mtime || 0) + FOLGA_MTIME_MS;
    }
    if (alterado) enviar.push({ rel: l.rel, bytes: l.size, motivo: 'alterado', ...extra });
    else iguais++;
  }
  let ficheirosRemotos = 0;
  for (const r of remoto.values()) if (r.tipo === 'file') ficheirosRemotos++;
  let apagarFicheiros = 0;
  if (modo === 'espelho') {
    // Só as pastas de topo que desaparecem: os filhos vão com elas para a Reciclagem.
    const pastasApagadas = [];
    const ordem = [...remoto.entries()].sort((a, b) => a[0].length - b[0].length);
    for (const [k, r] of ordem) {
      const l = local.get(k);
      if (l) continue; // existe dos dois lados (ou tipos diferentes, já avisado acima)
      const dentroDeApagada = pastasApagadas.some((p) => k.startsWith(p + '/'));
      if (r.tipo === 'file') apagarFicheiros++;
      if (dentroDeApagada) continue;
      if (r.tipo === 'dir') pastasApagadas.push(k);
      apagar.push({ rel: r.rel, tipo: r.tipo, bytes: r.size || 0 });
    }
  }
  const bytesEnviar = enviar.reduce((s, x) => s + x.bytes, 0);
  const requerConfirmacao = apagarFicheiros > 0 && apagarFicheiros > ficheirosRemotos * LIMITE_APAGAR;
  return {
    modo, enviar, pastas, apagar, avisos,
    resumo: {
      novos: enviar.filter((x) => x.motivo === 'novo').length,
      alterados: enviar.filter((x) => x.motivo === 'alterado').length,
      bytesEnviar, pastasNovas: pastas.length, apagarFicheiros, apagarItens: apagar.length,
      iguais, vazios, ficheirosRemotos, requerConfirmacao,
    },
  };
}

/**
 * Vídeos já convertidos para MP4 numa sincronização anterior (tabela original → MP4). Função pura.
 *   - O MP4 está na pasta do PC (guardado ao lado): o original é ignorado e o MP4 sincroniza-se como os outros.
 *   - O MP4 não ficou no PC: o original passa a valer pelo MP4 (mesmo caminho, tamanho e data do MP4 enviado),
 *     para não ser reconvertido nem o MP4 do disco ir para a Reciclagem no Espelho.
 * Um original alterado desde a conversão (tamanho ou data) deixa de valer e volta a converter-se.
 * Devolve { local, ignorados }.
 */
function aplicarConvertidos(local, tabela = {}) {
  const out = new Map(local);
  let ignorados = 0;
  for (const [kOrig, ent] of Object.entries(tabela || {})) {
    const l = out.get(kOrig);
    if (!l || l.tipo !== 'file' || !ent || !ent.mp4) continue;
    if (l.size !== ent.size || Math.abs((l.mtime || 0) - (ent.mtime || 0)) > FOLGA_MTIME_MS) continue;
    const kMp4 = chave(ent.mp4);
    if (kMp4 === kOrig) continue;
    out.delete(kOrig);
    ignorados++;
    if (!out.has(kMp4)) out.set(kMp4, { rel: ent.mp4, tipo: 'file', size: ent.mp4Size || 0, mtime: ent.mp4Mtime || 0, origem: l.rel });
  }
  return { local: out, ignorados };
}

/** Opções de conversão de uma sincronização, normalizadas. O original só pode ir para a Reciclagem se o MP4 ficar na pasta. */
function normConversao(c) {
  const ativo = !!(c && c.ativo);
  const guardarAoLado = !(c && c.guardarAoLado === false);
  const original = guardarAoLado && c && c.original === 'reciclar' ? 'reciclar' : 'manter';
  return { ativo, guardarAoLado, original };
}

/** Caminho relativo livre para o MP4 ao lado do original: «X.mp4», ou «X (MP4).mp4» se esse nome já existir. */
function nomeMp4Livre(relOrig, existe) {
  const semExt = relOrig.replace(/\.[^./]+$/, '');
  const cands = [semExt + '.mp4', semExt + ' (MP4).mp4'];
  for (let i = 2; i < 100; i++) cands.push(semExt + ` (MP4 ${i}).mp4`);
  return cands.find((c) => c.toLowerCase() !== relOrig.toLowerCase() && !existe(c)) || cands[cands.length - 1];
}

/** Corre um programa e devolve o stdout (ou '' se falhar). */
function correr(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (e, out) => resolve(e ? '' : String(out || ''))));
}

/** Conta ficheiros até `limite` (para saber depressa se uma pasta tem conteúdo). */
function temFicheiros(raiz, limite = 1) {
  let n = 0;
  const pilha = [raiz];
  while (pilha.length && n < limite) {
    const atual = pilha.pop();
    let ents; try { ents = fs.readdirSync(atual, { withFileTypes: true }); } catch { continue; }
    for (const d of ents) {
      if (/^desktop\.ini$/i.test(d.name)) continue;
      if (d.isDirectory()) pilha.push(path.join(atual, d.name));
      else n++;
      if (n >= limite) break;
    }
  }
  return n;
}

const PASTAS_ESPECIAIS = [
  { nomes: ['music', 'música', 'musica', 'my music'], reg: ['My Music', '{4BD8D571-6D19-48D3-BE97-422220080E43}'], lib: 'Music', rotulo: 'Música' },
  { nomes: ['pictures', 'imagens', 'my pictures'], reg: ['My Pictures', '{33E28130-4E1E-4676-835A-98395C3BC3BB}'], lib: 'Pictures', rotulo: 'Imagens' },
  { nomes: ['videos', 'vídeos', 'my videos'], reg: ['My Video', '{18989B1D-99B5-455B-841C-AB7C74E4DDFC}'], lib: 'Videos', rotulo: 'Vídeos' },
  { nomes: ['documents', 'documentos', 'my documents'], reg: ['Personal', '{F42EE2D3-909F-4907-8871-4C22FC0BF756}'], lib: 'Documents', rotulo: 'Documentos' },
  { nomes: ['desktop', 'ambiente de trabalho'], reg: ['Desktop', '{754AC886-DF64-4CBA-86B5-F7FBF4FBCEF5}'], lib: null, rotulo: 'Ambiente de trabalho' },
  { nomes: ['downloads', 'transferências', 'transferencias'], reg: ['{374DE290-123F-4565-9164-39C4925E467B}'], lib: null, rotulo: 'Transferências' },
];

/**
 * Quando a pasta escolhida é uma pasta especial do Windows (Música, Imagens…) e vem vazia, procura onde
 * estão os ficheiros de verdade: a pasta conhecida redirecionada (registo «User Shell Folders»), as pastas
 * da biblioteca (…\Libraries\*.library-ms) e a pasta com o mesmo nome dentro do OneDrive.
 */
async function sugestoesPastaEspecial(local, plataforma = process.platform, env = process.env) {
  const esp = PASTAS_ESPECIAIS.find((x) => x.nomes.includes(path.basename(local).toLowerCase()));
  if (!esp) return [];
  const cands = [];
  const juntar = (p, origem) => { if (p) cands.push({ caminho: path.normalize(p.replace(/%([^%]+)%/g, (m, k) => env[k] || env[k.toUpperCase()] || m)), origem }); };
  if (plataforma === 'win32') {
    const out = await correr('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders']);
    for (const linha of out.split(/\r?\n/)) {
      const m = /^\s+(\S.*?)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/.exec(linha);
      if (m && esp.reg.includes(m[1].trim())) juntar(m[2].trim(), 'pasta ' + esp.rotulo + ' do Windows');
    }
    if (esp.lib && env.APPDATA) {
      try {
        const xml = fs.readFileSync(path.join(env.APPDATA, 'Microsoft', 'Windows', 'Libraries', esp.lib + '.library-ms'), 'utf8');
        for (const m of xml.matchAll(/<url>([^<]+)<\/url>/gi)) if (/^[a-z]:\\|^\\\\/i.test(m[1].trim())) juntar(m[1].trim(), 'biblioteca ' + esp.rotulo);
      } catch {}
    }
  }
  for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    if (!env[k]) continue;
    for (const nome of esp.nomes) juntar(path.join(env[k], nome.replace(/\b\w/g, (c) => c.toUpperCase())), 'OneDrive');
  }
  const vistos = new Set([path.normalize(local).toLowerCase()]);
  const out = [];
  for (const c of cands) {
    const k = c.caminho.toLowerCase();
    if (vistos.has(k)) continue;
    vistos.add(k);
    let st; try { st = fs.statSync(c.caminho); } catch { continue; }
    if (!st.isDirectory() || !temFicheiros(c.caminho)) continue;
    out.push(c);
  }
  return out;
}

function ehErroFlood(e) {
  const m = String((e && e.message) || e || '');
  return (e && e.code === 'EBUSY') || /FLOOD|FloodWait|cooldown anti-FloodWait/i.test(m);
}

class Sincronizacao {
  /**
   * @param ficheiro   dados/sincronizacao.json (pares + memória da última sincronização)
   * @param servidorDe (caminhoPainel) → { srv: DriveServer, caminho } | null
   */
  constructor({ ficheiro, servidorDe, log, esperaFloodMinMs = 30000 }) {
    this.ficheiro = ficheiro;
    this.esperaFloodMinMs = esperaFloodMinMs;
    this.servidorDe = servidorDe;
    this.log = log || (() => {});
    this.dados = { pares: [], memoria: {}, convertidos: {}, pastasConversao: [] };
    this.tarefa = null;
    this._agenda = null;
    this._sondas = new Map(); // ffprobe dos vídeos (caminho|tamanho|data → info), para não repetir
    this._carregar();
    this._limparPastasConversao();
  }

  /** Arranque: esvazia as pastas «.teldra-conversao» que ficaram de uma sessão anterior (as dos discos ligados). */
  _limparPastasConversao() {
    const lista = this.dados.pastasConversao || [];
    if (!lista.length) return;
    const ficam = lista.filter((p) => {
      if (!fs.existsSync(path.dirname(p))) return true; // disco desligado: tenta no próximo arranque
      conversao.limparPastaConversao(p);
      return fs.existsSync(p);
    });
    if (ficam.length !== lista.length) { this.dados.pastasConversao = ficam; this._guardar(); }
  }

  // ---------- Persistência ----------
  _carregar() {
    try {
      const d = JSON.parse(fs.readFileSync(this.ficheiro, 'utf8'));
      this.dados = {
        pares: Array.isArray(d.pares) ? d.pares : [], memoria: d.memoria && typeof d.memoria === 'object' ? d.memoria : {},
        convertidos: d.convertidos && typeof d.convertidos === 'object' ? d.convertidos : {},
        pastasConversao: Array.isArray(d.pastasConversao) ? d.pastasConversao : [],
      };
    } catch {}
  }
  _guardar() {
    try {
      fs.mkdirSync(path.dirname(this.ficheiro), { recursive: true });
      const tmp = this.ficheiro + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.dados));
      fs.renameSync(tmp, this.ficheiro);
    } catch (e) { this.log('[Sincronizar] Não consegui guardar:', e.message); }
  }

  // ---------- Pares ----------
  listarPares() { return this.dados.pares.map((p) => ({ ...p })); }
  _par(id) {
    const p = this.dados.pares.find((x) => x.id === id);
    if (!p) throw Object.assign(new Error('Sincronização não encontrada.'), { code: 'ENOENT' });
    return p;
  }
  guardarPar(entrada = {}) {
    const local = String(entrada.local || '').trim();
    let destino = norm(String(entrada.destino || '').trim() || '/');
    if (!local || !path.isAbsolute(local)) throw Object.assign(new Error('Indica a pasta do PC com o caminho completo (ex.: C:\\Fotos ou /home/bruno/Fotos).'), { code: 'EINVAL' });
    // A raiz do disco (Meu Drive ou /_disco/<id>) também serve; as vistas especiais (Recentes, Com estrela…) não.
    if (destino.startsWith('/_') && !destino.startsWith('/_disco/')) throw Object.assign(new Error('Escolhe uma pasta de um disco do Teldra (Recentes, Com estrela e Reciclagem não servem).'), { code: 'EINVAL' });
    const modo = entrada.modo === 'atualizar' ? 'atualizar' : 'espelho';
    const intervaloMin = Math.max(0, Math.min(1440, Math.round(Number(entrada.intervaloMin) || 0)));
    const exclusoes = Array.isArray(entrada.exclusoes)
      ? entrada.exclusoes.map((s) => String(s).trim()).filter(Boolean).slice(0, 200)
      : EXCLUSOES_PADRAO.slice();
    const nome = String(entrada.nome || '').trim().slice(0, 80) || path.basename(local) || local;
    const nuvem = entrada.nuvem === 'gdrive' ? 'gdrive' : 'teledrive';
    // Guarda o caminho real (ex.: /Telegram/Music) para a lista mostrar onde os ficheiros vão parar.
    try {
      const alvo = this.servidorDe(destino);
      if (alvo && alvo.srv) {
        const real = Sincronizacao.caminhoReal(alvo.srv, alvo.caminho, nuvem);
        if (real !== norm(alvo.caminho)) destino = norm(destino.slice(0, destino.length - norm(alvo.caminho).length) + real);
      }
    } catch {}
    let p = entrada.id ? this.dados.pares.find((x) => x.id === entrada.id) : null;
    const conv = entrada.conversao ? normConversao(entrada.conversao) : (p && p.conversao ? normConversao(p.conversao) : normConversao(null));
    if (p) {
      const mudouAlvo = p.local !== local || norm(p.destino) !== destino;
      Object.assign(p, { nome, local, destino, nuvem, modo, intervaloMin, exclusoes, conversao: conv });
      if (mudouAlvo) { delete this.dados.memoria[p.id]; delete this.dados.convertidos[p.id]; }
    } else {
      p = { id: crypto.randomBytes(6).toString('hex'), nome, local, destino, nuvem, modo, intervaloMin, exclusoes, conversao: conv, criado: Date.now(), ultimo: null };
      this.dados.pares.push(p);
    }
    this._guardar();
    return { ...p };
  }
  apagarPar(id) {
    if (this.tarefa && this.tarefa.parId === id && this.tarefa.ativa) throw Object.assign(new Error('Esta sincronização está a correr. Cancela-a primeiro.'), { code: 'EBUSY' });
    this.dados.pares = this.dados.pares.filter((x) => x.id !== id);
    delete this.dados.memoria[id];
    delete this.dados.convertidos[id];
    this._guardar();
    return { ok: true };
  }

  /** Opções «Converter vídeos para MP4» da sincronização (escolhidas no ecrã da comparação). */
  definirConversao(id, opcoes) {
    const p = this._par(id);
    p.conversao = normConversao(opcoes);
    this._guardar();
    return { ...p };
  }

  // ---------- Comparar ----------
  /**
   * Com Telegram e Google Drive ligados ao mesmo tempo, o painel mostra caminhos «virtuais» (/Music) que no
   * índice são /Telegram/Music ou /GoogleDrive/Music. Escolhe o caminho real: o que já existe, ou a nuvem
   * pedida (`nuvem`: 'teledrive' | 'gdrive'), ou o Telegram.
   */
  static caminhoReal(srv, caminho, nuvem) {
    const c = norm(caminho);
    if (srv._backendDe(c)) return c;
    const cands = [];
    if (srv._temTelegram && srv._temTelegram() && srv.ponte.subRaiz && srv.ponte.subRaiz !== '/') cands.push({ kind: 'teledrive', p: norm(srv.ponte.subRaiz + c) });
    if (srv._temGoogle && srv._temGoogle() && srv.gdrive.subRaiz && srv.gdrive.subRaiz !== '/') cands.push({ kind: 'gdrive', p: norm(srv.gdrive.subRaiz + c) });
    if (!cands.length) return c;
    const existe = cands.filter((x) => { const n = srv.index.get(x.p); return n && n.type === 'dir'; });
    const preferida = (lista) => lista.find((x) => x.kind === nuvem) || lista[0];
    return (existe.length ? preferida(existe) : preferida(cands)).p;
  }

  _resolver(par) {
    const alvo = this.servidorDe(par.destino);
    if (!alvo || !alvo.srv) throw Object.assign(new Error('O disco de destino não está aberto no painel. Liga-o em «Discos Telegram» e tenta de novo.'), { code: 'ENOENT' });
    const { srv } = alvo;
    const caminho = Sincronizacao.caminhoReal(srv, alvo.caminho, par.nuvem);
    const b = srv._backendDe(caminho);
    if (!b) throw Object.assign(new Error('O destino não está dentro de um disco ligado (Telegram ou Google Drive).'), { code: 'ENOENT' });
    return { srv, caminho, b };
  }

  comparar(id) {
    const par = this._par(id);
    let st;
    try { st = fs.statSync(par.local); } catch { st = null; }
    if (!st || !st.isDirectory()) throw Object.assign(new Error('A pasta do PC não existe ou não está acessível: ' + par.local), { code: 'ENOENT' });
    const { srv, caminho, b } = this._resolver(par);
    const excluido = criarFiltro(par.exclusoes);
    const { itens: lidos, erros, contagem } = lerPastaLocal(par.local, excluido);
    const { local, ignorados: jaConvertidos } = aplicarConvertidos(lidos, this.dados.convertidos[par.id]);
    const no = srv.index.get(caminho);
    const remoto = no && no.type === 'dir' ? lerPastaRemota(srv.index, caminho, excluido) : new Map();
    const plano = calcularPlano({ local, remoto, memoria: this.dados.memoria[par.id] || {}, modo: par.modo });
    plano.jaConvertidos = jaConvertidos;
    plano._lidos = lidos;
    plano.errosLeitura = erros;
    plano.lidoNoPc = contagem;
    plano.ficheirosNoDestino = plano.resumo.ficheirosRemotos;
    if (!contagem.ficheiros) this.log(`[Sincronizar] «${par.nome}»: não encontrei ficheiros em ${par.local} (pastas ${contagem.pastas}, atalhos saltados ${contagem.atalhos}, ignorados ${contagem.excluidos}, erros ${erros.length}).`);
    plano.destinoExiste = !!no;
    plano.nuvem = b.kind;
    plano.parId = par.id;
    plano.quando = Date.now();
    plano._local = local;
    return plano;
  }

  /** ffprobe de um vídeo do PC, com memória (caminho + tamanho + data). */
  async _sondarVideo(local, rel) {
    let st; try { st = fs.statSync(local); } catch { return null; }
    const k = local + '|' + st.size + '|' + Math.floor(st.mtimeMs);
    if (this._sondas.has(k)) return this._sondas.get(k);
    const info = await conversao.analisarParaMp4(local, rel).catch(() => null);
    if (this._sondas.size > 5000) this._sondas.clear();
    this._sondas.set(k, info);
    return info;
  }

  /**
   * Na comparação, com «Converter vídeos para MP4» ligado: quantos vídeos a enviar precisam de conversão,
   * quanto ocupam os MP4 e quanto tempo deve levar. O ffprobe corre no máximo 20 s (3 de cada vez);
   * com muitos vídeos, o resto estima-se pela amostra. Marca cada item (item.conv = 'converter' | 'remux').
   */
  async analisarVideos(par, plano, { orcamentoMs = ORCAMENTO_ANALISE_MS } = {}) {
    const op = normConversao(par.conversao);
    if (!op.ativo) return null;
    if (!conversao.disponivel()) return { disponivel: false };
    const videos = plano.enviar.filter((x) => conversao.ehVideoPeloNome(x.origem || x.rel));
    const r = { disponivel: true, formato: conversao.FORMATO_NATIVO, videos: videos.length, analisados: 0, converter: 0, remux: 0,
      bytesOriginais: 0, bytesMp4: 0, segundos: 0, estimado: false };
    const ate = Date.now() + orcamentoMs;
    let i = 0;
    const trabalhador = async () => {
      while (i < videos.length && Date.now() < ate) {
        const it = videos[i++];
        const rel = it.origem || it.rel;
        const info = await this._sondarVideo(path.join(par.local, ...rel.split('/')), rel);
        r.analisados++;
        if (!info || info.acao === 'nada') continue;
        it.conv = info.acao;
        r[info.acao]++;
        r.bytesOriginais += info.tamanho || it.bytes;
        r.bytesMp4 += (info.estimativa && info.estimativa.bytes) || info.tamanho || it.bytes;
        r.segundos += conversao.estimarSegundos(info);
      }
    };
    await Promise.all([trabalhador(), trabalhador(), trabalhador()]);
    if (r.analisados < r.videos && r.analisados > 0) {
      const f = r.videos / r.analisados;
      r.estimado = true;
      for (const k of ['converter', 'remux']) r[k] = Math.round(r[k] * f);
      for (const k of ['bytesOriginais', 'bytesMp4', 'segundos']) r[k] = Math.round(r[k] * f);
    }
    r.segundos = Math.round(r.segundos);
    return r;
  }

  /** Versão do plano para a janela: listas cortadas e sem os mapas internos. */
  static planoParaJanela(plano) {
    const { _local, _lidos, ...resto } = plano;
    return {
      ...resto,
      enviar: plano.enviar.slice(0, MAX_ITENS_PLANO),
      apagar: plano.apagar.slice(0, MAX_ITENS_PLANO),
      pastas: plano.pastas.slice(0, MAX_ITENS_PLANO),
      avisos: plano.avisos.slice(0, 50),
      errosLeitura: (plano.errosLeitura || []).slice(0, 50),
      cortado: plano.enviar.length > MAX_ITENS_PLANO || plano.apagar.length > MAX_ITENS_PLANO,
    };
  }

  // ---------- Sincronizar ----------
  /** Arranca em segundo plano. `confirmarApagar` autoriza apagar acima do limite de 10%. */
  iniciar(id, { confirmarApagar = false, automatico = false } = {}) {
    if (this.tarefa && this.tarefa.ativa) throw Object.assign(new Error('Já há uma sincronização a correr: «' + this.tarefa.nome + '».'), { code: 'EBUSY' });
    const par = this._par(id);
    const plano = this.comparar(id);
    if (!plano.lidoNoPc.ficheiros && plano.resumo.ficheirosRemotos) {
      throw Object.assign(new Error('Não encontrei ficheiros na pasta do PC (' + par.local + '). Por segurança, não sincronizo: confirma o caminho.'), { code: 'EINVAL' });
    }
    const t = {
      parId: par.id, nome: par.nome, modo: par.modo, automatico, ativa: true, fase: 'a enviar',
      pausada: false, cancelada: false, cancelarNoFim: false, esperaFloodAte: 0,
      ficheirosTotal: plano.enviar.length, ficheirosFeitos: 0, enviados: 0, ficheirosComErro: 0, bytesComErro: 0,
      motivoPausa: null, errosSeguidos: 0, ultimoErro: '',
      bytesTotal: plano.resumo.bytesEnviar, bytesFeitos: 0,
      apagarTotal: 0, apagados: 0, apagamentosAdiados: 0,
      atual: null, fila: plano.enviar.slice(), erros: [],
      inicio: Date.now(), fim: 0, velocidade: 0, _tempoPausa: 0, _pausaDesde: 0,
      conv: null, esperaConversao: false,
    };
    const op = normConversao(par.conversao);
    if (op.ativo && conversao.disponivel()) {
      // Os vídeos vão para o fim da fila: os outros ficheiros sobem enquanto o primeiro vídeo converte.
      const ehVideo = (x) => conversao.ehVideoPeloNome(x.origem || x.rel);
      const videos = t.fila.filter(ehVideo);
      if (videos.length) {
        t.fila = t.fila.filter((x) => !ehVideo(x)).concat(videos);
        for (const v of videos) v.conv = { estado: 'pendente' };
        t.conv = { opcoes: op, videos, total: videos.length, feitos: 0, convertidos: 0, falhados: 0, atual: null, ctl: null, avisos: [], pastas: new Set() };
      }
    }
    if (plano.apagar.length && plano.resumo.requerConfirmacao && !confirmarApagar) t.apagamentosAdiados = plano.apagar.length;
    else t.apagarTotal = plano.apagar.length;
    this.tarefa = t;
    this.log(`[Sincronizar] «${par.nome}» (${par.modo}): ${t.ficheirosTotal} ficheiro(s) a enviar, ${t.apagarTotal} a mover para a Reciclagem${t.apagamentosAdiados ? `, ${t.apagamentosAdiados} adiado(s) à espera de confirmação` : ''}${t.conv ? `, ${t.conv.total} vídeo(s) a verificar para MP4` : ''}.`);
    this._correr(par, plano, t).catch((e) => {
      t.erros.push({ rel: '', erro: e.message });
      t.fase = 'erro'; t.ativa = false; t.fim = Date.now();
      this.log('[Sincronizar] Falhou:', e.stack || e.message);
    });
    return this.estadoTarefa();
  }

  async _esperarSePausada(t, par) {
    while (t.pausada && !t.cancelada) {
      // Pausa por a pasta do PC ter desaparecido (disco desligado): retoma sozinha quando ela voltar.
      if (t.motivoPausa && t.motivoPausa.tipo === 'origem' && par && Sincronizacao.origemAcessivel(par.local)) {
        this.log(`[Sincronizar] «${t.nome}»: a pasta ${par.local} voltou a estar acessível; a sincronização retoma.`);
        this.pausar(false);
        break;
      }
      await esperar(this.esperaOrigemMs || 300);
    }
  }

  /** A pasta do PC (ou o disco onde está) continua acessível? */
  static origemAcessivel(local) {
    try { return fs.statSync(local).isDirectory(); } catch { return false; }
  }

  /** Põe a tarefa em pausa com um motivo que o painel mostra (o ficheiro em curso fica à cabeça da fila). */
  _pausarPor(t, motivo) {
    if (!t.pausada) t._pausaDesde = Date.now();
    t.pausada = true;
    t.motivoPausa = motivo;
    this.log(`[Sincronizar] «${t.nome}» em pausa: ${motivo.texto}`);
  }

  /** Erro num ficheiro: se a pasta do PC desapareceu, pausa (não conta como erro). Devolve true se pausou. */
  _origemPerdida(t, par) {
    if (Sincronizacao.origemAcessivel(par.local)) return false;
    this._pausarPor(t, { tipo: 'origem', texto: `a pasta do PC ${par.local} deixou de estar acessível (disco desligado?). Retoma sozinha quando o disco voltar.` });
    return true;
  }

  /** Conta um erro de ficheiro; o mesmo erro muitas vezes seguidas pausa a tarefa. */
  _registarErro(t, rel, msg, bytes = 0) {
    t.erros.push({ rel, erro: msg });
    t.ficheirosComErro++;
    t.bytesComErro += bytes;
    const k = semCaminho(msg);
    t.errosSeguidos = t.ultimoErro === k ? t.errosSeguidos + 1 : 1;
    t.ultimoErro = k;
    if (t.errosSeguidos >= MAX_ERROS_SEGUIDOS) {
      t.errosSeguidos = 0;
      this._pausarPor(t, { tipo: 'erros', texto: `${MAX_ERROS_SEGUIDOS} ficheiros seguidos com o mesmo erro («${k}»). Resolve a causa e carrega em Retomar.` });
    }
  }

  /**
   * Converte os vídeos da fila para MP4, um de cada vez e no máximo CONVERSAO_A_FRENTE à frente do envio.
   * Por vídeo: converter (na «.teldra-conversao» do disco do original) → verificar (ffprobe, duração igual)
   * → mover para a pasta do original (se for para o guardar lá). O envio e a Reciclagem do original ficam
   * para o ciclo de envio. Qualquer falha antes do envio deixa o original como está (é enviado assim).
   */
  async _trabalhadorConversao(par, t, srv) {
    const c = t.conv;
    const op = c.opcoes;
    const tabela = this.dados.convertidos[par.id] || (this.dados.convertidos[par.id] = {});
    const reservados = new Set(); // nomes de MP4 já escolhidos nesta sincronização
    const alternativa = path.join((srv && srv.tmpDir) || require('os').tmpdir(), 'conversao-sincronizacao');
    for (const item of c.videos) {
      // No máximo N vídeos convertidos à espera de subir; em pausa não começa outro.
      while (!t.cancelada && !t.terminou && (t.pausada || c.videos.filter((x) => x.conv.estado === 'pronto').length >= CONVERSAO_A_FRENTE)) await esperar(this.esperaOrigemMs || 300);
      if (t.cancelada || t.terminou) break;
      if (item.conv.estado !== 'pendente') continue;
      const relOrig = item.origem || item.rel;
      const local = path.join(par.local, ...relOrig.split('/'));
      item.conv.estado = 'a converter';
      let tmpMp4 = null;
      try {
        const st0 = fs.statSync(local);
        const info = await this._sondarVideo(local, relOrig);
        if (!info || info.acao === 'nada') { item.conv = { estado: 'nada' }; c.feitos++; continue; }
        const prev = (info.estimativa && info.estimativa.bytes) || st0.size * 1.5;
        const tmp = conversao.pastaTemporariaPara(local, prev, alternativa);
        if (!tmp.noDiscoDoOriginal) {
          const aviso = `A conversão usa a pasta temporária do Teldra: ${tmp.motivo}.`;
          if (!c.avisos.includes(aviso)) { c.avisos.push(aviso); this.log(`[Sincronizar] ${aviso}`); }
        } else if (!c.pastas.has(tmp.pasta)) {
          c.pastas.add(tmp.pasta);
          if (!this.dados.pastasConversao.includes(tmp.pasta)) { this.dados.pastasConversao.push(tmp.pasta); this._guardar(); }
        }
        c.atual = { rel: relOrig, pct: 0, acao: info.acao, formato: info.formato || '' };
        c.ctl = new AbortController();
        tmpMp4 = await conversao.converter(local, info, {
          remux: info.acao === 'remux', pastaTmp: tmp.pasta, sinal: c.ctl.signal,
          onProgresso: (f) => { if (c.atual) c.atual.pct = Math.round(f * 100); },
        });
        const ver = await conversao.verificarMp4(tmpMp4, info.duracao);
        if (!ver.ok) throw new Error('o MP4 não passou na verificação: ' + ver.motivo);
        const relMp4 = item.origem ? item.rel : nomeMp4Livre(relOrig, (r) => reservados.has(r.toLowerCase()) || fs.existsSync(path.join(par.local, ...r.split('/'))));
        reservados.add(relMp4.toLowerCase());
        let ficheiro = tmpMp4;
        if (op.guardarAoLado) {
          ficheiro = conversao.moverFicheiro(tmpMp4, path.join(par.local, ...relMp4.split('/')));
          tmpMp4 = null;
          const stMp4 = fs.statSync(ficheiro);
          // Já na pasta: a tabela fica escrita agora (se a sincronização parar antes do envio, o original não volta a converter-se).
          tabela[chave(relOrig)] = { mp4: relMp4, size: st0.size, mtime: Math.floor(st0.mtimeMs), mp4Size: stMp4.size, mp4Mtime: Math.floor(stMp4.mtimeMs) };
          this._guardar();
        }
        item.conv = { estado: 'pronto', ficheiro, relMp4, temporario: !op.guardarAoLado, origLocal: local, relOrig, st0: { size: st0.size, mtime: Math.floor(st0.mtimeMs) }, acao: info.acao };
        c.convertidos++;
        this.log(`[Sincronizar] ${info.acao === 'remux' ? 'Contentor mudado para MP4' : 'Convertido para MP4'} (${info.motivo || info.formato}): ${relOrig} → ${relMp4}`);
      } catch (e) {
        if (tmpMp4) try { fs.rmSync(tmpMp4, { force: true }); } catch {}
        if (e.code === 'ECANCELED' || t.cancelada) { item.conv = { estado: 'pendente' }; break; }
        item.conv = { estado: 'falhou' };
        c.falhados++;
        const msg = `Não converti ${relOrig} (vai como está): ${e.message}`;
        c.avisos.push(msg);
        this.log(`[Sincronizar] ${msg}`);
      } finally {
        c.atual = null; c.ctl = null;
      }
      c.feitos++;
    }
  }

  async _correr(par, plano, t) {
    const { srv, caminho, b } = this._resolver(par);
    const memoria = this.dados.memoria[par.id] || (this.dados.memoria[par.id] = {});
    const destinoDe = (rel) => norm(caminho + '/' + rel);
    const pastasACriar = (plano.destinoExiste ? [] : [caminho]).concat(plano.pastas.map(destinoDe));
    if (pastasACriar.length) {
      t.fase = 'a criar pastas'; t.pastasTotal = pastasACriar.length; t.pastasFeitas = 0;
      if (typeof b.b.criarPastas === 'function') {
        // Telegram: todas de uma vez (uma só publicação do teledrive.folders.json).
        try { await b.b.criarPastas(pastasACriar, srv.index, (n) => { t.pastasFeitas = n; }); }
        catch (e) { t.erros.push({ rel: '', erro: 'Criar pastas: ' + e.message }); }
      } else {
        for (const p of pastasACriar) {
          if (t.cancelada) break;
          try { await b.b.criarPasta(p, srv.index); } catch (e) { if (e.code !== 'EEXIST') t.erros.push({ rel: p, erro: e.message }); }
          t.pastasFeitas++;
        }
      }
      t.fase = 'a enviar';
    }
    // Rótulo próprio (não começa por «enviando»): a caixa do canto mostra a sincronização numa só linha.
    const rotulo = 'sincronização';
    let guardadoEm = Date.now();
    const tabela = this.dados.convertidos[par.id] || (this.dados.convertidos[par.id] = {});
    const trabalhador = t.conv ? this._trabalhadorConversao(par, t, srv).catch((e) => this.log('[Sincronizar] Conversão parou:', e.message)) : null;
    try {
    while (t.fila.length && !t.cancelada) {
      // Cancelar pedido com um ficheiro a meio: agora que ele acabou (ou foi interrompido), cancela.
      if (t.cancelarNoFim) { t.cancelada = true; break; }
      await this._esperarSePausada(t, par);
      if (t.cancelada) break;
      const item = t.fila[0];
      // Vídeo ainda a converter: espera por ele (os outros ficheiros já subiram antes).
      if (item.conv && (item.conv.estado === 'pendente' || item.conv.estado === 'a converter')) {
        t.esperaConversao = true;
        while (!t.cancelada && !t.cancelarNoFim && !t.pausada && (item.conv.estado === 'pendente' || item.conv.estado === 'a converter')) await esperar(this.esperaOrigemMs || 300);
        t.esperaConversao = false;
        if (t.cancelarNoFim) { t.cancelada = true; break; }
        continue; // volta ao início do ciclo (pausa, cancelar, ou o vídeo já está pronto)
      }
      const pronto = item.conv && item.conv.estado === 'pronto' ? item.conv : null;
      // Ficheiro no PC e destino no disco: o MP4, se converteu; senão o próprio ficheiro (num vídeo convertido
      // antes cujo MP4 desapareceu do disco, o original, se agora não houver conversão).
      const relLocal = item.origem || item.rel;
      const relDestino = pronto ? pronto.relMp4 : relLocal;
      const local = pronto ? pronto.ficheiro : path.join(par.local, ...relLocal.split('/'));
      let st;
      try { st = fs.statSync(local); } catch (e) {
        if (this._origemPerdida(t, par)) continue; // disco do PC desligado: fica na fila
        this._registarErro(t, item.rel, 'Desapareceu do PC: ' + e.message, item.bytes);
        t.fila.shift(); t.ficheirosFeitos++; t.bytesFeitos += item.bytes; continue;
      }
      if (st.size !== item.bytes) { t.bytesTotal += st.size - item.bytes; item.bytes = st.size; }
      t.atual = { rel: relDestino, bytes: item.bytes, feitos: 0 };
      const base = t.bytesFeitos;
      const tr = srv._track(rotulo, baseOf(relDestino), item.bytes);
      let ok = false, interrompido = false;
      for (let tentativa = 1; tentativa <= MAX_TENTATIVAS_FLOOD && !t.cancelada; tentativa++) {
        try {
          await b.b.uploadArquivo({
            caminhoLocal: local, caminhoDrive: destinoDe(relDestino), index: srv.index,
            onProgress: (feito, total) => {
              // «Pausar já» ou «Cancelar já»: interrompe o envio a meio (o Telegram descarta o que já subiu).
              if (t.interromper) throw Object.assign(new Error('Envio interrompido'), { code: 'ECANCELED' });
              const frac = total > 0 ? Math.min(1, feito / total) : 0;
              t.atual.feitos = Math.round(frac * item.bytes);
              t.bytesFeitos = base + t.atual.feitos;
              tr.done = feito; tr.total = total || item.bytes;
              srv.onActivity();
            },
          });
          ok = true;
          break;
        } catch (e) {
          if (e.code === 'ECANCELED' || t.interromper) { interrompido = true; break; }
          if (ehErroFlood(e) && tentativa < MAX_TENTATIVAS_FLOOD) {
            const fs0 = srv.storage && srv.storage.floodState;
            const ate = Math.max((fs0 && fs0.cooldownUntil) || 0, Date.now() + this.esperaFloodMinMs);
            t.esperaFloodAte = ate;
            t.bytesFeitos = base;
            this.log(`[Sincronizar] FloodWait: pausa até ${new Date(ate).toLocaleTimeString('pt-PT')} e retoma sozinho.`);
            while (Date.now() < t.esperaFloodAte && !t.cancelada && !t.cancelarNoFim) await esperar(500);
            t.esperaFloodAte = 0;
            continue;
          }
          // A pasta do PC desapareceu a meio do envio (disco desligado): não é erro do ficheiro.
          if (this._origemPerdida(t, par)) { interrompido = true; break; }
          this._registarErro(t, item.rel, e.message, item.bytes);
          break;
        }
      }
      srv._untrack(tr);
      t.atual = null;
      if (t.cancelada && !ok) { t.bytesFeitos = base; break; }
      if (interrompido) {
        // Fica à cabeça da fila e recomeça do zero ao retomar.
        t.interromper = false;
        t.bytesFeitos = base;
        if (item.bytes !== st.size) item.bytes = st.size;
        this.log(`[Sincronizar] Envio de ${item.rel} interrompido; recomeça do zero ao retomar.`);
        continue;
      }
      t.fila.shift();
      t.ficheirosFeitos++;
      t.bytesFeitos = base + item.bytes;
      if (ok) {
        t.enviados++;
        t.errosSeguidos = 0; t.ultimoErro = '';
        memoria[chave(relDestino)] = { size: st.size, mtime: Math.floor(st.mtimeMs) };
        if (pronto) await this._depoisDoEnvioConvertido(par, t, pronto, st, tabela);
        else if (item.origem) delete tabela[chave(item.origem)]; // foi o original: deixa de valer pelo MP4
        if (Date.now() - guardadoEm > 15000) { this._guardar(); guardadoEm = Date.now(); }
      }
      if (t.cancelarNoFim) { t.cancelada = true; break; }
    }
    } finally {
      // Fim (ou cancelado): para a conversão em curso e apaga o que ficou na pasta temporária.
      if (t.conv) {
        t.terminou = true;
        if (t.conv.ctl) try { t.conv.ctl.abort(); } catch {}
        if (trabalhador) await trabalhador;
        for (const v of t.conv.videos) if (v.conv && v.conv.estado === 'pronto' && v.conv.temporario) try { fs.rmSync(v.conv.ficheiro, { force: true }); } catch {}
        for (const p of t.conv.pastas) conversao.limparPastaConversao(p);
        const ficam = this.dados.pastasConversao.filter((p) => fs.existsSync(p));
        this.dados.pastasConversao = ficam;
        t.esperaConversao = false;
      }
    }
    if (t.cancelarNoFim) t.cancelada = true;
    t.atual = null;
    // A tabela de vídeos convertidos esquece os originais que já não estão no PC.
    if (plano._lidos) for (const k of Object.keys(tabela)) if (!plano._lidos.has(k)) delete tabela[k];
    // Ficheiros que já estavam iguais entram na memória (para a próxima comparação ser exata).
    for (const [k, l] of plano._local) {
      if (l.tipo === 'file' && l.size && !memoria[k] && !plano.enviar.some((x) => chave(x.rel) === k)) memoria[k] = { size: l.size, mtime: l.mtime };
    }
    if (!t.cancelada && t.apagarTotal) {
      t.fase = 'a mover para a Reciclagem';
      for (const it of plano.apagar) {
        await this._esperarSePausada(t, par);
        if (t.cancelada) break;
        try { await b.b.apagar(destinoDe(it.rel), { lixo: true, index: srv.index }); t.apagados++; }
        catch (e) { if (e.code !== 'ENOENT') t.erros.push({ rel: it.rel, erro: e.message }); else t.apagados++; }
        const k = chave(it.rel);
        for (const m of Object.keys(memoria)) if (m === k || m.startsWith(k + '/')) delete memoria[m];
      }
    }
    // Esquece o que já não existe no PC.
    for (const m of Object.keys(memoria)) if (!plano._local.has(m)) delete memoria[m];
    t.fase = t.cancelada ? 'cancelada' : (t.erros.length ? 'concluída com erros' : 'concluída');
    t.ativa = false;
    t.fim = Date.now();
    par.ultimo = {
      quando: t.fim, fase: t.fase, enviados: t.enviados, bytes: t.bytesFeitos, apagados: t.apagados,
      apagamentosAdiados: t.apagamentosAdiados, erros: t.erros.length,
    };
    this._guardar();
    this.log(`[Sincronizar] «${par.nome}» ${t.fase}: ${t.enviados}/${t.ficheirosTotal} enviados${t.ficheirosComErro ? `, ${t.ficheirosComErro} ficheiro(s) com erro` : ''}${t.fila.length ? `, ${t.fila.length} por enviar` : ''}, ${t.apagados} para a Reciclagem, ${t.erros.length} erro(s).`);
  }

  /** MP4 enviado: regista-o na tabela, apaga o temporário e, se for essa a escolha, manda o original para a Reciclagem do PC. */
  async _depoisDoEnvioConvertido(par, t, pronto, st, tabela) {
    const kOrig = chave(pronto.relOrig);
    if (pronto.temporario) {
      tabela[kOrig] = { mp4: pronto.relMp4, size: pronto.st0.size, mtime: pronto.st0.mtime, mp4Size: st.size, mp4Mtime: Math.floor(st.mtimeMs) };
      try { fs.rmSync(pronto.ficheiro, { force: true }); } catch {}
    }
    pronto.estado = 'enviado';
    if (t.conv && t.conv.opcoes.original === 'reciclar' && !pronto.temporario) {
      try {
        await conversao.paraReciclagemDoPc(pronto.origLocal);
        delete tabela[kOrig];
        this.log(`[Sincronizar] Original na Reciclagem do PC: ${pronto.relOrig}`);
      } catch (e) {
        const msg = `O original ficou na pasta (não foi para a Reciclagem): ${pronto.relOrig}: ${e.message}`;
        t.conv.avisos.push(msg);
        this.log(`[Sincronizar] ${msg}`);
      }
    }
    this._guardar();
  }

  pausar(pausada) {
    const t = this.tarefa;
    if (!t || !t.ativa) return this.estadoTarefa();
    if (pausada && !t.pausada) t._pausaDesde = Date.now();
    if (!pausada && t.pausada && t._pausaDesde) { t._tempoPausa += Date.now() - t._pausaDesde; t._pausaDesde = 0; }
    t.pausada = !!pausada;
    if (!pausada) { t.interromper = false; t.motivoPausa = null; }
    return this.estadoTarefa();
  }
  /**
   * Cancelar, como a pausa: com um ficheiro a meio, espera que ele acabe de subir e só então para
   * («A cancelar…»). Sem ficheiro a meio (ou com imediato, «Cancelar já»), para logo e descarta o envio em curso.
   */
  cancelar(imediato) {
    const t = this.tarefa;
    if (!t || !t.ativa) return this.estadoTarefa();
    if (t.pausada && t._pausaDesde) { t._tempoPausa += Date.now() - t._pausaDesde; t._pausaDesde = 0; }
    t.pausada = false;
    if (imediato || !t.atual || t.esperaFloodAte) {
      t.cancelada = true; t.esperaFloodAte = 0; t.interromper = !!t.atual;
      if (t.conv && t.conv.ctl) try { t.conv.ctl.abort(); } catch {}
    } else {
      t.cancelarNoFim = true;
    }
    return this.estadoTarefa();
  }
  /** Desiste do cancelamento pedido enquanto o ficheiro em curso ainda sobe. */
  naoCancelar() {
    const t = this.tarefa;
    if (t && t.ativa && t.cancelarNoFim && !t.cancelada) t.cancelarNoFim = false;
    return this.estadoTarefa();
  }
  /** Em pausa, sem esperar pelo fim do ficheiro em curso: interrompe-o (recomeça do zero ao retomar). */
  interromperAgora() {
    const t = this.tarefa;
    if (t && t.ativa && t.pausada && t.atual) t.interromper = true;
    return this.estadoTarefa();
  }

  estadoTarefa() {
    const t = this.tarefa;
    if (!t) return null;
    const agora = t.fim || Date.now();
    const decorrido = Math.max(1, agora - t.inicio - t._tempoPausa - (t._pausaDesde ? agora - t._pausaDesde : 0));
    // Os ficheiros com erro não contam como enviados: nem na percentagem, nem na velocidade.
    const bytesEnviados = Math.max(0, t.bytesFeitos - (t.bytesComErro || 0));
    const velocidade = bytesEnviados / (decorrido / 1000);
    const falta = Math.max(0, t.bytesTotal - t.bytesFeitos);
    const pct = t.bytesTotal > 0 ? Math.min(100, (bytesEnviados / t.bytesTotal) * 100)
      : (t.ficheirosTotal ? (Math.max(0, t.ficheirosFeitos - (t.ficheirosComErro || 0)) / t.ficheirosTotal) * 100 : 100);
    return {
      parId: t.parId, nome: t.nome, modo: t.modo, ativa: t.ativa, fase: t.fase, pausada: t.pausada, automatico: t.automatico,
      ficheirosTotal: t.ficheirosTotal, ficheirosFeitos: t.ficheirosFeitos, enviados: t.enviados || 0, ficheirosComErro: t.ficheirosComErro || 0,
      porEnviar: t.fila.length, bytesComErro: t.bytesComErro || 0, motivoPausa: t.pausada && t.motivoPausa ? t.motivoPausa : null, bytesTotal: t.bytesTotal, bytesFeitos: t.bytesFeitos,
      pastasTotal: t.pastasTotal || 0, pastasFeitas: t.pastasFeitas || 0,
      apagarTotal: t.apagarTotal, apagados: t.apagados, apagamentosAdiados: t.apagamentosAdiados,
      atual: t.atual, aPausar: !!(t.pausada && t.atual), aInterromper: !!t.interromper,
      aCancelar: !!((t.cancelarNoFim || t.cancelada) && t.atual), cancelarJa: !!(t.cancelada && t.interromper), percentagem: Math.round(pct * 10) / 10,
      velocidade: Math.round(velocidade), segundosRestantes: velocidade > 0 && t.ativa ? Math.round(falta / velocidade) : null,
      esperaFloodSeg: t.esperaFloodAte ? Math.max(0, Math.ceil((t.esperaFloodAte - Date.now()) / 1000)) : 0,
      erros: t.erros.slice(-30), totalErros: t.erros.length, errosResumo: resumirErros(t.erros), inicio: t.inicio, fim: t.fim,
      conversao: t.conv ? {
        total: t.conv.total, feitos: t.conv.feitos, convertidos: t.conv.convertidos, falhados: t.conv.falhados,
        atual: t.conv.atual ? { rel: t.conv.atual.rel, pct: t.conv.atual.pct, acao: t.conv.atual.acao, formato: t.conv.atual.formato } : null,
        aEsperar: !!t.esperaConversao, avisos: t.conv.avisos.slice(-5), formato: conversao.FORMATO_NATIVO,
      } : null,
    };
  }

  /** Ficheiros que ainda faltam enviar (para o panorama de envios do painel). */
  listarFila() {
    const t = this.tarefa;
    if (!t || !t.ativa) return [];
    const par = this.dados.pares.find((x) => x.id === t.parId);
    return t.fila.map((x) => ({ nome: baseOf(x.rel), caminho: par ? norm(par.destino + '/' + x.rel) : x.rel, bytes: x.bytes, origem: 'sincronizacao', par: t.nome }));
  }

  // ---------- Agendamento ----------
  iniciarAgendamento(intervaloVerificacaoMs = 60000) {
    this.pararAgendamento();
    this._agenda = setInterval(() => this._verificarAgenda(), intervaloVerificacaoMs);
    if (this._agenda.unref) this._agenda.unref();
  }
  pararAgendamento() { if (this._agenda) clearInterval(this._agenda); this._agenda = null; }
  _verificarAgenda(agora = Date.now()) {
    if (this.tarefa && this.tarefa.ativa) return null;
    for (const p of this.dados.pares) {
      if (!p.intervaloMin) continue;
      const ultima = (p.ultimo && p.ultimo.quando) || p.criado || 0;
      if (agora - ultima < p.intervaloMin * 60000) continue;
      try { return this.iniciar(p.id, { automatico: true }); }
      catch (e) {
        p.ultimo = { quando: agora, fase: 'não correu', erroMsg: e.message, enviados: 0, bytes: 0, apagados: 0, erros: 1 };
        this._guardar();
        this.log(`[Sincronizar] «${p.nome}» agendada não correu: ${e.message}`);
      }
    }
    return null;
  }

  // ---------- Escolher pasta (janela nativa do sistema) ----------
  escolherPasta() {
    return new Promise((resolve) => {
      const fim = (err, out) => resolve({ caminho: err ? '' : String(out || '').trim().split(/\r?\n/).pop() || '' });
      if (process.platform === 'win32') {
        // O Windows não deixa um processo em segundo plano roubar o foco: a janela de pastas abria atrás
        // do painel. Cria-se um formulário dono, sempre por cima, e força-se o primeiro plano (tecla Alt
        // simulada + SetForegroundWindow) antes de mostrar a janela. Só ASCII (PowerShell 5.1).
        const ps = [
          'Add-Type -AssemblyName System.Windows.Forms',
          'Add-Type -Namespace TeldraW -Name U -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);\'',
          '$f = New-Object System.Windows.Forms.Form',
          '$f.TopMost = $true; $f.ShowInTaskbar = $false; $f.FormBorderStyle = "None"; $f.Opacity = 0',
          '$f.StartPosition = "CenterScreen"; $f.Size = New-Object System.Drawing.Size(1,1)',
          '$f.Show()',
          '[TeldraW.U]::keybd_event(0x12, 0, 0, [System.UIntPtr]::Zero); [TeldraW.U]::keybd_event(0x12, 0, 2, [System.UIntPtr]::Zero)',
          '[void][TeldraW.U]::SetForegroundWindow($f.Handle); $f.Activate()',
          '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
          '$d.Description = "Pasta do PC a sincronizar"; $d.ShowNewFolderButton = $true',
          '$r = $d.ShowDialog($f); $f.Close()',
          'if ($r -eq "OK") { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }',
        ].join('\n');
        const codificado = Buffer.from(ps, 'utf16le').toString('base64');
        execFile('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', codificado], { windowsHide: true, timeout: 600000 }, fim);
      } else {
        execFile('zenity', ['--file-selection', '--directory', '--title=Pasta do PC a sincronizar'], { timeout: 600000 }, (e, out) => {
          if (e && e.code === 'ENOENT') return execFile('kdialog', ['--getexistingdirectory', process.env.HOME || '/'], { timeout: 600000 }, fim);
          fim(e, out);
        });
      }
    });
  }

  // ---------- API HTTP (/_api/sincronizar-pastas*) ----------
  async tratarPedido(req, res, p, srv) {
    const corpo = async () => { try { return JSON.parse((await srv._readBody(req)) || '{}'); } catch { return {}; } };
    const base = '/_api/sincronizar-pastas';
    if (p === base && req.method === 'GET') {
      return srv._json(res, 200, { pares: this.listarPares(), tarefa: this.estadoTarefa(), exclusoesPadrao: EXCLUSOES_PADRAO });
    }
    if (p === base + '/estado' && req.method === 'GET') return srv._json(res, 200, { tarefa: this.estadoTarefa() });
    if (req.method !== 'POST') return srv._json(res, 405, { error: 'Método não suportado.' });
    const b = await corpo();
    if (p === base + '/guardar') return srv._json(res, 200, { ok: true, par: this.guardarPar(b) });
    if (p === base + '/apagar') return srv._json(res, 200, this.apagarPar(String(b.id || '')));
    if (p === base + '/conversao') return srv._json(res, 200, { ok: true, par: this.definirConversao(String(b.id || ''), b.conversao || {}) });
    if (p === base + '/comparar') {
      const completo = this.comparar(String(b.id || ''));
      completo.conversao = await this.analisarVideos(this._par(completo.parId), completo).catch((e) => { this.log('[Sincronizar] Análise dos vídeos falhou:', e.message); return null; });
      const plano = Sincronizacao.planoParaJanela(completo);
      if (!plano.lidoNoPc.ficheiros) plano.sugestoes = await sugestoesPastaEspecial(this._par(plano.parId).local).catch(() => []);
      return srv._json(res, 200, { ok: true, plano });
    }
    if (p === base + '/mudar-pasta') {
      const par = this._par(String(b.id || ''));
      return srv._json(res, 200, { ok: true, par: this.guardarPar({ ...par, local: String(b.local || '') }) });
    }
    if (p === base + '/iniciar') return srv._json(res, 200, { ok: true, tarefa: this.iniciar(String(b.id || ''), { confirmarApagar: !!b.confirmarApagar }) });
    if (p === base + '/pausar') return srv._json(res, 200, { ok: true, tarefa: this.pausar(!!b.pausada) });
    if (p === base + '/interromper') return srv._json(res, 200, { ok: true, tarefa: this.interromperAgora() });
    if (p === base + '/cancelar') return srv._json(res, 200, { ok: true, tarefa: this.cancelar(!!b.imediato) });
    if (p === base + '/nao-cancelar') return srv._json(res, 200, { ok: true, tarefa: this.naoCancelar() });
    if (p === base + '/escolher-pasta') return srv._json(res, 200, await this.escolherPasta());
    return srv._json(res, 404, { error: 'Endpoint não encontrado' });
  }
}

module.exports = { Sincronizacao, calcularPlano, criarFiltro, sugestoesPastaEspecial, lerPastaLocal, lerPastaRemota, aplicarConvertidos, normConversao, nomeMp4Livre, EXCLUSOES_PADRAO, LIMITE_APAGAR };
