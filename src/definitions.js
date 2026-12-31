'use strict';

const fs = require('fs/promises');
const path = require('path');
const { resolveLibrariesPrefix } = require('./project');
const { decode } = require('./diagnostics');

function inside(folder, file) {
  const rel = path.relative(folder, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// A narrow fallback for plain C functions in Seekfree libraries. Ignore
// comments, quoted examples and macro bodies without moving line offsets.
function functionPositions(text, name) {
  if (!/^[A-Za-z_]\w*$/.test(name) || !text.includes(name)) return [];
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|^[ \t]*#(?:[^\n]*\\\r?\n)*[^\n]*/gm,
    (s) => s.replace(/[^\r\n]/g, ' '));
  const pattern = new RegExp('\\b' + name + '\\s*\\(', 'g');
  const hits = [];
  for (const match of code.matchAll(pattern)) {
    let depth = 1;
    let i = match.index + match[0].length;
    while (depth && i < code.length) {
      const c = code[i++];
      if (c === '(') depth++;
      if (c === ')') depth--;
      if (c === ';' || c === '{' || c === '}') break;
    }
    if (depth) continue;
    while (i < code.length && /\s/.test(code[i])) i++;
    if (code[i] !== '{') continue;
    const before = code.slice(0, match.index);
    hits.push({ line: before.split('\n').length - 1, col: match.index - before.lastIndexOf('\n') - 1 });
  }
  return hits;
}

async function findFunctions({ root, database, family, name, openText }) {
  const entries = JSON.parse(await fs.readFile(database, 'utf8'));
  if (!Array.isArray(entries)) throw new Error('编译数据库格式无效，请重新编译。');
  const library = family === 'aurix' ? 'libraries' : resolveLibrariesPrefix(root);
  const dirs = ['user', 'code', library].map((dir) => path.resolve(root, dir));
  const files = new Set();
  for (const entry of entries) {
    if (typeof entry?.file !== 'string' || !/\.c$/i.test(entry.file)) continue;
    const file = path.resolve(root, entry.file);
    if (dirs.some((dir) => inside(dir, file))) files.add(file);
  }
  const hits = [];
  const queue = [...files];
  async function scan() {
    while (queue.length) {
      const file = queue.pop();
      let text = openText?.(file);
      if (text === undefined) {
        let data;
        try { data = await fs.readFile(file); } catch { continue; }
        if (!data.includes(name)) continue;
        text = decode(data).text;
      }
      for (const pos of functionPositions(text, name)) hits.push({ file, ...pos });
    }
  }
  await Promise.all(Array.from({ length: 6 }, scan));
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

module.exports = { functionPositions, findFunctions };
