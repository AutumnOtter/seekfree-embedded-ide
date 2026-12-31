'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { decode } = require('./diagnostics');
const { debugTarget } = require('./debug');
const { needsSymbolCopy } = require('./debugSymbols');

function runTool(bin, args, cwd, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, {
      cwd, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer', windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(path.basename(bin) + ' · ' +
        (err.killed ? '检查超时' : decode(stderr).text.trim().slice(0, 300) || err.message)));
      resolve(decode(stdout).text);
    });
    child.stdin.on('error', (err) => { if (err.code !== 'EPIPE') reject(err); });
    child.stdin.end(input);
  });
}

function parseBreakpoint(output, id) {
  const records = output.split(/\r?\n/);
  const failure = records.find((line) => /^\d+\^error/.test(line));
  if (failure) throw new Error('GDB 无法定位断点。' + failure.slice(0, 230));
  const result = records.find((line) => line.startsWith(id + '^done,bkpt='));
  const address = result?.match(/\baddr="(0x[\da-f]+)"/i)?.[1];
  const line = Number(result?.match(/\bline="(\d+)"/)?.[1]);
  if (!address || !line) throw new Error('GDB 未返回有效的 main 断点位置，请重新编译。');
  return { address, line, charsetWarning: /could not convert .*UTF-32/i.test(output) };
}

async function armLocation(root, tool, elf, file, symbols) {
  const staged = needsSymbolCopy(root) && symbols.prepare({ request: 'attach' }, root, elf);
  try {
    // Probe exactly the MI filename and absolute source name used for breakpoints.
    // Never execute launch.json commands, connect to a target, or run the firmware.
    const cmds = [
      '-gdb-set auto-load off',
      '-file-exec-and-symbols ' + JSON.stringify(staged ? staged.executable : elf.replaceAll('\\', '/')),
      ...(staged ? staged.preAttachCommands : []),
      '-break-insert ' + JSON.stringify(file.replaceAll('\\', '/') + ':main'),
      '-gdb-exit',
    ];
    const input = cmds.map((cmd, index) => (index + 1) + cmd + '\n').join('');
    const output = await runTool(tool.gdbExe, ['-nx', '-q', '--interpreter=mi2'], root, input);
    return parseBreakpoint(output, cmds.length - 1);
  } finally {
    if (staged) symbols.release(staged.executable);
  }
}

async function aurixLocation(root, tool, elf, file) {
  const toolPath = (name) => path.join(tool.gccBinDir, 'tricore-elf-' + name + '.exe');
  const list = await runTool(toolPath('nm'), [elf], root);
  const address = list.match(/^([\da-f]+) T core0_main\s*$/im)?.[1];
  if (!address) throw new Error('未找到 core0_main 符号，请核对例程入口。');
  const text = (await runTool(toolPath('addr2line'), ['-e', elf, address], root)).trim();
  const location = text.match(/^(.+):([1-9]\d*)(?: \(discriminator \d+\))?$/);
  if (!location || path.relative(file, path.resolve(root, location[1]))) {
    throw new Error('core0_main 未映射到当前例程的 cpu0_main.c，请重新生成调试 ELF。');
  }
  return { address: '0x' + address, line: Number(location[2]) };
}

// An interrupted rebuild can leave the previous ELF on disk. Reject that image
// even when its entry file did not change. External images may have no marker.
function checkBuildRecord(elf, info, retry) {
  const marker = path.join(path.dirname(elf), '.build_sig');
  if (!fs.existsSync(marker)) return;
  let stamp;
  try {
    stamp = JSON.parse(fs.readFileSync(marker, 'utf8')).outputs?.[0];
  } catch { /* A partial marker is not evidence of a successful link. */ }
  if (stamp?.[0] !== info.size || !Number.isFinite(stamp?.[1]) || Math.abs(stamp[1] - info.mtimeMs) >= 1) {
    throw new Error('上次构建未完成或 ELF 已被替换，' + retry);
  }
}

async function checkDebugSymbols({ root, chip, family, cfg, tool }, symbols) {
  if (!tool) throw new Error('请先选择工具目录。');
  const tc = family === 'aurix';
  const cores = tc ? ['CPU0'] : family === 'cyt2bl3' ? ['cm4'] :
    cfg.targetCore === 'dual' ? ['cm7_0', 'cm7_1'] : [cfg.targetCore];
  return Promise.all(cores.map(async (core) => {
    const label = core.toUpperCase();
    const file = path.join(root, 'user', tc ? 'cpu0_main.c' : 'main_' + core + '.c');
    const retry = tc ? '请生成调试 ELF。' : '请先按 F7 编译。';
    try {
      if (tc && !['TC264', 'TC387'].includes(chip)) throw new Error('无法确定 AURIX 芯片。');
      const elf = path.join(root, tc ? 'build-aurix/debug/' + chip.toLowerCase() + '_app.elf' : debugTarget(core).elfRel);
      const info = fs.statSync(elf, { throwIfNoEntry: false });
      if (!info?.isFile() || !info.size) throw new Error('没有可用的 ELF，' + retry);
      if (fs.statSync(file).mtimeMs > info.mtimeMs) throw new Error('入口源码比 ELF 新，' + retry);
      checkBuildRecord(elf, info, retry);
      const result = tc ? await aurixLocation(root, tool, elf, file) : await armLocation(root, tool, elf, file, symbols);
      return { label, file, elf, entry: tc ? 'core0_main' : 'main', ...result };
    } catch (error) {
      return { label, error: error.message };
    }
  }));
}

module.exports = { checkDebugSymbols, parseBreakpoint };
