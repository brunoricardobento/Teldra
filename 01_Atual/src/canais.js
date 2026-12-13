'use strict';
/**
 * Gestão de canais (discos) do Telegram, compatível com o TeleDrive v1.6.0 para Windows.
 *
 * Regras lidas no próprio TeleDrive (DesktopTelegramClient / ChannelRepositoryImpl):
 *   - Um disco é um canal de transmissão privado (sem @username), criado pela própria conta.
 *   - O título é "TeleDrive" (disco predefinido) ou começa por "TeleDrive" ("TeleDrive Fotos").
 *   - A descrição contém a marca `#teledrive-storage`. Sem ela o TeleDrive ignora o canal.
 *   - Criar: título "TeleDrive " + nome e descrição `#teledrive-storage`.
 *   - O canal ativo é uma preferência local de cada dispositivo; não fica gravado no Telegram.
 *   - Não se apaga o último disco que resta.
 *
 * Discos só do Teldra (escolha do utilizador): qualquer nome, marca `#teldra-storage`.
 * O TeleDrive não os vê; podem tornar-se compatíveis mais tarde (prefixo + marca do TeleDrive).
 */

const PREFIXO = 'TeleDrive';
const MARCA = '#teledrive-storage';
const MARCA_TELDRA = '#teldra-storage';
const PALAVRA_APAGAR = 'APAGAR';
// Proteção contra apagamento por engano no próprio Telegram. O sufixo fica só no título do
// Telegram: o Teldra nunca o mostra. O TeleDrive continua a reconhecer o canal, porque o
// título continua a começar por "TeleDrive".
//
// Os avisos (sufixo do título, descrição e mensagem fixada) são escritos na língua do Teldra (as 8 de src/idiomas.js). Pedido do
// Bruno (11/12): mudam sozinhos só ao criar o disco e quando o utilizador muda a língua nas Definições; nunca no
// arranque, para dois aparelhos em línguas diferentes não andarem a trocá-los. O Teldra reconhece-os em todas.
const MARCA_AVISO_FIXADO = '#teldra-aviso';
const LINGUAS = {
  pt: {
    sufixo: ' (NÃO APAGAR NO TELEGRAM)',
    aviso: '⚠️ Este canal é um disco (Teldra/TeleDrive). Não o apagues nem apagues as mensagens: os ficheiros desaparecem para sempre.',
    fixado: [
      '📌 Este canal é um DISCO de armazenamento (Teldra / TeleDrive).',
      'Cada mensagem com ficheiro é um ficheiro guardado no disco.',
      '',
      '⚠️ NÃO APAGUES este canal nem as mensagens dele: os ficheiros perdem-se para sempre.',
      'Para gerir o disco usa o Teldra ou o TeleDrive.',
    ],
  },
  en: {
    sufixo: ' (DO NOT DELETE IN TELEGRAM)',
    aviso: '⚠️ This channel is a drive (Teldra/TeleDrive). Do not delete it or its messages: the files would be lost forever.',
    fixado: [
      '📌 This channel is a storage DRIVE (Teldra / TeleDrive).',
      'Each message with a file is a file stored on the drive.',
      '',
      '⚠️ DO NOT DELETE this channel or its messages: the files would be lost forever.',
      'To manage the drive, use Teldra or TeleDrive.',
    ],
  },
  zh: {
    sufixo: '（请勿在 Telegram 中删除）',
    aviso: '⚠️ 此频道是一个磁盘（Teldra/TeleDrive）。请勿删除它或其中的消息：文件将永久丢失。',
    fixado: [
      '📌 此频道是一个存储磁盘（Teldra / TeleDrive）。',
      '每条带文件的消息就是磁盘中保存的一个文件。',
      '',
      '⚠️ 请勿删除此频道或其中的消息：文件将永久丢失。',
      '请使用 Teldra 或 TeleDrive 管理此磁盘。',
    ],
  },
  'pt-BR': {
    sufixo: ' (NÃO APAGUE NO TELEGRAM)',
    aviso: '⚠️ Este canal é um disco (Teldra/TeleDrive). Não apague o canal nem as mensagens: os arquivos somem para sempre.',
    fixado: [
      '📌 Este canal é um DISCO de armazenamento (Teldra / TeleDrive).',
      'Cada mensagem com arquivo é um arquivo salvo no disco.',
      '',
      '⚠️ NÃO APAGUE este canal nem as mensagens dele: os arquivos se perdem para sempre.',
      'Para gerenciar o disco, use o Teldra ou o TeleDrive.',
    ],
  },
  es: {
    sufixo: ' (NO BORRAR EN TELEGRAM)',
    aviso: '⚠️ Este canal es un disco (Teldra/TeleDrive). No lo borres ni borres sus mensajes: los archivos se perderían para siempre.',
    fixado: [
      '📌 Este canal es un DISCO de almacenamiento (Teldra / TeleDrive).',
      'Cada mensaje con un archivo es un archivo guardado en el disco.',
      '',
      '⚠️ NO BORRES este canal ni sus mensajes: los archivos se perderían para siempre.',
      'Para gestionar el disco, usa Teldra o TeleDrive.',
    ],
  },
  it: {
    sufixo: ' (NON ELIMINARE SU TELEGRAM)',
    aviso: '⚠️ Questo canale è un disco (Teldra/TeleDrive). Non eliminarlo e non eliminarne i messaggi: i file andrebbero persi per sempre.',
    fixado: [
      '📌 Questo canale è un DISCO di archiviazione (Teldra / TeleDrive).',
      'Ogni messaggio con un file è un file salvato sul disco.',
      '',
      '⚠️ NON ELIMINARE questo canale né i suoi messaggi: i file andrebbero persi per sempre.',
      'Per gestire il disco, usa Teldra o TeleDrive.',
    ],
  },
  id: {
    sufixo: ' (JANGAN HAPUS DI TELEGRAM)',
    aviso: '⚠️ Kanal ini adalah disk (Teldra/TeleDrive). Jangan hapus kanal ini atau pesannya: file akan hilang selamanya.',
    fixado: [
      '📌 Kanal ini adalah DISK penyimpanan (Teldra / TeleDrive).',
      'Setiap pesan berisi file adalah file yang disimpan di disk.',
      '',
      '⚠️ JANGAN HAPUS kanal ini atau pesan-pesannya: file akan hilang selamanya.',
      'Untuk mengelola disk, gunakan Teldra atau TeleDrive.',
    ],
  },
  ru: {
    sufixo: ' (НЕ УДАЛЯТЬ В TELEGRAM)',
    aviso: '⚠️ Этот канал — диск (Teldra/TeleDrive). Не удаляйте его и его сообщения: файлы будут потеряны навсегда.',
    fixado: [
      '📌 Этот канал — ДИСК для хранения файлов (Teldra / TeleDrive).',
      'Каждое сообщение с файлом — это файл, сохранённый на диске.',
      '',
      '⚠️ НЕ УДАЛЯЙТЕ этот канал и его сообщения: файлы будут потеряны навсегда.',
      'Для управления диском используйте Teldra или TeleDrive.',
    ],
  },
};
let linguaAtual = 'pt';
function lingua(l) { return LINGUAS[l] ? l : linguaAtual; }
/** Língua dos avisos nos discos novos (a do Teldra). */
function definirLingua(l) { if (LINGUAS[l]) linguaAtual = l; return linguaAtual; }
function obterLingua() { return linguaAtual; }
const textoFixado = (l) => [...LINGUAS[lingua(l)].fixado, '', MARCA_AVISO_FIXADO].join('\n');
const SUFIXOS = Object.values(LINGUAS).map((x) => x.sufixo);
const AVISOS = Object.values(LINGUAS).map((x) => x.aviso);
// Constantes em português (compatibilidade com o código e os testes antigos)
const SUFIXO = LINGUAS.pt.sufixo;
const LIMITE_TITULO = 128;
const MAX_NOME_LIVRE = LIMITE_TITULO - SUFIXO.length;          // nome inteiro, sem prefixo
const MAX_NOME_COMPAT = MAX_NOME_LIVRE - (PREFIXO.length + 1); // depois de "TeleDrive "
const AVISO_DESCRICAO = LINGUAS.pt.aviso;
const TEXTO_FIXADO = textoFixado('pt');
const LIMITE_DESCRICAO = 255;

