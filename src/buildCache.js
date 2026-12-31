'use strict';

const fs = require('fs');
const { createSdkCache } = require('./sdkCache');
const path = require('path');

// Ignore -MP's phony rules and distinguish drive letters from target separators.
function readDependencies(file) {
  const first = fs.readFileSync(file, 'utf8').replace(/\\\r?\n/g, ' ').split(/\r?\n/, 1)[0];
  const colon = first.search(/:(?=\s|$)/);
  if (colon < 0) return [];
  const tokens = first.slice(colon + 1).match(/(?:\\[ \t#]|[^\s])+/g) || [];
  return tokens.map((name) => name.replace(/\\([ \t#])/g, '$1').replace(/\$\$/g, '$'));
}

function planBuild({ projectRoot, buildRel, stem, signature, sources, objects, linkInputs, forceRebuild,
  reuseSdk = true, onLog = () => {} }) {
  const absolute = (file) => path.resolve(projectRoot, file);
  const marker = absolute(buildRel + '/.build_sig');
  const compiler = signature.gcc && fs.statSync(signature.gcc, { throwIfNoEntry: false });
  const sig = JSON.stringify([2, signature, compiler?.size, compiler?.mtimeMs, reuseSdk,
    process.env.CPATH, process.env.C_INCLUDE_PATH]);
  const stat = (file) => fs.statSync(absolute(file));
  const outputStamp = () => ['.elf', '.hex'].map((ext) => {
    const info = stat(stem + ext);
    return [info.size, info.mtimeMs];
  });
  let previous;
  if (!forceRebuild) {
    try {
      previous = JSON.parse(fs.readFileSync(marker, 'utf8'));
    } catch {
      // Missing or interrupted build. Never trust its object files.
    }
  }

  // Shared headers can appear in hundreds of .d files. Stat each once per build.
  const mtimes = new Map();
  function modified(file) {
    if (!mtimes.has(file)) mtimes.set(file, stat(file).mtimeMs);
    return mtimes.get(file);
  }
  const dirtyFlags = sources.map((src, i) => {
    if (previous?.sig !== sig || previous.pending?.includes(i)) return true;
    try {
      const obj = objects[i];
      const time = modified(obj);
      if (modified(src) > time) return true; // Also check unpatched AURIX sources.
      const deps = readDependencies(absolute(obj + '.d'));
      return !deps.length || deps.some((dep) => modified(dep) > time);
    } catch {
      return true;
    }
  });

  let skipLink = false;
  if (previous?.sig === sig && !dirtyFlags.some(Boolean)) {
    try {
      const stamp = outputStamp();
      const elfTime = stamp[0][1];
      skipLink = JSON.stringify(stamp) === JSON.stringify(previous.outputs)
        && [...objects, ...linkInputs].every((file) => modified(file) <= elfTime);
    } catch {
      // A missing output or link input must go through the linker again.
    }
  }

  // Discard link validity before changing any object. After the workers
  // settle only failed or unstarted units stay pending, even on cancellation.
  const pending = new Set();
  dirtyFlags.forEach((dirty, i) => { if (dirty) pending.add(i); });
  function checkpoint() {
    if (!skipLink) fs.writeFileSync(marker, JSON.stringify({ sig, pending: [...pending] }));
  }
  checkpoint();
  let shared;
  let reused = 0;
  if (reuseSdk && pending.size && signature.gcc) {
    try {
      shared = createSdkCache({ projectRoot, signature, sources, objects, readDependencies });
    } catch {
      // The SDK cache is optional. A miss must never prevent compilation.
    }
    if (!forceRebuild && shared) {
      for (const i of pending) {
        try {
          if (!shared.restore(i)) continue;
          dirtyFlags[i] = false;
          pending.delete(i);
          reused++;
        } catch {
          // Fall back to GCC if a dependency or cached file cannot be read.
        }
      }
      if (reused) {
        onLog(`[缓存] 从其他例程复用 ${reused} 个 SDK 目标文件，本次仍将重新链接。`);
        checkpoint();
      }
    }
  }

  return {
    dirtyFlags,
    skipLink,
    reused,
    async runWorkers(workers) {
      const results = await Promise.allSettled(workers);
      checkpoint();
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
    },
    compiled(i) {
      pending.delete(i);
      try { shared?.save(i); } catch { /* Local object still usable. */ }
    },
    commit() {
      if (skipLink) return;
      const outputs = outputStamp();
      if (outputs.some(([size]) => !size)) throw new Error('构建产物为空，请检查 ELF 与 HEX。');
      fs.writeFileSync(marker, JSON.stringify({ sig, outputs }));
    },
  };
}

module.exports = { planBuild };
