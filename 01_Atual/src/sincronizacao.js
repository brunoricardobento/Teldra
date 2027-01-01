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
const { ehProtegido, limparCaminho } = require('./teledrive');
const conversao = require('./conversao-video');

const EXCLUSOES_PADRAO = ['Thumbs.db', 'desktop.ini', '.DS_Store', '~$*', '*.tmp', '.~lock.*'];
const LIMITE_APAGAR = 0.10;      // acima de 10% dos ficheiros do disco, pede confirmação
const FOLGA_MTIME_MS = 2000;     // FAT/exFAT guardam a data com 2 s de resolução
const MAX_TENTATIVAS_FLOOD = 6;
const MAX_ERROS_SEGUIDOS = 10;   // o mesmo erro 10 vezes seguidas: pausa em vez de marcar o resto com erro
const MAX_ITENS_PLANO = 400;     // itens mostrados na pré-visualização
// Verificações (ffprobe) guardadas entre arranques. Subir VERSAO_SONDAS se mudar a regra do que é compatível.
const VERSAO_SONDAS = 1;
const MAX_SONDAS = 50000;
const CONVERSAO_A_FRENTE = 2;    // MP4 temporários à espera de envio, no máximo (sem «guardar na pasta do original»)
const MIN_LIVRE_GB = 20;         // por omissão, a conversão pausa com menos de 20 GB livres no disco do original
const ORCAMENTO_ANALISE_MS = 20000; // na comparação, o ffprobe corre no máximo 20 s (o resto estima-se pela amostra)