function ehTituloDisco(titulo) {
  const t = String(titulo || '');
  return t === PREFIXO || t.startsWith(PREFIXO);
}

/** Tira o sufixo de proteção (só existe no Telegram). */
function semSufixo(titulo) {
  const t = String(titulo || '');
  const suf = SUFIXOS.find((x) => t.endsWith(x)) || SUFIXOS.find((x) => t.endsWith(x.trim()));
  return suf ? t.slice(0, -(t.endsWith(suf) ? suf.length : suf.trim().length)).trim() : t;
}

function limparNome(nome) {
  return semSufixo(String(nome || '').replace(/\s+/g, ' ').trim()).trim();
}

/**
 * Nome escrito no Teldra -> título no Telegram.
 *   compatível: "Fotos" -> "TeleDrive Fotos (NÃO APAGAR NO TELEGRAM)"; "" -> "TeleDrive (…)"
 *   só Teldra:  "Fotos" -> "Fotos (NÃO APAGAR NO TELEGRAM)"
 * Recusa nomes que passem do limite de 128 caracteres do Telegram (ou corta, com truncar).
 */
function tituloDeNome(nome, compativel = true, { truncar = false, lingua: l } = {}) {
  const n = limparNome(nome);
  const suf = LINGUAS[lingua(l)].sufixo;
  const maxLivre = LIMITE_TITULO - suf.length;
  let base = compativel ? (!n ? PREFIXO : (ehTituloDisco(n) ? n : `${PREFIXO} ${n}`)) : n;
  if (!base) return '';
  if (base.length > maxLivre) {
    if (!truncar) {
      throw erro(`O nome é demasiado comprido: no máximo ${compativel ? maxLivre - (PREFIXO.length + 1) : maxLivre} caracteres.`);
    }
    base = base.slice(0, maxLivre).trim();
  }
  return base + suf;
}

