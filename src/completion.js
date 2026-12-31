'use strict';

const fs = require('fs');
const path = require('path');

function inspectCompletion({ root, family, cfg, installed, engine, folder }) {
  const dir = family === 'aurix' ? 'build-aurix' : family === 'cyt2bl3' ? 'build-gcc-cm4'
    : cfg.targetCore === 'dual' ? 'build-gcc/dual' : cfg.targetCore === 'cm7_1' ? 'build-gcc-cm7_1' : 'build-gcc';
  const database = path.join(root, dir, 'compile_commands.json');
  const properties = path.join(root, '.vscode', 'c_cpp_properties.json');
  const result = (status, label, hint) => ({ status, label, hint, database, properties });
  if (!installed) {
    return result('missing', '未启用 C/C++', '如需微软 C/C++ 补全，请在当前配置中安装或启用 ms-vscode.cpptools。');
  }
  if (engine === 'disabled' || engine === 'Tag Parser') {
    return result('engine', engine === 'disabled' ? '已关闭' : '仅标签解析',
      '请检查当前配置和工作区的 C_Cpp.intelliSenseEngine，将需要补全的范围设置为 default。');
  }
  if (!folder || path.relative(folder, root)) {
    return result('nested', '例程非根目录', '将该例程作为工作区文件夹打开，C/C++ 才会读取它的 .vscode 配置。');
  }
  if (!fs.existsSync(database)) {
    return result('build', '待生成数据库', '按 F7 为当前目标生成编译数据库。');
  }
  if (!fs.existsSync(properties)) {
    return result('properties', '未检测到配置', cfg.autoSyncCppProperties
      ? '按 F7 生成 C/C++ 配置，若仍缺失，请检查 .vscode 目录写入权限。'
      : '自动同步已关闭，可手动指定下方编译数据库或启用 seekfree.autoSyncCppProperties 后按 F7。');
  }
  let configs;
  try {
    configs = JSON.parse(fs.readFileSync(properties, 'utf8')).configurations;
  } catch {
    return result('custom', '手动配置', '配置含注释或无法解析，请手动核对 compileCommands。原文件保持不变。');
  }
  if (!Array.isArray(configs) || configs.length !== 1 || !configs[0]?.name?.startsWith?.('Seekfree-')) {
    return result('custom', '手动配置', '请确认当前 C/C++ 配置中的 compileCommands 指向下方数据库。');
  }
  const commands = configs[0].compileCommands;
  const paths = Array.isArray(commands) ? commands : [commands];
  const matches = paths.some((file) => typeof file === 'string' &&
    !path.relative(path.resolve(root, file.replace('${workspaceFolder}', () => root)), database));
  if (!matches) return result('mismatch', '目标不匹配', cfg.autoSyncCppProperties
    ? '目标核或编译数据库已变化，请按 F7 重新同步。'
    : '自动同步已关闭，请手动核对 compileCommands。');
  return result('matched', '数据库已匹配', '当前配置指向所选目标的编译数据库。索引状态请查看 C/C++ 输出。');
}

module.exports = { inspectCompletion };
