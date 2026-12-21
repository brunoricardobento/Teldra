'use strict';
/**
 * Encriptação compatível com o TeleDrive v1.6.0 (StreamCrypto, PassphraseKdf, KeyBackupCodec, ManifestCodec).
 *
 * Formato verificado nas classes do TeleDrive e testado contra elas (tests/cifra.test.js):
 *   - Chave de conteúdo: 32 bytes aleatórios, a mesma para todos os ficheiros de um dispositivo.
 *   - Parte cifrada: "TDE1" + 0x01 + sal(8). Depois blocos de 1 MiB em AES-256-GCM:
 *       [u32 BE tamanho do bloco cifrado, bit 31 = último bloco] + cifrado + tag(16).
 *     Nonce = sal(8) || índice u32 BE. AAD = u32 1 || u32 índice || byte (1 se último).
 *     Uma parte vazia leva um único bloco vazio marcado como último.
 *   - Legenda: "tde1:" + Base64 padrão de (nonce 12 || AES-GCM(chave, JSON do manifesto) || tag).
 *   - Cópia da chave (teledrive.keybackup, legenda #teledrive-keybackup):
 *       "TDKB" + 0x01 + iterações u32 + sal(16) + u16 tamanho da dica + dica UTF-8 + nonce||GCM(kek, chave),
 *     com kek = PBKDF2-HMAC-SHA256(frase, sal, iterações, 256 bits).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAGIC = Buffer.from('TDE1', 'ascii');
const VERSAO = 1;
const SAL = 8;
const BLOCO = 1024 * 1024;               // StreamCrypto.CHUNK_SIZE
const TAG = 16;
const CABECALHO = MAGIC.length + 1 + SAL; // 13
const BLOCO_GUARDADO = BLOCO + 4 + TAG;   // 1 048 596
const FINAL = 0x80000000;
const PREFIXO_LEGENDA = 'tde1:';
// TeleDrive 1.8+: legenda cifrada com a chave própria do disco (mesmo formato que tde1:).
const PREFIXO_LEGENDA_DISCO = 'tdk1:';

const MAGIC_COPIA = Buffer.from('TDKB', 'ascii');
const ITERACOES = 310000;
const SAL_COPIA = 16;
const MAX_DICA = 128;
const ARQ_COPIA = 'teledrive.keybackup';
const MARCA_COPIA = '#teledrive-keybackup';
// Cópia da Chave Teldra (chave própria de um disco): o mesmo formato TDKB, mas com outro nome para o
// TeleDrive não a confundir com a dele (só guarda uma chave e restaurava esta por engano).
const ARQ_COPIA_TELDRA = 'teldra.keybackup';
const MARCA_COPIA_TELDRA = '#teldra-keybackup';
// TeleDrive 1.8+: a cópia da chave própria de um disco é o mesmo documento teledrive.keybackup, com esta
// marca a seguir a #teledrive-keybackup na legenda, e TDKB versão 2 com âmbito 1.
const MARCA_CHAVE_DISCO = '#drivekey';
const LEGENDA_COPIA_DISCO = `${MARCA_COPIA} ${MARCA_CHAVE_DISCO}`;
/** A legenda é de uma cópia da chave própria de um disco feita pelo TeleDrive 1.8+ (ou no formato dele). */
function ehCopiaChaveDisco(legenda) {
  const cap = String(legenda || '');
  return cap.startsWith(MARCA_COPIA) && cap.includes(MARCA_CHAVE_DISCO);
}

// ---------- Blocos pequenos (legendas e cópia da chave) ----------
function cifrarBytes(chave, claro) {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', chave, nonce);
  const ct = Buffer.concat([c.update(claro), c.final()]);
  return Buffer.concat([nonce, ct, c.getAuthTag()]);
}

function decifrarBytes(chave, blob) {
  if (!blob || blob.length < 12 + TAG) throw new Error('Bloco cifrado demasiado curto');
  const d = crypto.createDecipheriv('aes-256-gcm', chave, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(blob.length - TAG));
  return Buffer.concat([d.update(blob.subarray(12, blob.length - TAG)), d.final()]);
}

function cifrarLegenda(chave, json, prefixo = PREFIXO_LEGENDA) {
  return (prefixo === PREFIXO_LEGENDA_DISCO ? PREFIXO_LEGENDA_DISCO : PREFIXO_LEGENDA) + cifrarBytes(chave, Buffer.from(String(json), 'utf8')).toString('base64');
}

/** Prefixo cifrado da legenda ('tde1:' ou 'tdk1:') ou null. */
function prefixoCifrado(legenda) {
  const cap = String(legenda || '');
  if (cap.startsWith(PREFIXO_LEGENDA)) return PREFIXO_LEGENDA;
  if (cap.startsWith(PREFIXO_LEGENDA_DISCO)) return PREFIXO_LEGENDA_DISCO;
  return null;
}

/** Devolve o JSON (texto) de uma legenda tde1: ou tdk1:, ou lança erro se a chave não serve. */
function decifrarLegenda(chave, legenda) {
  const cap = String(legenda || '');
  const pre = prefixoCifrado(cap);
  if (!pre) throw new Error('Não é uma legenda cifrada');
  return decifrarBytes(chave, Buffer.from(cap.slice(pre.length), 'base64')).toString('utf8');
}

