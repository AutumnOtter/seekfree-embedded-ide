'use strict';

// Run with --extensionTestsPath in an isolated workspace of example copies.
// Only the same build command as F7 is used. No hardware or download commands.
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
    seen.add(target);
    console.log('PASS', target, path.basename(root));
  }
  for (const chip of ['TC264', 'TC387', 'CYT4BB7', 'CYT2BL3']) {
    assert(seen.has(chip), '缺少测试目标 ' + chip);
  }
};
