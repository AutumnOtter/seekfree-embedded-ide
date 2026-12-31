'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { inspectCompletion } = require('./completion');
const { miniWigglerReport } = require('./aurixDebug');
const { decode } = require('./diagnostics');
const { formatKB } = require('./runner');
const { detectAurixCpu, findBundledGnucLsl } = require('./aurix');

function item(label, icon, description, action, tooltip, ...args) {
  const row = new vscode.TreeItem(label);
  row.iconPath = new vscode.ThemeIcon(icon);
  row.description = description;
  row.tooltip = tooltip || label;
  row.accessibilityInformation = { label: [label, description].filter(Boolean).join(' · ') };
  if (action) row.command = { command: 'seekfree.' + action, title: label, arguments: args };
  return row;
}

function accent(row, color) {
  row.iconPath = new vscode.ThemeIcon(row.iconPath.id, new vscode.ThemeColor(color));
  return row;
}

function group(label, icon, children, expanded = true, id = icon) {
  const row = item(label, icon);
  row.id = id;
  row.collapsibleState = expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
  row.children = children;
  return row;
}

function encodingRow(root) {
  const uri = vscode.window.activeTextEditor?.document.uri;
  if (uri?.scheme !== 'file' || !/\.[chs]$/i.test(uri.fsPath) ||
      !uri.fsPath.toLowerCase().startsWith(root.toLowerCase() + path.sep)) return;
  try {
    if (fs.statSync(uri.fsPath).size > 2 * 1024 * 1024) return;
    const data = fs.readFileSync(uri.fsPath);
    const name = data.every((b) => b < 128) ? 'ASCII' : decode(data).encoding;
    return item('源码编码', 'symbol-string', name, 'encoding',
      path.basename(uri.fsPath) + ' · 根据磁盘内容推测。若注释乱码，点击后选择“通过编码重新打开”。');
  } catch { /* Editor may hold a deleted file. */ }
}

function resultRows(last) {
  if (!last) return [];
  const { status, icon, result, problems = [], seconds } = last;
  const failed = icon === 'error';
  const color = failed ? 'errorForeground' : icon === 'pass' ? 'testing.iconPassed' : 'descriptionForeground';
  const summary = seconds ? seconds + ' s' : '';
  const rows = [];
  const shortcuts = [];
  const parts = result?.core === 'dual' ? [result.cm7_0, result.cm7_1] : [result];
  for (const part of parts) {
    if (!part?.stats) continue;
    const { compiled, total, reused, linked } = part.stats;
    const prefix = parts.length > 1 ? part.core.toUpperCase() + ' · ' : '';
    rows.push(item(prefix + '编译 ' + compiled + '/' + total, 'pulse',
      reused ? '跨例程复用 ' + reused : linked ? '已链接' : '跳过链接', 'showOutput', part.hexPath));
    if (part.sizeInfo) {
      for (const [label, key] of [['Flash', 'flash'], ['RAM', 'ram']]) {
        const used = part.sizeInfo[key + 'Bytes'];
        const max = part.sizeInfo[key + 'Total'];
        const pct = max ? 100 * used / max : 0;
        const percent = max ? ' · ' + pct.toFixed(1) + '%' : '';
        rows.push(item(label, 'graph', formatKB(used) + percent, 'showOutput',
          prefix + label + ' · ' + formatKB(used) + (max ? ' / ' + formatKB(max) : '')));
      }
    } else if (part.debugBuild && part.elfPath) {
      const elf = item('定位调试 ELF', 'file-binary', '', null, part.elfPath);
      elf.command = { command: 'revealFileInOS', title: elf.label, arguments: [vscode.Uri.file(part.elfPath)] };
      shortcuts.push(elf);
    } else if (part.hexPath) {
      rows.push(item(path.basename(part.hexPath), 'file-binary', '', 'showOutput', part.hexPath));
    }
  }
  if (problems.length) {
    const sorted = problems.slice().sort((a, b) => a.severity.localeCompare(b.severity));
    const issues = sorted.slice(0, 8).map((d) => accent(item(d.message.split('\n')[0], d.severity,
      path.basename(d.file) + ':' + (d.line + 1), 'goToProblem', d.file + '\n' + d.message, d),
    d.severity === 'error' ? 'errorForeground' : 'editorWarning.foreground'));
    if (problems.length > 8) issues.push(item('全部诊断', 'list-unordered', String(problems.length), 'problems'));
    rows.unshift(...issues);
  }
  if (!rows.length && !failed) return [accent(item(status, icon, summary, 'showOutput', '查看输出'), color)];
  rows.push(item('查看输出', 'output', '', 'showOutput'));
  const details = group(status, icon, rows, failed, failed ? 'failedTask' : 'lastTask');
  details.description = [problems.length ? problems.length + ' 条诊断' : '', summary].filter(Boolean).join(' · ');
  details.accessibilityInformation = { label: status + ' ' + details.description };
  return [accent(details, color), ...shortcuts];
}

