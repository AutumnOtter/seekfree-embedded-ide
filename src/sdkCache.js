'use strict';

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

// Session-local, bounded, and populated only by this process's GCC runs.
const entries = new Map();
let bytes = 0;
const limit = 48 * 1024 * 1024;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const sdk = /^(?:\.\.\/)*libraries\/(?:sdk|infineon_libraries)\//i;

function createSdkCache({ projectRoot, signature, sources, objects, readDependencies }) {
  // Extra include roots are not covered by the project's search layout.
  if (process.env.CPATH || process.env.C_INCLUDE_PATH) return null;
  const start = Date.now();
  const full = (file) => path.resolve(projectRoot, file);
  const hashes = new Map();
  const digest = (file) => {
    if (!hashes.has(file)) {
      const input = full(file);
      if (fs.statSync(input).mtimeMs >= start + 1) return null;
      const data = fs.readFileSync(input);
      if (/__(?:DATE|TIME|TIMESTAMP)__|__has_include/.test(data.toString('latin1'))) {
        hashes.set(file, null);
      } else {
        hashes.set(file, hash(data));
      }
    }
    return hashes.get(file);
  };
  // A newly introduced header can shadow a previous include even if every
  // previously referenced file still exists. Include the search layout.
  const dirs = signature.opts.filter((arg) => arg.startsWith('-I')).map((arg) => arg.slice(2));
  if (dirs.some((d) => path.isAbsolute(d))) return null;
  const layout = dirs.map((dir) => {
    try {
      return fs.readdirSync(full(dir)).filter((f) => !/\.(?:c|o|d|elf|hex)$/i.test(f)).sort();
    } catch {
      return null;
    }
  });
  const tool = fs.statSync(signature.gcc);
  const key = hash(JSON.stringify([signature.cpu || signature.core, signature.gcc, tool.size,
    tool.mtimeMs, signature.opts, layout]));
  const id = (i) => key + ':' + sources[i];

  return {
    restore(i) {
      const entry = entries.get(id(i));
      if (!entry || entry.root === projectRoot) return false;
      if (!entry.deps.every(([file, value]) => digest(file) === value)) return false;
      const obj = objects[i];
      fs.writeFileSync(full(obj + '.d'), obj + entry.rule);
      fs.writeFileSync(full(obj), entry.data);
      return true;
    },
    save(i) {
      if (!sdk.test(sources[i])) return;
      const obj = objects[i];
      const depFile = full(obj + '.d');
      const deps = readDependencies(depFile);
      if (!deps.includes(sources[i]) || deps.some((d) => path.isAbsolute(d))) return;
      const values = deps.map((file) => [file, digest(file)]);
      if (values.some(([, h]) => !h)) return;
      const rule = fs.readFileSync(depFile, 'utf8');
      const index = rule.search(/:(?=\s)/);
      if (index < 0) return;
      const data = fs.readFileSync(full(obj));
      const size = data.length + 2 * rule.length + deps.length * 256;
      if (!data.length || size > limit) return;
      const name = id(i);
      bytes -= entries.get(name)?.size || 0;
      entries.delete(name);
      entries.set(name, { root: projectRoot, deps: values, rule: rule.slice(index), data, size });
      bytes += size;
      while (bytes > limit) {
        const first = entries.keys().next().value;
        bytes -= entries.get(first).size;
        entries.delete(first);
      }
    },
  };
}

module.exports = { createSdkCache };
