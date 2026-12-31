'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const posix = (file) => file.replaceAll('\\', '/');
const ascii = (file) => /^[\x20-\x7e]+$/.test(file);

function needsSymbolCopy(root, platform = process.platform) {
  return platform === 'win32' && !ascii(root);
}

// Some Windows Arm GDB builds read UTF-8 MI filenames as the local code page.
// Use an ASCII ELF path and remap DW_AT_comp_dir "." to the original sources.
// Only GDB changes directory. OpenOCD still uses the original project and HEX.
function createSymbolStore(bases = [os.tmpdir()]) {
  const pending = new Map();
  const key = (file) => typeof file === 'string' && path.resolve(file).toLowerCase();

  function release(file) {
    const slot = pending.get(key(file));
    if (!slot) return;
    clearTimeout(slot.timeout);
    try {
      if (slot.copied && fs.existsSync(slot.file)) fs.unlinkSync(slot.file);
      fs.rmdirSync(slot.dir); // Only remove the empty directory we created.
    } catch {
      // A debugger can still have the image open. Retry on extension shutdown.
      return;
    }
    pending.delete(key(file));
  }

  function prepare(config, root, elf) {
    const source = posix(root);
    if (/["\x00-\x1f]|\$\{/.test(source)) throw new Error('工程路径中包含调试器无法处理的字符。');
    let dir;
    for (const base of bases) {
      if (!base || !path.isAbsolute(base) || !ascii(base) || /\$\{/.test(base)) continue;
      try {
        fs.mkdirSync(base, { recursive: true });
        dir = fs.mkdtempSync(path.join(base, 'seekfree-gdb-'));
        break;
      } catch { /* Try a different private storage location. */ }
    }
    if (!dir) throw new Error('没有可写的英文调试临时目录，请使用纯英文工程路径。');
    const file = path.join(dir, path.basename(elf));
    const slot = { file, dir };
    pending.set(key(file), slot);
    try {
      fs.copyFileSync(elf, file, fs.constants.COPYFILE_EXCL);
      slot.copied = true;
      const property = config.request === 'attach' ? 'preAttachCommands' : 'preLaunchCommands';
      const commands = [
        '-environment-cd ' + JSON.stringify(posix(dir)),
        '-gdb-set substitute-path . ' + JSON.stringify(source),
        ...(config[property] || []),
      ];
      // Another provider may cancel the launch before a session exists.
      slot.timeout = setTimeout(() => release(file), 10 * 60 * 1000);
      slot.timeout.unref();
      return { ...config, executable: posix(file), [property]: commands };
    } catch (error) {
      release(file);
      throw error;
    }
  }

  return {
    prepare,
    started(file) {
      const slot = pending.get(key(file));
      if (slot) clearTimeout(slot.timeout);
    },
    release,
    dispose() {
      for (const { file } of pending.values()) release(file);
    },
  };
}

module.exports = { needsSymbolCopy, createSymbolStore };
