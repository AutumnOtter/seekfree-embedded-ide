'use strict';

const vscode = require('vscode');
const path = require('path');
const os = require('os');
const {
  LAST_TOOLCHAIN_KEY,
  inspectToolchainRoot,
  resolveToolchain,
} = require('./toolchain');
const {
  getProjectFamily,
  findProjectRootFromFile,
  saveBuildInputs,
  selectRoot,
  discoverWorkspaceProjects,
  getProjectLabel,
} = require('./project');
const {
  runBuild,
  runFlash,
  runCheck,
} = require('./runner');
const { createDashboard, toolReport, completionStatus } = require('./dashboard');
const { findFunctions } = require('./definitions');
const { explain } = require('./diagnostics');
const { miniWigglerReport } = require('./aurixDebug');
const { generateDebugConfigs } = require('./debug');
const { resolveSeekfreeDebug } = require('./debugSession');
const { createSymbolStore } = require('./debugSymbols');
const { checkDebugSymbols } = require('./debugCheck');
const {
  resolveAurixToolchain,
  inspectAurixRoot,
  detectAurixCpu,
  runAurixBuild,
  runAurixFlash,
  runAurixCheck,
} = require('./aurix');

function getWorkspaceFolderPaths() {
  return (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
}

function getConfig() {
  const cfg = vscode.workspace.getConfiguration('seekfree');
  return {
    toolchainRoot: cfg.get('toolchainRoot', ''),
    aurixStudioRoot: cfg.get('aurixStudioRoot', ''),
    dapSerial: cfg.get('dapSerial', ''),
    reuseSdk: cfg.get('reuseSdk', true),
    buildConcurrency: cfg.get('buildConcurrency', 6),
    autoOpenOutput: cfg.get('autoOpenOutput', true),
    autoOpenOutputOnError: cfg.get('autoOpenOutputOnError', true),
    swdSpeedKHz: cfg.get('swdSpeedKHz', 2000),
    backupBeforeFlash: cfg.get('backupBeforeFlash', false),
    autoSyncCppProperties: cfg.get('autoSyncCppProperties', true),
    sourceDiscovery: cfg.get('sourceDiscovery', 'auto'),
    targetCore: cfg.get('targetCore', 'cm7_0'),
  };
}

/**
 * Minimalist Status Bar + Editor Title Bar Controller (Phase 1)
 */
function activate(context) {
  const output = vscode.window.createOutputChannel('Seekfree Embedded IDE');
  const diagnostics = vscode.languages.createDiagnosticCollection('seekfree-gcc');

  let pinnedProjectRoot = context.workspaceState.get('seekfree.pinnedProject');
  const chipName = (root) => {
    const family = getProjectFamily(root);
    return family === 'aurix' ? detectAurixCpu(root).label : family === 'cyt2bl3' ? 'CYT2BL3' : 'CYT4BB7';
  };
  let projectList;
  const listProjects = () => (projectList ??= discoverWorkspaceProjects(getWorkspaceFolderPaths()));
  let activeProjectRoot = null;
  let activeProjectFamily = null;
  let activeToolchain = null;
  let activeAurixToolchain = null;
  let isBusy = false;
  let resetTimer = null;

  const state = () => ({
    root: activeProjectRoot, family: activeProjectFamily, cfg: getConfig(),
    chip: activeProjectRoot && chipName(activeProjectRoot),
    tool: activeAurixToolchain || activeToolchain, pinned: pinnedProjectRoot, projects: listProjects, chipName,
  });
  const dashboard = createDashboard(context, state, pinProject, async (root, core) => {
    if (!root || root !== activeProjectRoot) return;
    const target = [chipName(root), core === 'dual' ? '双核' : core.toUpperCase()].filter(Boolean).join(' · ');
    const choice = await vscode.window.showWarningMessage('确认下载到 ' + target + '？',
      { modal: true, detail: root + '\n会编译并写入开发板 Flash。' }, '下载并校验');
    if (choice !== '下载并校验') return;
    refreshState();
    if (root !== activeProjectRoot || (activeProjectFamily === 'cyt4bb7' && core !== getConfig().targetCore)) {
      return vscode.window.showWarningMessage('编译目标已改变，请重新确认。');
    }
    return vscode.commands.executeCommand('seekfree.flash');
  });

  function statusButton(id, name, priority, command) {
    const button = vscode.window.createStatusBarItem('seekfree.' + id, vscode.StatusBarAlignment.Left, priority);
    button.name = 'Seekfree · ' + name;
    button.command = 'seekfree.' + command;
    context.subscriptions.push(button);
    return button;
  }
  context.subscriptions.push(output, diagnostics, { dispose: () => clearTimeout(resetTimer) });
  const projectItem = statusButton('project', '例程', 104, 'selectProject');
  const coreItem = statusButton('core', '芯片与目标核', 103, 'selectCore');
  const buildItem = statusButton('build', '编译', 102, 'build');
  const flashItem = statusButton('flash', '下载', 101, 'flash');
  const statusItem = statusButton('task', '任务', 100, 'showOutput');
  const toolchainItem = statusButton('toolchain', '工具链', 99, 'selectToolchain');
  buildItem.text = '$(tools)';
  buildItem.accessibilityInformation = { label: '编译当前例程 F7' };
  flashItem.text = '$(zap)';
  flashItem.accessibilityInformation = { label: '下载到开发板 F8' };
  toolchainItem.text = '$(warning) 选择工具目录';
  toolchainItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');

  function hideTask() {
    clearTimeout(resetTimer);
    statusItem.hide();
    statusItem.backgroundColor = undefined;
  }

  function refreshState() {
    const wfPaths = getWorkspaceFolderPaths();
    const activeEditorPath = vscode.window.activeTextEditor?.document?.uri?.fsPath;

    activeProjectRoot = selectRoot(pinnedProjectRoot, activeEditorPath, wfPaths, listProjects);
    const cfg = getConfig();
    activeProjectFamily = getProjectFamily(activeProjectRoot);
    activeToolchain = activeProjectFamily?.startsWith('cyt') && resolveToolchain({
      family: activeProjectFamily,
      configuredRoot: cfg.toolchainRoot,
      savedRoot: context.globalState.get(LAST_TOOLCHAIN_KEY),
      extensionPath: context.extensionPath,
      globalStoragePath: context.globalStorageUri.fsPath,
      projectRoot: activeProjectRoot,
      workspaceFolders: wfPaths,
    });
    activeAurixToolchain = activeProjectFamily === 'aurix' && resolveAurixToolchain({
      configuredRoot: cfg.aurixStudioRoot,
    });

    dashboard.refresh();
    const hasProject = Boolean(activeProjectRoot);
    vscode.commands.executeCommand('setContext', 'seekfree.hasProject', hasProject);

    vscode.commands.executeCommand('setContext', 'seekfree.family', activeProjectFamily || '');
    if (hasProject) {
      projectItem.text = `${pinnedProjectRoot ? '$(pin)' : '$(chip)'} ${getProjectLabel(activeProjectRoot)}`;
      projectItem.tooltip = `当前例程：${activeProjectRoot}\n点击切换工作区中的其他例程`;
      projectItem.show();

      coreItem.command = activeProjectFamily === 'cyt4bb7' ? 'seekfree.selectCore' : undefined;
      if (activeProjectFamily === 'cyt2bl3') {
        coreItem.text = '$(circuit-board) CYT2BL3 · CM4';
        coreItem.tooltip = 'Cortex-M4 · 0x10080000';
        coreItem.show();
      } else if (activeProjectFamily === 'aurix') {
        const cpuInfo = detectAurixCpu(activeProjectRoot);
        coreItem.text = `$(circuit-board) ${cpuInfo.label}`;
        coreItem.tooltip = `当前 AURIX 芯片：${cpuInfo.label} (${cpuInfo.cpu}) · TriCore GCC 11`;
        coreItem.show();
      } else {
        const coreName =
          cfg.targetCore === 'dual' ? '双核' : cfg.targetCore === 'cm7_1' ? 'CM7_1' : 'CM7_0';
        coreItem.text = `$(circuit-board) CYT4BB7 · ${coreName}`;
        coreItem.tooltip = `当前目标核：${coreName}\n点击切换 CM7_0 / CM7_1 / 双核`;
        coreItem.show();
      }

      if (!isBusy) hideTask();
      buildItem.tooltip = '编译 ' + getProjectLabel(activeProjectRoot) + ' (F7)';
      flashItem.tooltip = '下载并校验… · ' + chipName(activeProjectRoot) + '（F8 直接写入）';
      flashItem.command = {
        command: 'seekfree.confirmFlash',
        title: '下载并校验',
        arguments: [activeProjectRoot, activeProjectFamily === 'cyt4bb7' ? cfg.targetCore :
          activeProjectFamily === 'cyt2bl3' ? 'cm4' : ''],
      };
      buildItem.show();
      flashItem.show();
      if (activeAurixToolchain || activeToolchain) {
        toolchainItem.hide();
      } else {
        toolchainItem.tooltip = '未找到 ' + chipName(activeProjectRoot) + ' 工具链，点击选择目录';
        toolchainItem.show();
      }
    } else {
      if (pinnedProjectRoot || listProjects().length > 1) {
        projectItem.text = '$(list-selection) 选择例程';
        projectItem.tooltip = pinnedProjectRoot ? '固定的例程已失效，请重新选择' : '打开例程源码或手动选择';
        projectItem.show();
      } else {
        projectItem.hide();
      }
      coreItem.hide();
      buildItem.hide();
      flashItem.hide();
      if (!isBusy) hideTask();
      toolchainItem.hide();
    }
  }

  function publishDiagnostics(rawDiagnostics) {
    diagnostics.clear();
    if (!rawDiagnostics || rawDiagnostics.length === 0) {
      return;
    }
    const grouped = new Map();
    for (const d of rawDiagnostics) {
      const key = d.file.toLowerCase();
      if (!grouped.has(key)) {
        grouped.set(key, { uri: vscode.Uri.file(d.file), list: [] });
      }
      const range = new vscode.Range(d.line, d.col, d.line, d.col + 1);
      const sev =
        d.severity === 'warning'
          ? vscode.DiagnosticSeverity.Warning
          : vscode.DiagnosticSeverity.Error;
      const item = new vscode.Diagnostic(range, d.message, sev);
      item.source = 'Seekfree GCC';
      grouped.get(key).list.push(item);
    }
    for (const entry of grouped.values()) {
      diagnostics.set(entry.uri, entry.list);
    }
  }

  async function ensureToolchainInteractive() {
    refreshState();
    if (activeToolchain) {
      return activeToolchain;
    }
    const choice = await vscode.window.showWarningMessage(
      '未找到当前芯片可用的 ARM 工具目录，是否手动选择？',
      '选择工具目录',
      '取消'
    );
    if (choice !== '选择工具目录') {
      return null;
    }
    return selectToolchainFolder();
  }

  async function ensureProjectInteractive() {
    refreshState();
    if (activeProjectRoot) {
      return activeProjectRoot;
    }
    const picked = await selectProjectQuickPick();
    return picked;
  }

  async function selectToolchainFolder() {
    const family = activeProjectFamily;
    const aurix = family === 'aurix';
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
      openLabel: aurix ? '选择 AURIX Development Studio 根目录' : '选择 ARM 便携工具根目录',
    });
    if (!picked?.length) return null;
    const dir = picked[0].fsPath;
    const inspected = aurix ? inspectAurixRoot(dir) : inspectToolchainRoot(dir, family);
    if (!inspected) {
      vscode.window.showErrorMessage(aurix ? '所选目录缺少 TriCore GCC 或 objcopy。' :
        '所选目录缺少 ARM 工具或对应芯片的配置文件。');
      return null;
    }
    const key = aurix ? 'aurixStudioRoot' : 'toolchainRoot';
    await vscode.workspace.getConfiguration('seekfree').update(key, inspected.root,
      vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
    refreshState();
    vscode.window.showInformationMessage(`工具目录已更新：${inspected.root}`);
    return inspected;
  }

  async function selectProjectQuickPick() {
    const wfPaths = getWorkspaceFolderPaths();
    projectList = discoverWorkspaceProjects(wfPaths);
    const projects = projectList;
    if (projects.length === 0 && !pinnedProjectRoot) {
      vscode.window.showWarningMessage(
        '未找到逐飞例程，请打开包含 user 目录的工程。'
      );
      return null;
    }
    const items = projects.map((p) => ({
      label: `$(chip) ${chipName(p)} · ${path.basename(p)}`,
      description: p,
      projectRoot: p,
    }));
    items.unshift({ label: '$(sync) 自动跟随编辑器', description: '解除固定', projectRoot: undefined });
    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: '固定编译和下载目标，或切回自动跟随',
    });
    if (!selected) {
      return null;
    }
    return pinProject(selected.projectRoot);
  }

  async function pinProject(root) {
    pinnedProjectRoot = root;
    await context.workspaceState.update('seekfree.pinnedProject', pinnedProjectRoot);
    refreshState();
    return activeProjectRoot;
  }

  async function executeWithProgress({ title, idleLabel, action, cm0 = false }) {
    if (isBusy) {
      vscode.window.showInformationMessage('Seekfree：当前已有编译或下载任务正在执行，请稍候。');
      return;
    }

    isBusy = true;
    try {
      return await runTask({ title, idleLabel, action, cm0 });
    } finally {
      isBusy = false;
    }
  }

  async function runTask({ title, idleLabel, action, cm0 }) {
    const projectRoot = await ensureProjectInteractive();
    if (!projectRoot) {
      return;
    }
    const family = getProjectFamily(projectRoot);
    const cfg = getConfig();
    if (cm0 && (family !== 'cyt4bb7' || cfg.targetCore !== 'cm7_0')) {
      vscode.window.showErrorMessage('引导操作仅适用于 CYT4BB7 CM7_0。');
      return;
    }
    if (family === 'cyt2bl3') cfg.targetCore = 'cm4';
    let toolchain = null;
    let aurixToolchain = null;
    if (family === 'aurix') {
      refreshState();
      aurixToolchain = activeAurixToolchain;
      if (!aurixToolchain) {
        vscode.window.showErrorMessage(
          '未找到 AURIX Development Studio（需包含 tools/Compilers/tricore-gcc*）。请在设置 seekfree.aurixStudioRoot 中指定安装目录。'
        );
        return;
      }
    } else {
      toolchain = await ensureToolchainInteractive();
      if (!toolchain) {
        return;
      }
    }

    const originalChip = chipName(projectRoot);
    if (idleLabel !== '检测') {
      try {
        if (!await saveBuildInputs(vscode.workspace, projectRoot, family)) {
          vscode.window.showErrorMessage('当前工程或依赖库有文件未能保存，本次操作已停止。');
          return;
        }
      } catch (err) {
        vscode.window.showErrorMessage('保存工程文件失败，本次操作已停止。' + err.message);
        return;
      }
    }
    if (projectRoot !== activeProjectRoot || family !== getProjectFamily(projectRoot) ||
        originalChip !== chipName(projectRoot) ||
        (family === 'cyt4bb7' && cfg.targetCore !== getConfig().targetCore)) {
      vscode.window.showWarningMessage('当前例程、芯片或目标核已变更，请确认目标后重试。');
      return;
    }
    hideTask();
    output.clear();
    const core = family === 'aurix' ? '' : cfg.targetCore;
    const started = Date.now();
    let lastPercent = 0;
    const update = (status, icon, result, problems) => dashboard.update(projectRoot, core, {
      status: idleLabel + ' · ' + status, icon, result, problems,
      seconds: (lastPercent === 0 && !result && !problems) ? undefined : ((Date.now() - started) / 1000).toFixed(2),
    });
    const tips = new Set();

    if (cfg.autoOpenOutput) {
      output.show(true);
    }
    statusItem.tooltip = title + ' · ' + getProjectLabel(projectRoot) + '\n点击查看输出';
    statusItem.text = '$(sync~spin) ' + idleLabel;
    statusItem.show();
    update('进行中', 'sync~spin');

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `${title} · ${chipName(projectRoot)} · ${getProjectLabel(projectRoot)}`,
          cancellable: true,
        },
        async (progress, cancelToken) => {
          progress.report({ increment: 0, message: '0% · 准备中...' });

          const res = await action({
            projectRoot,
            family,
            toolchain,
            aurixToolchain,
            cfg,
            cancelToken,
            onLog: (line) => {
              output.appendLine(line);
              const tip = explain(line);
              if (tip && !tips.has(tip)) {
                output.appendLine('[提示] ' + tip);
                tips.add(tip);
              }
            },
            onProgress: ({ percent, message }) => {
              const clamped = Math.max(lastPercent, Math.min(100, percent));
              const delta = clamped - lastPercent;
              const step = Math.floor(lastPercent / 10);
              lastPercent = clamped;
              if (Math.floor(lastPercent / 10) > step) update(clamped + '%', 'sync~spin');
              progress.report({
                increment: delta,
                message: `${clamped}% · ${message}`,
              });
              statusItem.text = `$(sync~spin) ${idleLabel} ${Math.round(clamped)}%`;
            },
          });

          if (lastPercent < 100) {
            progress.report({ increment: 100 - lastPercent, message: '100% · 完成' });
            lastPercent = 100;
          }
          return res;
        }
      );

      update('完成', 'pass', result, result?.diagnostics);
      if (idleLabel !== '检测') publishDiagnostics(result?.diagnostics);

      statusItem.text = '$(check) ' + idleLabel + '完成 · ' + ((Date.now() - started) / 1000).toFixed(1) + ' s';
      resetTimer = setTimeout(hideTask, 4500);

      if (family === 'cyt4bb7' && cfg.targetCore === 'cm7_0' &&
          (result?.needsCm0BootHex || (result?.diagInfo?.m0Reset && !result.diagInfo.isCm0BootHex))) {
        const pick = await vscode.window.showWarningMessage(
          `${title}完成。检测到芯片 M0+ 引导区不是 cm0_boot.hex（可能导致 CM7_0 核未启动、屏幕白屏）。是否一键写回 cm0_boot.hex 启动引导并重新下载？`,
          '写入 cm0_boot 引导并下载',
          '暂不'
        );
        if (pick === '写入 cm0_boot 引导并下载' && activeProjectRoot === projectRoot) {
          isBusy = false;
          await vscode.commands.executeCommand('seekfree.installCm0BootAndFlash');
          return;
        }
      } else if (idleLabel === '检测' || idleLabel === '下载') {
        vscode.window.showInformationMessage(title + '完成');
      }
      return result;
    } catch (err) {
      update(err?.isCancelled ? '已取消' : '失败', err?.isCancelled ? 'circle-slash' : 'error', null, err?.diagnostics || []);
      if (idleLabel !== '检测') publishDiagnostics(err?.diagnostics);
      if (err && err.isCancelled) {
        output.appendLine('[已取消] 用户中止了当前任务。');
        statusItem.text = `$(circle-slash) ${idleLabel} 已取消`;
        vscode.window.showWarningMessage(`${title}已取消`);
      } else {
        const msg = err?.message || String(err);
        output.appendLine(`[失败] ${msg}`);
        statusItem.text = `$(error) ${idleLabel} 失败`;
        statusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        if (cfg.autoOpenOutputOnError) {
          output.show(true);
        }
        vscode.window.showErrorMessage(`${title}失败：${msg}`);
      }
      resetTimer = setTimeout(hideTask, 6000);
    }
  }

  async function goToProjectFunction() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return;
    const doc = editor.document;
    const range = doc.getWordRangeAtPosition(editor.selection.active, /[A-Za-z_]\w*/);
    if (!range) return vscode.window.showInformationMessage('请将光标放在 C 函数名上。');
    const name = doc.getText(range);
    const current = state();
    if (!current.root || findProjectRootFromFile(doc.fileName) !== current.root) {
      return vscode.window.showWarningMessage('当前源码与所选例程不一致，请切换例程或使用自动跟随。');
    }
    const { database } = completionStatus(current);
    const dirty = new Map(vscode.workspace.textDocuments
      .filter((d) => d.isDirty && d.uri.scheme === 'file').map((d) => [d.fileName, d]));
    let hits;
    try {
      hits = await findFunctions({ ...current, database, name, openText: (file) => dirty.get(file)?.getText() });
    } catch {
      return vscode.window.showWarningMessage('无法读取当前目标的编译数据库，请先按 F7 编译。');
    }
    if (!hits.length) return vscode.window.showInformationMessage('本工程已编译的 C 文件中未找到 ' + name + ' 的实现。');
    if (vscode.window.activeTextEditor !== editor || activeProjectRoot !== current.root) return;
    const selected = hits.length === 1 ? hits[0] : await vscode.window.showQuickPick(hits.map((hit) => ({
      ...hit, label: path.relative(current.root, hit.file) + ':' + (hit.line + 1),
    })), { placeHolder: '选择 ' + name + ' 的实现位置' });
    if (!selected || activeProjectRoot !== current.root) return;
    const { line, col, file } = selected;
    await vscode.window.showTextDocument(vscode.Uri.file(file), {
      selection: new vscode.Range(line, col, line, col + name.length),
    });
    return selected;
  }

  const symbols = createSymbolStore([context.storageUri?.fsPath, context.globalStorageUri.fsPath, os.tmpdir()]);
  context.subscriptions.push(symbols,
    vscode.debug.onDidStartDebugSession((session) => symbols.started(session.configuration.executable)),
    vscode.debug.onDidTerminateDebugSession((session) => symbols.release(session.configuration.executable)));
  const debugProvider = {
    async resolveDebugConfiguration(folder, config, token) {
      try {
        return await resolveSeekfreeDebug({
          root: folder?.uri.fsPath, config, token, symbols,
          state: () => { refreshState(); return state(); },
          build: () => vscode.commands.executeCommand('seekfree.build'),
        });
      } catch (error) {
        vscode.window.showErrorMessage('Seekfree · ' + error.message);
        return undefined;
      }
    },
  };
  context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider('cortex-debug', debugProvider));

  // Register Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('seekfree.goToProjectFunction', goToProjectFunction),
    vscode.commands.registerCommand('seekfree.refresh', refreshProjects),
    vscode.commands.registerCommand('seekfree.debugCheck', async () => {
      refreshState();
      const target = state();
      if (!target.root) return vscode.window.showWarningMessage('请先选择逐飞例程。');
      if (!target.tool) return vscode.window.showWarningMessage('请先在「更多工具」中选择工具目录。');
      if (isBusy) return vscode.window.showInformationMessage('请等当前任务结束后再检查调试符号。');
      isBusy = true;
      try {
        const results = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Window, title: '检查 ' + target.chip + ' 调试符号',
        }, () => checkDebugSymbols(target, symbols));
        const lines = ['[离线调试自检] ' + target.chip + ' · ' + target.root];
        for (const row of results) {
          if (row.error) {
            lines.push('[未通过] ' + row.label + ' · ' + row.error);
          } else {
            lines.push('[通过] ' + row.label + ' · ' + row.entry + ' @ ' + row.address,
              '  ' + row.file + ':' + row.line, '  ' + row.elf);
          }
        }
        if (results.some((row) => row.charsetWarning)) lines.push('GDB 报告字符集转换警告，请核对中文符号显示。');
        lines.push('只检查本地 ELF 和入口位置，未连接开发板或验证板上固件。');
        output.appendLine(lines.join('\n'));
        output.show(true);
        return results;
      } finally {
        isBusy = false;
      }
    }),
    vscode.commands.registerCommand('seekfree.completionStatus', () => {
      refreshState();
      if (!activeProjectRoot) return vscode.window.showWarningMessage('请先选择逐飞例程。');
      const check = completionStatus(state());
      output.appendLine(['[代码补全] ' + check.label, check.hint,
        '配置文件 ' + check.properties, '目标数据库 ' + check.database].join('\n'));
      output.show(true);
      return check;
    }),
    vscode.commands.registerCommand('seekfree.toolchainStatus', () => {
      refreshState();
      if (!activeProjectRoot) return vscode.window.showWarningMessage('请先选择逐飞例程。');
      const lines = toolReport(state());
      output.appendLine(lines.join('\n'));
      output.show(true);
      return lines;
    }),
    vscode.commands.registerCommand('seekfree.aurixDebugBuild', () => {
      refreshState();
      if (activeProjectFamily !== 'aurix') {
        return vscode.window.showWarningMessage('请先选择 TC264 或 TC387 例程。CYT 工程请使用 Cortex-Debug 配置。');
      }
      return executeWithProgress({
        title: '生成 AURIX 调试 ELF',
        idleLabel: '调试构建',
        action: ({ projectRoot, aurixToolchain, cfg, cancelToken, onProgress, onLog }) => {
          if (!aurixToolchain) throw new Error('当前例程已改变，请重新选择 AURIX 目标。');
          for (const line of miniWigglerReport(aurixToolchain.root)) onLog(line);
          return runAurixBuild({
            projectRoot, aurixToolchain, debugBuild: true,
            concurrency: cfg.buildConcurrency, cancelToken, onProgress, onLog,
          });
        },
      });
    }),
    vscode.commands.registerCommand('seekfree.build', () =>
      executeWithProgress({
        title: '编译',
        idleLabel: '编译',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixBuild({
                projectRoot,
                aurixToolchain,
                autoSyncCppProperties: cfg.autoSyncCppProperties,
                concurrency: cfg.buildConcurrency,
                reuseSdk: cfg.reuseSdk,
                forceRebuild: false,
                cancelToken,
                onProgress,
                onLog,
              })
            : runBuild({
                projectRoot,
                toolchain,
                core: cfg.targetCore,
                concurrency: cfg.buildConcurrency,
                reuseSdk: cfg.reuseSdk,
                forceRebuild: false,
                autoSyncCppProperties: cfg.autoSyncCppProperties,
                sourceDiscovery: cfg.sourceDiscovery,
                cancelToken,
                onProgress,
                onLog,
              }),
      })
    ),

    vscode.commands.registerCommand('seekfree.rebuild', () =>
      executeWithProgress({
        title: '全量重编',
        idleLabel: '编译',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixBuild({
                projectRoot,
                aurixToolchain,
                autoSyncCppProperties: cfg.autoSyncCppProperties,
                concurrency: cfg.buildConcurrency,
                reuseSdk: cfg.reuseSdk,
                forceRebuild: true,
                cancelToken,
                onProgress,
                onLog,
              })
            : runBuild({
                projectRoot,
                toolchain,
                core: cfg.targetCore,
                concurrency: cfg.buildConcurrency,
                reuseSdk: cfg.reuseSdk,
                forceRebuild: true,
                autoSyncCppProperties: cfg.autoSyncCppProperties,
                sourceDiscovery: cfg.sourceDiscovery,
                cancelToken,
                onProgress,
                onLog,
              }),
      })
    ),

    vscode.commands.registerCommand('seekfree.flash', () =>
      executeWithProgress({
        title: '下载',
        idleLabel: '下载',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixFlash({
                projectRoot,
                aurixToolchain,
                autoSyncCppProperties: cfg.autoSyncCppProperties,
                concurrency: cfg.buildConcurrency,
                reuseSdk: cfg.reuseSdk,
                cancelToken,
                onProgress,
                onLog,
              })
            : runFlash({
                mode: 'FLASH',
                core: cfg.targetCore,
                projectRoot,
                toolchain,
                dapSerial: cfg.dapSerial,
                concurrency: cfg.buildConcurrency,
                reuseSdk: cfg.reuseSdk,
                swdSpeedKHz: cfg.swdSpeedKHz,
                backupBeforeFlash: cfg.backupBeforeFlash,
                autoSyncCppProperties: cfg.autoSyncCppProperties,
                sourceDiscovery: cfg.sourceDiscovery,
                cancelToken,
                onProgress,
                onLog,
              }),
      })
    ),

    vscode.commands.registerCommand('seekfree.check', () =>
      executeWithProgress({
        title: '检测连接',
        idleLabel: '检测',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixCheck({
                projectRoot,
                aurixToolchain,
                cancelToken,
                onProgress,
                onLog,
              })
            : runCheck({
                core: cfg.targetCore,
                projectRoot,
                toolchain,
                dapSerial: cfg.dapSerial,
                swdSpeedKHz: cfg.swdSpeedKHz,
                cancelToken,
                onProgress,
                onLog,
              }),
      })
    ),

    vscode.commands.registerCommand('seekfree.installCm0BootAndFlash', async () => {
      const confirm = await vscode.window.showWarningMessage(
        '将把 Seekfree_GCC/cm0_boot.hex 写入芯片 M0+ 启动区（0x10000000）以正常唤醒 CM7_0 核，并重新烧录校验当前程序。写前会自动备份，请先确保电机断电。确定执行吗？',
        { modal: true },
        '确认写入 cm0_boot 并下载'
      );
      if (confirm !== '确认写入 cm0_boot 并下载') {
        return;
      }
      await executeWithProgress({
        title: '写入 cm0_boot 并下载',
        cm0: true,
        idleLabel: '下载',
        action: ({ projectRoot, toolchain, cfg, cancelToken, onProgress, onLog }) =>
          runFlash({
            mode: 'INSTALL_CM0_BOOT_AND_FLASH',
            projectRoot,
            toolchain,
            dapSerial: cfg.dapSerial,
            concurrency: cfg.buildConcurrency,
            reuseSdk: cfg.reuseSdk,
            swdSpeedKHz: cfg.swdSpeedKHz,
            backupBeforeFlash: true,
            autoSyncCppProperties: cfg.autoSyncCppProperties,
            sourceDiscovery: cfg.sourceDiscovery,
            cancelToken,
            onProgress,
            onLog,
          }),
      });
    }),

    vscode.commands.registerCommand('seekfree.restoreAndFlash', async () => {
      const confirm = await vscode.window.showWarningMessage(
        '将把逐飞原厂 32KB M0+ 时钟引导（P7_backup/boot_before.bin，含 250MHz/80MHz 时钟初始化）写回芯片 0x10000000，并重新烧录校验当前 CM7_0 程序。写前会自动备份，请先确保电机断电。确定执行吗？',
        { modal: true },
        '确认恢复原厂 M0+ 并下载'
      );
      if (confirm !== '确认恢复原厂 M0+ 并下载') {
        return;
      }
      await executeWithProgress({
        title: '恢复引导并下载',
        cm0: true,
        idleLabel: '下载',
        action: ({ projectRoot, toolchain, cfg, cancelToken, onProgress, onLog }) =>
          runFlash({
            mode: 'RESTORE_AND_FLASH',
            projectRoot,
            toolchain,
            dapSerial: cfg.dapSerial,
            concurrency: cfg.buildConcurrency,
            reuseSdk: cfg.reuseSdk,
            swdSpeedKHz: cfg.swdSpeedKHz,
            backupBeforeFlash: true,
            autoSyncCppProperties: cfg.autoSyncCppProperties,
            sourceDiscovery: cfg.sourceDiscovery,
            cancelToken,
            onProgress,
            onLog,
          }),
      });
    }),

    vscode.commands.registerCommand('seekfree.setupDebug', async () => {
      const projectRoot = await ensureProjectInteractive();
      if (!projectRoot) return;
      if (getProjectFamily(projectRoot) === 'aurix') {
        vscode.window.showWarningMessage('Cortex-Debug 仅适用于 CYT 系列。AURIX 请在侧边栏选择「生成调试 ELF」。');
        return;
      }
      const toolchain = await ensureToolchainInteractive();
      if (!toolchain || projectRoot !== activeProjectRoot) return;

      const cfg = getConfig();
      const core = getProjectFamily(projectRoot) === 'cyt2bl3' ? 'cm4' : cfg.targetCore;
      const target = chipName(projectRoot) + ' ' + (core === 'dual' ? 'CM7_0 和 CM7_1' : core.toUpperCase());
      const launchUri = vscode.Uri.file(path.join(projectRoot, '.vscode', 'launch.json'));
      const folder = vscode.workspace.getWorkspaceFolder(launchUri);
      if (!folder || path.relative(folder.uri.fsPath, projectRoot)) {
        return vscode.window.showWarningMessage('请先将该例程作为工作区文件夹打开，让 F5 可以定位到正确的固件。');
      }
      if (vscode.workspace.textDocuments.some((doc) => doc.isDirty && doc.uri.scheme === 'file' &&
          !path.relative(doc.uri.fsPath, launchUri.fsPath))) {
        return vscode.window.showWarningMessage('请先保存正在编辑的 launch.json，再生成调试配置。');
      }
      let launchJsonPath;
      try {
        ({ launchJsonPath } = generateDebugConfigs({
          projectRoot, toolchain, core, swdSpeedKHz: cfg.swdSpeedKHz, dapSerial: cfg.dapSerial,
        }));
      } catch (err) {
        vscode.window.showErrorMessage(err.message);
        return;
      }

      const hasCortexDebug = Boolean(vscode.extensions.getExtension('marus25.cortex-debug'));
      if (!hasCortexDebug) {
        const pick = await vscode.window.showInformationMessage(
          `已生成 ${target} 调试配置，是否安装 Cortex-Debug？`,
          '安装 Cortex-Debug',
          '打开 launch.json'
        );
        if (pick === '安装 Cortex-Debug') {
          await vscode.commands.executeCommand(
            'workbench.extensions.installExtension',
            'marus25.cortex-debug'
          );
        } else if (pick === '打开 launch.json') {
          const doc = await vscode.workspace.openTextDocument(launchJsonPath);
          await vscode.window.showTextDocument(doc);
        }
      } else {
        const pick = await vscode.window.showInformationMessage(
          `已生成 ${target} 调试配置。F5 先编译，再写入所选核。Attach 不烧录，会暂停目标核。`,
          '打开 launch.json'
        );
        if (pick === '打开 launch.json') {
          const doc = await vscode.workspace.openTextDocument(launchJsonPath);
          await vscode.window.showTextDocument(doc);
        }
      }
    }),

    vscode.commands.registerCommand('seekfree.selectCore', async () => {
      if (activeProjectFamily !== 'cyt4bb7') return;
      const picked = await vscode.window.showQuickPick(
        [
          { label: '$(circuit-board) CM7_0 (默认主核)', description: '0x10080000 · user/main_cm7_0.c', value: 'cm7_0' },
          { label: '$(circuit-board) CM7_1 (副核)', description: '0x10280000 · user/main_cm7_1.c', value: 'cm7_1' },
          { label: '$(layers) 双核联合 (CM7_0 + CM7_1)', description: '一键同时编译/下载双核固件', value: 'dual' },
        ],
        { placeHolder: '选择 CYT4BB7 目标核' }
      );
      if (!picked) return;
      await vscode.workspace
        .getConfiguration('seekfree')
        .update('targetCore', picked.value, vscode.ConfigurationTarget.Workspace);
      refreshState();
    }),

    vscode.commands.registerCommand('seekfree.selectProject', selectProjectQuickPick),
    vscode.commands.registerCommand('seekfree.selectToolchain', selectToolchainFolder),
    vscode.commands.registerCommand('seekfree.showOutput', () => output.show(true))
  );

  function refreshProjects() {
    projectList = undefined;
    refreshState();
  }

  // React to editor/workspace/config changes
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => refreshState()),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc === vscode.window.activeTextEditor?.document) dashboard.refresh();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(refreshProjects),
    vscode.workspace.onDidCreateFiles(refreshProjects),
    vscode.workspace.onDidDeleteFiles(refreshProjects),
    vscode.workspace.onDidRenameFiles(refreshProjects),
    vscode.extensions.onDidChange(() => dashboard.refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('C_Cpp.intelliSenseEngine')) dashboard.refresh();
      if (e.affectsConfiguration('seekfree')) {
        refreshState();
      }
    })
  );

  refreshState();
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
