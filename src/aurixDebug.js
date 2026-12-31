'use strict';

const fs = require('fs');
const path = require('path');

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

// Only inspect files. Do not start DAS, enumerate probes or touch a target.
function inspectMiniWiggler(studioRoot, env = process.env) {
  const bases = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
  const roots = [env.DAS_HOME, env.DAS64_HOME,
    ...bases.flatMap((base) => ['DAS64', 'DAS'].map((dir) => path.join(base, dir)))];
  const das = roots.find((root) => root && isFile(path.join(root, 'clients', 'das_api.dll')));
  const winIDEA = studioRoot && path.join(studioRoot, 'winIDEA', 'winIDEA.exe');
  return {
    das: das || null,
    server: das && ['tas_server.exe', 'udas.exe'].map((file) => path.join(das, 'servers', file)).find(isFile) || null,
    winIDEA: winIDEA && isFile(winIDEA) ? winIDEA : null,
  };
}

function miniWigglerReport(studioRoot) {
  const files = inspectMiniWiggler(studioRoot);
  return [
    '[DAP miniWiggler] AURIX · 仅检查本机文件，未检测探针、授权或连接状态。',
    'DAS 客户端目录  ' + (files.das || '未在常用目录找到，请检查 DAS 安装。'),
    'DAS/TAS 服务程序  ' + (files.server || '未在常用目录找到，请核对 DAS 版本和路径。'),
    'ADS 内置 winIDEA  ' + (files.winIDEA || '未找到，请核对 AURIX Studio 根目录。'),
    '调试 ELF 供外部调试器加载。请确保芯片中运行的程序与该 ELF 一致，F8 使用普通构建。',
  ];
}

module.exports = { inspectMiniWiggler, miniWigglerReport };
