'use strict';

const path = require('path');
const { TextDecoder } = require('util');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const gb = new TextDecoder('gb18030', { fatal: true });

function decode(data) {
  try {
    return { encoding: 'UTF-8', text: utf8.decode(data) };
  } catch {
    try {
      return { encoding: 'GBK / GB18030', text: gb.decode(data) };
    } catch {
      return { encoding: '未知', text: data.toString('utf8') };
    }
  }
}

// Child process chunks may end in the middle of a multibyte character.
function lineReader(emit) {
  let pending = '';
  return (chunk) => {
    const lines = (pending + (chunk ? chunk.toString('latin1') : '')).split(/\r\n|\n|\r/);
    pending = chunk ? lines.pop() : '';
    for (const line of lines) {
      if (chunk || line) emit(decode(Buffer.from(line, 'latin1')).text);
    }
  };
}

function explain(message) {
  if (/No such file or directory/i.test(message)) return '找不到文件，请核对头文件名、库目录和包含路径。';
  if (/undeclared|not declared/i.test(message)) return '标识符未声明，请核对拼写、头文件和当前芯片的条件编译宏。';
  if (/implicit declaration/i.test(message)) return '调用前没有找到函数声明，请检查对应的头文件。';
  if (/expected .*;/.test(message)) return '可能缺少分号，请检查本行及上一行的结尾。';
  if (/stray |invalid (?:byte|character)/i.test(message)) return '请检查中文标点、不可见字符及源码编码。';
  if (/undefined reference/i.test(message)) return '链接时找不到实现，请确认源文件或库已参与构建。';
  if (/multiple definition/i.test(message)) return '符号重复定义，请检查头文件中的全局变量和重复链接的源文件。';
  return '';
}

function parseGccLine(line, projectRoot) {
  const match = line.match(/^(.+?):(\d+)(?::(\d+))?:\s+(fatal error|error|warning):\s*(.*)$/);
  if (!match) return null;
  const [, file, row, column, severity, raw] = match;
  const tip = explain(raw);
  return {
    file: path.resolve(projectRoot, file),
    line: Math.max(0, Number(row) - 1),
    col: Math.max(0, Number(column || 1) - 1),
    severity: severity === 'warning' ? 'warning' : 'error',
    message: tip ? tip + '\n' + raw.trim() : raw.trim(),
  };
}

module.exports = { decode, lineReader, parseGccLine, explain };