// ---------- Partes de ficheiro (stream em blocos de 1 MiB) ----------
function nonceDe(sal, i) {
  const b = Buffer.alloc(12);
  sal.copy(b, 0);
  b.writeUInt32BE(i >>> 0, 8);
  return b;
}
function aadDe(i, ultimo) {
  const b = Buffer.alloc(9);
  b.writeUInt32BE(1, 0);
  b.writeUInt32BE(i >>> 0, 4);
  b[8] = ultimo ? 1 : 0;
  return b;
}
function numBlocos(claro) { return Math.max(1, Math.ceil(Number(claro) / BLOCO)); }
/** Tamanho no Telegram de uma parte com `claro` bytes (StreamCrypto.storedSize). */
function tamanhoCifrado(claro) { return CABECALHO + numBlocos(claro) * (4 + TAG) + Number(claro); }
/** Tamanho original de uma parte cifrada com `guardado` bytes. */
function tamanhoClaro(guardado) {
  const g = Number(guardado) || 0;
  if (g <= CABECALHO) return 0;
  const n = Math.ceil((g - CABECALHO) / BLOCO_GUARDADO);
  return Math.max(0, g - CABECALHO - n * (4 + TAG));
}

function cifrarBloco(chave, sal, i, ultimo, claro) {
  const c = crypto.createCipheriv('aes-256-gcm', chave, nonceDe(sal, i));
  c.setAAD(aadDe(i, ultimo));
  const ct = Buffer.concat([c.update(claro), c.final(), c.getAuthTag()]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(((ultimo ? FINAL : 0) | ct.length) >>> 0, 0);
  return Buffer.concat([len, ct]);
}

function decifrarBloco(chave, sal, i, guardado) {
  if (guardado.length < 4 + TAG) throw new Error('Bloco cifrado truncado');
  const raw = guardado.readUInt32BE(0);
  const ultimo = (raw & FINAL) !== 0;
  const len = raw & 0x7fffffff;
  if (len < TAG || len > BLOCO + TAG) throw new Error('Tamanho de bloco inválido');
  if (guardado.length < 4 + len) throw new Error('Bloco cifrado truncado');
  const d = crypto.createDecipheriv('aes-256-gcm', chave, nonceDe(sal, i));
  d.setAAD(aadDe(i, ultimo));
  d.setAuthTag(guardado.subarray(4 + len - TAG, 4 + len));
  const claro = Buffer.concat([d.update(guardado.subarray(4, 4 + len - TAG)), d.final()]);
  return { claro, ultimo, usados: 4 + len };
}

/** Lê o sal de um cabeçalho TDE1 (13 bytes). */
function salDe(cab) {
  if (!cab || cab.length < CABECALHO || !cab.subarray(0, 4).equals(MAGIC)) throw new Error('Não é um ficheiro cifrado do TeleDrive');
  if (cab[4] !== VERSAO) throw new Error('Versão de cifra não suportada');
  return Buffer.from(cab.subarray(5, CABECALHO));
}

/**
 * Cifra `tam` bytes de `origem` a partir de `inicio` para o ficheiro `destino` (uma parte do TeleDrive).
 * Devolve o tamanho escrito.
 */
async function cifrarFicheiro(chave, origem, destino, inicio = 0, tam = null) {
  const total = tam == null ? fs.statSync(origem).size - inicio : tam;
  const sal = crypto.randomBytes(SAL);
  const n = numBlocos(total);
  const fdIn = fs.openSync(origem, 'r');
  const out = fs.createWriteStream(destino);
  const escrever = (b) => new Promise((res, rej) => { out.write(b, (e) => (e ? rej(e) : res())); });
  let escritos = 0;
  try {
    const cab = Buffer.concat([MAGIC, Buffer.from([VERSAO]), sal]);
    await escrever(cab); escritos += cab.length;
    const buf = Buffer.alloc(Math.min(BLOCO, Math.max(total, 1)));
    for (let i = 0; i < n; i++) {
      const quer = Math.min(BLOCO, total - i * BLOCO);
      let lido = 0;
      while (lido < quer) {
        const r = fs.readSync(fdIn, buf, lido, quer - lido, inicio + i * BLOCO + lido);
        if (r <= 0) throw new Error('O ficheiro encolheu durante o envio');
        lido += r;
      }
      const bloco = cifrarBloco(chave, sal, i, i === n - 1, buf.subarray(0, quer));
      await escrever(bloco); escritos += bloco.length;
    }
  } finally {
    fs.closeSync(fdIn);
    await new Promise((res) => out.end(res));
  }
  return escritos;
}

/**
 * Streaming counterpart of cifrarFicheiro: returns read(n), which gives the encrypted part (exactly
 * tamanhoCifrado(total) bytes, same format) while reading the `total` plain bytes from lerClaro(n)
 * as it goes. Nothing touches the disk.
 */
function cifradorSequencial(chave, lerClaro, total) {
  const { FilaBytes } = require('./leitor-fluxo');
  const sal = crypto.randomBytes(SAL);
  const n = numBlocos(total);
  const fila = new FilaBytes();
  fila.push(Buffer.concat([MAGIC, Buffer.from([VERSAO]), sal]));
  let i = 0;
  return async function lerCifrado(k) {
    while (fila.length < k && i < n) {
      const quer = Math.min(BLOCO, total - i * BLOCO);
      const claro = quer > 0 ? await lerClaro(quer) : Buffer.alloc(0);
      if (claro.length !== quer) throw new Error('O ficheiro acabou antes do tamanho indicado');
      fila.push(cifrarBloco(chave, sal, i, i === n - 1, claro));
      i++;
    }
    return fila.take(k);
  };
}

/** Lista de chaves a experimentar: aceita uma chave (Buffer) ou uma lista, sem repetidas. */
function listaChaves(chaveOuChaves) {
  const l = Array.isArray(chaveOuChaves) ? chaveOuChaves : [chaveOuChaves];
  const out = [];
  for (const k of l) if (Buffer.isBuffer(k) && !out.some((x) => x.equals(k))) out.push(k);
  return out;
}

/**
 * Decifra o primeiro bloco lido experimentando as chaves por ordem. A tag GCM só confere com a chave
 * certa, por isso a primeira que servir é a do ficheiro. Devolve { r, chave }. Se nenhuma servir, lança
 * o erro da primeira (a mais provável).
 */
function decifrarBlocoComChaves(chaves, sal, i, guardado) {
  let primeiroErro = null;
  for (const k of chaves) {
    try { return { r: decifrarBloco(k, sal, i, guardado), chave: k }; } catch (e) { if (!primeiroErro) primeiroErro = e; }
  }
  throw primeiroErro || new Error('Falta a chave para abrir este ficheiro cifrado');
}

/**
 * Decifra uma parte inteira em memória (testes e ficheiros pequenos). `chave` pode ser uma lista:
 * a primeira que abrir o primeiro bloco é usada no resto.
 */
function decifrarTudo(chave, guardado) {
  let chaves = listaChaves(chave);
  const sal = salDe(guardado);
  const out = [];
  let pos = CABECALHO, i = 0, ultimo = false;
  while (!ultimo) {
    if (pos >= guardado.length) throw new Error('Ficheiro cifrado truncado');
    const { r, chave: k } = decifrarBlocoComChaves(chaves, sal, i, guardado.subarray(pos));
    chaves = [k];
    out.push(r.claro); pos += r.usados; ultimo = r.ultimo; i++;
  }
  if (pos !== guardado.length) throw new Error('Dados a mais depois do último bloco');
  return Buffer.concat(out);
}

/**
 * Gerador: bytes originais [inicio, fim] (inclusivo) de uma parte cifrada.
 * `lerGuardado(a, b)` é um gerador assíncrono dos bytes guardados [a, b] (inclusivo).
 * `guardado` é o tamanho da parte no Telegram. `cacheSal` (Map opcional) evita reler o cabeçalho.
 * `chaves` (opcional) é a lista de chaves a experimentar, por ordem, quando `chave` não abre o ficheiro
 * (ficheiros cifrados antes de uma troca de chave, auditoria N1). A que servir fica em `cacheChave`
 * (Map opcional, por `chaveCache`) para os pedidos seguintes da mesma parte irem direitos a ela.
 * `aoChave(chave)` (opcional) diz qual das chaves abriu a parte, para o índice ficar a saber.
 */
async function* decifrarIntervalo({ chave, chaves: outras, guardado, inicio, fim, lerGuardado, chaveCache, cacheSal, cacheChave, aoChave }) {
  let chaves = listaChaves([].concat(chave || [], outras || []));
  const certa = cacheChave && chaveCache ? cacheChave.get(chaveCache) : null;
  if (certa) chaves = listaChaves([certa, ...chaves]);
  if (!chaves.length) throw new Error('Falta a chave para abrir este ficheiro cifrado');
  const claroTotal = tamanhoClaro(guardado);
  if (fim > claroTotal - 1) fim = claroTotal - 1;
  if (fim < inicio) return;
  let sal = cacheSal && chaveCache ? cacheSal.get(chaveCache) : null;
  if (!sal) {
    const partes = [];
    for await (const b of lerGuardado(0, CABECALHO - 1)) partes.push(b);
    sal = salDe(Buffer.concat(partes));
    if (cacheSal && chaveCache) { cacheSal.set(chaveCache, sal); if (cacheSal.size > 5000) cacheSal.delete(cacheSal.keys().next().value); }
  }
  const nTotal = numBlocos(claroTotal);
  const b0 = Math.floor(inicio / BLOCO), b1 = Math.floor(fim / BLOCO);
  const gIni = CABECALHO + b0 * BLOCO_GUARDADO;
  const gFim = Math.min(guardado, CABECALHO + (b1 + 1) * BLOCO_GUARDADO) - 1;
  let acum = Buffer.alloc(0), i = b0;
  const emitir = function* (claro, idx) {
    const base = idx * BLOCO;
    const s = Math.max(inicio - base, 0), e = Math.min(fim - base + 1, claro.length);
    if (s < e) yield claro.subarray(s, e);
  };
  for await (const b of lerGuardado(gIni, gFim)) {
    acum = acum.length ? Buffer.concat([acum, b]) : b;
    while (i <= b1) {
      const tamBloco = i === nTotal - 1 ? (guardado - CABECALHO - i * BLOCO_GUARDADO) : BLOCO_GUARDADO;
      if (acum.length < tamBloco) break;
      let r;
      if (chaves.length > 1) {
        const x = decifrarBlocoComChaves(chaves, sal, i, acum.subarray(0, tamBloco));
        r = x.r; chaves = [x.chave];
        if (cacheChave && chaveCache) { cacheChave.set(chaveCache, x.chave); if (cacheChave.size > 5000) cacheChave.delete(cacheChave.keys().next().value); }
        if (aoChave) { try { aoChave(x.chave); } catch {} }
      } else {
        r = decifrarBloco(chaves[0], sal, i, acum.subarray(0, tamBloco));
      }
      if (r.ultimo !== (i === nTotal - 1)) throw new Error('Marca de último bloco inesperada');
      yield* emitir(r.claro, i);
      acum = acum.subarray(tamBloco);
      i++;
    }
    if (i > b1) return;
  }
  if (i <= b1) throw new Error('Ficheiro cifrado truncado');
}

// ---------- Cópia da chave (frase de recuperação) ----------
function derivar(frase, sal, iteracoes) {
  return new Promise((res, rej) => crypto.pbkdf2(Buffer.from(String(frase), 'utf8'), sal, iteracoes, 32, 'sha256', (e, k) => (e ? rej(e) : res(k))));
}

/**
 * `ambito`: null = TDKB versão 1 (como até ao TeleDrive 1.7, lida por todos); 'teledrive' ou 'disco' =
 * versão 2 do TeleDrive 1.8+ com o byte de âmbito (0 chave partilhada, 1 chave própria do disco).
 */
async function codificarCopia(chave, frase, dica = '', { ambito = null } = {}) {
  const sal = crypto.randomBytes(SAL_COPIA);
  const kek = await derivar(frase, sal, ITERACOES);
  const env = cifrarBytes(kek, chave);
  const d = Buffer.from(Array.from(String(dica || '')).slice(0, MAX_DICA).join(''), 'utf8');
  const v2 = ambito === 'teledrive' || ambito === 'disco';
  const o = v2 ? 1 : 0;
  const cab = Buffer.alloc(4 + 1 + o + 4 + SAL_COPIA + 2);
  MAGIC_COPIA.copy(cab, 0);
  cab[4] = v2 ? 2 : 1;
  if (v2) cab[5] = ambito === 'disco' ? 1 : 0;
  cab.writeUInt32BE(ITERACOES, 5 + o);
  sal.copy(cab, 9 + o);
  cab.writeUInt16BE(d.length, 9 + o + SAL_COPIA);
  return Buffer.concat([cab, d, env]);
}

function lerCopia(blob) {
  const b = Buffer.from(blob || []);
  if (b.length < 27 || !b.subarray(0, 4).equals(MAGIC_COPIA)) throw new Error('Não é uma cópia de chave do TeleDrive');
  // Versão 1: TeleDrive até 1.7 e Teldra. Versão 2 (TeleDrive 1.8+): mais um byte de âmbito a seguir
  // (0 = chave partilhada, 1 = chave própria do disco); o resto é igual.
  const versao = b[4];
  if (versao !== 1 && versao !== 2) throw new Error('Versão da cópia de chave não suportada');
  const o = versao === 2 ? 1 : 0;
  if (versao === 2 && b[5] !== 0 && b[5] !== 1) throw new Error('Cópia de chave inválida');
  const ambito = versao === 2 && b[5] === 1 ? 'disco' : 'teledrive';
  if (b.length < 27 + o) throw new Error('Cópia de chave inválida');
  const iteracoes = b.readUInt32BE(5 + o);
  if (iteracoes < 10000 || iteracoes > 10000000) throw new Error('Cópia de chave inválida');
  const sal = b.subarray(9 + o, 9 + o + SAL_COPIA);
  const dl = b.readUInt16BE(9 + o + SAL_COPIA);
  if (dl > 512) throw new Error('Cópia de chave inválida');
  const ini = 9 + o + SAL_COPIA + 2;
  const dica = b.subarray(ini, ini + dl).toString('utf8');
  return { versao, ambito, iteracoes, sal, dica: dica || null, envelope: b.subarray(ini + dl) };
}

/** Devolve a chave (Buffer de 32 bytes) ou null se a frase está errada. */
async function decodificarCopia(blob, frase) {
  const c = lerCopia(blob);
  const kek = await derivar(frase, c.sal, c.iteracoes);
  try { return decifrarBytes(kek, c.envelope); } catch { return null; }
}

/**
 * Formas da frase a experimentar, por ordem: tal como foi escrita e depois as diferenças típicas entre
 * o teclado do telemóvel e o do PC (espaços a mais no fim ou no meio, maiúscula automática na primeira
 * letra, acentos compostos de outra forma). O TeleDrive usa a frase sem mexer, por isso a primeira
 * forma é sempre a exata.
 */
function variantesFrase(frase) {
  const f = String(frase == null ? '' : frase);
  const out = [];
  const add = (x) => { if (x && !out.includes(x)) out.push(x); };
  const trocarPrimeira = (x) => {
    const c = Array.from(x);
    if (!c.length) return x;
    const p = c[0], up = p.toLocaleUpperCase('pt'), low = p.toLocaleLowerCase('pt');
    c[0] = p === up ? low : up;
    return c.join('');
  };
  const bases = [f, f.trim(), f.trim().replace(/\s+/g, ' ')];
  for (const b of bases) add(b);
  for (const b of bases) { add(b.normalize('NFC')); add(b.normalize('NFD')); }
  for (const b of out.slice()) add(trocarPrimeira(b));
  const t = f.trim().replace(/\s+/g, ' ');
  add(t + ' ');
  add(trocarPrimeira(t) + ' ');
  return out.slice(0, 12);
}

/**
 * Tenta abrir a cópia com a frase e as suas variantes. Devolve { chave, variante } (variante 0 = frase
 * exata) ou null. Deriva a kek uma vez por variante (PBKDF2), por isso demora uns segundos no pior caso.
 */
async function abrirCopia(blob, frase) {
  const c = lerCopia(blob);
  const vs = variantesFrase(frase);
  for (let i = 0; i < vs.length; i++) {
    const kek = await derivar(vs[i], c.sal, c.iteracoes);
    try { return { chave: decifrarBytes(kek, c.envelope), variante: i, total: vs.length }; } catch {}
  }
  return null;
}

/** Identificador curto e público de uma chave (não revela a chave): 12 hex do SHA-256. */
function idChave(chave) { return chave ? crypto.createHash('sha256').update(chave).digest('hex').slice(0, 12) : null; }

/**
 * Legenda tde1: decifrada com a primeira chave que servir. Devolve { json, chave } ou null.
 */
function decifrarLegendaComChaves(chaves, legenda) {
  for (const k of chaves || []) {
    try { return { json: decifrarLegenda(k, legenda), chave: k }; } catch {}
  }
  return null;
}


// ---------- Recovery code and device-to-device transfer (20/12, asked by Bruno) ----------
// Both are extra copies of a key in the disk's channel, as TEXT messages (the original TeleDrive app
// only lists documents, so it never sees nor deletes them, and never mistakes them for its own copy).
// First line: marker + scope ("teledrive" = the shared key, "teldra" = the disk's own key) [+ expiry ms].
// Next lines: Base64 of the same TDKB blob, protected by the code instead of the passphrase.
const MARCA_RECUPERACAO = '#teldra-recovery';
const MARCA_TRANSFERENCIA = '#teldra-keytransfer';
// Crockford Base32 (no I, L, O, U): easy to read aloud and to type on a phone.
const ALFABETO_CODIGO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TAM_CODIGO_RECUPERACAO = 24; // 120 bits, shown as 6 groups of 4
const TAM_CODIGO_TRANSFERENCIA = 8; // 40 bits, lives 10 minutes in the user's own channel
const VALIDADE_TRANSFERENCIA = 10 * 60 * 1000;

function gerarCodigo(n) {
  const b = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALFABETO_CODIGO[b[i] & 31];
  return s;
}
/** Code as typed (spaces, dashes, lower case, O for 0, I/L for 1) -> canonical form used as the KDF input. */
function normalizarCodigo(x) {
  return String(x || '').toUpperCase().replace(/[O]/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
}
function mostrarCodigo(c) { return String(c).match(/.{1,4}/g).join('-'); }
/** Which kind of code this is, by length: 'recuperacao', 'transferencia' or null. */
function tipoDeCodigo(x) {
  const n = normalizarCodigo(x).length;
  if (n === TAM_CODIGO_RECUPERACAO) return 'recuperacao';
  if (n === TAM_CODIGO_TRANSFERENCIA) return 'transferencia';
  return null;
}
/** Text of the message: "<marker> <scope>[ <expiry ms>]\n<Base64>". */
function textoCopiaEspecial(marca, ambito, blob, expira = null) {
  return `${marca} ${ambito === 'teldra' ? 'teldra' : 'teledrive'}${expira ? ` ${Math.floor(expira)}` : ''}\n${Buffer.from(blob).toString('base64')}`;
}
/** Reads a recovery or transfer message: { marca, ambito, expira, blob } or null. */
function lerCopiaEspecial(texto) {
  const linhas = String(texto || '').split(/\r?\n/);
  const cab = linhas[0].trim().split(/\s+/);
  if (cab[0] !== MARCA_RECUPERACAO && cab[0] !== MARCA_TRANSFERENCIA) return null;
  const ambito = cab[1] === 'teldra' ? 'teldra' : 'teledrive';
  const expira = cab[2] && /^\d+$/.test(cab[2]) ? Number(cab[2]) : null;
  const blob = Buffer.from(linhas.slice(1).join('').replace(/\s+/g, ''), 'base64');
  if (!blob.length) return null;
  return { marca: cab[0], ambito, expira, blob };
}

// ---------- Asking another device for the key (20/12, asked by Bruno) ----------
// The device WITHOUT the key posts a request in the disk's channel with a fresh P-256 public key; the device
// WITH the key shows «Accept / Decline» (with a 4-digit code that both screens show) and answers with the keys
// sealed for that public key (ECDH + AES-256-GCM). Only the requester can open the answer; nothing typed.
//   «#teldra-keyrequest <pc|android> <expiry ms>\n<Base64 of the 65-byte uncompressed public key>»
//   «#teldra-keyreply <request msg id> ok\n<Base64 of responder public key (65) | iv (12) | ciphertext | tag (16)>»
//   «#teldra-keyreply <request msg id> no»
// Same format in the Android app (KeyRequest.kt). The answer holds JSON {"v":1,"k":[{"a":"teldra"|"teledrive","k":"<Base64>"}]}.
const MARCA_PEDIDO = '#teldra-keyrequest';
const MARCA_RESPOSTA = '#teldra-keyreply';
const VALIDADE_PEDIDO = 10 * 60 * 1000;
const ROTULO_RESPOSTA = Buffer.from('teldra-keyreply-v1', 'ascii');

function novoPedido() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { ecdh, pub: ecdh.getPublicKey(null, 'uncompressed') };
}
/** 4 digits both devices show, so the user accepts the request they made (SHA-256 of the public key). */
function codigoDoPedido(pub) {
  const h = crypto.createHash('sha256').update(Buffer.from(pub)).digest();
  return String(h.readUInt32BE(0) % 10000).padStart(4, '0');
}
function textoPedido(aparelho, expira, pub) {
  return `${MARCA_PEDIDO} ${aparelho === 'android' ? 'android' : 'pc'} ${Math.floor(expira)}\n${Buffer.from(pub).toString('base64')}`;
}
/** { aparelho, expira, pub } or null. */
function lerPedido(texto) {
  const linhas = String(texto || '').split(/\r?\n/);
  const cab = linhas[0].trim().split(/\s+/);
  if (cab[0] !== MARCA_PEDIDO || !/^\d+$/.test(cab[2] || '')) return null;
  const pub = Buffer.from(linhas.slice(1).join('').replace(/\s+/g, ''), 'base64');
  if (pub.length !== 65 || pub[0] !== 4) return null;
  return { aparelho: cab[1] === 'android' ? 'android' : 'pc', expira: Number(cab[2]), pub };
}
function chaveDaResposta(segredo) {
  return crypto.createHash('sha256').update(ROTULO_RESPOSTA).update(segredo).digest();
}
/** Seals `chaves` ([{ ambito, chave: Buffer(32) }]) for the requester's public key. */
function selarResposta(pubPedido, chaves) {
  const eu = crypto.createECDH('prime256v1');
  eu.generateKeys();
  const k = chaveDaResposta(eu.computeSecret(Buffer.from(pubPedido)));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  c.setAAD(ROTULO_RESPOSTA);
  const claro = Buffer.from(JSON.stringify({ v: 1, k: chaves.map((x) => ({ a: x.ambito === 'teldra' ? 'teldra' : 'teledrive', k: Buffer.from(x.chave).toString('base64') })) }), 'utf8');
  return Buffer.concat([eu.getPublicKey(null, 'uncompressed'), iv, c.update(claro), c.final(), c.getAuthTag()]);
}
/** Opens an answer with the request's ECDH object: [{ ambito, chave }] (throws if it is not for us). */
function abrirResposta(ecdh, blob) {
  const b = Buffer.from(blob);
  if (b.length < 65 + 12 + 16 + 2) throw new Error('Resposta curta');
  const k = chaveDaResposta(ecdh.computeSecret(b.subarray(0, 65)));
  const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(65, 77));
  d.setAAD(ROTULO_RESPOSTA);
  d.setAuthTag(b.subarray(b.length - 16));
  const j = JSON.parse(Buffer.concat([d.update(b.subarray(77, b.length - 16)), d.final()]).toString('utf8'));
  return (j.k || []).map((x) => ({ ambito: x.a === 'teldra' ? 'teldra' : 'teledrive', chave: Buffer.from(String(x.k), 'base64') }))
    .filter((x) => x.chave.length === 32);
}
function textoResposta(pedidoId, blob) {
  return blob ? `${MARCA_RESPOSTA} ${pedidoId} ok\n${Buffer.from(blob).toString('base64')}` : `${MARCA_RESPOSTA} ${pedidoId} no`;
}
/** { pedidoId, aceite, blob } or null. */
function lerResposta(texto) {
  const linhas = String(texto || '').split(/\r?\n/);
  const cab = linhas[0].trim().split(/\s+/);
  if (cab[0] !== MARCA_RESPOSTA || !/^\d+$/.test(cab[1] || '')) return null;
  const aceite = cab[2] === 'ok';
  const blob = aceite ? Buffer.from(linhas.slice(1).join('').replace(/\s+/g, ''), 'base64') : null;
  if (aceite && !blob.length) return null;
  return { pedidoId: Number(cab[1]), aceite, blob };
}

