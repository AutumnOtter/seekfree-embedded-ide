'use strict';

// Run with --extensionTestsPath in an isolated workspace of example copies.
// Ordinary and debug builds only. No hardware or download commands.
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vscode = require('vscode');
const { getProjectFamily } = require('../src/project');
const { detectAurixCpu } = require('../src/aurix');

const exec = (name, ...args) => vscode.commands.executeCommand('seekfree.' + name, ...args);
const parts = (result) => result.core === 'dual' ? [result.cm7_0, result.cm7_1] : [result];

function checkDashboard(root, family, chip, result) {
  const { dashboardRows } = require('../src/dashboard');
  const current = {
    root, family, chip, tool: { root }, cfg: { targetCore: 'dual' },
    projects: () => vscode.workspace.workspaceFolders.map((folder) => folder.uri.fsPath),
    chipName: () => chip,
  };
  const core = family === 'aurix' ? '' : family === 'cyt2bl3' ? 'cm4' : 'dual';
  const rows = dashboardRows(current, (folder, selected) => {
    assert.equal(folder, root);
    assert.equal(selected, core);
    return { status: '编译完成', icon: 'pass', seconds: '1.2', result };
  });
  assert.equal(rows[0].label, chip);
  assert.equal(rows[1].label, path.basename(root));
  assert.equal(rows[2].command.command, 'seekfree.build');
  assert.equal(rows[3].command.command, 'seekfree.confirmFlash');
  assert.deepEqual(rows[3].command.arguments, [root, core]);
  assert.equal(rows[4].command.command, family === 'aurix' ? 'seekfree.aurixDebugBuild' : 'seekfree.setupDebug');
  for (const id of ['lastTask', 'settings-gear', 'examples']) {
    assert.equal(rows.find((row) => row.id === id).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
  }
  if (result.debugBuild) {
    const shortcut = rows.find((row) => row.command?.command === 'revealFileInOS');
    assert.equal(shortcut.command.arguments[0].fsPath, result.elfPath);
  }
  const tools = rows.find((row) => row.id === 'settings-gear').children();
  assert(tools.some((row) => row.command.command === 'seekfree.check'));
  assert(tools.some((row) => row.command.command === 'seekfree.debugCheck'));
  assert.equal(tools.some((row) => row.command.command === 'seekfree.winIDEA'), family === 'aurix');
  const error = dashboardRows({ ...current, tool: null }, () => ({
    status: '编译失败', icon: 'error', problems: [{ file: root, line: 0, col: 0, message: 'test', severity: 'error' }],
  }));
  assert.equal(error[2].command.command, 'seekfree.selectToolchain');
  const failed = error.find((row) => row.id === 'failedTask');
  assert.equal(failed.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
  assert.equal(failed.children[0].command.command, 'seekfree.goToProblem');
}

exports.run = async () => {
  const extension = vscode.extensions.getExtension('seekfree-local.seekfree-cyt4bb7-ide');
  assert(extension, '未加载 Seekfree 扩展');
  assert.equal(vscode.workspace.getConfiguration('seekfree').get('targetCore'), 'dual', '请将测试工作区设为双核');
  await extension.activate();
  assert(!vscode.workspace.textDocuments.some((doc) => doc.isDirty), '测试工作区中有未保存文件');
  const folders = vscode.workspace.workspaceFolders;
  assert(folders?.length, '请将各个例程副本分别作为工作区根目录');
  await exec('dashboard.focus');
  await exec('refresh');
  await exec('pinProject');
  const seen = new Set();
  for (const { uri } of folders) {
    const root = uri.fsPath;
    const family = getProjectFamily(root);
    assert(family, '无法识别例程 ' + root);
    const target = family === 'aurix' ? detectAurixCpu(root).label : family.toUpperCase();
    const core = family === 'cyt2bl3' ? 'cm4' : 'dual';
    const entry = family === 'aurix' ? 'cpu0_main.c' : core === 'cm4' ? 'main_cm4.c' : 'main_cm7_0.c';
    const source = path.join(root, 'user', entry);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(source));
    const report = await exec('toolchainStatus');
    assert(report?.[0].includes(root) && report[0].includes(target), '目标识别错误 ' + root);
    const result = await exec('build');
    assert.equal(result?.label || result?.core, family === 'aurix' ? target : core, root);
    for (const part of parts(result)) {
      for (const file of [part.elfPath, part.hexPath]) {
        assert(file.startsWith(root + path.sep) && fs.statSync(file).size, '缺少构建产物 ' + file);
      }
    }
    checkDashboard(root, family, target, result);
    const next = await exec('build');
    assert(next, '再次编译失败 ' + root);
    for (const part of parts(next)) {
      assert.equal(part.stats.compiled, 0, root);
      assert.equal(part.stats.linked, false, root);
    }
    assert.equal(report.some((line) => line.includes('[DAP miniWiggler]')), family === 'aurix');
    if (family === 'aurix') {
      const original = [result.elfPath, result.hexPath, path.join(root, '.vscode', 'c_cpp_properties.json')]
        .filter((file) => fs.existsSync(file)).map((file) => [file, fs.readFileSync(file)]);
      const debug = await exec('aurixDebugBuild');
      assert(debug?.debugBuild && debug.label === target, root);
      checkDashboard(root, family, target, debug);
      const dir = path.join(root, 'build-aurix', 'debug');
      assert.equal(path.dirname(debug.elfPath), dir);
      const [unit] = JSON.parse(fs.readFileSync(path.join(dir, 'compile_commands.json'), 'utf8'));
      assert(unit.arguments.includes('-Og') && unit.arguments.includes('-g3'));
      const tool = (name, args) => execFileSync(path.join(path.dirname(unit.arguments[0]),
        'tricore-elf-' + name + '.exe'), args, { encoding: 'utf8', windowsHide: true, maxBuffer: 20000000 });
      const entryPoint = tool('nm', [debug.elfPath]).match(/^([\da-f]+) T core0_main\s*$/im);
      assert(entryPoint, '找不到 core0_main ' + root);
      const addr = execFileSync(path.join(path.dirname(unit.arguments[0]), 'tricore-elf-addr2line.exe'),
        ['-e', debug.elfPath, entryPoint[1]], { windowsHide: true });
      const line = require('../src/diagnostics').decode(addr).text.trim();
      assert.match(line, /:[1-9]\d*$/);
      assert.equal(path.relative(source, path.resolve(root, line.replace(/:\d+$/, ''))), '', line);
      const again = await exec('aurixDebugBuild');
      assert.equal(again.stats.compiled, 0);
      assert.equal(again.stats.linked, false);
      for (const [file, bytes] of original) assert(fs.readFileSync(file).equals(bytes), file);
    }
    if (family !== 'aurix') {
      const { generateDebugConfigs } = require('../src/debug');
      const { resolveSeekfreeDebug } = require('../src/debugSession');
      const symbols = require('../src/debugSymbols').createSymbolStore();
      const { inspectToolchainRoot } = require('../src/toolchain');
      const tool = inspectToolchainRoot(vscode.workspace.getConfiguration('seekfree').get('toolchainRoot'), family);
      const { profiles } = generateDebugConfigs({ projectRoot: root, toolchain: tool, core });
      assert.equal(profiles.length, core === 'dual' ? 2 : 1);
      for (const profile of profiles) {
        const state = () => ({ root, chip: target, cfg: { targetCore: core }, tool });
        const config = await resolveSeekfreeDebug({
          config: profile.configs[0], root, state, symbols, build: () => exec('build'),
        });
        assert(config && config.request === 'launch');
        const attach = await resolveSeekfreeDebug({
          config: profile.configs[1], root, state, symbols, build: () => assert.fail('Attach should never build'),
        });
        assert.equal(attach.request, 'attach');
        symbols.release(config.executable);
        symbols.release(attach.executable);
      }
      symbols.dispose();
    }
    const reportRows = await exec('debugCheck');
    assert.equal(reportRows?.length, parts(result).length);
    for (const row of reportRows) {
      assert(!row.error, target + ' ' + row.error);
      assert.match(row.address, /^0x[0-9a-f]+$/i);
      assert(row.line > 0 && fs.existsSync(row.file), row.file);
      const expected = family === 'aurix' ? 'cpu0_main.c' : 'main_' + row.label.toLowerCase() + '.c';
      assert.equal(path.basename(row.file), expected);
    }
    seen.add(target);
    console.log('PASS', target, path.basename(root));
  }
  for (const chip of ['TC264', 'TC387', 'CYT4BB7', 'CYT2BL3']) {
    assert(seen.has(chip), '缺少测试目标 ' + chip);
  }
};