function toolRows(current) {
  const { root, tool } = current;
  const cpp = completionStatus(current);
  return [
    item('全量重编', 'refresh', '', 'rebuild'),
    item('调试自检', 'debug-breakpoint', '离线', 'debugCheck',
      '检查已有 ELF 能否定位到当前工程入口。不会连接或复位开发板。'),
    item('检测下载器', 'plug', '', 'check', '尝试连接硬件，检测下载器'),
    current.family === 'aurix' && item('winIDEA 配置', 'debug-alt', 'TASKING', 'winIDEA',
      '打开官方调试配置面板，选择与目标板匹配的 .xjrf 工作区'),
    item('工具链检查', tool ? 'checklist' : 'warning', tool ? '离线' : '未找到', 'toolchainStatus',
      '仅检查本地文件，不连接开发板\n' + (tool?.root || '')),
    item('选择工具目录', 'folder', tool ? path.basename(tool.root) : '', 'selectToolchain', tool?.root),
    item('代码补全', cpp.status === 'matched' ? 'pass' : 'info', cpp.label, 'completionStatus', cpp.hint),
    encodingRow(root),
  ].filter(Boolean);
}

function toolReport({ root, family, tool, cfg, chip }) {
  const tc = family === 'aurix';
  const setting = tc ? 'aurixStudioRoot' : 'toolchainRoot';
  const lines = ['[离线检查] ' + chip + ' · ' + root, 'seekfree.' + setting + ' = ' + (cfg[setting] || '自动查找')];
  if (tc) lines.push(...miniWigglerReport(tool?.root));
  const adapter = tc ? 'tasking-winidea.tasking-winidea' : 'marus25.cortex-debug';
  const version = vscode.extensions.getExtension(adapter)?.packageJSON.version;
  lines.push((version ? '[已找到] ' : '[未启用] ') + adapter + (version ? ' · ' + version : ''));
  if (!tool) {
    lines.push('未找到可用工具链，请点击“选择工具目录”。', tc
      ? '请选择含 tools/Compilers/tricore-gcc* 的 AURIX Studio 安装目录。'
      : '请检查 ArmTools/gcc、ArmTools/openocd 及 ' + (family === 'cyt2bl3'
        ? 'scripts/target/traveo2_be_4m.cfg。' : 'Seekfree_GCC/config.json 和 cm7.ld。'));
    return lines;
  }
  lines.push('实际目录 ' + tool.root + ' · ' + tool.source);
  const checks = [['GCC', tool.gccExe], ['objcopy', tool.objcopyExe]];
  if (tc) {
    const local = path.join(root, 'Lcf_Gnuc_Tricore_Tc.lsl');
    const { variant } = detectAurixCpu(root);
    checks.push(['GNU 链接脚本', fs.existsSync(local) ? local : variant && findBundledGnucLsl(tool.root, variant)],
      ['AURIXFlasher（下载需要）', tool.flasherExe]);
  } else {
    checks.push(['size', tool.sizeExe], ['GDB', tool.gdbExe], ['OpenOCD', tool.openocdExe]);
    if (family === 'cyt4bb7') checks.push(['构建配置', tool.configJsonPath], ['链接脚本', tool.linkerScriptPath]);
    else checks.push(['目标配置', path.join(tool.openocdScriptsDir, 'target/traveo2_be_4m.cfg')]);
  }
  for (const [name, file] of checks) {
    lines.push(file && fs.existsSync(file) ? '[已找到] ' + name + ' · ' + file : '[缺失] ' + name + '，请检查工具目录及芯片配置。');
  }
  return lines;
}

function completionStatus(state) {
  const uri = vscode.Uri.file(state.root);
  return inspectCompletion({
    ...state,
    installed: Boolean(vscode.extensions.getExtension('ms-vscode.cpptools')),
    engine: vscode.workspace.getConfiguration('C_Cpp', uri).get('intelliSenseEngine', 'default'),
    folder: vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath,
  });
}

