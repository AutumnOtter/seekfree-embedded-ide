'use strict';

// For the disposable Cortex-Debug integration test only. Emulate one halted
// M-profile core at a known PC. No target access, program execution or storage.
const net = require('node:net');
const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

const sessionName = 'Seekfree offline breakpoint test';
const names = [...Array.from({ length: 13 }, (_, i) => 'r' + i), 'sp', 'lr', 'pc', 'xpsr'];
const xml = '<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd">' +
  '<target><architecture>arm</architecture><feature name="org.gnu.gdb.arm.m-profile">' +
  names.map((name, i) => {
    const type = i === 13 ? 'data_ptr' : i === 15 ? 'code_ptr' : 'uint32';
    return '<reg name="' + name + '" bitsize="32" regnum="' + (i === 16 ? 25 : i) + '" type="' + type + '"/>';
  }).join('') + '</feature></target>';

async function simulate(pc) {
  const regs = Buffer.alloc(17 * 4);
  regs.writeUInt32LE(0x08001000, 13 * 4);
  regs.writeUInt32LE(pc, 15 * 4);
  regs.writeUInt32LE(0x01000000, 16 * 4);
  function reply(q) {
    if (q.startsWith('qSupported')) return 'PacketSize=4000;qXfer:features:read+';
    if (q.startsWith('qXfer:features:read:target.xml:')) return 'l' + xml;
    if (q === '?' || q === 'c' || q === 's') return 'T05thread:1;';
    if (q === 'qC') return 'QC1';
    if (q.startsWith('qAttached')) return '1';
    if (q === 'qfThreadInfo') return 'm1';
    if (q === 'qsThreadInfo') return 'l';
    if (q === 'g') return regs.toString('hex');
    if (/^m[\da-f]+,[\da-f]+$/i.test(q)) return '00'.repeat(Math.min(4096, parseInt(q.split(',')[1], 16)));
    if (/^[HTD!zZ]/.test(q)) return 'OK';
    return '';
  }
  let active;
  const server = net.createServer((socket) => {
    if (active) return socket.destroy();
    active = socket;
    socket.setTimeout(20000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('ascii');
      if (buffer.length > 65536) return socket.destroy();
      let packet;
      while ((packet = buffer.match(/\$([^#]*)#[\da-f]{2}/i))) {
        buffer = buffer.slice(packet.index + packet[0].length);
        const value = reply(packet[1]);
        const sum = Buffer.from(value).reduce((s, v) => (s + v) & 255, 0);
        socket.write('+$' + value + '#' + sum.toString(16).padStart(2, '0'));
      }
    });
  });
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ok);
  });
  return {
    address: '127.0.0.1:' + server.address().port,
    close() { active?.destroy(); server.close(); },
  };
}

async function verifyAdapter(folder, config, file, bp, watch) {
  const server = await simulate(Number(bp.address));
  const marker = new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(file), new vscode.Position(bp.line - 1, 0)));
  let session, verified, ready, timer;
  const stopped = new Promise((resolve) => { ready = resolve; });
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('cortex-debug', {
    createDebugAdapterTracker(current) {
      if (current.name !== sessionName) return;
      session = current;
      return {
        onDidSendMessage(message) {
          if (message.event === 'stopped') ready();
          if (message.command === 'setBreakpoints' && message.body?.breakpoints?.some((b) =>
            b.verified && b.line === bp.line && Number(b.instructionReference) === Number(bp.address))) verified = true;
        },
      };
    },
  });
  try {
    vscode.debug.addBreakpoints([marker]);
    // Deliberately do NOT inherit any OpenOCD, reset or flash commands.
    const started = await vscode.debug.startDebugging(folder, {
      name: sessionName, type: 'cortex-debug', request: config.request,
      servertype: 'external', gdbTarget: server.address,
      cwd: config.cwd, executable: config.executable,
      armToolchainPath: config.armToolchainPath, toolchainPrefix: 'arm-none-eabi',
      gdbPath: config.gdbPath, gdbArgs: ['-nx', '-iex', 'set auto-load off'],
      preLaunchCommands: config.preLaunchCommands, preAttachCommands: config.preAttachCommands,
      overrideAttachCommands: ['-gdb-set print pretty on'], overrideLaunchCommands: ['-gdb-set print pretty on'],
      breakAfterReset: true, showDevDebugOutput: 'none',
    });
    assert(started && session, 'Local test adapter did not start');
    await Promise.race([stopped, new Promise((resolve) => { timer = setTimeout(resolve, 5000); })]);
    const { threads } = await session.customRequest('threads');
    const { stackFrames } = await session.customRequest('stackTrace', {
      threadId: threads[0].id, startFrame: 0, levels: 1,
    });
    assert.equal(path.relative(stackFrames[0].source.path, file), '');
    assert.equal(stackFrames[0].line, bp.line);
    if (watch) {
      const { result } = await session.customRequest('evaluate', {
        expression: '&' + watch.name, context: 'watch', frameId: stackFrames[0].id,
      });
      assert.equal(Number(result.match(/0x[\da-f]+/i)?.[0]), watch.address, result);
      assert(result.includes(watch.name), result);
    }
    assert(verified, 'No verified breakpoint at ' + file + ':' + bp.line);
  } finally {
    clearTimeout(timer);
    try {
      if (session) await vscode.debug.stopDebugging(session);
    } finally {
      tracker.dispose();
      vscode.debug.removeBreakpoints([marker]);
      server.close();
    }
  }
}

module.exports = { verifyAdapter, sessionName };