// ---------- Chaveiro local (dados/cifra.json) ----------
class Chaveiro {
  constructor(dadosDir) {
    this.arquivo = path.join(dadosDir, 'cifra.json');
    this.dados = { v: 1, chave: null, cifrarCanais: {} };
    this.cacheSal = new Map();
    this.cacheChave = new Map(); // parte -> chave que a abriu (quando não era a indicada pelo kid)
    let txt = null;
    try { txt = fs.readFileSync(this.arquivo, 'utf8'); } catch {}
    if (txt !== null) {
      try {
        const d = JSON.parse(txt);
        if (d && typeof d === 'object') this.dados = { ...this.dados, ...d, cifrarCanais: d.cifrarCanais || {} };
      } catch {
        // Ficheiro estragado: guarda-o antes que uma chave nova o substitua (auditoria N2).
        try { fs.copyFileSync(this.arquivo, `${this.arquivo}.estragado-${Date.now()}`); } catch {}
      }
    }
  }
  guardar() {
    fs.mkdirSync(path.dirname(this.arquivo), { recursive: true });
    const tmp = this.arquivo + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.dados, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.arquivo);
    try { fs.chmodSync(this.arquivo, 0o600); } catch {}
  }
  chave() { return this.dados.chave ? Buffer.from(this.dados.chave, 'base64') : null; }
  temChave() { return !!this.dados.chave; }
  /**
   * Todas as chaves deste PC: a Chave TeleDrive atual, as Chaves Teldra dos discos e depois as retiradas
   * (para ficheiros cifrados antes de uma troca).
   */
  chaves() {
    const b64 = [];
    const add = (x) => { if (x && !b64.includes(x)) b64.push(x); };
    add(this.dados.chave);
    for (const d of Object.values(this.dados.discos || {})) add(d && d.chave);
    for (const a of (Array.isArray(this.dados.chavesAntigas) ? this.dados.chavesAntigas : [])) add(a && a.chave);
    return b64.map((x) => Buffer.from(x, 'base64'));
  }

  // ---- Chave Teldra: chave própria de um disco (deixa de ser compatível com o TeleDrive) ----
  _disco(id) { const d = (this.dados.discos || {})[String(id)]; return d && d.chave ? d : null; }
  temChavePropria(discoId) { return !!this._disco(discoId); }
  /** A Chave Teldra deste disco é a chave própria do TeleDrive 1.8+ (formato tdk1: / #drivekey). */
  formatoTeleDrive(discoId) { const d = this._disco(discoId); return !!(d && d.tdk); }
  chavePropria(discoId) { const d = this._disco(discoId); return d ? Buffer.from(d.chave, 'base64') : null; }
  /** Discos com Chave Teldra (ids). */
  discosComChavePropria() { return Object.keys(this.dados.discos || {}).filter((id) => this._disco(id)); }
  /** A chave com que este disco cifra: a Chave Teldra dele, se tiver, senão a Chave TeleDrive. */
  chaveDoDisco(discoId) { return this.chavePropria(discoId) || this.chave(); }
  /** Desde quando o disco usa a chave atual (ms), se este PC souber: a Chave Teldra dele ou a Chave TeleDrive. */
  desdeDaChave(discoId) {
    const d = this._disco(discoId);
    if (d) return d.desde || null;
    return this.dados.chave ? (this.dados.chaveDesde || null) : null;
  }
  /**
   * Datas de uma chave pelo kid: { desde, ate } (ms ou null). desde = quando foi feita (ou, nas antigas
   * sem registo, desconhecida); ate = quando foi retirada (só nas retiradas).
   */
  datasDaChave(kid, discoId) {
    if (!kid) return { desde: null, ate: null };
    const b = (x) => x && idChave(Buffer.from(x, 'base64'));
    if (this.dados.chave && b(this.dados.chave) === kid) return { desde: this.dados.chaveDesde || null, ate: null };
    const p = discoId != null ? this._disco(discoId) : null;
    if (p && b(p.chave) === kid) return { desde: p.desde || null, ate: null };
    for (const d of Object.values(this.dados.discos || {})) if (d && b(d.chave) === kid) return { desde: d.desde || null, ate: null };
    const a = (Array.isArray(this.dados.chavesAntigas) ? this.dados.chavesAntigas : []).find((x) => x && b(x.chave) === kid);
    return a ? { desde: a.desde || null, ate: a.ate || null } : { desde: null, ate: null };
  }
  /**
   * Datas lidas do canal (data da cópia mais antiga de cada chave atual): mandam sobre as deste PC,
   * para a data ser a mesma em qualquer PC. `teledrive` = ms; `discos` = { id: ms } das Chaves Teldra.
   */
  definirDatasDoCanal({ teledrive = null, discos = {} } = {}) {
    let mudou = false;
    if (teledrive && this.dados.chave && this.dados.chaveDesde !== teledrive) { this.dados.chaveDesde = teledrive; mudou = true; }
    for (const [id, ms] of Object.entries(discos || {})) {
      const d = this._disco(id);
      if (ms && d && d.desde !== ms) { d.desde = ms; mudou = true; }
    }
    if (mudou) this.guardar();
    return mudou;
  }
  temChaveParaDisco(discoId) { return !!(this._disco(discoId) || this.dados.chave); }
  _retirar(b64, desde = null) {
    if (!b64) return;
    const antigas = Array.isArray(this.dados.chavesAntigas) ? this.dados.chavesAntigas : [];
    if (!antigas.some((a) => a.chave === b64)) antigas.push({ chave: b64, desde: desde || null, ate: Date.now() });
    this.dados.chavesAntigas = antigas;
  }
  /** Dá (ou troca) a Chave Teldra de um disco. A anterior fica guardada como retirada. */
  definirPropria(discoId, chave, { formatoTeleDrive } = {}) {
    if (!Buffer.isBuffer(chave) || chave.length !== 32) throw new Error('Chave inválida');
    const nova = chave.toString('base64');
    const d = this._disco(discoId);
    if (d && d.chave !== nova) this._retirar(d.chave, d.desde);
    this.dados.discos = this.dados.discos || {};
    // formatoTeleDrive: a chave veio de uma cópia #drivekey do TeleDrive 1.8+, por isso o disco continua
    // no formato dele (legendas tdk1:, cópia em documento) para o TeleDrive o continuar a abrir.
    const tdk = formatoTeleDrive === undefined ? !!(d && d.tdk) : !!formatoTeleDrive;
    this.dados.discos[String(discoId)] = tdk ? { chave: nova, desde: Date.now(), tdk: true } : { chave: nova, desde: Date.now() };
    this.cacheSal.clear(); this.cacheChave.clear();
    this.guardar();
  }
  /**
   * Tira a Chave Teldra de um disco (volta à Chave TeleDrive). Com `guardar`, ela fica como retirada
   * para os ficheiros que ainda a usam continuarem a abrir; sem isso é esquecida neste PC.
   */
  removerPropria(discoId, { guardarComoRetirada = true } = {}) {
    const d = this._disco(discoId);
    if (!d) return false;
    if (guardarComoRetirada) this._retirar(d.chave, d.desde);
    delete this.dados.discos[String(discoId)];
    this.cacheSal.clear(); this.cacheChave.clear();
    this.guardar();
    return true;
  }
  /**
   * Que chave abre um ficheiro (`kid`) num disco: 'teledrive' (a partilhada atual, abre no telemóvel),
   * 'teldra' (a chave própria atual deste disco), 'retirada' (outra chave deste PC que já não está em
   * uso) ou null (kid desconhecido).
   */
  tipoChave(kid, discoId) {
    if (!kid) return null;
    const atual = this.chave();
    if (atual && idChave(atual) === kid) return 'teledrive';
    const p = discoId != null ? this.chavePropria(discoId) : null;
    if (p && idChave(p) === kid) return 'teldra';
    return this.chaves().some((k) => idChave(k) === kid) ? 'retirada' : null;
  }
  /**
   * Esquece neste PC uma chave retirada (depois de uma troca em que todos os ficheiros dela foram
   * cifrados de novo). Nunca mexe na Chave TeleDrive atual nem nas Chaves Teldra em uso.
   */
  esquecerRetirada(kid) {
    if (!kid) return false;
    const emUso = [this.dados.chave, ...Object.values(this.dados.discos || {}).map((d) => d && d.chave)].filter(Boolean)
      .map((b) => idChave(Buffer.from(b, 'base64')));
    if (emUso.includes(kid)) return false;
    const antes = Array.isArray(this.dados.chavesAntigas) ? this.dados.chavesAntigas : [];
    const depois = antes.filter((a) => !a || !a.chave || idChave(Buffer.from(a.chave, 'base64')) !== kid);
    if (depois.length === antes.length) return false;
    this.dados.chavesAntigas = depois;
    this.cacheSal.clear(); this.cacheChave.clear();
    this.guardar();
    return true;
  }
  /** Chave pelo identificador curto (idChave); sem id, a atual. */
  chavePorId(kid) {
    if (!kid) return this.chave();
    return this.chaves().find((k) => idChave(k) === kid) || null;
  }
  /**
   * Chaves a experimentar para um ficheiro, por ordem: a do kid (se este PC a tiver), depois a atual e as
   * antigas. Assim um ficheiro sem kid (índice de antes das várias chaves) ou com um kid errado continua
   * a abrir depois de uma troca de chave, desde que a chave esteja neste PC.
   */
  chavesPara(kid) {
    const k = kid ? this.chavePorId(kid) : null;
    return listaChaves([].concat(k || [], this.chaves()));
  }
  /** Cria uma chave nova se ainda não houver (como WrappedKeyRepository.getOrCreate("content")). */
  obterOuCriar() {
    if (!this.dados.chave) { this.dados.chave = crypto.randomBytes(32).toString('base64'); this.dados.chaveDesde = Date.now(); this.guardar(); }
    return this.chave();
  }
  definir(chave) {
    if (!Buffer.isBuffer(chave) || chave.length !== 32) throw new Error('Chave inválida');
    const nova = chave.toString('base64');
    // A chave anterior nunca se perde: sem ela, os ficheiros que cifrou deixavam de abrir (auditoria N1).
    if (this.dados.chave && this.dados.chave !== nova) {
      const antigas = Array.isArray(this.dados.chavesAntigas) ? this.dados.chavesAntigas : [];
      if (!antigas.some((a) => a.chave === this.dados.chave)) antigas.push({ chave: this.dados.chave, desde: this.dados.chaveDesde || null, ate: Date.now() });
      this.dados.chavesAntigas = antigas;
    }
    if (this.dados.chave !== nova) this.dados.chaveDesde = Date.now();
    this.dados.chave = nova;
    this.cacheSal.clear();
    this.cacheChave.clear();
    this.guardar();
  }
  /**
   * Esquece a Chave TeleDrive neste PC (e as retiradas) e desliga os envios cifrados dos discos que a
   * usavam. As Chaves Teldra dos discos ficam. A cópia no canal fica intacta.
   */
  apagar() {
    this.dados.chave = null;
    delete this.dados.chavesAntigas;
    for (const id of Object.keys(this.dados.cifrarCanais || {})) {
      if (this._disco(id)) continue;
      delete this.dados.cifrarCanais[id];
      // Volta a perguntar quando a chave for restaurada (a cifra estava ligada neste disco).
      if (this.dados.cifrarDecidido) delete this.dados.cifrarDecidido[id];
    }
    this.cacheSal.clear();
    this.cacheChave.clear();
    this.guardar();
  }
  cifrarEnvios(canalId) { return !!(this.temChaveParaDisco(canalId) && this.dados.cifrarCanais[String(canalId)]); }
  /** Se o utilizador já escolheu (ligar ou desligar) os envios cifrados deste disco neste PC. */
  decidiuCifra(canalId) {
    const k = String(canalId);
    return !!(this.dados.cifrarCanais[k] || (this.dados.cifrarDecidido && this.dados.cifrarDecidido[k]));
  }
  definirCifrarEnvios(canalId, ligar) {
    const k = String(canalId);
    if (ligar) this.dados.cifrarCanais[k] = true;
    else delete this.dados.cifrarCanais[k];
    this.dados.cifrarDecidido = this.dados.cifrarDecidido || {};
    this.dados.cifrarDecidido[k] = true;
    this.guardar();
  }
}