/** Título do Telegram -> nome mostrado no Teldra (sem prefixo nem sufixo). */
function nomeDeTitulo(titulo) {
  const t = semSufixo(titulo);
  if (t === PREFIXO) return PREFIXO;
  if (t.startsWith(PREFIXO)) return t.slice(PREFIXO.length).trim() || PREFIXO;
  return t;
}

function temMarca(about) {
  return String(about || '').includes(MARCA);
}

function temMarcaTeldra(about) {
  return String(about || '').includes(MARCA_TELDRA);
}

function aboutComMarca(about, marca = MARCA) {
  const cur = String(about || '').trim();
  if (cur.includes(marca)) return cur;
  return cur ? `${cur}\n${marca}` : marca;
}

/** Descrição com a marca e o aviso, sem passar do limite do Telegram (255). */
function aboutProtegido(about, marca = MARCA, l) {
  const aviso = LINGUAS[lingua(l)].aviso;
  // Tira o aviso noutra língua (se houver) e põe o desta
  let base = String(about || '');
  for (const a of AVISOS) if (a !== aviso) base = base.split(a).join('');
  base = base.replace(/\n{2,}/g, '\n').trim();
  let cur = aboutComMarca(base, marca);
  if (!cur.includes(aviso)) cur = `${cur}\n${aviso}`;
  if (cur.length <= LIMITE_DESCRICAO) return cur;
  // Não cabe: fica só o essencial (as marcas que já lá estavam e o aviso).
  const marcas = [MARCA, MARCA_TELDRA].filter((m) => m === marca || String(about || '').includes(m));
  return `${marcas.join('\n')}\n${aviso}`.slice(0, LIMITE_DESCRICAO);
}

/** Escreve o aviso na descrição e fixa a mensagem explicativa no canal. Falhas não são fatais. */
async function protegerCanal(storage, ref, marca, l) {
  try {
    const about = await storage.descricaoCanal(ref);
    const novo = aboutProtegido(about, marca, l);
    if (novo !== about) await storage.definirDescricaoCanal(ref, novo);
  } catch {}
  try {
    if (storage.fixarAviso) await storage.fixarAviso(ref, textoFixado(l), MARCA_AVISO_FIXADO);
  } catch {}
}

/**
 * Reescreve os avisos de todos os discos na língua dada (título, descrição, mensagem fixada).
 * Só quando o utilizador muda a língua do Teldra. O prefixo «TeleDrive» e as marcas ficam intactos.
 */