function dashboardRows(current, lastTask) {
  const { root, family, chip, tool, pinned, cfg, projects, chipName } = current;
  const result = [];
  if (root) {
    const canSwitch = family === 'cyt4bb7';
    const core = canSwitch ? cfg.targetCore : family === 'cyt2bl3' ? 'cm4' : '';
    const coreName = core === 'dual' ? '双核' : core.toUpperCase();
    result.push(
      item(chip, 'circuit-board', coreName, canSwitch && 'selectCore',
        canSwitch ? '切换目标核' : chip),
      item(path.basename(root), pinned ? 'pin' : 'folder-opened', '', 'selectProject',
        (pinned ? '已固定' : '跟随编辑器') + ' · 点击切换例程\n' + root));
    if (!tool) result.push(accent(item('选择工具目录', 'warning', '未找到工具链', 'selectToolchain'),
      'editorWarning.foreground'));
    result.push(
      accent(item('编译', 'tools', 'F7', 'build', '增量编译当前例程'), 'testing.iconPassed'),
      accent(item('下载', 'zap', 'F8', 'confirmFlash', '确认后下载并校验 · F8 直接写入\n' + root, root, core), 'charts.blue'),
      accent(core
        ? item('生成调试配置', 'debug-alt', '', 'setupDebug', '生成 Cortex-Debug 配置，供 F5 调试使用')
        : item('生成调试 ELF', 'debug-alt', '', 'aurixDebugBuild',
          'miniWiggler · 独立构建 -Og -g3，不连接开发板。请在 ADS 或兼容的外部调试器中启动调试。'),
        'charts.purple'),
      ...resultRows(lastTask(root, core)),
      group('更多工具', 'settings-gear', () => toolRows(current), false));
  } else {
    result.push(item('选择逐飞例程', 'folder-opened', '', 'selectProject'));
  }
  const targets = projects();
  const examples = group('工作区例程', 'list-tree', () => [
    item('自动跟随编辑器', 'sync', '', 'pinProject'),
    ...targets.map((p) => item(path.basename(p), p === root ? 'check' : 'folder', chipName(p), 'pinProject', p, p)),
  ], !root, root ? 'examples' : 'chooseExample');
  examples.description = String(targets.length);
  examples.accessibilityInformation = { label: '工作区例程 ' + targets.length };
  if (targets.length > 1 || pinned || (!root && targets.length)) result.push(examples);
  return result;
}

function createDashboard(context, state, pin, buildFlash) {
  const changed = new vscode.EventEmitter();
  const history = new Map();
  const key = (root, core) => root + '|' + core;
  const rows = () => dashboardRows(state(), (root, core) => history.get(key(root, core)));
  const provider = {
    onDidChangeTreeData: changed.event,
    getChildren: (el) => !el ? rows() : typeof el.children === 'function' ? el.children() : el.children,
    getTreeItem: (el) => el,
  };
  const register = (name, handler) => vscode.commands.registerCommand('seekfree.' + name, handler);
  context.subscriptions.push(changed, vscode.window.registerTreeDataProvider('seekfree.dashboard', provider),
    register('pinProject', (p) => (!p || state().projects().includes(p)) && pin(p)),
    register('encoding', () => vscode.commands.executeCommand('workbench.action.editor.changeEncoding')),
    register('problems', () => vscode.commands.executeCommand('workbench.actions.view.problems')),
    register('goToProblem', (d) => vscode.window.showTextDocument(vscode.Uri.file(d.file), {
      selection: new vscode.Range(d.line, d.col, d.line, d.col + 1),
    })),
    register('winIDEA', async () => {
      if (state().family !== 'aurix') return;
      const adapter = vscode.extensions.getExtension('tasking-winidea.tasking-winidea');
      if (!adapter) return vscode.commands.executeCommand('extension.open', 'TASKING-winIDEA.TASKING-winIDEA');
      try {
        await vscode.commands.executeCommand('configMenuView.focus');
      } catch {
        vscode.window.showWarningMessage('请从「运行和调试」打开 winIDEA Configuration，选择对应的 .xjrf。');
      }
    }),
    register('confirmFlash', buildFlash));
  return {
    refresh: () => changed.fire(),
    update(root, core, data) {
      history.set(key(root, core), data);
      changed.fire();
    },
  };
}

module.exports = { createDashboard, dashboardRows, toolReport, completionStatus };