const chaveiros = new Map();
function obterChaveiro(dadosDir) {
  const k = path.resolve(dadosDir);
  if (!chaveiros.has(k)) chaveiros.set(k, new Chaveiro(k));
  return chaveiros.get(k);
}

module.exports = {
  MAGIC, BLOCO, TAG, CABECALHO, BLOCO_GUARDADO, PREFIXO_LEGENDA, ITERACOES, ARQ_COPIA, MARCA_COPIA, MAX_DICA,
  ARQ_COPIA_TELDRA, MARCA_COPIA_TELDRA,
  PREFIXO_LEGENDA_DISCO, MARCA_CHAVE_DISCO, LEGENDA_COPIA_DISCO, ehCopiaChaveDisco, prefixoCifrado,
  cifrarBytes, decifrarBytes, cifrarLegenda, decifrarLegenda,
  tamanhoCifrado, tamanhoClaro, cifrarFicheiro, cifradorSequencial, decifrarTudo, decifrarIntervalo, salDe,
  codificarCopia, decodificarCopia, lerCopia, variantesFrase, abrirCopia,
  Chaveiro, obterChaveiro, idChave, decifrarLegendaComChaves,
  MARCA_RECUPERACAO, MARCA_TRANSFERENCIA, TAM_CODIGO_RECUPERACAO, TAM_CODIGO_TRANSFERENCIA, VALIDADE_TRANSFERENCIA,
  gerarCodigo, normalizarCodigo, mostrarCodigo, tipoDeCodigo, textoCopiaEspecial, lerCopiaEspecial,
  MARCA_PEDIDO, MARCA_RESPOSTA, VALIDADE_PEDIDO, novoPedido, codigoDoPedido, textoPedido, lerPedido,
  selarResposta, abrirResposta, textoResposta, lerResposta,
};
