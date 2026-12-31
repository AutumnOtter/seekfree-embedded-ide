'use strict';

// Keep offsets stable so edits never reserialize unrelated launch entries.
// JSON.parse validates the document after masking comments and trailing commas.
function parseLaunch(text) {
  const tokens = [];
  const masked = text.replace(/"(?:\\.|[^"\\\r\n])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[{}\[\],:]|\uFEFF/g,
    (value, index) => {
      if (value.startsWith('/') || (index === 0 && value === '\uFEFF')) return ' '.repeat(value.length);
      tokens.push({ value, index });
      return value;
    });
  const json = masked.replace(/"(?:\\.|[^"\\\r\n])*"|,(?=[ \t\r\n]*[}\]])/g,
    (token) => token === ',' ? ' ' : token);
  if (tokens.some(({ value }, i) => value === ',' && ['[', '{'].includes(tokens[i - 1]?.value) &&
      [']', '}'].includes(tokens[i + 1]?.value) && !masked.slice(tokens[i - 1].index + 1, tokens[i].index).trim())) {
    throw new Error('空列表中有多余逗号');
  }
  const data = JSON.parse(json);
  if (!Array.isArray(data?.configurations)) throw new Error('缺少 configurations 数组');
  let depth = 0;
  let start;
  const entries = [];
  let active = false;
  for (const [i, { value, index }] of tokens.entries()) {
    if (depth === 1 && value.startsWith('"') && tokens[i + 1]?.value === ':' &&
        JSON.parse(value) === 'configurations') {
      if (start !== undefined || tokens[i + 2]?.value !== '[') throw new Error('configurations 重复或格式错误');
      start = tokens[i + 2].index + 1;
      active = true;
    }
    if (active && depth === 2 && value === '{') entries.push({ start: index });
    if (active && depth === 3 && value === '}') entries[entries.length - 1].end = index + 1;
    if (active && depth === 2 && value === ']') active = false;
    if (value === '{' || value === '[') depth++;
    if (value === '}' || value === ']') depth--;
  }
  if (start === undefined || entries.length !== data.configurations.length ||
      entries.some((entry) => !entry.end)) throw new Error('配置列表中包含非对象项');
  return { configs: data.configurations, start, entries };
}

function mergeLaunch(text, generated) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const { configs, start, entries } = parseLaunch(text);
  const base = text.slice(0, start).split('\n').pop().match(/^[ \t]*/)[0];
  const indent = base + (base.includes('\t') ? '\t' : '  ');
  const format = (value) => JSON.stringify(value, null, 2).replace(/\n/g, nl + indent);
  const added = [];
  const edits = [];
  for (const config of generated) {
    const i = configs.findIndex((entry) => entry.name === config.name);
    if (i < 0) {
      added.push(format(config));
      continue;
    }
    if (configs.some((entry, j) => j !== i && entry.name === config.name)) throw new Error('同名调试配置重复');
    const old = configs[i];
    const updated = { ...old, ...config };
    if (JSON.stringify(updated) === JSON.stringify(old)) continue;
    const range = entries[i];
    const raw = text.slice(range.start, range.end);
    if (old.type !== 'cortex-debug' || old.request !== config.request ||
        /\/[/*]/.test(raw.replace(/"(?:\\.|[^"\\])*"/g, ''))) {
      throw new Error('同名配置含自定义内容，请先重命名以保留它。');
    }
    edits.push({ ...range, replacement: format(updated) });
  }
  if (added.length) edits.push({ start, end: start,
    replacement: nl + indent + added.join(',' + nl + indent) + (configs.length ? ',' : '') +
      (/^\s*\n/.test(text.slice(start)) ? '' : nl + (configs.length ? indent : base)) });
  for (const { start, end, replacement } of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  parseLaunch(text);
  return text;
}

module.exports = { mergeLaunch };