// Compara-se pelo nome com que o ficheiro fica no disco: « Season 1» no PC é «Season 1» no Telegram.
const chave = (rel) => limparCaminho(rel).toLowerCase();
// Pastas e ficheiros do sistema (Reciclagem, restauro, verificação do disco, memória virtual…): nunca se sincronizam,
// em qualquer nível. Caso real de 13/12: a raiz D:\ enviou a $RECYCLE.BIN (que nem aparecia na árvore das subpastas).
const NOMES_SISTEMA = /^(\$RECYCLE\.BIN|RECYCLER|RECYCLED|System Volume Information|found\.\d{3}|\$WINDOWS\.~BT|\$WINDOWS\.~WS|\$WinREAgent|\$SysReset|\$GetCurrent|\$Windows\.~Q|Config\.Msi|\.Trash-\d+|\.Trashes|\.Spotlight-V100|\.fseventsd|\.TemporaryItems|lost\+found|pagefile\.sys|hiberfil\.sys|swapfile\.sys|DumpStack\.log(\.tmp)?)$/i;
const ehDoSistema = (nome) => NOMES_SISTEMA.test(String(nome || ''));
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
  const repetidos = []; // dois nomes do PC que no disco seriam o mesmo: só o primeiro conta
  const contagem = { ficheiros: 0, pastas: 0, atalhos: 0, excluidos: 0, ignorados: [] };
  const pilha = [''];
  while (pilha.length) {
    const relPasta = pilha.pop();
    let ents;
    try { ents = fs.readdirSync(path.join(raiz, relPasta), { withFileTypes: true }); }
    catch (e) { erros.push({ rel: relPasta || '/', erro: e.message }); continue; }
    for (const d of ents) {
      if (conversao.ehPastaDoTeldra(d.name)) continue; // pastas do Teldra: nunca se sincronizam
      if (ehDoSistema(d.name)) continue; // Reciclagem, System Volume Information, found.000…
      const rel = relPasta ? relPasta + '/' + d.name : d.name;
      const regra = excluido(rel);
      if (regra) { contagem.excluidos++; if (contagem.ignorados.length < MAX_ITENS_PLANO) contagem.ignorados.push({ rel, regra }); continue; }
      const completo = path.join(raiz, rel);
      let ehPasta = d.isDirectory(), ehFicheiro = d.isFile();
      if (!ehPasta && !ehFicheiro) {
        try {
          const ls = fs.lstatSync(completo);
          if (ls.isSymbolicLink()) { contagem.atalhos++; if (contagem.ignorados.length < MAX_ITENS_PLANO) contagem.ignorados.push({ rel, regra: 'atalho' }); continue; }
          ehPasta = ls.isDirectory(); ehFicheiro = ls.isFile();
        } catch (e) { erros.push({ rel, erro: e.message }); continue; }
      }
      if (ehPasta) { contagem.pastas++; out.set(chave(rel), { rel, tipo: 'dir' }); pilha.push(rel); continue; }
      if (!ehFicheiro) continue;
      try {
        const st = fs.statSync(completo);
        contagem.ficheiros++;
        const igual = out.get(chave(rel));
        if (igual) { repetidos.push({ rel, aviso: `No Teldra ficava com o mesmo nome que «${igual.rel}»: não é enviado. Muda o nome de um dos dois.` }); continue; }
        out.set(chave(rel), { rel, tipo: 'file', size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch (e) { erros.push({ rel, erro: e.message }); }
    }
  }
  return { itens: out, erros, contagem, repetidos };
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
      const ent = { rel, tipo: 'file', size: n.size || 0, mtime: n.mtime || 0 };
      if (n.incompleto) ent.incompleto = true; // faltam partes no canal: tem de ser enviado outra vez
      out.set(chave(rel), ent);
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
  const iguaisLista = [], vaziosLista = [];
  for (const [k, l] of local) {
    const r = remoto.get(k);
    if (l.tipo === 'dir') {
      if (!r) pastas.push(l.rel);
      else if (r.tipo !== 'dir') avisos.push({ rel: l.rel, aviso: 'No PC é pasta e no disco é ficheiro: fica como está.' });
      continue;
    }
    if (!l.size) { vazios++; if (vaziosLista.length < MAX_ITENS_PLANO) vaziosLista.push(l.rel); continue; }
    if (r && r.tipo === 'dir') { avisos.push({ rel: l.rel, aviso: 'No PC é ficheiro e no disco é pasta: fica como está.' }); continue; }
    const extra = l.origem ? { origem: l.origem } : {};
    if (!r) { enviar.push({ rel: l.rel, bytes: l.size, motivo: 'novo', ...extra }); continue; }
    const m = memoria[k];
    let alterado = r.size !== l.size || !!r.incompleto;
    if (!alterado) {
      if (m) alterado = m.size !== l.size || Math.abs((m.mtime || 0) - l.mtime) > FOLGA_MTIME_MS;
      else alterado = l.mtime > (r.mtime || 0) + FOLGA_MTIME_MS;
    }
    // Alterado: leva também o tamanho e a data dos dois lados, para a janela mostrar o que mudou.
    if (alterado) enviar.push({ rel: l.rel, bytes: l.size, motivo: 'alterado', pcMtime: l.mtime || 0, discoBytes: r.size || 0, discoMtime: r.mtime || 0, ...(r.incompleto ? { incompleto: true } : {}), ...extra });
    else { iguais++; if (iguaisLista.length < MAX_ITENS_PLANO) iguaisLista.push({ rel: l.rel, bytes: l.size }); }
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
    modo, enviar, pastas, apagar, avisos, iguaisLista, vaziosLista,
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
/**
 * Pastas de DVD nativo (VIDEO_TS, ou qualquer pasta com .IFO): os .VOB precisam dos .IFO/.BUP e dos menus para
 * tocar num leitor de DVD, e partidos em 1 GB não convertem bem para MP4. Nunca se convertem: sobem como estão.
 * Caso real (17/12): DVDs de karaoke em X:\Música convertidos e alguns .VOB dados como «com erro».
 */
function pastasDvd(lidos) {
  const out = new Set();
  for (const x of lidos.values()) {
    if (!x || x.tipo !== 'file') continue;
    const i = x.rel.lastIndexOf('/');
    const dir = i < 0 ? '' : x.rel.slice(0, i);
    const base = dir.slice(dir.lastIndexOf('/') + 1).toLowerCase();
    if (base === 'video_ts' || /\.ifo$/i.test(x.rel)) out.add(chave(dir));
  }
  return out;
}
function naPastaDvd(rel, dvd) {
  if (!dvd || !dvd.size) return false;
  const i = String(rel).lastIndexOf('/');
  return dvd.has(chave(i < 0 ? '' : rel.slice(0, i)));
}

function aplicarConvertidos(local, tabela = {}, dvd = null) {
  const out = new Map(local);
  let ignorados = 0;
  for (const [kOrig, ent] of Object.entries(tabela || {})) {
    const l = out.get(kOrig);
    if (l && naPastaDvd(l.rel, dvd)) continue; // DVD nativo: o original volta a contar, mesmo que já tenha sido convertido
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
  // «Só converter»: converte os vídeos da pasta para MP4 (ao lado do original) e não envia nada.
  const soConverter = ativo && guardarAoLado && !!(c && c.soConverter);
  // A conversão pausa sozinha com menos do que isto livre no disco do original.
  const minLivreGB = Math.max(1, Math.min(10000, Math.round(Number(c && c.minLivreGB) || MIN_LIVRE_GB)));
  // Vídeo que não converte (MP4 chumbado na verificação, ffmpeg falhou): por omissão não sobe e fica na lista
  // «Vídeos com erro» (pedido do Bruno de 13/12: eram filmes estragados que depois tinha de procurar no Telegram).
  const seFalhar = c && c.seFalhar === 'enviar' ? 'enviar' : 'nao-enviar';
  return { ativo, guardarAoLado, original, soConverter, minLivreGB, seFalhar };
}

/** Caminho relativo livre para o MP4 ao lado do original: «X.mp4», ou «X (MP4).mp4» se esse nome já existir. */
function nomeMp4Livre(relOrig, existe) {
  const semExt = relOrig.replace(/\.[^./]+$/, '');
  const cands = [semExt + '.mp4', semExt + ' (MP4).mp4'];
  for (let i = 2; i < 100; i++) cands.push(semExt + ` (MP4 ${i}).mp4`);
  return cands.find((c) => c.toLowerCase() !== relOrig.toLowerCase() && !existe(c)) || cands[cands.length - 1];
}

/** Normaliza a lista de subpastas desmarcadas (caminhos relativos com «/», sem repetidos nem os que já estão dentro de outra). */
function normPastasExcluidas(lista) {
  const limpos = [...new Set((Array.isArray(lista) ? lista : []).map((x) => String(x || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim())
    .filter((x) => x && !x.split('/').some((p) => p === '..' || p === '.')))].slice(0, 2000);
  const k = (x) => x.toLowerCase();
  return limpos.filter((x) => !limpos.some((y) => y !== x && k(x).startsWith(k(y) + '/'))).sort((a, b) => a.localeCompare(b));
}

/** Junta ao filtro das exclusões as subpastas desmarcadas: ficam de fora do envio e, no Espelho, da Reciclagem. */
function filtroComPastas(excluido, pastas) {
  const set = new Set((pastas || []).map(chave));
  if (!set.size) return excluido;
  return (rel) => excluido(rel) || (set.has(chave(rel)) ? 'pasta desmarcada' : null);
}

/**
 * Subpastas diretas de [raiz]/[rel], para a árvore de escolha. Conta ficheiros e bytes de cada uma com um
 * orçamento de tempo (pastas enormes: «completo: false», o painel mostra «…»).
 */
function listarSubpastas(raiz, rel = '', orcamentoMs = 2500) {
  const base = path.join(raiz, ...String(rel || '').split('/').filter(Boolean));
  let ents;
  try { ents = fs.readdirSync(base, { withFileTypes: true }); } catch (e) { throw Object.assign(new Error(`Não consegui ler a pasta: ${base}`), { code: 'ENOENT' }); }
  const out = [];
  const pastas = ents.filter((x) => x.isDirectory() && !conversao.ehPastaDoTeldra(x.name) && !ehDoSistema(x.name)).sort((a, b) => a.name.localeCompare(b.name));
  // Cada subpasta tem a sua parte do tempo (uma pasta enorme não deixa as outras sem contagem).
  const porPasta = Math.max(30, orcamentoMs / Math.max(1, pastas.length));
  for (const d of pastas) {
    const r = { nome: d.name, rel: rel ? rel + '/' + d.name : d.name, ficheiros: 0, bytes: 0, temSubpastas: false, completo: true };
    try { r.temSubpastas = fs.readdirSync(path.join(base, d.name), { withFileTypes: true }).some((x) => x.isDirectory()); } catch {}
    const ate = Date.now() + porPasta;
    const pilha = [path.join(base, d.name)];
    while (pilha.length) {
      if (Date.now() > ate) { r.completo = false; break; }
      const atual = pilha.pop();
      let fs2; try { fs2 = fs.readdirSync(atual, { withFileTypes: true }); } catch { continue; }
      for (const x of fs2) {
        if (x.isDirectory()) pilha.push(path.join(atual, x.name));
        else if (x.isFile()) { r.ficheiros++; try { r.bytes += fs.statSync(path.join(atual, x.name)).size; } catch {} }
      }
    }
    out.push(r);
  }
  return out;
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
  constructor({ ficheiro, servidorDe, discosAbertos, log, esperaFloodMinMs = 30000 }) {
    this.discosAbertos = discosAbertos || null;
    this.ficheiro = ficheiro;
    this.esperaFloodMinMs = esperaFloodMinMs;
    this.servidorDe = servidorDe;
    this.log = log || (() => {});
    this.dados = { pares: [], memoria: {}, convertidos: {}, pastasConversao: [], comErro: {} };
    // Uma tarefa por sincronização: várias podem correr ao mesmo tempo (pedido do Bruno, 15/12). Os envios passam
    // todos pelo mesmo cliente do Telegram, por isso os Limites de Taxa e o anti-FloodWait valem para a soma.
    this.tarefas = new Map();
    this._ultimaTarefa = null;
    this._filaConversao = Promise.resolve(); // uma conversão de cada vez no PC, seja de que sincronização for
    this._agenda = null;
    this._sondas = new Map(); // ffprobe dos vídeos (caminho|tamanho|data → info), para não repetir
    // Guardado em disco (pedido do Bruno, 16/12): ao reiniciar o Teldra, os vídeos já verificados não se verificam outra vez.
    this._ficheiroSondas = ficheiro ? path.join(path.dirname(ficheiro), 'sondas-video.json') : null;
    this._carregarSondas();
    this._carregar();
    this._limparPastasConversao();
    setTimeout(() => this._limparComErroVazias(), 5000).unref?.();
  }

  /**
   * Pastas vazias em <raiz>/.teldra-with-errors (de MP4 que já saíram, também à mão) não se acumulam.
   * Antes disso, as pastas com os nomes antigos em português (.teldra-com-erro, .teldra-conversao,
   * «Teldra - originais convertidos») passam para os nomes novos, e os caminhos guardados acompanham.
   */
  _limparComErroVazias(pares = this.dados.pares) {
    const raizes = new Set();
    for (const p of pares) { try { if (fs.existsSync(p.local)) { const r = conversao.raizDoDisco(path.join(p.local, 'x')); if (r) raizes.add(r); } } catch {} }
    let migrou = 0;
    for (const r of raizes) { try { migrou += conversao.migrarPastasAntigas(r); } catch (e) { this.log('[Sincronizar] Não consegui mudar o nome das pastas antigas em', r + ':', e.message); } }
    if (migrou) this._migrarCaminhosGuardados();
    for (const r of raizes) conversao.limparComErroVazias(r);
  }
  /** MP4 com erro guardados com o caminho antigo (.teldra-com-erro): passam para o caminho novo, se lá estiverem. */
  _migrarCaminhosGuardados() {
    let mudou = false;
    for (const porPar of Object.values(this.dados.comErro || {})) {
      for (const ent of Object.values(porPar || {})) {
        if (!ent || !ent.mp4Erro) continue;
        const novo = conversao.caminhoMigrado(ent.mp4Erro);
        if (novo !== ent.mp4Erro && !fs.existsSync(ent.mp4Erro) && fs.existsSync(novo)) { ent.mp4Erro = novo; mudou = true; }
      }
    }
    if (mudou) this._guardar();
  }
  /** Arranque: esvazia as pastas «.teldra-converting» que ficaram de uma sessão anterior (as dos discos ligados). */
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
        comErro: d.comErro && typeof d.comErro === 'object' ? d.comErro : {},
        comErroImportado: !!d.comErroImportado,
      };
      // Registos de antes de 29/12: as chaves guardavam os nomes do PC com os espaços das pontas.
      for (const s of ['memoria', 'convertidos', 'comErro']) {
        for (const reg of Object.values(this.dados[s])) {
          for (const k of Object.keys(reg || {})) { const n = chave(k); if (n !== k) { if (!(n in reg)) reg[n] = reg[k]; delete reg[k]; } }
        }
      }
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
  listarPares() { return this.dados.pares.map((p) => ({ ...p, comErro: Object.keys(this.dados.comErro[p.id] || {}).length, repetidas: this._contarRepetidas(p.id) })); }
  /** Cópias a mais no destino; 0 também quando não dá para saber (Google Drive, disco desligado). O painel só mostra «Cópias repetidas» se houver. */
  _contarRepetidas(id) {
    try { return this.listarRepetidos(id).itens.reduce((n, x) => n + x.ids.length, 0); } catch { return 0; }
  }
  _par(id) {
    const p = this.dados.pares.find((x) => x.id === id);
    if (!p) throw Object.assign(new Error('Sincronização não encontrada.'), { code: 'ENOENT' });
    return p;
  }
  guardarPar(entrada = {}) {
    const local = String(entrada.local || '').trim();
    let destino = norm(String(entrada.destino || '').trim() || '/');
    if (!local || !path.isAbsolute(local)) throw Object.assign(new Error('Indica a pasta do PC com o caminho completo (ex.: C:\\Fotos ou /home/bruno/Fotos).'), { code: 'EINVAL' });
    // A raiz do disco (Meu Drive ou /_disco/<id>) também serve; as vistas especiais (Recentes, Favoritos…) não.
    if (destino.startsWith('/_') && !destino.startsWith('/_disco/')) throw Object.assign(new Error('Escolhe uma pasta de um disco do Teldra (Recentes, Favoritos, Ficheiros off-line e Reciclagem não servem).'), { code: 'EINVAL' });
    const modo = entrada.modo === 'atualizar' ? 'atualizar' : 'espelho';
    const intervaloMin = Math.max(0, Math.min(1440, Math.round(Number(entrada.intervaloMin) || 0)));
    const pastasExcluidas = entrada.pastasExcluidas !== undefined ? normPastasExcluidas(entrada.pastasExcluidas)
      : normPastasExcluidas((entrada.id && (this.dados.pares.find((x) => x.id === entrada.id) || {}).pastasExcluidas) || []);
    const exclusoes = Array.isArray(entrada.exclusoes)
      ? entrada.exclusoes.map((s) => String(s).trim()).filter(Boolean).slice(0, 200)
      : EXCLUSOES_PADRAO.slice();
    const nome = String(entrada.nome || '').trim().slice(0, 80) || path.basename(local) || local;
    const nuvem = entrada.nuvem === 'gdrive' ? 'gdrive' : 'teledrive';
    // Guarda o caminho real (ex.: /Telegram/Music) para a lista mostrar onde os ficheiros vão parar.
    let discoNovo = '';
    try {
      const pedido = nuvem === 'teledrive' && entrada.discoId ? String(entrada.discoId) : undefined;
      const alvo = this.servidorDe(destino, pedido);
      if (alvo && alvo.discoId && nuvem === 'teledrive') discoNovo = String(alvo.discoId);
      if (alvo && alvo.srv) {
        const real = Sincronizacao.caminhoReal(alvo.srv, alvo.caminho, nuvem);
        if (real !== norm(alvo.caminho)) destino = norm(destino.slice(0, destino.length - norm(alvo.caminho).length) + real);
      }
    } catch {}
    let p = entrada.id ? this.dados.pares.find((x) => x.id === entrada.id) : null;
    const conv = entrada.conversao ? normConversao(entrada.conversao) : (p && p.conversao ? normConversao(p.conversao) : normConversao(null));
    // O disco fica preso à sincronização: editar sem mudar o destino mantém o disco, mesmo que o ativo seja outro.
    // O disco escolhido no formulário manda; sem escolha, editar sem mudar o destino mantém o disco.
    const discoId = nuvem === 'teledrive' && entrada.discoId ? String(entrada.discoId)
      : (p && p.discoId && norm(p.destino) === destino && p.nuvem === nuvem ? p.discoId : discoNovo);
    if (p) {
      const mudouAlvo = p.local !== local || norm(p.destino) !== destino || (p.discoId || '') !== discoId;
      Object.assign(p, { nome, local, destino, nuvem, discoId, modo, intervaloMin, exclusoes, pastasExcluidas, conversao: conv });
      if (mudouAlvo) { delete this.dados.memoria[p.id]; delete this.dados.convertidos[p.id]; }
    } else {
      p = { id: crypto.randomBytes(6).toString('hex'), nome, local, destino, nuvem, discoId, modo, intervaloMin, exclusoes, pastasExcluidas, conversao: conv, criado: Date.now(), ultimo: null };
      this.dados.pares.push(p);
    }
    this._guardar();
    return { ...p };
  }
  /** Tarefa de uma sincronização; sem id, a ativa mais recente (ou a última que correu). */
  _tarefaDe(id) {
    if (id) return this.tarefas.get(id) || null;
    const todas = [...this.tarefas.values()].sort((a, b) => b.inicio - a.inicio);
    return todas.find((t) => t.ativa) || this._ultimaTarefa || null;
  }
  get tarefa() { return this._tarefaDe(); }
  apagarPar(id) {
    const tp = this.tarefas.get(id);
    if (tp && tp.ativa) throw Object.assign(new Error('Esta sincronização está a correr. Cancela-a primeiro.'), { code: 'EBUSY' });
    this.dados.pares = this.dados.pares.filter((x) => x.id !== id);
    delete this.dados.memoria[id];
    delete this.dados.convertidos[id];
    delete this.dados.comErro[id];
    this.tarefas.delete(id);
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
    let c = norm(caminho);
    // Destino guardado com as duas nuvens ligadas (/Telegram/Music), mas agora só há uma e ela está na raiz: tira
    // o prefixo. Sem isto criava-se uma pasta «Telegram» dentro do próprio disco e enviava-se tudo outra vez.
    for (const [nome, nuvemDoNome] of [['/Telegram', srv.ponte], ['/GoogleDrive', srv.gdrive]]) {
      if (!nuvemDoNome || nuvemDoNome.subRaiz !== '/' || srv.index.get(nome)) continue;
      if (c.toLowerCase() === nome.toLowerCase() || c.toLowerCase().startsWith(nome.toLowerCase() + '/')) c = norm(c.slice(nome.length) || '/');
    }
    if (srv._backendDe(c)) return c;
    const cands = [];
    if (srv._temTelegram && srv._temTelegram() && srv.ponte.subRaiz && srv.ponte.subRaiz !== '/') cands.push({ kind: 'teledrive', p: norm(srv.ponte.subRaiz + c) });
    if (srv._temGoogle && srv._temGoogle() && srv.gdrive.subRaiz && srv.gdrive.subRaiz !== '/') cands.push({ kind: 'gdrive', p: norm(srv.gdrive.subRaiz + c) });
    // Pedido para o Google Drive com ele desligado: nunca passa para o Telegram (o _resolver recusa).
    if (!cands.length || (nuvem === 'gdrive' && srv._temGoogle && !srv._temGoogle())) return c;
    const existe = cands.filter((x) => { const n = srv.index.get(x.p); return n && n.type === 'dir'; });
    const preferida = (lista) => lista.find((x) => x.kind === nuvem) || lista[0];
    return (existe.length ? preferida(existe) : preferida(cands)).p;
  }

  _resolver(par) {
    if (!par.discoId && par.nuvem !== 'gdrive') this._descobrirDisco(par);
    const alvo = this.servidorDe(par.destino, par.discoId || undefined);
    if (!alvo || !alvo.srv) throw Object.assign(new Error('O disco de destino não está aberto no painel. Liga-o em «Discos Telegram» e tenta de novo.'), { code: 'ENOENT' });
    if (!par.discoId && alvo.discoId && par.nuvem !== 'gdrive') { par.discoId = String(alvo.discoId); this._guardar(); }
    const { srv } = alvo;
    // Destino no Google Drive sem ele ligado (ou desativado): pára aqui. Sem isto, o caminho caía no disco do
    // Telegram e os ficheiros iam para a nuvem errada.
    const pedido = norm(alvo.caminho);
    const noDrive = (par.nuvem === 'gdrive' && !/^\/Telegram(\/|$)/i.test(pedido)) || (/^\/GoogleDrive(\/|$)/i.test(pedido) && !srv.index.get('/GoogleDrive'));
    if (noDrive && srv._temGoogle && !srv._temGoogle()) throw Object.assign(new Error('O Google Drive está desligado ou desativado. Ligue-o para sincronizar esta pasta.'), { code: 'EGDLOGIN' });
    let caminho = Sincronizacao.caminhoReal(srv, alvo.caminho, par.nuvem);
    const b = srv._backendDe(caminho);
    if (b && b.kind === 'teledrive') caminho = limparCaminho(caminho);
    if (!b) throw Object.assign(new Error('O destino não está dentro de um disco ligado (Telegram ou Google Drive).'), { code: 'ENOENT' });
    if (b.kind === 'gdrive' && typeof b.b.exigirSessao === 'function') b.b.exigirSessao();
    return { srv, caminho, b, discoNome: alvo.discoNome || '' };
  }

  /**
   * Sincronizações antigas (sem discoId): procura, entre os discos Telegram abertos, o que já tem a pasta de
   * destino (o com mais conteúdo nela, se houver vários) e fica com ele. Sem nenhum, fica o disco ativo.
   */
  _descobrirDisco(par) {
    if (typeof this.discosAbertos !== 'function') return;
    let melhor = null;
    for (const id of this.discosAbertos()) {
      try {
        const a = this.servidorDe(par.destino, id);
        if (!a || !a.srv) continue;
        const c = Sincronizacao.caminhoReal(a.srv, a.caminho, par.nuvem);
        const no = a.srv.index.get(c);
        if (!no || no.type !== 'dir') continue;
        const n = a.srv.index.list(c).length;
        if (!melhor || n > melhor.n) melhor = { id, n, nome: a.discoNome };
      } catch {}
    }
    if (!melhor) return;
    par.discoId = String(melhor.id);
    this._guardar();
    this.log(`[Sincronizar] «${par.nome}» fica ligada ao disco «${melhor.nome}» (${melhor.id}), onde a pasta ${par.destino} já existe.`);
  }

  comparar(id) {
    const par = this._par(id);
    let st;
    try { st = fs.statSync(par.local); } catch { st = null; }
    if (!st || !st.isDirectory()) throw Object.assign(new Error(`A pasta do PC não existe ou não está acessível: ${par.local}`), { code: 'ENOENT' });
    const { srv, caminho, b, discoNome } = this._resolver(par);
    const excluido = filtroComPastas(criarFiltro(par.exclusoes), par.pastasExcluidas);
    const { itens: lidos, erros, contagem, repetidos } = lerPastaLocal(par.local, excluido);
    const dvd = pastasDvd(lidos);
    const { local, ignorados: jaConvertidos } = aplicarConvertidos(lidos, this.dados.convertidos[par.id], dvd);
    const ceDvd = this.dados.comErro[par.id];
    if (ceDvd && dvd.size) { // DVD nativo que tinha falhado a conversão: sai de «Vídeos com erro» e sobe como está
      let mudou = false;
      for (const [k, ent] of Object.entries(ceDvd)) if (naPastaDvd(ent.rel, dvd) && !ent.enviado) { this._apagarMp4Erro(ent); delete ceDvd[k]; mudou = true; }
      if (mudou) this._guardar();
    }
    const comErro = this._tirarComErro(par, local);
    const no = srv.index.get(caminho);
    const remoto = no && no.type === 'dir' ? lerPastaRemota(srv.index, caminho, excluido) : new Map();
    const plano = calcularPlano({ local, remoto, memoria: this.dados.memoria[par.id] || {}, modo: par.modo });
    plano.avisos.push(...repetidos);
    plano.jaConvertidos = jaConvertidos;
    plano.comErro = comErro;
    plano.comErroLista = comErro ? (this._ultimosComErro || []) : [];
    plano._semConversao = new Set(this._semConversao || []);
    for (const x of local.values()) if (x.tipo === 'file' && !x.origem && naPastaDvd(x.rel, dvd) && conversao.ehVideoPeloNome(x.rel)) plano._semConversao.add(chave(x.rel));
    plano.videosDvd = dvd.size ? [...local.values()].filter((x) => x.tipo === 'file' && naPastaDvd(x.rel, dvd) && conversao.ehVideoPeloNome(x.rel)).length : 0;
    plano._lidos = lidos;
    plano.errosLeitura = erros;
    plano.lidoNoPc = contagem;
    plano.ficheirosNoDestino = plano.resumo.ficheirosRemotos;
    if (!contagem.ficheiros) this.log(`[Sincronizar] «${par.nome}»: não encontrei ficheiros em ${par.local} (pastas ${contagem.pastas}, atalhos saltados ${contagem.atalhos}, ignorados ${contagem.excluidos}, erros ${erros.length}).`);
    plano.destinoExiste = !!no;
    // Contagem barata (pela extensão) para o painel só mostrar as opções de conversão quando há vídeos.
    plano.videosAEnviar = plano.enviar.filter((x) => conversao.ehVideoPeloNome(x.origem || x.rel)).length;
    plano.videosNaPasta = [...local.values()].filter((x) => x.tipo === 'file' && conversao.ehVideoPeloNome(x.rel)).length;
    plano.nuvem = b.kind;
    plano.discoNome = discoNome;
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
    if (!info) return null; // ffprobe falhou ou não há ffmpeg: tenta-se outra vez da próxima
    if (this._sondas.size >= MAX_SONDAS) this._sondas.delete(this._sondas.keys().next().value);
    this._sondas.set(k, info);
    this._guardarSondasDepois();
    return info;
  }
  _carregarSondas() {
    if (!this._ficheiroSondas) return;
    try {
      const j = JSON.parse(fs.readFileSync(this._ficheiroSondas, 'utf8'));
      if (j && j.versao === VERSAO_SONDAS && j.sondas && typeof j.sondas === 'object') {
        for (const [k, v] of Object.entries(j.sondas)) if (v && typeof v === 'object') this._sondas.set(k, v);
      }
    } catch {}
  }
  _guardarSondasDepois() {
    if (!this._ficheiroSondas || this._tSondas) return;
    this._tSondas = setTimeout(() => { this._tSondas = null; this._guardarSondas(); }, this.guardarSondasMs || 10000);
    if (this._tSondas.unref) this._tSondas.unref();
  }
  _guardarSondas() {
    if (!this._ficheiroSondas) return;
    try {
      fs.mkdirSync(path.dirname(this._ficheiroSondas), { recursive: true });
      const tmp = this._ficheiroSondas + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ versao: VERSAO_SONDAS, sondas: Object.fromEntries(this._sondas) }));
      fs.renameSync(tmp, this._ficheiroSondas);
    } catch (e) { this.log('[Sincronizar] Não consegui guardar as verificações dos vídeos:', e.message); }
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
    const semConv = plano._semConversao || new Set();
    const videos = op.soConverter ? Sincronizacao.videosParaSoConverter(plano)
      : plano.enviar.filter((x) => conversao.ehVideoPeloNome(x.origem || x.rel) && !semConv.has(chave(x.origem || x.rel)));
    const r = { disponivel: true, soConverter: op.soConverter, formato: conversao.FORMATO_NATIVO, videos: videos.length, analisados: 0, converter: 0, remux: 0,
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

  /** «Só converter»: todos os vídeos da pasta do PC (fora os já convertidos e as subpastas desmarcadas), enviados ou não. */
  static videosParaSoConverter(plano) {
    const sem = plano._semConversao || new Set();
    return [...plano._local.values()].filter((x) => x.tipo === 'file' && x.size && !x.origem && conversao.ehVideoPeloNome(x.rel) && !sem.has(chave(x.rel)))
      .map((x) => ({ rel: x.rel, bytes: x.size, motivo: 'converter' }));
  }

  /** Versão do plano para a janela: listas cortadas e sem os mapas internos. */
  static planoParaJanela(plano) {
    const { _local, _lidos, ...resto } = plano;
    return {
      ...resto,
      enviar: plano.enviar.slice(0, MAX_ITENS_PLANO),
      // Listas de cada cartão da janela (cortadas à parte, para «novos» não ficar escondido atrás dos «alterados»).
      novosLista: plano.enviar.filter((x) => x.motivo === 'novo').slice(0, MAX_ITENS_PLANO),
      alteradosLista: plano.enviar.filter((x) => x.motivo === 'alterado').slice(0, MAX_ITENS_PLANO),
      iguaisLista: (plano.iguaisLista || []).slice(0, MAX_ITENS_PLANO),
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
    const par = this._par(id);
    const jaCorre = this.tarefas.get(par.id);
    if (jaCorre && jaCorre.ativa) throw Object.assign(new Error(`Já há uma sincronização a correr: «${jaCorre.nome}».`), { code: 'EBUSY' });
    // Duas sincronizações para a mesma pasta do disco ao mesmo tempo baralhavam-se: só uma de cada vez.
    const mesmoDestino = [...this.tarefas.values()].find((x) => x.ativa && x.destinoChave && x.destinoChave === ((par.discoId || '') + '|' + chave(par.destino)));
    if (mesmoDestino) throw Object.assign(new Error(`Já há uma sincronização a correr para a mesma pasta do disco: «${mesmoDestino.nome}».`), { code: 'EBUSY' });
    const plano = this.comparar(id);
    const opIni = normConversao(par.conversao);
    if (opIni.soConverter && conversao.disponivel()) {
      // Só converter: nada sobe nem vai para a Reciclagem do Teldra; a fila é só a dos vídeos.
      plano.enviar = Sincronizacao.videosParaSoConverter(plano);
      plano.apagar = []; plano.pastas = []; plano.destinoExiste = true;
      plano.resumo = { ...plano.resumo, bytesEnviar: 0, requerConfirmacao: false };
    } else if (!plano.lidoNoPc.ficheiros && plano.resumo.ficheirosRemotos) {
      throw Object.assign(new Error(`Não encontrei ficheiros na pasta do PC (${par.local}). Por segurança, não sincronizo: confirma o caminho.`), { code: 'EINVAL' });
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
      conv: null, esperaConversao: false, soConverter: false,
    };
    const op = normConversao(par.conversao);
    if (op.ativo && conversao.disponivel()) {
      // A fila fica pela ordem das pastas: o ciclo de envio sobe primeiro os MP4 prontos e, enquanto o vídeo
      // seguinte converte, os outros ficheiros (legendas, imagens…). Assim a placa gráfica nunca fica à espera
      // de milhares de ficheiros pequenos (caso real de 13/12: 2 vídeos convertidos e 3600 legendas à frente).
      const ehVideo = (x) => conversao.ehVideoPeloNome(x.origem || x.rel);
      const semConv = plano._semConversao || new Set();
      const videos = t.fila.filter((x) => ehVideo(x) && !semConv.has(chave(x.origem || x.rel)));
      if (videos.length) {
        for (const v of videos) v.conv = { estado: 'pendente' };
        t.conv = { opcoes: op, videos, total: videos.length, feitos: 0, convertidos: 0, falhados: 0, falhadosRels: [], atual: null, ctl: null, proc: { pausado: false, cp: null }, avisos: [], pastas: new Set(), semEspaco: null };
      }
      if (op.soConverter) {
        t.soConverter = true; t.fase = 'a converter'; t.fila = [];
        t.ficheirosTotal = 0; t.bytesTotal = 0; t.apagarTotal = 0; t.apagamentosAdiados = 0;
      }
    }
    if (plano.apagar.length && plano.resumo.requerConfirmacao && !confirmarApagar) t.apagamentosAdiados = plano.apagar.length;
    else t.apagarTotal = plano.apagar.length;
    t.destinoChave = (par.discoId || '') + '|' + chave(par.destino);
    this.tarefas.set(par.id, t);
    this._ultimaTarefa = t;
    this.log(`[Sincronizar] «${par.nome}» (${par.modo}): ${t.ficheirosTotal} ficheiro(s) a enviar, ${t.apagarTotal} a mover para a Reciclagem${t.apagamentosAdiados ? `, ${t.apagamentosAdiados} adiado(s) à espera de confirmação` : ''}${t.conv ? `, ${t.conv.total} vídeo(s) a verificar para MP4` : ''}.`);
    this._correr(par, plano, t).catch((e) => {
      t.erros.push({ rel: '', erro: e.message });
      t.fase = 'erro'; t.ativa = false; t.fim = Date.now();
      this.log('[Sincronizar] Falhou:', e.stack || e.message);
    });
    return this.estadoTarefa(par.id);
  }

  _retomarOrigem(t, par) {
    this.log(`[Sincronizar] «${t.nome}»: a pasta ${par.local} voltou a estar acessível; a sincronização retoma.`);
    this.pausar(false, par.id);
  }
  async _esperarSePausada(t, par) {
    while (t.pausada && !t.cancelada) {
      // Pausa por a pasta do PC ter desaparecido (disco desligado): retoma sozinha quando ela voltar.
      if (t.motivoPausa && t.motivoPausa.tipo === 'origem' && par && Sincronizacao.origemAcessivel(par.local)) {
        this._retomarOrigem(t, par);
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
    this._pausarConversao(t, true);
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
   * Por vídeo: converter (na «.teldra-converting» do disco do original) → verificar (ffprobe, duração igual)
   * → mover para a pasta do original (se for para o guardar lá). O envio e a Reciclagem do original ficam
   * para o ciclo de envio. Qualquer falha antes do envio deixa o original como está (é enviado assim).
   */
  async _trabalhadorConversao(par, t, srv) {
    const c = t.conv;
    const op = c.opcoes;
    const tabela = this.dados.convertidos[par.id] || (this.dados.convertidos[par.id] = {});
    const reservados = new Set(); // nomes de MP4 já escolhidos nesta sincronização
    const alternativa = path.join((srv && srv.tmpDir) || require('os').tmpdir(), 'conversao-sincronizacao');
    // Próximo vídeo: primeiro os que só mudam de contentor (segundos cada), depois pela ordem das pastas.
    const proximo = () => c.videos.find((x) => x.conv.estado === 'pendente' && x.conv.info && x.conv.info.acao === 'remux')
      || c.videos.find((x) => x.conv.estado === 'pendente');
    for (let item = proximo(); item; item = proximo()) {
      // No máximo N vídeos convertidos à espera de subir; em pausa não começa outro.
      // Com o MP4 guardado na pasta do original, a fila de conversão corre à frente sem limite (ao ritmo da
      // placa gráfica); só com MP4 temporários fica a no máximo CONVERSAO_A_FRENTE do envio.
      // «Cancelar» (sem ser «já»): não começa nenhuma conversão nova. Espera aqui (se o utilizador desistir de cancelar,
      // continua); em «Só converter» não há envio a esperar, por isso acaba já.
      while (!t.cancelada && !t.terminou && (t.pausada || t.cancelarNoFim || (!op.guardarAoLado && c.videos.filter((x) => x.conv.estado === 'pronto').length >= CONVERSAO_A_FRENTE))) {
        if (t.cancelarNoFim && t.soConverter) break;
        // Em «Só converter» não há ciclo de envio a vigiar o disco: a conversão retoma ela própria quando ele volta.
        if (t.pausada && t.motivoPausa && t.motivoPausa.tipo === 'origem' && Sincronizacao.origemAcessivel(par.local)) { this._retomarOrigem(t, par); continue; }
        await esperar(this.esperaOrigemMs || 300);
      }
      if (t.cancelada || t.terminou || t.cancelarNoFim) break;
      if (item.conv.estado !== 'pendente') continue;
      const relOrig = item.origem || item.rel;
      const local = path.join(par.local, ...relOrig.split('/'));
      // Pouco espaço livre no disco do original: a conversão pausa sozinha (o envio continua) até haver espaço.
      if (!(await this._esperarEspaco(t, c, op, local))) break;
      // Enquanto esperava, o sondador pode já ter visto que este não precisa de conversão (e contou-o).
      if (item.conv.estado !== 'pendente') continue;
      item.conv.estado = 'a converter';
      let tmpMp4 = null;
      try {
        const st0 = fs.statSync(local);
        const info = await this._sondarVideo(local, relOrig);
        if (!info || info.acao === 'nada') { item.conv = { estado: 'nada' }; c.feitos++; continue; }
        const prev = (info.estimativa && info.estimativa.bytes) || st0.size * 1.5;
        const tmp = conversao.pastaTemporariaPara(local, prev, alternativa);
        // Toda a pasta temporária usada fica registada: no arranque seguinte apaga-se o que tiver ficado a meio
        // (Teldra fechado, disco desligado), e o vídeo volta à fila porque o original nunca sai antes do MP4 verificado.
        if (!this.dados.pastasConversao.includes(tmp.pasta)) { this.dados.pastasConversao.push(tmp.pasta); this._guardar(); }
        c.pastas.add(tmp.pasta);
        if (!tmp.noDiscoDoOriginal) {
          const aviso = `A conversão usa a pasta temporária do Teldra: ${tmp.motivo}.`;
          if (!c.avisos.includes(aviso)) { c.avisos.push(aviso); this.log(`[Sincronizar] ${aviso}`); }
        }
        // Uma conversão de cada vez no PC, mesmo com várias sincronizações a correr (o processador é um só).
        const vez = this._filaConversao;
        let libertar;
        this._filaConversao = new Promise((r) => { libertar = r; });
        c.aEsperarVez = true;
        try { await vez; } finally { c.aEsperarVez = false; }
        if (t.cancelada || t.terminou) { libertar(); throw Object.assign(new Error('cancelada'), { code: 'ECANCELED' }); }
        c.atual = { rel: relOrig, pct: 0, acao: info.acao, formato: info.formato || '' };
        c.ctl = new AbortController();
        try { tmpMp4 = await conversao.converter(local, info, {
          remux: info.acao === 'remux', pastaTmp: tmp.pasta, sinal: c.ctl.signal, controlo: c.proc,
          onProgresso: (f) => { if (c.atual) c.atual.pct = Math.round(f * 100); },
          onCodificador: (cod) => { if (c.atual) c.atual.codificador = cod; },
        }); } finally { libertar(); }
        const ver = await conversao.verificarMp4(tmpMp4, info.duracao);
        if (!ver.ok && ver.detalhe) this.log(`[Sincronizar] Verificação do MP4 de ${relOrig}: ${ver.detalhe}`);
        if (!ver.ok) throw Object.assign(new Error(`o MP4 não passou na verificação: ${ver.motivo}`), { mp4Falhado: true, durMp4: ver.duracao || 0, durOrig: ver.original || info.duracao || 0 });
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
        if (op.soConverter) {
          // Sem envio: o MP4 já está verificado e na pasta, por isso o original pode ir já para a Reciclagem.
          item.conv.estado = 'enviado';
          await this._reciclarOriginal(par, t, tabela, relOrig, local);
          this._guardar();
        }
        this.log(`[Sincronizar] ${info.acao === 'remux' ? 'Contentor mudado para MP4' : 'Convertido para MP4'} (${info.motivo || info.formato}): ${relOrig} → ${relMp4}`);
      } catch (e) {
        // MP4 chumbado na verificação: guarda-o em «.teldra-with-errors» (para o utilizador o ver e decidir).
        let mp4Erro = null;
        if (tmpMp4 && e.mp4Falhado && !t.cancelada) {
          try {
            const raiz = conversao.raizDoDisco(local);
            if (raiz) {
              const pastaErro = path.join(raiz, conversao.PASTA_COM_ERRO);
              const nova = !fs.existsSync(pastaErro);
              mp4Erro = conversao.moverFicheiro(tmpMp4, path.join(pastaErro, ...(relOrig.replace(/\.[^./]+$/, '') + '.mp4').split('/')));
              tmpMp4 = null;
              if (nova && process.platform === 'win32') try { require('child_process').execFile('attrib', ['+h', pastaErro], { windowsHide: true }, () => {}); } catch {}
            }
          } catch (e2) { this.log('[Sincronizar] Não consegui guardar o MP4 com erro:', e2.message); }
        }
        if (tmpMp4) try { fs.rmSync(tmpMp4, { force: true }); } catch {}
        if (e.code === 'ECANCELED' || t.cancelada) { item.conv = { estado: 'pendente' }; break; }
        // O disco do original desapareceu (caso real 20/12: o X: USB caiu 58 s numa mudança de energia e 294 vídeos
        // ficaram «com erro»): não é erro do vídeo. Pausa e volta a este vídeo quando o disco voltar.
        if (!Sincronizacao.origemAcessivel(par.local)) {
          item.conv = { estado: 'pendente' };
          if (!t.pausada) this._origemPerdida(t, par);
          continue;
        }
        const enviar = op.seFalhar === 'enviar' && !op.soConverter;
        item.conv = { estado: enviar ? 'falhou' : 'excluido' };
        c.falhados++; c.falhadosRels.push(chave(relOrig));
        this._registarComErro(par, relOrig, local, e.message, false, { mp4Erro, durMp4: e.durMp4 || 0, durOrig: e.durOrig || 0 });
        const msg = enviar ? `Não converti ${relOrig} (vai como está): ${e.message}`
          : `Não converti ${relOrig} (não vai ser enviado; está em «Vídeos com erro»): ${e.message}`;
        if (enviar) c.avisos.push(msg); // os outros aparecem na janela «Vídeos com erro», não como avisos
        this.log(`[Sincronizar] ${msg}`);
      } finally {
        c.atual = null; c.ctl = null;
      }
      c.feitos++;
    }
  }

  // ---------- Cópias repetidas no disco ----------
  _discoDasCopias(id) {
    const { srv, caminho, b } = this._resolver(this._par(id));
    if (b.kind !== 'teledrive' || typeof b.b.listarRepetidos !== 'function') throw Object.assign(new Error('Só dá para procurar cópias repetidas num disco Telegram.'), { code: 'EINVAL' });
    return { srv, caminho, ponte: b.b };
  }
  listarRepetidos(id) {
    const { caminho, ponte } = this._discoDasCopias(id);
    return { itens: ponte.listarRepetidos(caminho) };
  }
  async limparRepetidos(id, ids) {
    const { srv, caminho, ponte } = this._discoDasCopias(id);
    return ponte.limparRepetidos(caminho, ids, { index: srv.index });
  }

  // ---------- Vídeos com erro (não converteram) ----------
  _registarComErro(par, rel, local, motivo, enviado = false, extra = {}) {
    let st = null;
    try { st = fs.statSync(local); } catch {}
    const ce = this.dados.comErro[par.id] || (this.dados.comErro[par.id] = {});
    const antes = ce[chave(rel)];
    if (antes && antes.mp4Erro && antes.mp4Erro !== extra.mp4Erro) this._apagarMp4Erro(antes);
    ce[chave(rel)] = { rel, size: st ? st.size : 0, mtime: st ? Math.floor(st.mtimeMs) : 0, motivo: String(motivo || ''), quando: Date.now(), enviado: !!enviado,
      mp4Erro: extra.mp4Erro || null, durMp4: Math.round(extra.durMp4 || 0), durOrig: Math.round(extra.durOrig || 0) };
    this._guardar();
  }
  _marcarComErroEnviado(par, rel) {
    const ent = (this.dados.comErro[par.id] || {})[chave(rel)];
    if (ent) { ent.enviado = true; this._guardar(); }
  }
  /** Comparação: os vídeos com erro (iguais a quando falharam e ainda não enviados) ficam de fora. Devolve quantos. */
  _tirarComErro(par, local) {
    const ce = this.dados.comErro[par.id];
    if (!ce) { this._ultimosComErro = []; this._semConversao = new Set(); return 0; }
    let n = 0;
    this._ultimosComErro = [];
    this._semConversao = new Set();
    for (const [k, ent] of Object.entries(ce)) {
      const l = local.get(k);
      if (!l || l.tipo !== 'file' || ent.enviado) continue;
      if (ent.forcar === 'original') { (this._semConversao || (this._semConversao = new Set())).add(k); continue; } // sobe como está
      if (l.size !== ent.size || Math.abs((l.mtime || 0) - (ent.mtime || 0)) > FOLGA_MTIME_MS) { delete ce[k]; continue; } // mudou: volta a tentar
      local.delete(k);
      if (this._ultimosComErro.length < MAX_ITENS_PLANO) this._ultimosComErro.push(ent.rel);
      n++;
    }
    return n;
  }
  _localDe(par, rel) { return path.join(par.local, ...String(rel).split('/')); }
  _entradaComErro(par, rel) {
    const ent = (this.dados.comErro[par.id] || {})[chave(String(rel || ''))];
    if (!ent) throw Object.assign(new Error('Esse vídeo já não está na lista.'), { code: 'ENOENT' });
    return ent;
  }
  /**
   * Os vídeos «vai como está» registados antes desta lista existir (só no servidor.log) entram nela uma vez.
   * Fica ligado à sincronização que tem o ficheiro no PC ou no disco.
   */
  _importarComErroDoRegisto() {
    if (this.dados.comErroImportado) return;
    let texto = '';
    try { texto = fs.readFileSync(path.join(path.dirname(this.ficheiro), 'servidor.log'), 'utf8'); } catch { this.dados.comErroImportado = true; return; }
    const re = /\[Sincronizar\] Não converti (.+?) \(vai como está\): (.+)$/gm;
    const achados = new Map();
    let m;
    while ((m = re.exec(texto))) achados.set(chave(m[1]), { rel: m[1], motivo: m[2].trim() });
    if (!achados.size) { this.dados.comErroImportado = true; this._guardar(); return; }
    let faltaDisco = false;
    for (const { rel, motivo } of achados.values()) {
      for (const par of this.dados.pares) {
        if (!par.conversao || !par.conversao.ativo) continue;
        let remoto = false;
        try { const { srv, caminho } = this._resolver(par); remoto = !!srv.index.get(limparCaminho(norm(caminho + '/' + rel))); } catch { faltaDisco = true; }
        const local = this._localDe(par, rel);
        if (!remoto && !fs.existsSync(local)) continue;
        const ce = this.dados.comErro[par.id] || (this.dados.comErro[par.id] = {});
        if (!ce[chave(rel)]) { this._registarComErro(par, rel, local, motivo, remoto); this.log(`[Sincronizar] «Vídeos com erro»: ${rel} (do registo${remoto ? ', já está no disco' : ''}).`); }
        break;
      }
    }
    if (!faltaDisco) { this.dados.comErroImportado = true; this._guardar(); }
  }
  listarComErro(id) {
    const par = this._par(id);
    this._importarComErroDoRegisto();
    const ce = this.dados.comErro[par.id] || {};
    const pcLigado = fs.existsSync(par.local);
    if (pcLigado) this._limparComErroVazias([par]);
    const itens = [];
    for (const [k, ent] of Object.entries(ce)) {
      const existe = fs.existsSync(this._localDe(par, ent.rel));
      if (!existe && !ent.enviado && pcLigado) { this._apagarMp4Erro(ent); delete ce[k]; continue; } // apagado no PC e não está no disco: sai da lista
      const temMp4 = !!(ent.mp4Erro && fs.existsSync(ent.mp4Erro));
      itens.push({ rel: ent.rel, motivo: ent.motivo, quando: ent.quando, enviado: !!ent.enviado, existe, bytes: ent.size,
        temMp4, durMp4: ent.durMp4 || 0, durOrig: ent.durOrig || 0, aEnviar: ent.forcar === 'original' });
    }
    itens.sort((a, b) => a.rel.localeCompare(b.rel));
    return { itens };
  }
  async reciclarComErro(id, rels) {
    const par = this._par(id);
    const ce = this.dados.comErro[par.id] || {};
    const r = { ok: 0, erros: [] };
    for (const rel of rels) {
      try {
        const ent = this._entradaComErro(par, rel);
        const local = this._localDe(par, ent.rel);
        if (fs.existsSync(local)) await conversao.paraReciclagemDoPc(local);
        this.log(`[Sincronizar] Vídeo com erro na Reciclagem do PC: ${ent.rel}`);
        if (!ent.enviado) { this._apagarMp4Erro(ent); delete ce[chave(ent.rel)]; }
        r.ok++;
      } catch (e) { r.erros.push({ rel, erro: e.code === 'ESEMRECICLAGEM' ? 'Este disco não tem Reciclagem: apaga-o no Explorador.' : e.message }); }
    }
    this._guardar();
    return r;
  }
  async apagarComErroDoDisco(id, rels) {
    const par = this._par(id);
    const ce = this.dados.comErro[par.id] || {};
    const { srv, caminho, b } = this._resolver(par);
    const memoria = this.dados.memoria[par.id] || {};
    const r = { ok: 0, erros: [] };
    for (const rel of rels) {
      try {
        const ent = this._entradaComErro(par, rel);
        try { await b.b.apagar(norm(caminho + '/' + ent.rel), { lixo: true, index: srv.index }); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
        this.log(`[Sincronizar] Vídeo com erro apagado do disco (Reciclagem do Teldra): ${ent.rel}`);
        ent.enviado = false;
        delete memoria[chave(ent.rel)];
        if (!fs.existsSync(this._localDe(par, ent.rel))) { this._apagarMp4Erro(ent); delete ce[chave(ent.rel)]; }
        r.ok++;
      } catch (e) { r.erros.push({ rel, erro: e.message }); }
    }
    this._guardar();
    return r;
  }
  _apagarMp4Erro(ent) {
    if (ent && ent.mp4Erro) { try { fs.rmSync(ent.mp4Erro, { force: true }); } catch {} conversao.podarComErro(ent.mp4Erro); ent.mp4Erro = null; }
  }
  /** «Enviar o original»: subiu (nesta sincronização ou noutra): sai da lista. */
  _depoisDeEnviarOriginal(par, rel) {
    const ce = this.dados.comErro[par.id];
    const ent = ce && ce[chave(rel)];
    if (!ent || ent.forcar !== 'original') return;
    this._apagarMp4Erro(ent);
    delete ce[chave(rel)];
    this._guardar();
    this.log(`[Sincronizar] Original enviado como está (escolha do utilizador): ${rel}`);
  }
  /** Junta à sincronização em curso desta pasta um ficheiro a enviar já (sem conversão). Devolve true se entrou. */
  _juntarAoEnvio(par, rel) {
    const t = this.tarefas.get(par.id);
    if (!t || !t.ativa || t.parId !== par.id || t.soConverter || t.cancelada || t.cancelarNoFim || t.fase !== 'a enviar') return false;
    let st; try { st = fs.statSync(this._localDe(par, rel)); } catch { return false; }
    if (t.fila.some((x) => chave(x.origem || x.rel) === chave(rel))) return true;
    t.fila.push({ rel, bytes: st.size, motivo: 'novo' });
    t.ficheirosTotal++; t.bytesTotal += st.size;
    return true;
  }
  /** «Enviar o original para o Telegram»: sobe como está (já, se esta pasta estiver a sincronizar; senão na próxima). */
  enviarOriginalComErro(id, rels) {
    const par = this._par(id);
    const r = { agora: 0, depois: 0, erros: [] };
    for (const rel of rels) {
      try {
        const ent = this._entradaComErro(par, rel);
        if (!fs.existsSync(this._localDe(par, ent.rel))) throw new Error('O ficheiro já não está no PC.');
        ent.forcar = 'original';
        if (this._juntarAoEnvio(par, ent.rel)) r.agora++; else r.depois++;
      } catch (e) { r.erros.push({ rel, erro: e.message }); }
    }
    this._guardar();
    return r;
  }
  /** «Usar o MP4 mesmo assim»: o MP4 que chumbou vai para a pasta do original e passa a valer por ele. */
  usarMp4ComErro(id, rels) {
    const par = this._par(id);
    const ce = this.dados.comErro[par.id] || {};
    const tabela = this.dados.convertidos[par.id] || (this.dados.convertidos[par.id] = {});
    const r = { agora: 0, depois: 0, erros: [] };
    for (const rel of rels) {
      try {
        const ent = this._entradaComErro(par, rel);
        if (!ent.mp4Erro || !fs.existsSync(ent.mp4Erro)) throw new Error('O MP4 com erro já não existe.');
        const local = this._localDe(par, ent.rel);
        const st0 = fs.statSync(local);
        const relMp4 = nomeMp4Livre(ent.rel, (x) => fs.existsSync(this._localDe(par, x)));
        const destino = conversao.moverFicheiro(ent.mp4Erro, this._localDe(par, relMp4));
        conversao.podarComErro(ent.mp4Erro);
        const stMp4 = fs.statSync(destino);
        tabela[chave(ent.rel)] = { mp4: relMp4, size: st0.size, mtime: Math.floor(st0.mtimeMs), mp4Size: stMp4.size, mp4Mtime: Math.floor(stMp4.mtimeMs) };
        delete ce[chave(ent.rel)];
        this.log(`[Sincronizar] MP4 com erro aceite pelo utilizador: ${ent.rel} → ${relMp4}`);
        if (this._juntarAoEnvio(par, relMp4)) r.agora++; else r.depois++;
      } catch (e) { r.erros.push({ rel, erro: e.message }); }
    }
    this._guardar();
    return r;
  }
  descartarMp4ComErro(id, rels) {
    const par = this._par(id);
    let n = 0;
    for (const rel of rels) { const ent = (this.dados.comErro[par.id] || {})[chave(rel)]; if (ent && ent.mp4Erro) { this._apagarMp4Erro(ent); n++; } }
    this._guardar();
    return { ok: n, erros: [] };
  }
  tentarComErro(id, rel) {
    const par = this._par(id);
    const ent = this._entradaComErro(par, rel);
    this._apagarMp4Erro(ent);
    delete this.dados.comErro[par.id][chave(ent.rel)];
    this._guardar();
    return { ok: true };
  }
  abrirComErro(id, rel, onde = 'vlc') {
    const par = this._par(id);
    const ent = this._entradaComErro(par, rel);
    const doMp4 = /-mp4$/.test(onde);
    onde = onde.replace(/-mp4$/, '');
    const local = doMp4 ? ent.mp4Erro : this._localDe(par, ent.rel);
    if (!local || !fs.existsSync(local)) throw Object.assign(new Error(doMp4 ? 'O MP4 com erro já não existe.' : 'O ficheiro já não está no PC.'), { code: 'ENOENT' });
    const { spawn } = require('child_process');
    const correr = (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    if (onde === 'pasta') {
      if (process.platform === 'win32') correr('explorer.exe', ['/select,', local]);
      else correr(process.platform === 'darwin' ? 'open' : 'xdg-open', [path.dirname(local)]);
      return { ok: true };
    }
    let vlc = null;
    try { vlc = require('./media-subs').encontrarVlc(); } catch {}
    if (vlc) { correr(vlc.cmd, [...vlc.args, local]); return { ok: true, programa: vlc.nome }; }
    if (process.platform === 'win32') correr('explorer.exe', [local]);
    else correr(process.platform === 'darwin' ? 'open' : 'xdg-open', [local]);
    return { ok: true, programa: '' };
  }

  /**
   * Corre à frente da conversão e analisa (ffprobe, rápido) os vídeos ainda por converter. Os que já estão em MP4
   * compatível ficam logo prontos para subir, em vez de esperarem atrás de conversões lentas (caso real 15/12:
   * o envio parado à espera de .rmvb, com MP4 compatíveis mais abaixo na fila).
   */
  async _sondadorConversao(par, t) {
    const c = t.conv;
    for (const item of c.videos) {
      while (!t.cancelada && !t.terminou && t.pausada) await esperar(this.esperaOrigemMs || 300);
      if (t.cancelada || t.terminou || t.cancelarNoFim) return;
      if (item.conv.estado !== 'pendente' || item.conv.info) continue;
      const relOrig = item.origem || item.rel;
      const info = await this._sondarVideo(path.join(par.local, ...relOrig.split('/')), relOrig);
      if (!info || item.conv.estado !== 'pendente') continue;
      if (info.acao === 'nada') { item.conv = { estado: 'nada' }; c.feitos++; }
      else item.conv.info = info;
    }
  }

  /**
   * Antes de converter: há pelo menos minLivreGB livres no disco do original? Se não, marca a pausa por falta
   * de espaço (o ecrã avisa) e espera, verificando de 15 em 15 s. Devolve false se a tarefa acabou entretanto.
   */
  async _esperarEspaco(t, c, op, local) {
    const raiz = conversao.raizDoDisco(local);
    if (!raiz) return true;
    const minimo = op.minLivreGB * 1e9;
    let livre = conversao.espacoLivre(raiz);
    if (livre >= minimo) { c.semEspaco = null; return true; }
    c.semEspaco = { disco: raiz, livreGB: Math.round(livre / 1e8) / 10, minimoGB: op.minLivreGB };
    this.log(`[Sincronizar] Conversão em pausa: só ${c.semEspaco.livreGB} GB livres em ${raiz} (mínimo ${op.minLivreGB} GB).`);
    while (!t.cancelada && !t.terminou) {
      await esperar(this.esperaEspacoMs || 15000);
      livre = conversao.espacoLivre(raiz);
      if (livre >= minimo) { c.semEspaco = null; this.log('[Sincronizar] Há espaço outra vez: a conversão retoma.'); return true; }
      c.semEspaco.livreGB = Math.round(livre / 1e8) / 10;
    }
    c.semEspaco = null;
    return false;
  }

  async _correr(par, plano, t) {
    let { srv, caminho, b } = this._resolver(par);
    // Com a sincronização a meio, o disco pode mudar de sítio no índice: ligar ou desligar o Google Drive, ou trocar
    // o disco ativo, passa a raiz de «/» para «/Telegram» (ou o contrário). O destino volta a calcular-se antes de cada
    // ficheiro (caso real de 22/12: todos os envios seguintes davam «Escrita permitida apenas dentro de /Telegram»).
    // É uma cópia do par: editar a sincronização a meio não muda o destino da que está a correr.
    const parFixo = { ...par };
    const atualizarAlvo = () => {
      let novo;
      try { novo = this._resolver(parFixo); } catch { return false; } // disco fechado entretanto: fica o destino que havia
      if (novo.b.b === b.b && novo.caminho === caminho && novo.srv === srv) return false;
      this.log(`[Sincronizar] «${par.nome}»: o disco mudou de sítio no painel; o destino passa de ${caminho} para ${novo.caminho}.`);
      ({ srv, caminho, b } = novo);
      return true;
    };
    const memoria = this.dados.memoria[par.id] || (this.dados.memoria[par.id] = {});
    const destinoDe = (rel) => norm(caminho + '/' + rel);
    const pastasACriar = t.soConverter ? [] : (plano.destinoExiste ? [] : [caminho]).concat(plano.pastas.map(destinoDe));
    if (pastasACriar.length) {
      t.fase = 'a criar pastas'; t.pastasTotal = pastasACriar.length; t.pastasFeitas = 0;
      if (typeof b.b.criarPastas === 'function') {
        // Telegram: todas de uma vez (uma só publicação do teledrive.folders.json).
        try { await b.b.criarPastas(pastasACriar, srv.index, (n) => { t.pastasFeitas = n; }); }
        catch (e) { t.erros.push({ rel: '', erro: `Criar pastas: ${e.message}` }); }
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
    const sondador = t.conv ? this._sondadorConversao(par, t).catch((e) => this.log('[Sincronizar] Análise dos vídeos parou:', e.message)) : null;
    try {
    if (t.soConverter && trabalhador) await trabalhador; // só converter: não há envios, espera pela fila de conversão
    while (t.fila.length && !t.cancelada) {
      // Cancelar pedido com um ficheiro a meio: agora que ele acabou (ou foi interrompido), cancela.
      if (t.cancelarNoFim) { t.cancelada = true; break; }
      await this._esperarSePausada(t, par);
      if (t.cancelada) break;
      // Vídeos que não converteram e não são para enviar: saem da fila (ficam em «Vídeos com erro»).
      for (let i = t.fila.length - 1; i >= 0; i--) {
        const x = t.fila[i];
        if (x.conv && x.conv.estado === 'excluido') { t.fila.splice(i, 1); t.ficheirosTotal--; t.bytesTotal -= x.bytes; }
      }
      if (!t.fila.length) break;
      // Escolhe o que sobe agora: um MP4 já pronto (liberta lugar à conversão seguinte); senão o primeiro
      // ficheiro que não esteja à espera de conversão; se só houver vídeos a converter, espera por eles.
      const aConverter = (x) => !!(x.conv && (x.conv.estado === 'pendente' || x.conv.estado === 'a converter'));
      let idx = t.fila.findIndex((x) => x.conv && x.conv.estado === 'pronto');
      if (idx < 0) idx = t.fila.findIndex((x) => !aConverter(x));
      if (idx < 0) {
        t.esperaConversao = true;
        while (!t.cancelada && !t.cancelarNoFim && !t.pausada && t.fila.every(aConverter)) await esperar(this.esperaOrigemMs || 300);
        t.esperaConversao = false;
        if (t.cancelarNoFim) { t.cancelada = true; break; }
        continue; // volta ao início do ciclo (pausa, cancelar, ou já há um vídeo pronto)
      }
      if (idx > 0) t.fila.unshift(t.fila.splice(idx, 1)[0]);
      const item = t.fila[0];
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
      atualizarAlvo();
      const srvTr = srv; // a linha de progresso fecha no mesmo servidor onde abriu
      const tr = srvTr._track(rotulo, baseOf(relDestino), item.bytes);
      let ok = false, interrompido = false;
      for (let tentativa = 1; tentativa <= MAX_TENTATIVAS_FLOOD && !t.cancelada; tentativa++) {
        try {
          // «Cancelar já» / «Pausar já» soltam logo o ciclo, mesmo que o envio não esteja a avançar.
          let soltar = null;
          const largar = new Promise((_, rej) => { soltar = setInterval(() => { if (t.interromper) rej(Object.assign(new Error('Envio interrompido'), { code: 'ECANCELED' })); }, 500); });
          try { await Promise.race([largar, b.b.uploadArquivo({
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
          })]); } finally { clearInterval(soltar); }
          ok = true;
          break;
        } catch (e) {
          if (e.code === 'ECANCELED' || t.interromper) { interrompido = true; break; }
          // O disco mudou de sítio enquanto este envio esperava a vez: repete com o destino certo.
          if (e.code === 'EPERM' && tentativa < MAX_TENTATIVAS_FLOOD && atualizarAlvo()) { t.bytesFeitos = base; continue; }
          // Envio parado (ligação ao Telegram presa): tenta outra vez, até ao limite de tentativas.
          if (e.code === 'ETIMEDOUT' && tentativa < MAX_TENTATIVAS_FLOOD) { this.log(`[Sincronizar] ${item.rel}: ${e.message}; tento outra vez.`); t.bytesFeitos = base; continue; }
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
      // Paused or the PC drive went away: it starts again later, so it is not a failure in the history.
      if (interrompido) tr.semHistorico = true;
      else if (t.cancelada && !ok) tr.cancelado = true;
      srvTr._untrack(tr);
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
        if (item.conv && item.conv.estado === 'falhou') this._marcarComErroEnviado(par, relLocal);
        else if (!pronto) this._depoisDeEnviarOriginal(par, relLocal);
        if (pronto) await this._depoisDoEnvioConvertido(par, t, pronto, st, tabela);
        else if (item.origem) delete tabela[chave(item.origem)]; // foi o original: deixa de valer pelo MP4
        else {
          // MP4 convertido numa sincronização anterior (está ao lado do original) que só agora subiu.
          const kd = chave(relDestino);
          const kOrig = Object.keys(tabela).find((k) => tabela[k] && chave(tabela[k].mp4 || '') === kd);
          if (kOrig) {
            const relOrig = ((plano._lidos && plano._lidos.get(kOrig)) || {}).rel || kOrig; // a chave está em minúsculas
            await this._reciclarOriginal(par, t, tabela, relOrig, path.join(par.local, ...relOrig.split('/')));
            this._guardar();
          }
        }
        if (Date.now() - guardadoEm > 15000) { this._guardar(); guardadoEm = Date.now(); }
      }
      if (t.cancelarNoFim) { t.cancelada = true; break; }
    }
    } finally {
      // Fim (ou cancelado): para a conversão em curso e apaga o que ficou na pasta temporária.
      if (t.conv) {
        t.terminou = true;
        // «Cancelar» espera que a conversão em curso acabe (o MP4 fica na pasta e sobe na próxima sincronização);
        // «Cancelar já», ou MP4 temporários (que se perdiam), interrompem-na.
        if (t.conv.ctl && (t.cancelarImediato || !t.conv.opcoes.guardarAoLado || !t.cancelada)) try { t.conv.ctl.abort(); } catch {}
        else if (t.conv.ctl) { t.esperaFimConversao = true; this.log('[Sincronizar] A cancelar: à espera que a conversão em curso acabe.'); }
        if (trabalhador) await trabalhador;
        if (sondador) await sondador;
        t.esperaFimConversao = false;
        for (const v of t.conv.videos) if (v.conv && v.conv.estado === 'pronto' && v.conv.temporario) try { fs.rmSync(v.conv.ficheiro, { force: true }); } catch {}
        // Com várias sincronizações, a pasta temporária pode ser partilhada: só se apaga se nenhuma outra a usa.
        const emUso = (p) => [...this.tarefas.values()].some((x) => x !== t && x.ativa && x.conv && x.conv.pastas.has(p));
        for (const p of t.conv.pastas) if (!emUso(p)) conversao.limparPastaConversao(p);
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
    if (!t.soConverter) for (const [k, l] of plano._local) {
      if (l.tipo === 'file' && l.size && !memoria[k] && !plano.enviar.some((x) => chave(x.rel) === k)) memoria[k] = { size: l.size, mtime: l.mtime };
    }
    if (!t.cancelada && t.apagarTotal) {
      t.fase = 'a mover para a Reciclagem';
      for (const it of plano.apagar) {
        await this._esperarSePausada(t, par);
        if (t.cancelada) break;
        atualizarAlvo();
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
    if (!pronto.temporario) await this._reciclarOriginal(par, t, tabela, pronto.relOrig, pronto.origLocal);
    this._guardar();
  }

  /**
   * MP4 enviado e o original ainda na pasta: se a escolha for «Reciclagem», manda-o para a Reciclagem do PC.
   * Num disco sem Reciclagem (pen, cartão SD, rede) move-o para «Teldra - converted originals» na raiz desse
   * disco, em vez de o apagar de vez. Também serve para MP4 convertidos numa sincronização anterior que só agora subiram.
   */
  async _reciclarOriginal(par, t, tabela, relOrig, origLocal) {
    if (normConversao(par.conversao).original !== 'reciclar' || !fs.existsSync(origLocal)) return;
    const kOrig = chave(relOrig);
    const avisar = (msg) => { if (t.conv && !t.conv.avisos.includes(msg)) t.conv.avisos.push(msg); this.log(`[Sincronizar] ${msg}`); };
    try {
      await conversao.paraReciclagemDoPc(origLocal);
      delete tabela[kOrig];
      this.log(`[Sincronizar] Original na Reciclagem do PC: ${relOrig}`);
    } catch (e) {
      let erro = e;
      if (e.code === 'ESEMRECICLAGEM') {
        try {
          const raiz = conversao.raizDoDisco(origLocal);
          const alvo = path.join(raiz, conversao.PASTA_ORIGINAIS, ...relOrig.split('/'));
          conversao.moverFicheiro(origLocal, alvo);
          delete tabela[kOrig];
          avisar(`Este disco não tem Reciclagem: o original foi para ${path.join(raiz, conversao.PASTA_ORIGINAIS)}`);
          return;
        } catch (e2) { erro = e2; }
      }
      avisar(`O original ficou na pasta (não foi para a Reciclagem): ${relOrig}: ${erro.message}`);
    }
  }

  /** Pausa = envio E conversão parados: o ffmpeg em curso fica suspenso a meio e continua no mesmo ponto ao retomar. */
  _pausarConversao(t, pausado) {
    const p = t && t.conv && t.conv.proc;
    if (!p || p.pausado === !!pausado) return;
    p.pausado = !!pausado;
    if (p.cp) (pausado ? conversao.suspenderFfmpeg(p.cp) : conversao.retomarFfmpeg(p.cp)).then((ok) => {
      if (!ok && pausado) this.log(`[Sincronizar] «${t.nome}»: não consegui suspender a conversão em curso (continua até ao fim do vídeo).`);
    });
  }
  pausar(pausada, id) {
    const t = this._tarefaDe(id);
    if (!t || !t.ativa) return this.estadoTarefa(id);
    if (pausada && !t.pausada) t._pausaDesde = Date.now();
    if (!pausada && t.pausada && t._pausaDesde) { t._tempoPausa += Date.now() - t._pausaDesde; t._pausaDesde = 0; }
    t.pausada = !!pausada;
    this._pausarConversao(t, !!pausada);
    if (!pausada) { t.interromper = false; t.motivoPausa = null; }
    return this.estadoTarefa(t.parId);
  }
  /**
   * Cancelar, como a pausa: com um ficheiro a meio, espera que ele acabe de subir e só então para
   * («A cancelar…»). Sem ficheiro a meio (ou com imediato, «Cancelar já»), para logo e descarta o envio em curso.
   */
  cancelar(imediato, id) {
    const t = this._tarefaDe(id);
    if (!t || !t.ativa) return this.estadoTarefa(id);
    if (t.pausada && t._pausaDesde) { t._tempoPausa += Date.now() - t._pausaDesde; t._pausaDesde = 0; }
    t.pausada = false;
    this._pausarConversao(t, false); // o cancelamento suave espera pelo fim da conversão: não pode ficar suspensa
    // Cancelar: não começa nada novo (nem envio nem conversão) e espera que o envio e a conversão em curso acabem.
    // Sem nada em curso (ou «Cancelar já», ou FloodWait), cancela logo.
    const convEmCurso = !!(t.conv && t.conv.ctl);
    if (imediato || (!t.atual && !convEmCurso) || t.esperaFloodAte) {
      t.cancelada = true; t.cancelarImediato = true; t.esperaFloodAte = 0; t.interromper = !!t.atual;
      if (t.conv && t.conv.ctl) try { t.conv.ctl.abort(); } catch {}
    } else {
      t.cancelarNoFim = true;
    }
    return this.estadoTarefa(t.parId);
  }
  /** Desiste do cancelamento pedido enquanto o ficheiro em curso ainda sobe. */
  naoCancelar(id) {
    const t = this._tarefaDe(id);
    if (t && t.ativa && t.cancelarNoFim && !t.cancelada) t.cancelarNoFim = false;
    return this.estadoTarefa(t ? t.parId : id);
  }
  /** Em pausa, sem esperar pelo fim do ficheiro em curso: interrompe-o (recomeça do zero ao retomar). */
  interromperAgora(id) {
    const t = this._tarefaDe(id);
    if (t && t.ativa && t.pausada && t.atual) t.interromper = true;
    return this.estadoTarefa(t ? t.parId : id);
  }

  /** Todas as tarefas (uma por sincronização): as que correm primeiro, depois as que acabaram, mais recentes primeiro. */
  estadoTarefas() {
    return [...this.tarefas.values()].sort((a, b) => (b.ativa - a.ativa) || (b.inicio - a.inicio)).map((t) => this.estadoTarefa(t.parId));
  }
  estadoTarefa(id) {
    const t = this._tarefaDe(id);
    if (!t) return null;
    const agora = t.fim || Date.now();
    const decorrido = Math.max(1, agora - t.inicio - t._tempoPausa - (t._pausaDesde ? agora - t._pausaDesde : 0));
    // Os ficheiros com erro não contam como enviados: nem na percentagem, nem na velocidade.
    const bytesEnviados = Math.max(0, t.bytesFeitos - (t.bytesComErro || 0));
    const velocidade = bytesEnviados / (decorrido / 1000);
    const falta = Math.max(0, t.bytesTotal - t.bytesFeitos);
    const pct = t.soConverter && t.conv ? Math.min(100, ((t.conv.feitos + ((t.conv.atual && t.conv.atual.pct) || 0) / 100) / Math.max(1, t.conv.total)) * 100)
      : t.bytesTotal > 0 ? Math.min(100, (bytesEnviados / t.bytesTotal) * 100)
      : (t.ficheirosTotal ? (Math.max(0, t.ficheirosFeitos - (t.ficheirosComErro || 0)) / t.ficheirosTotal) * 100 : 100);
    return {
      parId: t.parId, nome: t.nome, modo: t.modo, soConverter: !!t.soConverter, ativa: t.ativa, fase: t.fase, pausada: t.pausada, automatico: t.automatico,
      ficheirosTotal: t.ficheirosTotal, ficheirosFeitos: t.ficheirosFeitos, enviados: t.enviados || 0, ficheirosComErro: t.ficheirosComErro || 0,
      porEnviar: t.fila.length, bytesComErro: t.bytesComErro || 0, motivoPausa: t.pausada && t.motivoPausa ? t.motivoPausa : null, bytesTotal: t.bytesTotal, bytesFeitos: t.bytesFeitos,
      pastasTotal: t.pastasTotal || 0, pastasFeitas: t.pastasFeitas || 0,
      apagarTotal: t.apagarTotal, apagados: t.apagados, apagamentosAdiados: t.apagamentosAdiados,
      atual: t.atual, aPausar: !!(t.pausada && t.atual), aInterromper: !!t.interromper,
      aCancelar: !!((t.cancelarNoFim || t.cancelada) && (t.atual || (t.conv && t.conv.ctl))), cancelarJa: !!(t.cancelada && t.interromper),
      cancelarEspera: (t.cancelarNoFim || t.cancelada) && !t.cancelarImediato ? { envio: !!t.atual, conversao: !!(t.conv && t.conv.ctl) } : null, percentagem: Math.round(pct * 10) / 10,
      velocidade: Math.round(velocidade), segundosRestantes: velocidade > 0 && t.ativa ? Math.round(falta / velocidade) : null,
      esperaFloodSeg: t.esperaFloodAte ? Math.max(0, Math.ceil((t.esperaFloodAte - Date.now()) / 1000)) : 0,
      erros: t.erros.slice(-30), totalErros: t.erros.length, errosResumo: resumirErros(t.erros), inicio: t.inicio, fim: t.fim,
      conversao: t.conv ? {
        total: t.conv.total, feitos: t.conv.feitos, convertidos: t.conv.convertidos,
        // Os que já foram resolvidos na janela «Vídeos com erro» deixam de contar (antes o aviso ficava até ao fim).
        falhados: t.conv.opcoes.seFalhar === 'enviar' && !t.conv.opcoes.soConverter ? t.conv.falhados
          : (t.conv.falhadosRels || []).filter((k) => { const ce = this.dados.comErro[t.parId]; return ce && ce[k] && !ce[k].enviado; }).length,
        atual: t.conv.atual ? { rel: t.conv.atual.rel, pct: t.conv.atual.pct, acao: t.conv.atual.acao, formato: t.conv.atual.formato, codificador: t.conv.atual.codificador || '' } : null,
        prontos: t.conv.videos.filter((x) => x.conv && x.conv.estado === 'pronto').length,
        aEsperar: !!t.esperaConversao, avisos: t.conv.avisos.slice(-5), formato: conversao.FORMATO_NATIVO,
        semEspaco: t.conv.semEspaco, aEsperarVez: !!t.conv.aEsperarVez, soConverter: !!t.soConverter, independente: !!t.conv.opcoes.guardarAoLado, seFalhar: t.conv.opcoes.seFalhar || 'nao-enviar',
      } : null,
    };
  }

  /** Ficheiros que ainda faltam enviar (para o panorama de envios do painel). */
  listarFila() {
    const out = [];
    for (const t of this.tarefas.values()) {
      if (!t.ativa) continue;
      const par = this.dados.pares.find((x) => x.id === t.parId);
      for (const x of t.fila) out.push({ nome: baseOf(x.rel), caminho: par ? norm(par.destino + '/' + x.rel) : x.rel, bytes: x.bytes, origem: 'sincronizacao', par: t.nome });
    }
    return out;
  }

  // ---------- Agendamento ----------
  iniciarAgendamento(intervaloVerificacaoMs = 60000) {
    this.pararAgendamento();
    this._agenda = setInterval(() => this._verificarAgenda(), intervaloVerificacaoMs);
    if (this._agenda.unref) this._agenda.unref();
  }
  pararAgendamento() { if (this._agenda) clearInterval(this._agenda); this._agenda = null; }
  _verificarAgenda(agora = Date.now()) {
    let r = null;
    for (const p of this.dados.pares) {
      if (!p.intervaloMin) continue;
      const tp = this.tarefas.get(p.id);
      if (tp && tp.ativa) continue;
      const ultima = (p.ultimo && p.ultimo.quando) || p.criado || 0;
      if (agora - ultima < p.intervaloMin * 60000) continue;
      try { r = this.iniciar(p.id, { automatico: true }); continue; }
      catch (e) {
        p.ultimo = { quando: agora, fase: 'não correu', erroMsg: e.message, enviados: 0, bytes: 0, apagados: 0, erros: 1 };
        this._guardar();
        this.log(`[Sincronizar] «${p.nome}» agendada não correu: ${e.message}`);
      }
    }
    return r;
  }

  // ---------- Escolher pasta (janela nativa do sistema) ----------
  escolherPasta(titulo = 'Pasta do PC a sincronizar') {
    // O título entra num script: só letras simples e espaços.
    const rotulo = String(titulo).replace(/[^A-Za-z0-9 ]/g, '');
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
          '$d.Description = "' + rotulo + '"; $d.ShowNewFolderButton = $true',
          '$r = $d.ShowDialog($f); $f.Close()',
          'if ($r -eq "OK") { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }',
        ].join('\n');
        const codificado = Buffer.from(ps, 'utf16le').toString('base64');
        execFile('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', codificado], { windowsHide: true, timeout: 600000 }, fim);
      } else {
        execFile('zenity', ['--file-selection', '--directory', '--title=' + rotulo], { timeout: 600000 }, (e, out) => {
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
      try { this._importarComErroDoRegisto(); } catch (e) { this.log('[Sincronizar] Vídeos com erro do registo:', e.message); }
      return srv._json(res, 200, { pares: this.listarPares(), tarefa: this.estadoTarefa(), tarefas: this.estadoTarefas(), exclusoesPadrao: EXCLUSOES_PADRAO });
    }
    if (p === base + '/estado' && req.method === 'GET') return srv._json(res, 200, { tarefa: this.estadoTarefa(), tarefas: this.estadoTarefas() });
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
    const tid = b.id ? String(b.id) : undefined;
    const comTodas = (tarefa) => ({ ok: true, tarefa, tarefas: this.estadoTarefas() });
    if (p === base + '/iniciar') return srv._json(res, 200, comTodas(this.iniciar(String(b.id || ''), { confirmarApagar: !!b.confirmarApagar })));
    if (p === base + '/pausar') return srv._json(res, 200, comTodas(this.pausar(!!b.pausada, tid)));
    if (p === base + '/interromper') return srv._json(res, 200, comTodas(this.interromperAgora(tid)));
    if (p === base + '/cancelar') return srv._json(res, 200, comTodas(this.cancelar(!!b.imediato, tid)));
    if (p === base + '/nao-cancelar') return srv._json(res, 200, comTodas(this.naoCancelar(tid)));
    if (p === base + '/subpastas') {
      const local = String(b.local || '').trim();
      if (!local || !path.isAbsolute(local)) return srv._json(res, 400, { error: 'Indica primeiro a pasta do PC com o caminho completo.' });
      return srv._json(res, 200, { ok: true, subpastas: listarSubpastas(local, String(b.rel || '')) });
    }
    if (p === base + '/repetidos') return srv._json(res, 200, { ok: true, ...this.listarRepetidos(String(b.id || '')) });
    if (p === base + '/repetidos/limpar') return srv._json(res, 200, { ok: true, ...(await this.limparRepetidos(String(b.id || ''), [].concat(b.ids || []).map(String).slice(0, 50))) });
    if (p === base + '/com-erro') return srv._json(res, 200, { ok: true, ...this.listarComErro(String(b.id || '')) });
    if (p === base + '/com-erro/reciclar') return srv._json(res, 200, { ok: true, ...(await this.reciclarComErro(String(b.id || ''), [].concat(b.rels || []).map(String))) });
    if (p === base + '/com-erro/apagar-disco') return srv._json(res, 200, { ok: true, ...(await this.apagarComErroDoDisco(String(b.id || ''), [].concat(b.rels || []).map(String))) });
    if (p === base + '/com-erro/enviar-original') return srv._json(res, 200, { ok: true, ...this.enviarOriginalComErro(String(b.id || ''), [].concat(b.rels || []).map(String)) });
    if (p === base + '/com-erro/usar-mp4') return srv._json(res, 200, { ok: true, ...this.usarMp4ComErro(String(b.id || ''), [].concat(b.rels || []).map(String)) });
    if (p === base + '/com-erro/descartar-mp4') return srv._json(res, 200, { ok: true, ...this.descartarMp4ComErro(String(b.id || ''), [].concat(b.rels || []).map(String)) });
    if (p === base + '/com-erro/tentar') return srv._json(res, 200, this.tentarComErro(String(b.id || ''), String(b.rel || '')));
    if (p === base + '/com-erro/abrir') return srv._json(res, 200, this.abrirComErro(String(b.id || ''), String(b.rel || ''), String(b.onde || 'vlc')));
    if (p === base + '/escolher-pasta') return srv._json(res, 200, await this.escolherPasta(b.para === 'cache' ? 'Teldra cache' : undefined));
    return srv._json(res, 404, { error: 'Endpoint não encontrado' });
  }
}

module.exports = { Sincronizacao, calcularPlano, criarFiltro, sugestoesPastaEspecial, lerPastaLocal, lerPastaRemota, aplicarConvertidos, pastasDvd, normConversao, ehDoSistema, nomeMp4Livre, normPastasExcluidas, filtroComPastas, listarSubpastas, EXCLUSOES_PADRAO, LIMITE_APAGAR };
