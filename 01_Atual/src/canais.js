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
const SUFIXO = ' (NÃO APAGAR NO TELEGRAM)';
const LIMITE_TITULO = 128;
const MAX_NOME_LIVRE = LIMITE_TITULO - SUFIXO.length;          // nome inteiro, sem prefixo
const MAX_NOME_COMPAT = MAX_NOME_LIVRE - (PREFIXO.length + 1); // depois de "TeleDrive "
const AVISO_DESCRICAO = '⚠️ Este canal é um disco (Teldra/TeleDrive). Não o apagues nem apagues as mensagens: os ficheiros desaparecem para sempre.';
const MARCA_AVISO_FIXADO = '#teldra-aviso';
const TEXTO_FIXADO = [
  '📌 Este canal é um DISCO de armazenamento (Teldra / TeleDrive).',
  'Cada mensagem com ficheiro é um ficheiro guardado no disco.',
  '',
  '⚠️ NÃO APAGUES este canal nem as mensagens dele: os ficheiros perdem-se para sempre.',
  'Para gerir o disco usa o Teldra ou o TeleDrive.',
  '',
  MARCA_AVISO_FIXADO,
].join('\n');
const LIMITE_DESCRICAO = 255;

function ehTituloDisco(titulo) {
  const t = String(titulo || '');
  return t === PREFIXO || t.startsWith(PREFIXO);
}

/** Tira o sufixo de proteção (só existe no Telegram). */
function semSufixo(titulo) {
  const t = String(titulo || '');
  return t.endsWith(SUFIXO) ? t.slice(0, -SUFIXO.length).trim() : t;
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
function tituloDeNome(nome, compativel = true, { truncar = false } = {}) {
  const n = limparNome(nome);
  let base = compativel ? (!n ? PREFIXO : (ehTituloDisco(n) ? n : `${PREFIXO} ${n}`)) : n;
  if (!base) return '';
  if (base.length > MAX_NOME_LIVRE) {
    if (!truncar) {
      throw erro(`O nome é demasiado comprido: no máximo ${compativel ? MAX_NOME_COMPAT : MAX_NOME_LIVRE} caracteres.`);
    }
    base = base.slice(0, MAX_NOME_LIVRE).trim();
  }
  return base + SUFIXO;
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
function aboutProtegido(about, marca = MARCA) {
  let cur = aboutComMarca(about, marca);
  if (!cur.includes(AVISO_DESCRICAO)) cur = `${cur}\n${AVISO_DESCRICAO}`;
  if (cur.length <= LIMITE_DESCRICAO) return cur;
  // Não cabe: fica só o essencial (as marcas que já lá estavam e o aviso).
  const marcas = [MARCA, MARCA_TELDRA].filter((m) => m === marca || String(about || '').includes(m));
  return `${marcas.join('\n')}\n${AVISO_DESCRICAO}`.slice(0, LIMITE_DESCRICAO);
}

/** Escreve o aviso na descrição e fixa a mensagem explicativa no canal. Falhas não são fatais. */
async function protegerCanal(storage, ref, marca) {
  try {
    const about = await storage.descricaoCanal(ref);
    const novo = aboutProtegido(about, marca);
    if (novo !== about) await storage.definirDescricaoCanal(ref, novo);
  } catch {}
  try {
    if (storage.fixarAviso) await storage.fixarAviso(ref, TEXTO_FIXADO, MARCA_AVISO_FIXADO);
  } catch {}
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
  SUFIXO, MAX_NOME_LIVRE, MAX_NOME_COMPAT, AVISO_DESCRICAO, TEXTO_FIXADO, MARCA_AVISO_FIXADO,
  semSufixo, aboutProtegido, protegerCanal,
  ehTituloDisco, tituloDeNome, nomeDeTitulo, temMarca, aboutComMarca, confirmacaoValida,
  listarCanais, escolherAtivo, criarCanal, renomearCanal, adotarCanal, marcarCanal, apagarCanal,
};
