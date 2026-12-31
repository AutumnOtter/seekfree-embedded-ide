'use strict';

const fs = require('fs');
const path = require('path');

const LAST_TOOLCHAIN_KEY = 'seekfree.lastToolchainRoot';

function exeName(base) {
  return process.platform === 'win32' ? `${base}.exe` : base;
}

/**
 * Inspect a directory to verify it is a valid portable Seekfree toolchain root
 * containing ArmTools (gcc + openocd) and Seekfree_GCC (config.json + cm7.ld).
 */
function inspectToolchainRoot(rootDir, family = 'cyt4bb7') {
  if (!rootDir || typeof rootDir !== 'string') {
    return null;
  }
  const root = path.resolve(rootDir);
  const gccBinDir = path.join(root, 'ArmTools', 'gcc', 'bin');
  const gccExe = path.join(gccBinDir, exeName('arm-none-eabi-gcc'));
  const objcopyExe = path.join(gccBinDir, exeName('arm-none-eabi-objcopy'));
  const sizeExe = path.join(gccBinDir, exeName('arm-none-eabi-size'));
  const gdbExe = path.join(gccBinDir, exeName('arm-none-eabi-gdb'));
  const openocdDir = path.join(root, 'ArmTools', 'openocd');
  const openocdExe = path.join(openocdDir, 'bin', exeName('openocd'));
  const openocdScriptsDir = path.join(openocdDir, 'scripts');
  const seekfreeGccDir = path.join(root, 'Seekfree_GCC');
  const configJsonPath = path.join(seekfreeGccDir, 'config.json');
  const linkerScriptPath = path.join(seekfreeGccDir, 'cm7.ld');
  const cm0BootHexPath = path.join(seekfreeGccDir, 'cm0_boot.hex');
  const p7BackupBootPath = path.join(root, 'P7_backup', 'boot_before.bin');
  const p7OriginalHexPath = path.join(root, 'P7_20', 'p5_pwm20.hex');

  const required = [
    gccExe,
    objcopyExe,
    sizeExe,
    gdbExe,
    openocdExe,
    ...(family === 'cyt2bl3' ? [path.join(openocdScriptsDir, 'target/traveo2_be_4m.cfg')] : [configJsonPath, linkerScriptPath]),
  ];

  for (const file of required) {
    if (!fs.existsSync(file)) {
      return null;
    }
  }

  return {
    root,
    gccBinDir,
    gccExe,
    objcopyExe,
    sizeExe,
    gdbExe,
    openocdDir,
    openocdExe,
    openocdScriptsDir,
    seekfreeGccDir,
    configJsonPath,
    linkerScriptPath,
    cm0BootHexPath,
    p7BackupBootPath,
    p7OriginalHexPath,
  };
}

/**
 * Resolve a configured path (supports absolute or relative to workspace/extension).
 */
function expandCandidatePaths(rawPath, workspaceFolders, extensionPath) {
  if (!rawPath || !rawPath.trim()) {
    return [];
  }
  const trimmed = rawPath.trim();
  if (path.isAbsolute(trimmed)) {
    return [trimmed];
  }
  const out = [];
  for (const wf of workspaceFolders || []) {
    out.push(path.resolve(wf, trimmed));
  }
  if (extensionPath) {
    out.push(path.resolve(extensionPath, trimmed));
  }
  return out;
}

/**
 * Walk upward from a starting folder to discover portable toolchain folders
 * such as `outputs`, `toolchain`, `Seekfree_Tools`, or the folder itself.
 */
function collectAncestorCandidates(startDir, maxLevels = 5) {
  const candidates = [];
  if (!startDir) {
    return candidates;
  }
  const subNames = ['', 'outputs', 'toolchain', 'Seekfree_Tools', path.join('ide', 'outputs')];
  let cur = path.resolve(startDir);
  for (let depth = 0; depth <= maxLevels; depth++) {
    for (const sub of subNames) {
      candidates.push(sub ? path.join(cur, sub) : cur);
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }
  return candidates;
}

/**
 * Resolve portable toolchain root without relying on OS environment variables.
 * Priority:
 *   1. User/workspace setting `seekfree.toolchainRoot` (supports relative paths)
 *   2. Extension globalState saved directory (from previous folder picker)
 *   3. Bundled/sibling portable directories relative to the extension itself
 *   4. Extension globalStorage portable folder (for future self-contained import)
 *   5. Ancestor search from active project & workspace folders
 */
function resolveToolchain({
  family,
  configuredRoot,
  savedRoot,
  extensionPath,
  globalStoragePath,
  projectRoot,
  workspaceFolders,
}) {
  const checks = [];

  for (const p of expandCandidatePaths(configuredRoot, workspaceFolders, extensionPath)) {
    checks.push({ dir: p, source: '插件设置 (seekfree.toolchainRoot)' });
  }

  if (savedRoot) {
    checks.push({ dir: savedRoot, source: '已记住的便携目录' });
  }

  if (extensionPath) {
    checks.push({ dir: path.join(extensionPath, 'toolchain'), source: '插件内置目录 (toolchain)' });
    checks.push({ dir: path.join(extensionPath, 'outputs'), source: '插件内置目录 (outputs)' });
    checks.push({ dir: path.resolve(extensionPath, '..', 'outputs'), source: '相对目录 (../outputs)' });
  }

  if (globalStoragePath) {
    checks.push({ dir: path.join(globalStoragePath, 'toolchain'), source: '插件便携存储目录' });
    checks.push({ dir: path.join(globalStoragePath, 'outputs'), source: '插件便携存储目录' });
  }

  if (projectRoot) {
    for (const dir of collectAncestorCandidates(projectRoot, 5)) {
      checks.push({ dir, source: '例程上级自动发现' });
    }
  }

  for (const wf of workspaceFolders || []) {
    for (const dir of collectAncestorCandidates(wf, 5)) {
      checks.push({ dir, source: '工作区自动发现' });
    }
  }

  const seen = new Set();
  for (const item of checks) {
    const normalized = path.resolve(item.dir).toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    const info = inspectToolchainRoot(item.dir, family);
    if (info) {
      return {
        ...info,
        source: item.source,
      };
    }
  }

  return null;
}

module.exports = {
  LAST_TOOLCHAIN_KEY,
  inspectToolchainRoot,
  resolveToolchain,
};
