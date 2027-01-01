'use strict';
/**
 * Gestor de cache e espaço local em disco (`dados/cache`, `dados/previas`, `dados/temp`).
 * - Limpa ficheiros temporários órfãos no arranque (evita acumulação após falhas/reinícios).
 * - Mede espaço real ocupado em cada pasta e permite limpeza com 1 clique.
 * `cache` e `temp` podem estar noutra pasta, escolhida pelo utilizador (src/pasta-cache.js): quem chama passa
 * `locais` = { cache, temp, antigas: [caches fora de uso onde pode haver envios por acabar] }.
 * As miniaturas (`dados/miniaturas`) têm regras próprias: por omissão nunca se apagam sozinhas
 * (miniaturasMaxMb 0 = sem limite) e o «Limpar Cache Agora» não lhes toca. Só apagarMiniaturas()
 * (botão «Apagar miniaturas») as remove, porque refazê-las obriga a ler outra vez o Telegram.
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  vfsMaxSize: '1G',
  vfsMaxAge: '5m',
  previasMaxMb: 512,
  miniaturasMaxMb: 0, // 0 = sem limite: só o utilizador as apaga
};
const MINIATURAS_LIMITES = new Set([0, 512, 1024, 2048, 5120, 10240]);

function normalizarConfigCache(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const validSizes = new Set(['256M', '512M', '1G', '2G', '4G', '8G', '16G']);
  const validAges = new Set(['2m', '5m', '15m', '30m', '1h']);
  const vfsMaxSize = validSizes.has(String(c.vfsMaxSize || '').toUpperCase()) ? String(c.vfsMaxSize).toUpperCase() : DEFAULTS.vfsMaxSize;
  const vfsMaxAge = validAges.has(String(c.vfsMaxAge || '').toLowerCase()) ? String(c.vfsMaxAge).toLowerCase() : DEFAULTS.vfsMaxAge;
  const pm = Number(c.previasMaxMb);
  const previasMaxMb = Number.isFinite(pm) && pm >= 64 && pm <= 4096 ? Math.round(pm) : DEFAULTS.previasMaxMb;
  const mm = Number(c.miniaturasMaxMb);
  const miniaturasMaxMb = MINIATURAS_LIMITES.has(mm) ? mm : DEFAULTS.miniaturasMaxMb;
  return { vfsMaxSize, vfsMaxAge, previasMaxMb, miniaturasMaxMb };
}

function medirPasta(dir) {
  let bytes = 0, files = 0;
  function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try { const st = fs.statSync(p); bytes += st.size; files++; } catch {}
      }
    }
  }
  if (fs.existsSync(dir)) walk(dir);
  return { bytes, files };
}

/** Limpa ficheiros temporários órfãos em `dados/temp` (mais antigos que `idadeMinMs`). */
function limparTempOrfaos(tmpDir, idadeMinMs = 0) {
  let removidos = 0, bytes = 0;
  if (!fs.existsSync(tmpDir)) return { removidos, bytes };
  const agora = Date.now();
  let entries;
  try { entries = fs.readdirSync(tmpDir, { withFileTypes: true }); } catch { return { removidos, bytes }; }
  for (const e of entries) {
    const p = path.join(tmpDir, e.name);
    try {
      const st = fs.statSync(p);
      if (idadeMinMs > 0 && agora - st.mtimeMs < idadeMinMs) continue;
      if (e.isDirectory()) {
        const sub = medirPasta(p);
        fs.rmSync(p, { recursive: true, force: true });
        bytes += sub.bytes;
        removidos += Math.max(1, sub.files);
      } else {
        fs.rmSync(p, { force: true });
        bytes += st.size;
        removidos++;
      }
    } catch {}
  }
  return { removidos, bytes };
}

/** rclone cache folders: the cache root and each disk's own (telegram, gdrive, telegram-<id>…). */
function basesRclone(cacheDir) {
  const bases = [cacheDir];
  try { for (const d of fs.readdirSync(cacheDir, { withFileTypes: true })) if (d.isDirectory() && !['vfs', 'vfsMeta'].includes(d.name)) bases.push(path.join(cacheDir, d.name)); } catch {}
  return bases;
}

/**
 * Clears the READING cache of rclone (`vfs` and `vfsMeta` of every disk), skipping files in use.
 * Files still waiting to be uploaded (Dirty, and the ones held from a previous session) are not touched:
 * they are the user's own files on their way, not a copy (Bruno, 18/12).
 * soConfirmados: only files whose meta says they are already sent (a file without readable meta stays).
 */