async function mudarLinguaDiscos(storage, l, { log = () => {}, pausaMs = 1500 } = {}) {
  definirLingua(l);
  const { discos } = await listarCanais(storage);
  let mudados = 0;
  for (const d of discos) {
    try {
      const compativel = d.compativel !== false;
      const titulo = tituloDeNome(compativel ? nomeDeTitulo(d.title) : semSufixo(d.title), compativel, { truncar: true, lingua: l });
      if (titulo && titulo !== d.title) { await storage.renomearCanal(d, titulo); mudados++; }
      await protegerCanal(storage, d, compativel ? MARCA : MARCA_TELDRA, l);
    } catch (e) { log(`[Discos] Avisos de «${d.nome}» não mudaram de língua: ${e.message || e}`); }
    if (pausaMs) await new Promise((r) => setTimeout(r, pausaMs)); // calma com o Telegram (FloodWait)
  }
  return { discos: discos.length, mudados };
}

function confirmacaoValida(texto) {
  return String(texto || '').trim() === PALAVRA_APAGAR;
}

function erro(msg, code = 'EINVAL') {
  return Object.assign(new Error(msg), { code });
}

/**
 * Lista os canais da conta.
 *   `discos`: os que o TeleDrive aceita (seus, privados, título "TeleDrive…" e com a marca).
 *   `outros`: restantes canais; `adotavel` diz se podem passar a disco com o botão
 *             "Usar como disco" e `motivo` explica porque não, quando não podem.
 */
async function listarCanais(storage) {
  const todos = await storage.canaisProprios();
  const discos = [];
  const outros = [];
  for (const c of todos) {
    const criador = c.criador !== false;
    const publico = !!c.publico;
    const compativel = ehTituloDisco(c.title) && temMarca(c.about);
    const item = { id: String(c.id), hash: String(c.hash || '0'), title: c.title, nome: compativel ? nomeDeTitulo(c.title) : semSufixo(c.title), compativel };
    if (criador && !publico && (compativel || temMarcaTeldra(c.about))) { discos.push(item); continue; }
    let motivo = '';
    if (!criador) motivo = 'Não foste tu que criaste este canal.';
    else if (publico) motivo = 'É um canal público (tem @nome). Os discos têm de ser privados.';
    outros.push({
      ...item, tituloVisivel: semSufixo(c.title), adotavel: !motivo, motivo,
      mudaTitulo: !ehTituloDisco(c.title),
      tituloNovo: tituloDeNome(c.title, true, { truncar: true }),
      tituloNovoSoTeldra: tituloDeNome(c.title, false, { truncar: true }),
    });
  }
  const ordenar = (a, b) => (a.nome === PREFIXO ? -1 : b.nome === PREFIXO ? 1 : a.nome.localeCompare(b.nome, 'pt'));
  discos.sort(ordenar);
  outros.sort((a, b) => (b.adotavel - a.adotavel) || ordenar(a, b));
  return { discos, outros, semMarca: outros };
}

/** Escolhe o canal ativo: o guardado, senão o "TeleDrive", senão o primeiro da lista. */
function escolherAtivo(discos, idGuardado) {
  if (!discos.length) return null;
  if (idGuardado) {
    const g = discos.find((d) => d.id === String(idGuardado));
    if (g) return g;
  }
  return discos.find((d) => d.nome === PREFIXO && d.compativel !== false) || discos[0];
}

/**
 * Decide que disco abrir ao ligar a conta (auditoria A3).
 * Com um disco guardado, nunca troca para outro nem cria um novo: se a lista falhou
 * ou o guardado não aparece, espera (o Bruno escolhe no separador "Discos Telegram").
 * Sem disco guardado: usa o que escolherAtivo indicar; sem discos marcados, o caminho antigo
 * (adotar ou criar "TeleDrive"), mas só quando a lista veio mesmo vazia, nunca por erro.
 *  lista: { discos } ou null se a listagem falhou.
 *  Devolve { acao: 'usar', disco } | { acao: 'esperar', motivo } | { acao: 'antigo' }.
 */
