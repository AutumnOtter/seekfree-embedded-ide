'use strict';

const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set([
  '.git',
  '.vscode',
  'node_modules',
  'build-gcc',
  'build-gcc-cm4',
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
  if (fs.existsSync(path.join(dir, 'user', 'main_cm4.c'))) {
    return 'cyt2bl3';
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
 * to locate the owning Seekfree example directory.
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
 * Discover all supported Seekfree projects under open workspace folders (bounded depth).
 */
function discoverWorkspaceProjects(workspaceFolders, maxDepth = 6) {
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

function selectRoot(pinned, editor, folders, list = discoverWorkspaceProjects) {
  if (pinned) return isSeekfreeProjectRoot(pinned) ? pinned : null;
  const active = findProjectRootFromFile(editor);
  if (active) return active;
  const projects = list(folders);
  // Never silently download the first example in a multi-project workspace.
  return projects.length === 1 && isSeekfreeProjectRoot(projects[0]) ? projects[0] : null;
}

function getProjectLabel(projectRoot) {
  if (!projectRoot) {
    return '未检测到例程';
  }
  return path.basename(projectRoot);
}

function resolveLibrariesPrefix(projectRoot) {
  const candidates = ['libraries', '../libraries', '../../libraries', '../../../libraries', '../../../../libraries'];
  for (const rel of candidates) {
    const abs = path.resolve(projectRoot, rel);
    if (fs.existsSync(path.join(abs, 'zf_common')) || fs.existsSync(path.join(abs, 'sdk'))) {
      return rel;
    }
  }
  return '../libraries';
}

// F7/F8 must not silently save another project or unrelated editor tabs.
async function saveBuildInputs(workspace, projectRoot, family) {
  const inputs = ['user', 'code', family === 'aurix' ? 'libraries' : resolveLibrariesPrefix(projectRoot)]
    .map((dir) => path.resolve(projectRoot, dir));
  const config = family === 'aurix' ? ['.cproject', 'Lcf_Gnuc_Tricore_Tc.lsl']
    : family === 'cyt2bl3' ? ['iar/project_config/cyt2bl3.ewp'] : [];
  const pending = () => workspace.textDocuments.filter((doc) => {
    if (!doc.isDirty || doc.uri.scheme !== 'file') return false;
    const file = doc.uri.fsPath;
    if (config.some((name) => !path.relative(path.join(projectRoot, name), file))) return true;
    return inputs.some((dir) => {
      const rel = path.relative(dir, file);
      return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    });
  });
  for (const doc of pending()) {
    if (doc.isDirty && !await doc.save()) return false;
  }
  return !pending().length;
}

module.exports = {
  resolveLibrariesPrefix,
  saveBuildInputs,
  selectRoot,
  getProjectFamily,
  isSeekfreeProjectRoot,
  findProjectRootFromFile,
  discoverWorkspaceProjects,
  getProjectLabel,
};
