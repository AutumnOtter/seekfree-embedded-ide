'use strict';

// Run with the real Cortex-Debug extension and a disposable Windows workspace.
// The tool root MUST contain a plain-text placeholder in place of OpenOCD.
// Abort the hardware request in the final resolver before running a local simulation.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { debugProfile } = require('../src/debug');
const { parseBreakpoint } = require('../src/debugCheck');
const { verifyAdapter, sessionName } = require('./loopback.cjs');
const { inspectToolchainRoot } = require('../src/toolchain');
const { getProjectFamily } = require('../src/project');

function mainBreakpoint(config, source) {
  const steps = config.request === 'launch' ? config.preLaunchCommands : config.preAttachCommands;
  const input = [
    '1-gdb-set auto-load off',
    '2-file-exec-and-symbols ' + JSON.stringify(config.executable),
    '3' + steps[0], '4' + steps[1],
    '5-break-insert ' + JSON.stringify(source + ':main'), '6-gdb-exit', '',
  ].join('\n');
  const output = execFileSync(config.gdbPath, ['-nx', '-q', '--interpreter=mi2'],
    { cwd: config.cwd, input, windowsHide: true, timeout: 15000, encoding: 'utf8' });
  return parseBreakpoint(output, 5);
}

// Check a Unicode identifier independently of the example sources. Compare
// &symbol with nm, since the simulated core does not contain the program data.
async function checkWatch(extension, tool, folder) {
  const { createSymbolStore } = require(path.join(extension.extensionPath, 'src', 'debugSymbols'));
  const store = createSymbolStore();
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'seekfree-变量 '));
  const source = path.join(cwd, 'main.c');
  const elf = path.join(cwd, 'test.elf');
  try {
    fs.writeFileSync(source, 'volatile int 计数器 = 42;\nint main(void) {\n  return 计数器;\n}\n', { flag: 'wx' });
    const opts = { cwd, windowsHide: true, timeout: 15000, encoding: 'utf8' };
    execFileSync(tool.gccExe, [
      '-g3', '-Og', '-nostdlib', '-finput-charset=UTF-8', '-fdebug-prefix-map=' + cwd + '=.',
      '-mcpu=cortex-m4', '-mthumb', '-Wl,-e,main', 'main.c', '-o', 'test.elf',
    ], opts);
    const symbols = execFileSync(path.join(tool.gccBinDir, 'arm-none-eabi-nm.exe'), ['test.elf'], opts);
    const address = symbols.match(/^([\da-f]+) D 计数器\s*$/im)?.[1];
    assert(address, 'Missing Unicode data symbol');
    for (const request of ['launch', 'attach']) {
      const config = store.prepare({ request, cwd, gdbPath: tool.gdbExe, armToolchainPath: tool.gccBinDir }, cwd, elf);
      const file = source.replaceAll('\\', '/');
      await verifyAdapter(folder, config, file, mainBreakpoint(config, file), {
        name: '计数器', address: parseInt(address, 16),
      });
      console.log('PASS WATCH', request, address);
    }
  } finally {
    store.dispose();
    for (const file of [elf, source]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(cwd);
  }
}

exports.run = async () => {
  const cortex = vscode.extensions.getExtension('marus25.cortex-debug');
  const seekfree = vscode.extensions.getExtension('seekfree-local.seekfree-cyt4bb7-ide');
  assert(cortex && seekfree);
  await cortex.activate();
  await seekfree.activate();
  const settings = vscode.workspace.getConfiguration('seekfree');
  assert.equal(settings.get('targetCore'), 'dual');
  const tool = inspectToolchainRoot(settings.get('toolchainRoot'));
  assert.equal(fs.readFileSync(tool.openocdExe, 'utf8'), 'OFFLINE TEST ONLY');
  let resolved;
  let count = 0;
  const gate = vscode.debug.registerDebugConfigurationProvider('cortex-debug', {
    resolveDebugConfigurationWithSubstitutedVariables(folder, config) {
      if (config.name === sessionName && config.servertype === 'external' &&
          /^127\.0\.0\.1:\d+$/.test(config.gdbTarget)) return config;
      resolved = config;
      return undefined;
    },
  });
  try {
    for (const folder of vscode.workspace.workspaceFolders) {
      const root = folder.uri.fsPath;
      const family = getProjectFamily(root);
      if (!family?.startsWith('cyt')) continue;
      assert(/[^\x00-\x7f]/.test(root), 'Use example copies under a non-ASCII path');
      await vscode.commands.executeCommand('seekfree.pinProject', root);
      for (const core of family === 'cyt2bl3' ? ['cm4'] : ['cm7_0', 'cm7_1']) {
        const profile = debugProfile({ projectRoot: root, toolchain: tool, core });
        assert.equal(fs.readFileSync(profile.ocdCfgAbs, 'utf8'), profile.ocdText);
        const source = path.join(root, 'user', 'main_' + core + '.c').replaceAll('\\', '/');
        for (const config of profile.configs) {
          const request = config.request;
          resolved = undefined;
          assert.equal(await vscode.debug.startDebugging(folder, config), false);
          assert(resolved && resolved.request === request, 'The provider chain ended early');
          assert.equal(path.relative(resolved.cwd, root), '');
          assert.equal(path.relative(resolved.serverpath, tool.openocdExe), '');
          assert.match(resolved.executable, /^[\x20-\x7e]+$/);
          assert(fs.readFileSync(resolved.executable).equals(fs.readFileSync(path.join(root, profile.elfRel))));
          const steps = request === 'launch' ? resolved.preLaunchCommands : resolved.preAttachCommands;
          assert.deepEqual(steps, [
            '-environment-cd ' + JSON.stringify(path.dirname(resolved.executable).replaceAll('\\', '/')),
            '-gdb-set substitute-path . ' + JSON.stringify(root.replaceAll('\\', '/')),
          ]);
          const bp = mainBreakpoint(resolved, source);
          console.log('PASS MI', core, request, bp.address, bp.line);
          await verifyAdapter(folder, resolved, source, bp);
          console.log('PASS ADAPTER', core, request, bp.address, bp.line);
          count++;
        }
      }
    }
    assert.equal(count, 6);
    await checkWatch(seekfree, tool, vscode.workspace.workspaceFolders[0]);
  } finally {
    gate.dispose();
    await vscode.commands.executeCommand('seekfree.pinProject');
  }
};
