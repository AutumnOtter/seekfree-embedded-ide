'use strict';

const fs = require('fs');

// GNU objcopy emits extended linear addresses, data, optional entry and EOF.
// Check the addresses of actual bytes, independent of record width/order.
function inspectHex(file, visit) {
  let bank = 0;
  let eof = false;
  let high = 0;
  const ranges = [];
  for (const line of fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)) {
    const record = Buffer.from(line.slice(1), 'hex');
    if (eof || !/^:(?:[\da-f]{2})+$/i.test(line) || record.length !== record[0] + 5 ||
        record.reduce((sum, byte) => sum + byte, 0) % 256) {
      throw new Error('HEX 文件格式或校验和错误');
    }
    const len = record[0];
    const off = record.readUInt16BE(1);
    const type = record[3];
    if (type === 0 && len && off + len <= 65536) {
      // TriCore cached/uncached aliases can refer to the same physical bytes.
      const start = visit(bank + off, record.subarray(4, -1)) ?? (bank + off);
      const last = ranges[ranges.length - 1];
      if (last && last.end === start) last.end += len;
      else ranges.push({ start, end: start + len });
      high = Math.max(high, bank + off + len);
    } else if (type === 4 && !off && len === 2) {
      bank = record.readUInt16BE(4) * 65536;
    } else if (type === 1 && !off && !len) {
      eof = true;
    } else if (type !== 5 || off || len !== 4) {
      throw new Error('不支持的 HEX 记录或长度异常');
    }
  }
  if (!eof || !high) throw new Error('HEX 为空或缺少结束记录');
  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) throw new Error('HEX 数据地址重叠，已停止。');
  }
  return high;
}

function verifyArmHex(file, { flashStart, flashEnd, expectedMsp, label }) {
  const vectors = Buffer.alloc(128);
  const present = new Set();
  const high = inspectHex(file, (addr, data) => {
    if (addr < flashStart || addr + data.length > flashEnd) {
      throw new Error(label + ' HEX 地址超出应用 Flash 范围');
    }
    for (let i = 0; i < data.length && addr + i < flashStart + 128; i++) {
      const offset = addr + i - flashStart;
      if (present.has(offset)) throw new Error('启动向量表地址重叠');
      vectors[offset] = data[i];
      present.add(offset);
    }
  });
  if (present.size !== 128 || vectors.readUInt32LE(0) !== expectedMsp || !vectors.readUInt32LE(4)) {
    throw new Error(label + ' 启动向量表无效');
  }
  for (let i = 4; i < 128; i += 4) {
    const addr = vectors.readUInt32LE(i);
    if (addr && (!(addr & 1) || addr < flashStart + 1 || addr >= flashEnd)) {
      throw new Error(label + ' 中断向量异常，偏移 ' + i);
    }
  }
  return high;
}

// Seekfree TC264 / ADS TC26B: pfls0 and pfls0_nc are aliases for 0x180000 bytes.
// Confirm that the complete BMHD0 and the start of its target code are present.
function verifyTc264Hex(file) {
  const header = Buffer.alloc(32);
  let headerBytes = 0;
  let entryBytes = 0;
  inspectHex(file, (addr, data) => {
    const offset = addr - (addr >= 0xa0000000 ? 0xa0000000 : 0x80000000);
    if (offset < 0 || offset + data.length > 0x180000) {
      throw new Error('TC264 HEX 含程序 Flash 以外的数据，已停止。');
    }
    if (offset < 32) headerBytes += data.copy(header, offset);
    entryBytes += Math.max(0, Math.min(36, offset + data.length) - Math.max(32, offset));
    return offset;
  });
  if (headerBytes !== 32 || header.readUInt16LE(6) !== 0xb359 ||
      ![0xa0000020, 0x80000020].includes(header.readUInt32LE(0)) ||
      header.readUInt32LE(24) + header.readUInt32LE(28) !== 0xffffffff) {
    throw new Error('TC264 BMHD0 不符合逐飞默认启动布局，请核对启动头和链接脚本。');
  }
  if (entryBytes !== 4) throw new Error('TC264 HEX 缺少 CPU0 启动代码');
}

function verifyTc387Hex(file) {
  // TC38A GNU linker script: PFlash 3 + 3 + 3 + 1 MiB, cached and uncached.
  // Reject UCB, data flash and RAM even if the flasher ignores -ucb off.
  let startup = false;
  inspectHex(file, (addr, data) => {
    const offset = addr - (addr >= 0xa0000000 ? 0xa0000000 : 0x80000000);
    if (offset < 0 || offset + data.length > 10 * 1024 * 1024) {
      throw new Error('TC387 HEX 含程序 Flash 以外的数据，已停止。');
    }
    if (offset === 0) startup = true;
    return offset;
  });
  if (!startup) throw new Error('TC387 HEX 缺少 CPU0 启动代码');
}

module.exports = { verifyArmHex, verifyTc264Hex, verifyTc387Hex };
