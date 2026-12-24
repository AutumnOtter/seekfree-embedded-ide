'use strict';

const vscode = require('vscode');
const path = require('path');
const {
  LAST_TOOLCHAIN_KEY,
  inspectToolchainRoot,
  resolveToolchain,
} = require('./toolchain');
const {
  getProjectFamily,
  isSeekfreeProjectRoot,
  findProjectRootFromFile,
  discoverWorkspaceProjects,
  getProjectLabel,
} = require('./project');
const {
  runBuild,
  runFlash,
  runCheck,
  formatKB,
} = require('./runner');
const { generateDebugConfigs } = require('./debug');
const {
  resolveAurixToolchain,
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
  const output = vscode.window.createOutputChannel('Seekfree CYT4BB7');
  const diagnostics = vscode.languages.createDiagnosticCollection('seekfree-gcc');

  let pinnedProjectRoot = null;
  let activeProjectRoot = null;
  let activeProjectFamily = null;
  let activeToolchain = null;
  let activeAurixToolchain = null;
  let isBusy = false;
  let resetTimer = null;

  // Minimalist status bar items (left side: project + core + build + flash + check; right side: portable toolchain indicator)
  const projectItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 104);
  projectItem.command = 'seekfree.selectProject';

  const coreItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 103);
  coreItem.command = 'seekfree.selectCore';

  const buildItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 102);
  buildItem.command = 'seekfree.build';

  const flashItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
  flashItem.command = 'seekfree.flash';

  const checkItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  checkItem.command = 'seekfree.check';

  const toolchainItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  toolchainItem.command = 'seekfree.selectToolchain';

  context.subscriptions.push(
    output,
    diagnostics,
    projectItem,
    coreItem,
    buildItem,
    flashItem,
    checkItem,
    toolchainItem
  );

  function setIdleButtons() {
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    buildItem.text = '$(tools) 编译';
    buildItem.tooltip = '编译当前 CYT4BB7 CM7_0 例程 (F7)';
    buildItem.backgroundColor = undefined;

    flashItem.text = '$(zap) 下载';
    flashItem.tooltip = '自动编译并安全下载到 CYT4BB7 开发板 (F8)';
    flashItem.backgroundColor = undefined;

    checkItem.text = '$(plug) 检测';
    checkItem.tooltip = '检测 CMSIS-DAP 下载器与 CYT4BB7 芯片连接（不写入 Flash）';
    checkItem.backgroundColor = undefined;
  }

  function refreshState() {
    const wfPaths = getWorkspaceFolderPaths();
    const activeEditorPath = vscode.window.activeTextEditor?.document?.uri?.fsPath;

    let detected = findProjectRootFromFile(activeEditorPath);
    if (!detected && pinnedProjectRoot && isSeekfreeProjectRoot(pinnedProjectRoot)) {
      detected = pinnedProjectRoot;
    }
    if (!detected) {
      const all = discoverWorkspaceProjects(wfPaths);
      if (all.length > 0) {
        detected = all[0];
      }
    }
    activeProjectRoot = detected;

    const cfg = getConfig();
    activeProjectFamily = getProjectFamily(activeProjectRoot);
    activeToolchain = resolveToolchain({
      configuredRoot: cfg.toolchainRoot,
      savedRoot: context.globalState.get(LAST_TOOLCHAIN_KEY),
      extensionPath: context.extensionPath,
      globalStoragePath: context.globalStorageUri.fsPath,
      projectRoot: activeProjectRoot,
      workspaceFolders: wfPaths,
    });
    activeAurixToolchain = resolveAurixToolchain({
      configuredRoot: cfg.aurixStudioRoot,
    });

    const hasProject = Boolean(activeProjectRoot);
    vscode.commands.executeCommand('setContext', 'seekfree.hasProject', hasProject);

    if (hasProject) {
      projectItem.text = `$(chip) ${getProjectLabel(activeProjectRoot)}`;
      projectItem.tooltip = `当前例程：${activeProjectRoot}\n点击切换工作区中的其他例程`;
      projectItem.show();

      if (activeProjectFamily === 'aurix') {
        const cpuInfo = detectAurixCpu(activeProjectRoot);
        coreItem.text = `$(circuit-board) ${cpuInfo.label}`;
        coreItem.tooltip = `当前 AURIX 芯片：${cpuInfo.label} (${cpuInfo.cpu}) · TriCore GCC 11`;
        coreItem.show();
      } else {
        const coreName =
          cfg.targetCore === 'dual' ? '双核' : cfg.targetCore === 'cm7_1' ? 'CM7_1' : 'CM7_0';
        coreItem.text = `$(circuit-board) ${coreName}`;
        coreItem.tooltip = `当前目标核：${coreName}\n点击切换 CM7_0 / CM7_1 / 双核`;
        coreItem.show();
      }

      if (!isBusy) {
        setIdleButtons();
      }
      buildItem.show();
      flashItem.show();
      checkItem.show();

      if (activeProjectFamily === 'aurix') {
        if (activeAurixToolchain) {
          toolchainItem.text = '$(folder) AURIX工具';
          toolchainItem.tooltip = `AURIX TriCore GCC 工具目录\n路径：${activeAurixToolchain.root}\n来源：${activeAurixToolchain.source}`;
          toolchainItem.backgroundColor = undefined;
        } else {
          toolchainItem.text = '$(warning) 未找到AURIX工具';
          toolchainItem.tooltip = '请在设置 seekfree.aurixStudioRoot 中指定 AURIX Development Studio 目录';
          toolchainItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        }
      } else if (activeToolchain) {
        toolchainItem.text = '$(folder) 工具目录';
        toolchainItem.tooltip = `便携工具目录（免系统环境变量）\n路径：${activeToolchain.root}\n来源：${activeToolchain.source}\n点击可迁移/重新指定目录`;
        toolchainItem.backgroundColor = undefined;
      } else {
        toolchainItem.text = '$(warning) 选择工具目录';
        toolchainItem.tooltip = '未自动找到包含 ArmTools 与 Seekfree_GCC 的便携工具目录，点击选择';
        toolchainItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      }
      toolchainItem.show();
    } else {
      projectItem.hide();
      coreItem.hide();
      buildItem.hide();
      flashItem.hide();
      checkItem.hide();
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
      '未找到便携工具目录（需包含 ArmTools 和 Seekfree_GCC）。是否现在手动选择文件夹？',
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
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择便携工具目录 (包含 ArmTools 与 Seekfree_GCC)',
    });
    if (!picked || picked.length === 0) {
      return null;
    }
    const folder = picked[0].fsPath;
    const inspected = inspectToolchainRoot(folder);
    if (!inspected) {
      vscode.window.showErrorMessage(
        `所选目录缺少必需工具文件：${folder}\n请确保目录内包含 ArmTools/gcc、ArmTools/openocd 以及 Seekfree_GCC/config.json、cm7.ld。`
      );
      return null;
    }

    await context.globalState.update(LAST_TOOLCHAIN_KEY, inspected.root);
    await vscode.workspace
      .getConfiguration('seekfree')
      .update('toolchainRoot', inspected.root, vscode.ConfigurationTarget.Global);

    refreshState();
    vscode.window.showInformationMessage(`便携工具目录已更新：${inspected.root}`);
    return activeToolchain;
  }

  async function selectProjectQuickPick() {
    const wfPaths = getWorkspaceFolderPaths();
    const projects = discoverWorkspaceProjects(wfPaths);
    if (projects.length === 0) {
      vscode.window.showWarningMessage(
        '当前工作区未检测到逐飞 CYT4BB7 例程（未找到包含 user/main_cm7_0.c 的目录）。'
      );
      return null;
    }
    const items = projects.map((p) => ({
      label: `$(chip) ${path.basename(p)}`,
      description: p,
      projectRoot: p,
    }));
    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: '选择要编译/下载的逐飞 CYT4BB7 例程',
    });
    if (!selected) {
      return null;
    }
    pinnedProjectRoot = selected.projectRoot;
    refreshState();
    return pinnedProjectRoot;
  }

  async function executeWithProgress({ title, statusItem, idleLabel, action }) {
    if (isBusy) {
      vscode.window.showInformationMessage('Seekfree：当前已有编译或下载任务正在执行，请稍候。');
      return;
    }

    const projectRoot = await ensureProjectInteractive();
    if (!projectRoot) {
      return;
    }
    const family = getProjectFamily(projectRoot);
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

    // Save dirty files before build/flash so edits are always included
    await vscode.workspace.saveAll(false);

    isBusy = true;
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    output.clear();

    const cfg = getConfig();
    if (cfg.autoOpenOutput) {
      output.show(true);
    }
    let lastPercent = 0;

    const miniBar = (pct) => {
      const filled = Math.max(0, Math.min(10, Math.round(pct / 10)));
      return '[' + '█'.repeat(filled) + '░'.repeat(10 - filled) + ']';
    };

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `${title} · ${getProjectLabel(projectRoot)}`,
          cancellable: true,
        },
        async (progress, cancelToken) => {
          progress.report({ increment: 0, message: '0% · 准备中...' });
          statusItem.text = `$(sync~spin) ${idleLabel} 0% ${miniBar(0)}`;

          const res = await action({
            projectRoot,
            family,
            toolchain,
            aurixToolchain,
            cfg,
            cancelToken,
            onLog: (line) => output.appendLine(line),
            onProgress: ({ percent, message }) => {
              const clamped = Math.max(lastPercent, Math.min(100, percent));
              const delta = clamped - lastPercent;
              lastPercent = clamped;
              progress.report({
                increment: delta,
                message: `${clamped}% · ${message}`,
              });
              statusItem.text = `$(sync~spin) ${idleLabel} ${clamped}% ${miniBar(clamped)}`;
            },
          });

          if (lastPercent < 100) {
            progress.report({ increment: 100 - lastPercent, message: '100% · 完成' });
            lastPercent = 100;
          }
          return res;
        }
      );

      if (result && result.diagnostics) {
        publishDiagnostics(result.diagnostics);
      } else {
        diagnostics.clear();
      }

      statusItem.text = `$(check) ${idleLabel} 100% ${miniBar(100)}`;
      statusItem.backgroundColor = undefined;

      const sizeText = result?.sizeInfo
        ? `（Flash ${formatKB(result.sizeInfo.flashBytes)} ${result.sizeInfo.flashPct != null ? `(${result.sizeInfo.flashPct.toFixed(1)}%)` : ''} / RAM ${formatKB(result.sizeInfo.ramBytes)} ${result.sizeInfo.ramPct != null ? `(${result.sizeInfo.ramPct.toFixed(1)}%)` : ''}）`
        : '';

      if (result?.needsCm0BootHex || (result?.diagInfo?.m0Reset && !result.diagInfo.isCm0BootHex)) {
        const pick = await vscode.window.showWarningMessage(
          `${title}完成 100%${sizeText}。检测到芯片 M0+ 引导区不是 cm0_boot.hex（可能导致 CM7_0 核未启动、屏幕白屏）。是否一键写回 cm0_boot.hex 启动引导并重新下载？`,
          '写入 cm0_boot 引导并下载',
          '暂不'
        );
        if (pick === '写入 cm0_boot 引导并下载') {
          isBusy = false;
          await vscode.commands.executeCommand('seekfree.installCm0BootAndFlash');
          return;
        }
      } else {
        vscode.window.showInformationMessage(`${title}完成 100%${sizeText}`);
      }

      resetTimer = setTimeout(() => {
        if (!isBusy) {
          setIdleButtons();
        }
      }, 4500);
    } catch (err) {
      if (err && err.diagnostics) {
        publishDiagnostics(err.diagnostics);
      }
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
      resetTimer = setTimeout(() => {
        if (!isBusy) {
          setIdleButtons();
        }
      }, 6000);
    } finally {
      isBusy = false;
    }
  }

  // Register Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('seekfree.build', () =>
      executeWithProgress({
        title: '编译',
        statusItem: buildItem,
        idleLabel: '编译',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixBuild({
                projectRoot,
                aurixToolchain,
                concurrency: cfg.buildConcurrency,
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
        statusItem: buildItem,
        idleLabel: '编译',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixBuild({
                projectRoot,
                aurixToolchain,
                concurrency: cfg.buildConcurrency,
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
        statusItem: flashItem,
        idleLabel: '下载',
        action: ({ projectRoot, family, toolchain, aurixToolchain, cfg, cancelToken, onProgress, onLog }) =>
          family === 'aurix'
            ? runAurixFlash({
                projectRoot,
                aurixToolchain,
                concurrency: cfg.buildConcurrency,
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
        statusItem: checkItem,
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
        statusItem: flashItem,
        idleLabel: '下载',
        action: ({ projectRoot, toolchain, cfg, cancelToken, onProgress, onLog }) =>
          runFlash({
            mode: 'INSTALL_CM0_BOOT_AND_FLASH',
            projectRoot,
            toolchain,
            dapSerial: cfg.dapSerial,
            concurrency: cfg.buildConcurrency,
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
        statusItem: flashItem,
        idleLabel: '下载',
        action: ({ projectRoot, toolchain, cfg, cancelToken, onProgress, onLog }) =>
          runFlash({
            mode: 'RESTORE_AND_FLASH',
            projectRoot,
            toolchain,
            dapSerial: cfg.dapSerial,
            concurrency: cfg.buildConcurrency,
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
      const toolchain = await ensureToolchainInteractive();
      if (!toolchain) return;

      const cfg = getConfig();
      const { launchJsonPath } = generateDebugConfigs({
        projectRoot,
        toolchain,
        core: cfg.targetCore === 'cm7_1' ? 'cm7_1' : 'cm7_0',
        swdSpeedKHz: cfg.swdSpeedKHz,
        dapSerial: cfg.dapSerial,
      });

      const hasCortexDebug = Boolean(vscode.extensions.getExtension('marus25.cortex-debug'));
      if (!hasCortexDebug) {
        const pick = await vscode.window.showInformationMessage(
          '已生成 CYT4BB7 (CM7_0) 单步调试配置（.vscode/launch.json）。检测到尚未安装 Cortex-Debug 插件，是否一键安装？',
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
          '已生成 CYT4BB7 (CM7_0) 调试配置（支持 F5 烧录调试与实时 Attach）。请先按 F7 编译生成 ELF，再按 F5 启动调试。',
          '打开 launch.json'
        );
        if (pick === '打开 launch.json') {
          const doc = await vscode.workspace.openTextDocument(launchJsonPath);
          await vscode.window.showTextDocument(doc);
        }
      }
    }),

    vscode.commands.registerCommand('seekfree.selectCore', async () => {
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

  // React to editor/workspace/config changes
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => refreshState()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => refreshState()),
    vscode.workspace.onDidChangeConfiguration((e) => {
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