function decidirArranque(lista, idGuardado) {
  if (!lista) return { acao: 'esperar', motivo: 'lista-falhou' };
  if (idGuardado) {
    const g = lista.discos.find((d) => d.id === String(idGuardado));
    return g ? { acao: 'usar', disco: g } : { acao: 'esperar', motivo: 'guardado-ausente' };
  }
  const e = escolherAtivo(lista.discos, null);
  return e ? { acao: 'usar', disco: e } : { acao: 'antigo' };
}

function descreverDisco(ref, titulo, compativel) {
  return { id: String(ref.id), hash: String(ref.hash || '0'), title: titulo, nome: compativel ? nomeDeTitulo(titulo) : semSufixo(titulo), compativel };
}

/**
 * Cria um disco. Compatível (por omissão): "TeleDrive " + nome e `#teledrive-storage`.
 * Só Teldra: o nome tal como escrito e `#teldra-storage`.
 */
async function criarCanal(storage, nome, { compativel = true } = {}) {
  const titulo = tituloDeNome(nome, compativel);
  if (!titulo) throw erro('Escreve um nome para o disco.');
  const marca = compativel ? MARCA : MARCA_TELDRA;
  const c = await storage.criarCanalComDescricao(titulo, aboutProtegido('', marca));
  // Garante marca e aviso mesmo que o servidor tenha ignorado a descrição; fixa a mensagem.
  await protegerCanal(storage, c, marca);
  return descreverDisco(c, c.title || titulo, compativel);
}

async function renomearCanal(storage, ref, nome, { compativel = true } = {}) {
  const titulo = tituloDeNome(nome, compativel);
  if (!titulo) throw erro('Escreve um nome para o disco.');
  await storage.renomearCanal(ref, titulo);
  await protegerCanal(storage, ref, compativel ? MARCA : MARCA_TELDRA);
  return descreverDisco(ref, titulo, compativel);
}

/**
 * "Usar como disco": junta o prefixo "TeleDrive " ao título, se faltar, e escreve a marca
 * na descrição. Fica compatível com o TeleDrive original.
 */
async function adotarCanal(storage, ref, { compativel = true } = {}) {
  if (ref.adotavel === false) throw erro(ref.motivo || 'Este canal não pode ser usado como disco.', 'EPERM');
  const atual = ref.title || '';
  const marca = compativel ? MARCA : MARCA_TELDRA;
  const titulo = tituloDeNome(atual, compativel, { truncar: true }) || atual;
  if (titulo !== atual) await storage.renomearCanal(ref, titulo);
  const about = await storage.descricaoCanal(ref);
  if (!String(about || '').includes(marca)) await storage.definirDescricaoCanal(ref, aboutComMarca(about, marca));
  await protegerCanal(storage, ref, marca);
  return descreverDisco(ref, titulo, compativel);
}

/** Liga a compatibilidade com o TeleDrive num disco só do Teldra. */
function tornarCompativel(storage, ref) {
  return adotarCanal(storage, ref, { compativel: true });
}
const marcarCanal = adotarCanal;

/** Apaga o canal no Telegram. Exige a palavra APAGAR e recusa o último disco. */
async function apagarCanal(storage, ref, { confirmacao, totalDiscos }) {
  if (!confirmacaoValida(confirmacao)) {
    throw erro(`Para apagar, escreve exatamente ${PALAVRA_APAGAR}.`);
  }
  if (typeof totalDiscos === 'number' && totalDiscos <= 1) {
    throw erro('Este é o único disco da conta. Cria outro disco antes de apagar este.', 'EPERM');
  }
  await storage.apagarCanal(ref);
}

module.exports = {
  decidirArranque,
  PREFIXO, MARCA, MARCA_TELDRA, PALAVRA_APAGAR, temMarcaTeldra, tornarCompativel,
  SUFIXO, SUFIXOS, LINGUAS, MAX_NOME_LIVRE, MAX_NOME_COMPAT, AVISO_DESCRICAO, TEXTO_FIXADO, MARCA_AVISO_FIXADO,
  definirLingua, obterLingua, textoFixado, mudarLinguaDiscos,
  semSufixo, aboutProtegido, protegerCanal,
  ehTituloDisco, tituloDeNome, nomeDeTitulo, temMarca, aboutComMarca, confirmacaoValida,
  listarCanais, escolherAtivo, criarCanal, renomearCanal, adotarCanal, marcarCanal, apagarCanal,
};
