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
      const dir = path.join(root, 'build-aurix', 'debug');
      assert.equal(path.dirname(debug.elfPath), dir);
      const [unit] = JSON.parse(fs.readFileSync(path.join(dir, 'compile_commands.json'), 'utf8'));
      assert(unit.arguments.includes('-Og') && unit.arguments.includes('-g3'));
      const tool = (name, args) => execFileSync(path.join(path.dirname(unit.arguments[0]),
        'tricore-elf-' + name + '.exe'), args, { encoding: 'utf8', windowsHide: true, maxBuffer: 20000000 });
      const entryPoint = tool('nm', [debug.elfPath]).match(/^([\da-f]+) T core0_main\s*$/im);
      assert(entryPoint, '找不到 core0_main ' + root);
      const line = tool('addr2line', ['-e', debug.elfPath, entryPoint[1]]).trim();
      assert.match(line, /:[1-9]\d*$/);
      assert.equal(path.relative(source, path.resolve(root, line.replace(/:\d+$/, ''))), '', line);
      const again = await exec('aurixDebugBuild');
      assert.equal(again.stats.compiled, 0);
      assert.equal(again.stats.linked, false);
      for (const [file, bytes] of original) assert(fs.readFileSync(file).equals(bytes), file);
    }
    seen.add(target);
    console.log('PASS', target, path.basename(root));
  }
  for (const chip of ['TC264', 'TC387', 'CYT4BB7', 'CYT2BL3']) {
    assert(seen.has(chip), '缺少测试目标 ' + chip);
  }
};
