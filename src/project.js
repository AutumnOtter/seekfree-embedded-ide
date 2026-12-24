'use strict';

const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set([
  '.git',
  '.vscode',
  'node_modules',
  'build-gcc',
  'build-gcc-cm7_1',
  'build-aurix',
  'build',
  'Debug',
  'Release',
  'ArmTools',
  'Seekfree_GCC',
  'P7_backup',
  'P7_20',
  'libraries',
  'iar',
  'mdk',
]);

function getProjectFamily(dir) {
  if (!dir) {
    return null;
  }
  if (
    fs.existsSync(path.join(dir, 'user', 'main_cm7_0.c')) ||
    fs.existsSync(path.join(dir, 'user', 'main_cm7_1.c'))
  ) {
    return 'cyt4bb7';
  }
  if (fs.existsSync(path.join(dir, 'user', 'cpu0_main.c'))) {
    return 'aurix';
  }
  return null;
}

function isSeekfreeProjectRoot(dir) {
  return Boolean(getProjectFamily(dir));
}

/**
 * Walk upward from any edited file (e.g. code/motor.c, user/cm7_0_isr.c, user/main_cm7_0.c)
 * to locate the owning Seekfree CYT4BB7 example directory.
 */
function findProjectRootFromFile(filePath, maxLevels = 6) {
  if (!filePath) {
    return null;
  }
  let cur = path.resolve(filePath);
  try {
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
      cur = path.dirname(cur);
    }
  } catch {
    cur = path.dirname(cur);
  }

  for (let depth = 0; depth <= maxLevels; depth++) {
    if (isSeekfreeProjectRoot(cur)) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }
  return null;
}

/**
 * Discover all Seekfree CYT4BB7 projects under open workspace folders (bounded depth).
 */
function discoverWorkspaceProjects(workspaceFolders, maxDepth = 4) {
  const found = [];
  const seen = new Set();

  function walk(dir, depth) {
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);

    if (isSeekfreeProjectRoot(dir)) {
      found.push(path.resolve(dir));
      return;
    }
    if (depth >= maxDepth) {
      return;
    }

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      walk(path.join(dir, entry.name), depth + 1);
    }
  }

  for (const folder of workspaceFolders || []) {
    walk(folder, 0);
  }

  found.sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'zh-CN'));
  return found;
}

function getProjectLabel(projectRoot) {
  if (!projectRoot) {
    return '未检测到例程';
  }
  return path.basename(projectRoot);
}

module.exports = {
  getProjectFamily,
  isSeekfreeProjectRoot,
  findProjectRootFromFile,
  discoverWorkspaceProjects,
  getProjectLabel,
};