function limparCacheRclone(cacheDir, { soConfirmados = false } = {}) {
  let removidos = 0, bytes = 0;
  for (const base of basesRclone(cacheDir)) {
    const sujos = new Set();
    for (const f of sujosEm(base)) { sujos.add(path.resolve(f.dados)); sujos.add(path.resolve(f.meta)); }
    const enviados = soConfirmados ? enviadosEm(base) : null;
    for (const sub of ['vfs', 'vfsMeta']) {
      const dir = path.join(base, sub);
      if (!fs.existsSync(dir)) continue;
      const walkClean = (d) => {
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) {
            walkClean(p);
            try { if (!fs.readdirSync(p).length) fs.rmdirSync(p); } catch {}
          } else if (!sujos.has(path.resolve(p)) && (!enviados || enviados.has(path.resolve(p)))) {
            try {
              const sz = fs.statSync(p).size;
              fs.unlinkSync(p);
              bytes += sz;
              removidos++;
            } catch {} // ficheiro atualmente aberto/bloqueado — ignora com segurança
          }
        }
      };
      walkClean(dir);
    }
  }
  return { removidos, bytes };
}

/**
 * Bytes in the rclone cache still waiting to go up («Dirty» in vfsMeta): rclone never clears these by
 * itself, it sends them when the disk is mounted again (e.g. a copy interrupted by restarting the Teldra).
 */
function porEnviarRclone(cacheDir) {
  let bytes = 0, ficheiros = 0;
  for (const base of basesRclone(cacheDir)) {
    for (const b of [base, path.join(base, RETIDOS)]) {
      for (const f of sujosEm(b)) { bytes += f.bytes; ficheiros++; }
    }
  }
  return { bytes, ficheiros };
}

/**
 * Uploads that rclone still holds from a previous session (vfsMeta «Dirty»), per disk cache folder:
 * [{ sub: 'telegram' | 'gdrive' | 'telegram-<id>', bytes, ficheiros: [{ rel, bytes, dados, meta }] }].
 * `rel` is the path inside the disk (as on T:), `dados`/`meta` the cache files.
 */
function pendentesRclone(dadosDir, locais) {
  const porSub = new Map();
  // Cache folders no longer in use come first (older files): no disk is mounted on them, so all theirs are held.
  const raizes = [...((locais && locais.antigas) || []).map((r) => [r, true]), [cacheDe(dadosDir, locais), false]];
  for (const [raiz, antiga] of raizes) {
    let subs = [];
    try { subs = fs.readdirSync(raiz, { withFileTypes: true }).filter((d) => d.isDirectory() && /^(telegram|gdrive)(-[\w-]+)?$/.test(d.name)).map((d) => d.name); } catch { continue; }
    for (const sub of subs) {
      // In rclone's own folders (disk not mounted since) and the ones the Teldra held back on mounting.
      for (const [base, retido] of [[path.join(raiz, sub), antiga], [path.join(raiz, sub, RETIDOS), true]]) {
        for (const f of sujosEm(base)) {
          if (!porSub.has(sub)) porSub.set(sub, []);
          porSub.get(sub).push({ ...f, retido });
        }
      }
    }
  }
  return [...porSub].map(([sub, ficheiros]) => ({ sub, bytes: ficheiros.reduce((t, f) => t + f.bytes, 0), ficheiros }));
}
const cacheDe = (dadosDir, locais) => (locais && locais.cache) || path.join(dadosDir, 'cache');
const tempDe = (dadosDir, locais) => (locais && locais.temp) || path.join(dadosDir, 'temp');

