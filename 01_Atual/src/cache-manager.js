'use strict';
/**
 * Gestor de cache e espaço local em disco (`dados/cache`, `dados/previas`, `dados/temp`).
 * - Limpa ficheiros temporários órfãos no arranque (evita acumulação após falhas/reinícios).
 * - Mede espaço real ocupado em cada pasta e permite limpeza com 1 clique.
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

/** Limpa subpastas de cache do rclone (`vfs` e `vfsMeta`, incluindo subpastas por nuvem) ignorando ficheiros bloqueados em uso. */
function limparCacheRclone(cacheDir) {
  let removidos = 0, bytes = 0;
  const bases = [cacheDir, path.join(cacheDir, 'telegram'), path.join(cacheDir, 'gdrive')];
  for (const base of bases) {
    for (const sub of ['vfs', 'vfsMeta']) {
      const dir = path.join(base, sub);
      if (!fs.existsSync(dir)) continue;
      function walkClean(d) {
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) {
            walkClean(p);
            try { if (!fs.readdirSync(p).length) fs.rmdirSync(p); } catch {}
          } else {
            try {
              const sz = fs.statSync(p).size;
              fs.unlinkSync(p);
              bytes += sz;
              removidos++;
            } catch {} // ficheiro atualmente aberto/bloqueado — ignora com segurança
          }
        }
      }
      walkClean(dir);
    }
  }
  return { removidos, bytes };
}

function estatisticasCache(dadosDir, cacheCfg) {
  const vfs = medirPasta(path.join(dadosDir, 'cache'));
  const previas = medirPasta(path.join(dadosDir, 'previas'));
  const temp = medirPasta(path.join(dadosDir, 'temp'));
  const mini = medirPasta(path.join(dadosDir, 'miniaturas'));
  return {
    miniaturasBytes: mini.bytes, // à parte: não conta no total da cache nem se limpa com ela
    miniaturasFiles: mini.files,
    vfsBytes: vfs.bytes,
    vfsFiles: vfs.files,
    previasBytes: previas.bytes,
    previasFiles: previas.files,
    tempBytes: temp.bytes,
    tempFiles: temp.files,
    totalBytes: vfs.bytes + previas.bytes + temp.bytes,
    limits: normalizarConfigCache(cacheCfg),
  };
}

async function limparTudoCache(dadosDir, previasInst, cacheCfg) {
  const antes = estatisticasCache(dadosDir, cacheCfg);
  if (previasInst && typeof previasInst.limpar === 'function') {
    await previasInst.limpar().catch(() => {});
  } else {
    limparTempOrfaos(path.join(dadosDir, 'previas'), 0);
  }
  limparTempOrfaos(path.join(dadosDir, 'temp'), 10 * 1000);
  limparCacheRclone(path.join(dadosDir, 'cache'));
  const depois = estatisticasCache(dadosDir, cacheCfg);
  return {
    freedBytes: Math.max(0, antes.totalBytes - depois.totalBytes),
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
};