const RETIDOS = 'teldra-held';
/** Files (data and meta) under <base> whose meta can be read and says they are not waiting to be sent. */
function enviadosEm(base) {
  const out = new Set();
  for (const f of metasEm(base)) if (!f.sujo) { out.add(path.resolve(f.dados)); out.add(path.resolve(f.meta)); }
  return out;
}
/** Dirty files under <base>/vfsMeta/<remote>/…: [{ rel, bytes, meta, dados, remoto }]. */
function sujosEm(base) {
  return metasEm(base).filter((f) => f.sujo).map(({ sujo, ...f }) => f);
}
function metasEm(base) {
  const metaRaiz = path.join(base, 'vfsMeta');
  let remotos = [];
  try { remotos = fs.readdirSync(metaRaiz, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
  const out = [];
  for (const remoto of remotos) {
    const andar = (dir, rel) => {
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        const r = rel + '/' + e.name;
        if (e.isDirectory()) { andar(p, r); continue; }
        try {
          const j = JSON.parse(fs.readFileSync(p, 'utf8'));
          if (j && typeof j === 'object') out.push({ sujo: !!j.Dirty, rel: r, bytes: Number(j.Size) || 0, meta: p, dados: path.join(base, 'vfs', remoto, ...r.split('/').filter(Boolean)), remoto });
        } catch {}
      }
    };
    andar(path.join(metaRaiz, remoto), '');
  }
  return out;
}

/**
 * Before a disk is mounted: uploads left in its rclone cache by a previous session are moved aside, so
 * rclone does not send them by itself. They wait there until the user picks «Enviar agora» or
 * «Descartar» in the panel (Bruno, 18/12). Returns the files held.
 */
function reterPendentes(cacheDir, log) {
  const retidos = [];
  for (const f of sujosEm(cacheDir)) {
    const rels = f.rel.split('/').filter(Boolean);
    const metaDst = path.join(cacheDir, RETIDOS, 'vfsMeta', f.remoto, ...rels);
    const dadosDst = path.join(cacheDir, RETIDOS, 'vfs', f.remoto, ...rels);
    try {
      // Already one held for that path (e.g. «Enviar agora» cut short): keep the bigger one.
      let antigo = 0;
      try { antigo = Number(JSON.parse(fs.readFileSync(metaDst, 'utf8')).Size) || 0; } catch {}
      if (fs.existsSync(metaDst) && antigo > f.bytes) { try { fs.unlinkSync(f.dados); } catch {} fs.unlinkSync(f.meta); continue; }
      fs.mkdirSync(path.dirname(metaDst), { recursive: true });
      fs.mkdirSync(path.dirname(dadosDst), { recursive: true });
      if (fs.existsSync(f.dados)) { try { fs.unlinkSync(dadosDst); } catch {} fs.renameSync(f.dados, dadosDst); }
      fs.renameSync(f.meta, metaDst);
      retidos.push({ rel: f.rel, bytes: f.bytes });
    } catch (e) { if (typeof log === 'function') log(`Could not hold back ${f.rel}: ${e.message}`); }
  }
  if (retidos.length && typeof log === 'function') log(`Held back ${retidos.length} unfinished upload(s) from a previous session (${retidos.map((r) => r.rel).join(', ')}): waiting for «Upload now» or «Discard» in the panel.`);
  return retidos;
}

/** Discards uploads rclone still holds (disk NOT mounted): deletes their cache files. Returns bytes freed. */
function descartarPendentes(ficheiros) {
  let bytes = 0;
  for (const f of ficheiros || []) {
    try { fs.unlinkSync(f.dados); bytes += f.bytes; } catch (e) { if (e.code === 'ENOENT') bytes += 0; }
    try { fs.unlinkSync(f.meta); } catch {}
  }
  return bytes;
}

function estatisticasCache(dadosDir, cacheCfg, locais) {
  const vfs = medirPasta(cacheDe(dadosDir, locais));
  const porEnviar = porEnviarRclone(cacheDe(dadosDir, locais));
  // Unfinished uploads left in a cache folder no longer in use (the user changed it): they count as uploads.
  for (const r of (locais && locais.antigas) || []) {
    const a = porEnviarRclone(r);
    porEnviar.bytes += a.bytes; porEnviar.ficheiros += a.ficheiros;
    vfs.bytes += a.bytes; vfs.files += a.ficheiros;
  }
  const previas = medirPasta(path.join(dadosDir, 'previas'));
  const temp = medirPasta(tempDe(dadosDir, locais));
  const mini = medirPasta(path.join(dadosDir, 'miniaturas'));
  return {
    miniaturasBytes: mini.bytes, // à parte: não conta no total da cache nem se limpa com ela
    miniaturasFiles: mini.files,
    vfsBytes: vfs.bytes,
    vfsFiles: vfs.files,
    vfsPorEnviarBytes: porEnviar.bytes,
    vfsPorEnviarFiles: porEnviar.ficheiros,
    previasBytes: previas.bytes,
    previasFiles: previas.files,
    tempBytes: temp.bytes,
    tempFiles: temp.files,
    totalBytes: vfs.bytes + previas.bytes + temp.bytes,
    // Two different things (Bruno, 18/12): the reading cache (copies, with limits, «Limpar cache de leitura»)
    // and the uploads on their way (the user's own files, temporary, no limit).
    leituraVfsBytes: Math.max(0, vfs.bytes - porEnviar.bytes),
    leituraBytes: Math.max(0, vfs.bytes - porEnviar.bytes) + previas.bytes,
    enviosBytes: porEnviar.bytes + temp.bytes,
    limits: normalizarConfigCache(cacheCfg),
  };
}

async function limparTudoCache(dadosDir, previasInst, cacheCfg, locais) {
  const antes = estatisticasCache(dadosDir, cacheCfg, locais);
  if (previasInst && typeof previasInst.limpar === 'function') {
    await previasInst.limpar().catch(() => {});
  } else {
    limparTempOrfaos(path.join(dadosDir, 'previas'), 0);
  }
  // dados/temp holds uploads on their way: not touched here (orphans go at each start).
  limparCacheRclone(cacheDe(dadosDir, locais));
  const depois = estatisticasCache(dadosDir, cacheCfg, locais);
  return {
    freedBytes: Math.max(0, antes.leituraBytes - depois.leituraBytes),
    before: antes,
    after: depois,
  };
}

/** Apaga as miniaturas guardadas (`dados/miniaturas`). Só a pedido do utilizador. */
function apagarMiniaturas(dadosDir) {
  return limparTempOrfaos(path.join(dadosDir, 'miniaturas'), 0);
}

module.exports = {
  apagarMiniaturas,
  MINIATURAS_LIMITES,
  DEFAULTS,
  normalizarConfigCache,
  medirPasta,
  limparTempOrfaos,
  limparCacheRclone,
  estatisticasCache,
  limparTudoCache,
  pendentesRclone,
  reterPendentes,
  descartarPendentes,
};
