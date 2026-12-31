'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { lineReader, parseGccLine } = require('./diagnostics');
const { planBuild } = require('./buildCache');
const { needsSymbolCopy } = require('./debugSymbols');
const crypto = require('crypto');

const EXPECTED_BOOT_BACKUP_SHA256 =
  '701655151ee8e524baeef144d7186331eddd219c085a5e683b9ef2d3a0061f0f';
const EXPECTED_CM0_BOOT_SHA256 =
  '0db2ca9d8dd5542ca6ffbec37109b011dadc5d745f35776406a009d1aaf054ff';

class CancelledError extends Error {
  constructor() {
    super('操作已取消');
    this.isCancelled = true;
  }
}

function makeChildEnv(extraBinDir) {
  if (!extraBinDir) {
    return { ...process.env };
  }
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  env[pathKey] = extraBinDir + path.delimiter + (env[pathKey] || '');
  return env;
}

function spawnAsync(exe, args, { cwd, env, onLine, cancelToken, trackChild }) {
  return new Promise((resolve, reject) => {
    if (cancelToken && cancelToken.isCancellationRequested) {
      return reject(new CancelledError());
    }

    const child = cp.spawn(exe, args, {
      cwd,
      env,
      windowsHide: true,
    });

    if (trackChild) {
      trackChild(child);
    }

    let stdout = '';
    let stderr = '';
    const out = lineReader((line) => {
      stdout += line + '\n';
      onLine?.(line, 'stdout');
    });
    const err = lineReader((line) => {
      stderr += line + '\n';
      onLine?.(line, 'stderr');
    });
    child.stdout.on('data', out);
    child.stderr.on('data', err);

    let cancelDisp = null;
    if (cancelToken && typeof cancelToken.onCancellationRequested === 'function') {
      cancelDisp = cancelToken.onCancellationRequested(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
    }

    child.on('error', (err) => {
      if (cancelDisp) cancelDisp.dispose();
      reject(err);
    });

    child.on('close', (code) => {
      if (cancelDisp) cancelDisp.dispose();
      out();
      err();
      if (cancelToken && cancelToken.isCancellationRequested) {
        return reject(new CancelledError());
      }
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function parseArmSize(output) {
  const lines = output.trim().split(/\r?\n/);
  for (const line of lines) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+[0-9a-fA-F]+\s+/);
    if (m) {
      const text = parseInt(m[1], 10);
      const data = parseInt(m[2], 10);
      const bss = parseInt(m[3], 10);
      return {
        text,
        data,
        bss,
        flashBytes: text + data,
        ramBytes: data + bss,
      };
    }
  }
  return null;
}

function formatKB(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}

function parseLinkerMemory(linkerScriptPath) {
  const fallback = { flashTotal: 2048 * 1024, ramTotal: 384 * 1024 };
  try {
    const txt = fs.readFileSync(linkerScriptPath, 'utf8');
    const parseLen = (name, def) => {
      const m = txt.match(new RegExp(`\\b${name}\\b[^\\n]*LENGTH\\s*=\\s*(\\d+)\\s*([KkMm]?)`));
      if (!m) return def;
      const val = parseInt(m[1], 10);
      const unit = (m[2] || '').toUpperCase();
      if (unit === 'K') return val * 1024;
      if (unit === 'M') return val * 1024 * 1024;
      return val;
    };
    return {
      flashTotal: parseLen('FLASH', fallback.flashTotal),
      ramTotal: parseLen('RAM', fallback.ramTotal),
    };
  } catch {
    return fallback;
  }
}

function formatMemBar(usedBytes, totalBytes, width = 20) {
  const pct = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;
  const filled = Math.max(usedBytes > 0 ? 1 : 0, Math.round((pct / 100) * width));
  const bar = '█'.repeat(Math.min(width, filled)) + '░'.repeat(Math.max(0, width - filled));
  return {
    pct,
    pctStr: pct.toFixed(1) + '%',
    bar: `[${bar}]`,
  };
}

const { cm4Config, cm4Linker, cm4Commands, cm4Target } = require('./cyt2bl3');

const CORE_PROFILES = {
  cm4: {
    id: 'cm4', label: 'CM4', buildRel: 'build-gcc-cm4',
    stemName: 'cyt2bl3_cm4', entryFile: 'user/main_cm4.c',
    flashStart: 0x10080000, flashEnd: 0x10410000,
    expectedMsp: 0x08080000, excludePattern: 'cm7',
  },
  cm7_0: {
    id: 'cm7_0',
    label: 'CM7_0',
    buildRel: 'build-gcc',
    stemName: 'cyt4bb7_cm7_0',
    entryFile: 'user/main_cm7_0.c',
    flashStart: 0x10080000,
    flashEnd: 0x10280000,
    expectedMsp: 0x28080000,
    excludePattern: 'cm7_1',
  },
  cm7_1: {
    id: 'cm7_1',
    label: 'CM7_1',
    buildRel: 'build-gcc-cm7_1',
    stemName: 'cyt4bb7_cm7_1',
    entryFile: 'user/main_cm7_1.c',
    flashStart: 0x10280000,
    flashEnd: 0x10410000,
    expectedMsp: 0x280c0000,
    excludePattern: 'cm7_0',
  },
};

function getLinkerScriptForCore(projectRoot, toolchain, profile) {
  if (profile.id === 'cm4') {
    const file = path.join(projectRoot, profile.buildRel, 'cm4.ld');
    writeIfChanged(file, cm4Linker);
    return file;
  }
  if (profile.id === 'cm7_0') {
    return toolchain.linkerScriptPath;
  }
  const baseLd = fs.readFileSync(toolchain.linkerScriptPath, 'utf8');
  const cm71Ld = baseLd
    .replace(/FLASH\s*\([^)]*\)\s*:\s*ORIGIN\s*=\s*0x[0-9a-fA-F]+\s*,\s*LENGTH\s*=\s*\d+[KkMm]?/, 'FLASH (rx) : ORIGIN = 0x10280000, LENGTH = 1600K')
    .replace(/RAM\s*\([^)]*\)\s*:\s*ORIGIN\s*=\s*0x[0-9a-fA-F]+\s*,\s*LENGTH\s*=\s*\d+[KkMm]?/, 'RAM (rwx) : ORIGIN = 0x28080000, LENGTH = 256K');
  const outLd = path.join(projectRoot, profile.buildRel, 'cm7_1.ld');
  fs.mkdirSync(path.dirname(outLd), { recursive: true });
  writeIfChanged(outLd, cm71Ld);
  return outLd;
}

function walkProjectFiles(absRoot, relPrefix, { excludePattern = 'cm7_1' } = {}) {
  const cFiles = [];
  const incDirs = new Set();
  const stack = [absRoot];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    let hasHeader = false;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name.startsWith('build-gcc')) continue;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.h')) {
          hasHeader = true;
        } else if (entry.name.endsWith('.c')) {
          if (excludePattern && entry.name.toLowerCase().includes(excludePattern)) continue;
          const rel = path.posix.join(
            relPrefix,
            path.relative(absRoot, full).replaceAll('\\', '/')
          );
          cFiles.push(rel);
        }
      }
    }
    if (hasHeader) {
      const relDir = path.relative(absRoot, cur).replaceAll('\\', '/');
      incDirs.add(relDir ? path.posix.join(relPrefix, relDir) : relPrefix);
    }
  }
  cFiles.sort();
  return { cFiles, incDirs: [...incDirs].sort() };
}

const { verifyArmHex } = require('./hex');

function writeIfChanged(filePath, content) {
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) {
    return;
  }
  fs.writeFileSync(filePath, content, 'utf8');
}

const { resolveLibrariesPrefix } = require('./project');

function rewriteLibPath(p, libPrefix) {
  if (p.startsWith('../libraries/')) {
    return libPrefix + p.slice('../libraries'.length);
  }
  return p;
}

function syncCppProperties(projectRoot, toolchain, incDirs, defs, chip, buildRel) {
  try {
    const vscodeDir = path.join(projectRoot, '.vscode');
    fs.mkdirSync(vscodeDir, { recursive: true });
    const propsPath = path.join(vscodeDir, 'c_cpp_properties.json');
    const aurix = chip.startsWith('TC');
    const name = 'Seekfree-' + chip + '-GCC';
    let current;
    if (fs.existsSync(propsPath)) {
      current = JSON.parse(fs.readFileSync(propsPath, 'utf8'));
      if (current.configurations?.length !== 1 || current.configurations[0].name !== name) return;
    }
    // Optional SDK folders vary by release. Filter only the editor's fallback
    // search path, leaving GCC and compile_commands.json unchanged.
    const includeDirs = incDirs.filter((dir) => {
      try {
        return fs.statSync(path.resolve(projectRoot, dir)).isDirectory();
      } catch (err) {
        return err.code !== 'ENOENT' && err.code !== 'ENOTDIR';
      }
    });
    const content = JSON.stringify(
      {
        ...current,
        configurations: [
          {
            ...current?.configurations[0],
            name,
            includePath: includeDirs.map((d) =>
              path.isAbsolute(d) ? d.replaceAll('\\', '/') : '${workspaceFolder}/' + d.replaceAll('\\', '/')
            ),
            defines: aurix ? defs : [...defs, '__no_init='],
            compilerPath: toolchain.gccExe.replaceAll('\\', '/'),
            compileCommands: '${workspaceFolder}/' + buildRel + '/compile_commands.json',
            cStandard: aurix ? 'gnu99' : 'gnu11',
            ...(!aurix && { intelliSenseMode: 'gcc-arm' }),
          },
        ],
        version: 4,
      },
      null,
      2
    );
    writeIfChanged(propsPath, content + '\n');
  } catch {
    // Non-fatal: do not break builds if .vscode cannot be written
  }
}

async function runBuildSingleCore({
  projectRoot,
  toolchain,
  core = 'cm7_0',
  concurrency = 6,
  forceRebuild = false,
  reuseSdk = true,
  autoSyncCppProperties = true,
  dualIndex,
  sourceDiscovery = 'auto',
  onProgress = () => {},
  onLog = () => {},
  cancelToken,
}) {
  const profile = CORE_PROFILES[core];
  if (!profile) throw new Error(`不支持的目标核：${core}`);
  const isCm4 = profile.id === 'cm4';
  const chip = isCm4 ? 'CYT2BL3' : 'CYT4BB7';
  if (isCm4) sourceDiscovery = 'ewp';
  if (!fs.existsSync(path.join(projectRoot, profile.entryFile))) {
    throw new Error(`当前目录未找到 ${profile.label} 入口文件（${profile.entryFile}）`);
  }

  const report = (percent, message) => {
    const p = Math.max(0, Math.min(100, Math.round(percent)));
    onProgress({ percent: p, message });
  };

  report(0, `初始化 ${profile.label} 构建环境...`);
  onLog(`=== 编译开始 [${chip} ${profile.label} | 发现模式: ${sourceDiscovery}] ===`);
  onLog(`例程目录: ${projectRoot}`);
  onLog(`工具目录: ${toolchain.root} (${toolchain.source})`);

  const libPrefix = resolveLibrariesPrefix(projectRoot);
  const cfg = isCm4 ? cm4Config(projectRoot, libPrefix)
    : JSON.parse(fs.readFileSync(toolchain.configJsonPath, 'utf8'));
  const coreDefs =
    profile.id === 'cm7_1'
      ? cfg.defs.map((d) => (d.startsWith('CY_CORE_CM7_0') ? d.replace('CY_CORE_CM7_0', 'CY_CORE_CM7_1') : d))
      : cfg.defs;
  const incSet = new Set(cfg.inc.map((x) => rewriteLibPath(x, libPrefix)));
  const buildRel = profile.buildRel;
  const buildAbs = path.join(projectRoot, buildRel);
  fs.mkdirSync(buildAbs, { recursive: true });
  const linkerScriptPath = getLinkerScriptForCore(projectRoot, toolchain, profile);

  report(3, '扫描源文件并准备启动汇编...');
  const fileSet = new Set();
  const addFileIfExists = (rel) => {
    const norm = rel.replaceAll('\\', '/');
    if (fileSet.has(norm)) return;
    if (fs.existsSync(path.resolve(projectRoot, norm))) {
      fileSet.add(norm);
    }
  };

  if (sourceDiscovery === 'auto') {
    // Keep curated SDK sources from config.json (filtered by existence for newer SDK compatibility)
    for (const f of cfg.files) {
      if (f.startsWith('user/') || f.startsWith('code/')) continue;
      if (/\/zf_(common|driver|device|components)\//.test(f)) continue;
      addFileIfExists(rewriteLibPath(f, libPrefix));
    }
    // Dynamically discover all Seekfree zf_* sources & header dirs (supports newer library versions)
    for (const zfDir of ['zf_common', 'zf_driver', 'zf_device', 'zf_components']) {
      const absZf = path.resolve(projectRoot, libPrefix, zfDir);
      const discovered = walkProjectFiles(absZf, path.posix.join(libPrefix, zfDir), {
        excludePattern: profile.excludePattern,
      });
      for (const d of discovered.incDirs) incSet.add(d);
      for (const f of discovered.cFiles) addFileIfExists(f);
    }
  } else {
    for (const f of cfg.files) {
      if (f.startsWith('user/') || f.startsWith('code/')) continue;
      addFileIfExists(rewriteLibPath(f, libPrefix));
    }
  }

  // Recursively discover user/ and code/ sources & header dirs (supports nested code/ subfolders)
  for (const dir of ['user', 'code']) {
    const absDir = path.join(projectRoot, dir);
    const discovered = walkProjectFiles(absDir, dir, { excludePattern: profile.excludePattern });
    for (const d of discovered.incDirs) incSet.add(d);
    for (const f of discovered.cFiles) addFileIfExists(f);
  }

  const resolvedInc = [...incSet];
  const files = [...fileSet];

  const opts = [
    isCm4 ? '-mcpu=cortex-m4' : '-mcpu=cortex-m7',
    '-mthumb',
    '-mfloat-abi=soft',
    '-ffreestanding',
    '-Os',
    '-g',
    '-ffunction-sections',
    '-fdata-sections',
    '-fcommon',
    '-std=gnu11',
    '-Wno-unknown-pragmas',
    '-D__no_init=__attribute__((section(".noinit")))',
    ...coreDefs.map((x) => '-D' + x),
    ...resolvedInc.map((x) => '-I' + x),
  ];

  const startupName = isCm4 ? 'startup_cm4.S' : 'startup_cm7.S';
  const startupIdx = files.findIndex((f) => f.endsWith('/' + startupName));
  if (startupIdx === -1) throw new Error(`缺少 GCC 启动文件 ${startupName}`);
  const startupAbs = path.resolve(projectRoot, files[startupIdx]);
  const asm = fs.readFileSync(startupAbs, 'utf8').replace(/^(\w+Handler):/gm, '.thumb_func\n$1:');
  const patchedStartupRel = buildRel + '/' + startupName;
  writeIfChanged(path.join(projectRoot, patchedStartupRel), asm);
  files[startupIdx] = patchedStartupRel;

  const clockFixRel = buildRel + '/seekfree_clock_fix.c';
  const clockFixCode = `#include <stdint.h>
#include <stdbool.h>
#include "cy_project.h"
#include "zf_common_clock.h"

extern void __real_clock_init(uint32_t clock);

void __wrap_clock_init(uint32_t clock)
{
    bool pllActive = false;
    for (unsigned i = 0; i < SRSS_NUM_HFROOT; ++i)
    {
        if (!SRSS->unCLK_ROOT_SELECT[i].stcField.u1ENABLE)
        {
            continue;
        }
        cy_en_hf_clk_sources_t s = Cy_SysClk_HfClockGetSource((cy_en_hfclk_t)i);
        if (s == CY_SYSCLK_HFCLK_IN_CLKPATH1 || s == CY_SYSCLK_HFCLK_IN_CLKPATH2)
        {
            pllActive = true;
            break;
        }
    }

    if (!pllActive)
    {
        FLASHC->unFLASH_CTL.stcField.u4WS = 3ul;

        cy_en_clkpath_in_sources_t src = CY_SYSCLK_CLKPATH_IN_IMO;
        uint32_t srcFreq = 8000000UL;

        if (Cy_SysClk_EcoConfigure(16000000UL, 15ul, 100ul, 100ul) == CY_SYSCLK_SUCCESS &&
            Cy_SysClk_EcoEnable(10000ul) == CY_SYSCLK_SUCCESS)
        {
            src = CY_SYSCLK_CLKPATH_IN_ECO;
            srcFreq = 16000000UL;
        }

        Cy_SysClk_Pll400MDisable(1ul);
        Cy_SysClk_ClkPathSetSource(1ul, src);
        cy_stc_pll_400M_config_t pll1 = {0};
        pll1.inputFreq  = srcFreq;
        pll1.outputFreq = 250000000UL;
        if (Cy_SysClk_Pll400MConfigure(1ul, &pll1) == CY_SYSCLK_SUCCESS &&
            Cy_SysClk_Pll400MEnable(1ul, 10000ul) == CY_SYSCLK_SUCCESS)
        {
            Cy_SysClk_HfClockSetDivider(CY_SYSCLK_HFCLK_1, CY_SYSCLK_HFCLK_NO_DIVIDE);
            Cy_SysClk_HfClockSetSource(CY_SYSCLK_HFCLK_1, CY_SYSCLK_HFCLK_IN_CLKPATH1);
            Cy_SysClk_HfClkEnable(CY_SYSCLK_HFCLK_1);
        }

        Cy_SysClk_Pll400MDisable(2ul);
        Cy_SysClk_ClkPathSetSource(2ul, src);
        cy_stc_pll_400M_config_t pll2 = {0};
        pll2.inputFreq  = srcFreq;
        pll2.outputFreq = 160000000UL;
        if (Cy_SysClk_Pll400MConfigure(2ul, &pll2) == CY_SYSCLK_SUCCESS &&
            Cy_SysClk_Pll400MEnable(2ul, 10000ul) == CY_SYSCLK_SUCCESS)
        {
            Cy_SysClk_MemClkSetDivider(1ul);
            Cy_SysClk_PeriClkSetDivider(1u);
            Cy_SysClk_SlowClkSetDivider(0ul);
            Cy_SysClk_HfClockSetDivider(CY_SYSCLK_HFCLK_0, CY_SYSCLK_HFCLK_NO_DIVIDE);
            Cy_SysClk_HfClockSetSource(CY_SYSCLK_HFCLK_0, CY_SYSCLK_HFCLK_IN_CLKPATH2);
            // TVIIBH4M peripheral group 1 (TCPWM / SCB / encoder / delay) runs from HF2 = 80 MHz
            Cy_SysClk_HfClockSetDivider(CY_SYSCLK_HFCLK_2, CY_SYSCLK_HFCLK_DIVIDE_BY_2);
            Cy_SysClk_HfClockSetSource(CY_SYSCLK_HFCLK_2, CY_SYSCLK_HFCLK_IN_CLKPATH2);
            Cy_SysClk_HfClkEnable(CY_SYSCLK_HFCLK_2);
        }
        __DSB();
        __ISB();
    }
    __real_clock_init(clock);
    // If a valid CM7_1 firmware is present at 0x10280000, automatically wake CM7_1
    const volatile uint32_t *cm71_vec = (const volatile uint32_t *)0x10280000UL;
    if (cm71_vec[0] == 0x280C0000UL && (cm71_vec[1] & 1UL) && cm71_vec[1] >= 0x10280081UL && cm71_vec[1] < 0x10410000UL)
    {
        volatile uint32_t *ctl   = (volatile uint32_t *)0x4020040CUL;
        volatile uint32_t *power = (volatile uint32_t *)0x40201210UL;
        volatile uint32_t *vtor  = (volatile uint32_t *)0x40200600UL;
        if ((*power & 0x3UL) != 0x3UL || (*ctl & 0x10UL) != 0UL)
        {
            *ctl |= 0x00800A10UL;
            *power = 0x05FA0001UL;
            for (volatile uint32_t d = 0; d < 24000UL; ++d) { __NOP(); }
            *vtor = 0x10280000UL;
            __DSB();
            *power = 0x05FA0003UL;
            for (volatile uint32_t d = 0; d < 24000UL; ++d) { __NOP(); }
            *ctl &= ~0x10UL;
            __DSB();
        }
    }
}
`;
  // Respect projects that own their own verified_clock_init() (e.g. Verified_Demos); CM7_1 never retunes PLLs
  const mainEntryContent = fs.readFileSync(path.join(projectRoot, profile.entryFile), 'latin1');
  const projectClock =
    profile.id !== 'cm7_0' ||
    /#include\s+["<][^">]*verified_clock\.h[">]/.test(mainEntryContent) ||
    /\bverified_clock_init\s*\(/.test(mainEntryContent);
  if (!projectClock) {
    writeIfChanged(path.join(projectRoot, clockFixRel), clockFixCode);
    files.push(clockFixRel);
  }
  // Auto-link zf_device_config.lib (or .a) whenever present; ld only pulls symbols if referenced (e.g. MT9V03X camera)
  const deviceLibCandidates = [
    path.posix.join(libPrefix, 'zf_device/zf_device_config.lib'),
    path.posix.join(libPrefix, 'zf_device/zf_device_config.a'),
  ];
  const deviceLib =
    deviceLibCandidates.find((rel) => fs.existsSync(path.resolve(projectRoot, rel))) || null;

  const total = files.length;
  const objs = files.map((f, idx) => `${buildRel}/${idx}_${path.basename(f)}.o`);
  const deps = objs.map((o) => `${o}.d`);
  const env = makeChildEnv(toolchain.gccBinDir);
  const diagnostics = [];
  const activeChildren = new Set();

  // Write compile_commands.json for IDE IntelliSense
  const compileDb = files.map((f, idx) => ({
    directory: projectRoot,
    file: path.resolve(projectRoot, f),
    arguments: [toolchain.gccExe, ...opts, '-c', f, '-o', objs[idx]],
  }));
  writeIfChanged(path.join(buildAbs, 'compile_commands.json'), JSON.stringify(compileDb, null, 2));
  if (dualIndex) {
    // Prefer CM7_0 for shared files, but index the second core's own entry and ISR with CM7_1 flags.
    for (const entry of compileDb) {
      if (!dualIndex.entries.has(entry.file)) dualIndex.entries.set(entry.file, entry);
    }
    if (core === 'cm7_0') {
      dualIndex.primary = { resolvedInc, coreDefs };
    } else {
      const combined = path.join(projectRoot, 'build-gcc', 'dual', 'compile_commands.json');
      fs.mkdirSync(path.dirname(combined), { recursive: true });
      writeIfChanged(combined, JSON.stringify([...dualIndex.entries.values()], null, 2));
      if (autoSyncCppProperties) syncCppProperties(projectRoot, toolchain, dualIndex.primary.resolvedInc,
        dualIndex.primary.coreDefs, chip, 'build-gcc/dual');
    }
  } else if (autoSyncCppProperties) {
    syncCppProperties(projectRoot, toolchain, resolvedInc, coreDefs, chip, buildRel);
  }

  const stem = `${buildRel}/${profile.stemName}`;
  const relativeDebugPaths = reuseSdk || needsSymbolCopy(projectRoot);
  const cache = planBuild({
    projectRoot, buildRel, stem, forceRebuild, reuseSdk, onLog,
    sources: files, objects: objs,
    linkInputs: [linkerScriptPath, ...(deviceLib ? [deviceLib] : [])],
    signature: {
      core: profile.id, opts, gcc: toolchain.gccExe, sourceDiscovery,
      projectClock, deviceLib, files, linkerScriptPath,
      mappedWithoutReuse: !reuseSdk && relativeDebugPaths ? true : undefined,
    },
  });
  const { dirtyFlags, skipLink } = cache;
  const dirtyCount = dirtyFlags.filter(Boolean).length;

  let nextIdx = 0;
  let completed = 0;
  let errors = 0;
  let lastLoggedPct = -10;

  if (dirtyCount === 0) {
    report(85, `全部 ${total} 个文件无改动，跳过编译`);
    onLog(`[85%] 增量检查：全部 ${total} 个文件均为最新，跳过编译。`);
  } else {
    report(5, `增量编译：需编译 ${dirtyCount}/${total} 个文件...`);
    onLog(`[5%] 增量编译：${dirtyCount}/${total} 个文件需要编译（并发度 ${concurrency}）...`);

    const workerCount = Math.max(1, Math.min(concurrency, dirtyCount));
    await cache.runWorkers(
      Array.from({ length: workerCount }, async () => {
        while (nextIdx < total && errors < 5) {
          if (cancelToken && cancelToken.isCancellationRequested) {
            throw new CancelledError();
          }
          const j = nextIdx++;
          const srcFile = files[j];
          const objFile = objs[j];
          const depFile = deps[j];
          const shortName = path.basename(srcFile);

          if (!dirtyFlags[j]) {
            completed++;
            continue;
          }

          const res = await spawnAsync(
            toolchain.gccExe,
            [...opts, ...(relativeDebugPaths ? ['-fdebug-prefix-map=' + path.resolve(projectRoot) + '=.'] : []), '-MMD', '-MP', '-MF', depFile, '-c', srcFile, '-o', objFile],
            {
              cwd: projectRoot,
              env,
              cancelToken,
              trackChild: (c) => {
                activeChildren.add(c);
                c.on('close', () => activeChildren.delete(c));
              },
              onLine: (line) => {
                if (!line.trim()) return;
                const diag = parseGccLine(line, projectRoot);
                if (diag) {
                  diagnostics.push(diag);
                }
                onLog(line);
              },
            }
          );

          completed++;
          const pct = 5 + Math.floor((completed / total) * 80);

          if (res.code !== 0) {
            errors++;
            onLog(`[错误] 编译失败: ${srcFile} (exit ${res.code})`);
          } else {
            cache.compiled(j);
            report(pct, `编译 (${completed}/${total}) ${shortName}`);
            if (pct >= lastLoggedPct + 10 || completed === total) {
              lastLoggedPct = pct;
              onLog(`[${pct}%] 已处理 ${completed}/${total} (${shortName})`);
            }
          }
        }
      })
    );
  }

  if (cancelToken && cancelToken.isCancellationRequested) {
    for (const c of activeChildren) {
      try {
        c.kill();
      } catch {
        // ignore
      }
    }
    throw new CancelledError();
  }

  if (errors > 0) {
    const err = new Error(`编译失败（共 ${errors} 个文件报错，请查看问题面板或输出日志）`);
    err.diagnostics = diagnostics;
    throw err;
  }

  if (skipLink) {
    report(95, 'ELF/HEX 均为最新，跳过链接...');
    onLog('[95%] 增量检查：ELF 与 HEX 均为最新，跳过链接与转档。');
  } else {
    // Link
    report(86, '正在链接生成 ELF...');
    onLog(`[86%] 正在链接 ${profile.stemName}.elf ...`);
    fs.writeFileSync(path.join(projectRoot, `${buildRel}/link.rsp`), objs.map((f) => `"${f}"`).join('\n'));

    const linkRes = await spawnAsync(
      toolchain.gccExe,
      [
        ...opts.slice(0, 4),
        '-nostartfiles',
        '--specs=nano.specs',
        '--specs=nosys.specs',
        '-T',
        linkerScriptPath.replaceAll('\\', '/'),
        `-Wl,--gc-sections,-Map=${stem}.map`,
        '-Wl,--no-warn-execstack',
        ...(projectClock ? [] : ['-Wl,--wrap=clock_init']),
        `@${buildRel}/link.rsp`,
        ...(deviceLib ? [deviceLib] : []),
        '-lm',
        '-o',
        `${stem}.elf`,
      ],
      {
        cwd: projectRoot,
        env,
        cancelToken,
        onLine: (line) => {
          if (line.trim()) onLog(line);
        },
      }
    );

    if (linkRes.code !== 0) {
      const err = new Error(`链接失败 (exit ${linkRes.code})`);
      err.diagnostics = diagnostics;
      throw err;
    }

    // Objcopy -> HEX
    report(93, '正在生成 HEX 固件...');
    onLog(`[93%] 正在生成 ${stem}.hex ...`);
    const objcopyRes = await spawnAsync(
      toolchain.objcopyExe,
      ['-O', 'ihex', `${stem}.elf`, `${stem}.hex`],
      {
        cwd: projectRoot,
        env,
        cancelToken,
        onLine: (line) => {
          if (line.trim()) onLog(line);
        },
      }
    );
    if (objcopyRes.code !== 0) {
      throw new Error(`objcopy 生成 HEX 失败 (exit ${objcopyRes.code})`);
    }
  }

  // Size
  report(96, '统计 Flash / RAM 占用...');
  const sizeRes = await spawnAsync(toolchain.sizeExe, [`${stem}.elf`], {
    cwd: projectRoot,
    env,
    cancelToken,
    onLine: (line) => {
      if (line.trim()) onLog(line);
    },
  });
  const rawSizeInfo = parseArmSize(sizeRes.stdout);
  const memTotals = parseLinkerMemory(linkerScriptPath);
  const sizeInfo = rawSizeInfo
    ? {
        ...rawSizeInfo,
        flashTotal: memTotals.flashTotal,
        ramTotal: memTotals.ramTotal,
        flashPct: (rawSizeInfo.flashBytes / memTotals.flashTotal) * 100,
        ramPct: (rawSizeInfo.ramBytes / memTotals.ramTotal) * 100,
      }
    : null;

  // Verify startup vectors & Flash base
  report(98, `校验 ${profile.label} 启动向量表与 Flash 地址...`);
  const hexAbs = path.join(projectRoot, `${stem}.hex`);
  verifyArmHex(hexAbs, profile);
  cache.commit();

  let summary = `${stem}.hex`;
  if (sizeInfo) {
    const fBar = formatMemBar(sizeInfo.flashBytes, sizeInfo.flashTotal);
    const rBar = formatMemBar(sizeInfo.ramBytes, sizeInfo.ramTotal);
    summary = `Flash ${formatKB(sizeInfo.flashBytes)} (${fBar.pctStr}) / RAM ${formatKB(sizeInfo.ramBytes)} (${rBar.pctStr})`;
    onLog(`[100%] ${profile.label} 编译完成: ${stem}.hex`);
    onLog(`       Flash: ${formatKB(sizeInfo.flashBytes).padStart(8)} / ${formatKB(sizeInfo.flashTotal).padStart(9)} (${fBar.pctStr.padStart(5)}) ${fBar.bar}`);
    onLog(`       RAM:   ${formatKB(sizeInfo.ramBytes).padStart(8)} / ${formatKB(sizeInfo.ramTotal).padStart(9)} (${rBar.pctStr.padStart(5)}) ${rBar.bar}`);
  } else {
    onLog(`[100%] ${profile.label} 编译完成: ${stem}.hex`);
  }

  report(100, `编译完成 (${summary})`);

  return {
    core: profile.id,
    hexRel: `${stem}.hex`,
    hexPath: hexAbs,
    elfPath: path.join(projectRoot, `${stem}.elf`),
    sizeInfo,
    diagnostics,
    stats: { total, compiled: dirtyCount, reused: cache.reused, linked: !cache.skipLink },
  };
}

async function runBuild(options) {
  const core = options.core || 'cm7_0';
  if (core !== 'dual') {
    return runBuildSingleCore({ ...options, core });
  }
  const onProgress = options.onProgress || (() => {});
  const dualIndex = { entries: new Map() };
  const res0 = await runBuildSingleCore({
    ...options,
    dualIndex,
    core: 'cm7_0',
    onProgress: ({ percent, message }) =>
      onProgress({ percent: Math.round(percent * 0.5), message: `[CM7_0] ${message}` }),
  });
  const res1 = await runBuildSingleCore({
    ...options,
    dualIndex,
    core: 'cm7_1',
    onProgress: ({ percent, message }) =>
      onProgress({ percent: 50 + Math.round(percent * 0.5), message: `[CM7_1] ${message}` }),
  });
  return {
    core: 'dual',
    cm7_0: res0,
    cm7_1: res1,
    hexPath: res0.hexPath,
    elfPath: res0.elfPath,
    sizeInfo: res0.sizeInfo,
    diagnostics: [...(res0.diagnostics || []), ...(res1.diagnostics || [])],
  };
}

function classifyOpenOcdError(logText, dapSerial) {
  if (/unable to find.*cmsis.dap|no cmsis.dap|could not find.*cmsis.dap/i.test(logText)) {
    return dapSerial
      ? `未找到指定的逐飞 CMSIS-DAP（${dapSerial}），请检查 USB 数据线和下载器。`
      : '未找到逐飞 CMSIS-DAP 下载器，请检查 USB 数据线和下载器驱动。';
  }
  if (/cannot read IDR|Error connecting DP/i.test(logText)) {
    return '无法通过 SWD 连接芯片，请检查核心板供电和 SWD 排线。';
  }
  if (/Unexpected device/i.test(logText)) {
    return '目标芯片 ID 校验失败（期望 CYT4BB7: 0x210107），已中止写入。';
  }
  return null;
}

const CHECK_STAGE_LABELS = {
  30: '正在连接 CMSIS-DAP...',
  60: '正在通过 SWD 握手...',
  80: '正在校验 CYT4BB7 芯片 ID...',
  100: '下载器与芯片连接正常',
};

const FLASH_STAGE_LABELS = {
  52: '正在连接 CMSIS-DAP 与初始化 SWD...',
  58: '正在校验 CYT4BB7 芯片 ID...',
  62: '正在备份当前 M0+ 启动区...',
  67: '正在备份当前 M7 固件区...',
  72: '正在校验 M0+ 引导区...',
  76: '正在擦除并写入应用 Flash...',
  90: '正在回读校验应用固件...',
  93: '正在写入并校验 M0+ 启动引导...',
  97: '校验通过，正在复位并运行...',
  100: '下载并校验完成',
};

async function runCm4OpenOcd({ projectRoot, toolchain, dapSerial, swdSpeedKHz,
  onProgress, onLog, cancelToken, backupBeforeFlash }, image) {
  const speed = Math.max(100, Math.min(4000, Math.round(Number(swdSpeedKHz) || 2000)));
  const serial = dapSerial.trim();
  if (serial && !/^[\w.-]+$/.test(serial)) throw new Error('下载器序列号格式无效。');
  const cmds = cm4Commands(image, backupBeforeFlash);
  onProgress({ percent: 55, message: '检查 CYT2BL3 芯片 ID (EA02)' });
  const args = [
    '-s', toolchain.openocdScriptsDir,
    '-c', 'gdb_port disabled; tcl_port disabled; telnet_port disabled',
    '-f', 'interface/cmsis-dap.cfg',
    '-c', `transport select swd; adapter speed ${speed}` + (serial ? '; adapter serial ' + serial : ''),
    '-f', cm4Target, '-c', cmds.join('; '),
  ];
  const lines = [];
  const result = await spawnAsync(toolchain.openocdExe, args, {
    cwd: projectRoot, env: makeChildEnv(path.dirname(toolchain.openocdExe)), cancelToken,
    onLine(line) {
      lines.push(line);
      if (line.trim()) onLog(line);
      if (image && /wrote \d+ bytes/i.test(line)) onProgress({ percent: 90, message: '回读校验 CM4 固件' });
    },
  });
  const logPath = path.join(projectRoot, 'build-gcc-cm4', 'openocd.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const log = lines.join('\n');
  fs.writeFileSync(logPath, log);
  if (result.code !== 0) {
    if (/Unexpected device/i.test(log)) throw new Error('芯片 ID 不匹配，预期 CYT2BL3 EA02，已中止。');
    if (/Missing CYT2BL3/i.test(log)) throw new Error('未找到有效的 CYT2BL3 CM0+ 引导，已停止下载。');
    throw new Error(classifyOpenOcdError(log, serial) || `CYT2BL3 操作失败，详见 ${logPath}`);
  }
  onProgress({ percent: 100, message: image ? 'CM4 已下载并校验' : 'CYT2BL3 检测通过' });
  return { logPath };
}

/**
 * Check CMSIS-DAP & CYT4BB7 chip connection without modifying Flash.
 */
async function runCheck({
  projectRoot,
  core,
  toolchain,
  dapSerial = '',
  swdSpeedKHz = 2000,
  onProgress = () => {},
  onLog = () => {},
  cancelToken,
}) {
  const report = (percent, message) => {
    const p = Math.max(0, Math.min(100, Math.round(percent)));
    onProgress({ percent: p, message });
  };

  if (core === 'cm4') {
    return runCm4OpenOcd({ projectRoot, toolchain, dapSerial, swdSpeedKHz, onLog, onProgress, cancelToken });
  }
  const swdSpeed = Math.max(100, Math.min(4000, Math.round(Number(swdSpeedKHz) || 2000)));
  report(10, '准备检测 CMSIS-DAP 与芯片连接...');
  onLog(`=== 检测连接 [CYT4BB7 SWD ${swdSpeed} kHz] ===`);
  onLog(`工具目录: ${toolchain.root}`);

  const buildAbs = path.join(projectRoot, 'build-gcc');
  fs.mkdirSync(buildAbs, { recursive: true });

  const adapterCfg = dapSerial.trim()
    ? `transport select swd; adapter speed ${swdSpeed}; adapter serial ${dapSerial.trim()}`
    : `transport select swd; adapter speed ${swdSpeed}`;

  const cmds = [
    'echo __SF_PCT__:30',
    `adapter speed ${swdSpeed}`,
    'init',
    'echo __SF_PCT__:60',
    'targets traveo2_4m.cpu.cm0',
    'reset init',
    'echo __SF_PCT__:80',
    'if {[mrw 0x40201400] != 0x210107} {error "Unexpected device"}',
    'echo "__SF_DIAG__:m0_reset=[format 0x%08x [mrw 0x10000004]]"',
    'echo "__SF_DIAG__:hfclk1=[format 0x%08x [mrw 0x40261244]]"',
    'reset run',
    'sleep 500',
    'catch { targets traveo2_4m.cpu.cm70; halt; reg pc; echo "__SF_DIAG__:hfclk0_run=[format 0x%08x [mrw 0x40261240]]"; echo "__SF_DIAG__:hfclk1_run=[format 0x%08x [mrw 0x40261244]]"; echo "__SF_DIAG__:hfclk2_run=[format 0x%08x [mrw 0x40261248]]"; resume }',
    'echo __SF_PCT__:100',
    'shutdown',
  ];

  const args = [
    '-s',
    toolchain.openocdScriptsDir.replaceAll('\\', '/'),
    '-c',
    'gdb_port disabled; tcl_port disabled; telnet_port disabled',
    '-f',
    'interface/cmsis-dap.cfg',
    '-c',
    adapterCfg,
    '-f',
    'target/traveo2_4m.cfg',
    '-c',
    cmds.join('; '),
  ];

  const rawLines = [];
  const diagInfo = { m0Reset: null, isCm0BootHex: false, hfclk0Run: null, hfclk1Run: null, hfclk2Run: null, cm7Pc: null };
  const res = await spawnAsync(toolchain.openocdExe, args, {
    cwd: projectRoot,
    env: makeChildEnv(path.dirname(toolchain.openocdExe)),
    cancelToken,
    onLine: (line) => {
      rawLines.push(line);
      const pm = line.match(/__SF_PCT__:(\d+)/);
      if (pm) {
        const pct = parseInt(pm[1], 10);
        const msg = CHECK_STAGE_LABELS[pct] || `进度 ${pct}%`;
        report(pct, msg);
        onLog(`[${pct}%] ${msg}`);
        return;
      }
      const dm = line.match(/__SF_DIAG__:(\w+)=(0x[0-9a-fA-F]+)/);
      if (dm) {
        if (dm[1] === 'm0_reset') {
          diagInfo.m0Reset = dm[2].toLowerCase();
          diagInfo.isCm0BootHex = diagInfo.m0Reset === '0x100000c5';
        } else if (dm[1] === 'hfclk0_run') {
          diagInfo.hfclk0Run = dm[2].toLowerCase();
        } else if (dm[1] === 'hfclk1_run') {
          diagInfo.hfclk1Run = dm[2].toLowerCase();
        } else if (dm[1] === 'hfclk2_run') {
          diagInfo.hfclk2Run = dm[2].toLowerCase();
        }
        onLog(`[诊断] ${dm[1]} = ${dm[2]}`);
        return;
      }
      const pcMatch = line.match(/pc\s*\(\/32\):\s*(0x[0-9a-fA-F]+)/i);
      if (pcMatch) {
        diagInfo.cm7Pc = pcMatch[1].toLowerCase();
      }
      if (line.trim()) {
        onLog(line);
      }
    },
  });

  const fullLog = rawLines.join('\n');
  fs.writeFileSync(path.join(buildAbs, 'openocd.log'), fullLog, 'utf8');

  if (res.code !== 0) {
    const friendly = classifyOpenOcdError(fullLog, dapSerial.trim());
    throw new Error(
      friendly || `连接检测失败 (exit ${res.code})，详见 ${path.join(buildAbs, 'openocd.log')}`
    );
  }

  report(100, '下载器与 CYT4BB7 芯片连接正常');
  onLog(
    `[100%] 检测通过：CYT4BB7 连接正常 | M0+入口=${diagInfo.m0Reset || '未知'} | CM7_PC=${diagInfo.cm7Pc || '未知'} | HF0=${diagInfo.hfclk0Run || '未知'} | HF1=${diagInfo.hfclk1Run || '未知'} | HF2=${diagInfo.hfclk2Run || '未知'}`
  );
  return { diagInfo };
}

/**
 * Full safe Flash pipeline with real-time 0% -> 100% progress:
 *   0% -> 45% : Rebuild latest HEX
 *  45% -> 50% : HEX bounds check + SHA256 verification of M0+ boot files
 *  50% -> 100%: OpenOCD connect -> Chip ID -> Backup M0+/M7 -> Verify M0+ -> Write CM7_0 -> Verify -> Reset run
 */
async function runFlash({
  mode = 'FLASH',
  reuseSdk = true,
  core = 'cm7_0',
  projectRoot,
  toolchain,
  dapSerial = '',
  concurrency = 6,
  swdSpeedKHz = 2000,
  backupBeforeFlash = false,
  autoSyncCppProperties = true,
  sourceDiscovery = 'auto',
  onProgress = () => {},
  onLog = () => {},
  cancelToken,
}) {
  if (!['FLASH', 'RESTORE_AND_FLASH', 'INSTALL_CM0_BOOT_AND_FLASH'].includes(mode)) {
    throw new Error(`不支持的烧录模式: ${mode}`);
  }

  const report = (percent, message) => {
    const p = Math.max(0, Math.min(100, Math.round(percent)));
    onProgress({ percent: p, message });
  };

  if (mode !== 'FLASH' && core !== 'cm7_0') throw new Error('高级引导操作仅适用于 CYT4BB7 CM7_0。');
  const serial = (dapSerial || '').trim();
  const restore = mode === 'RESTORE_AND_FLASH';
  const installCm0Boot = mode === 'INSTALL_CM0_BOOT_AND_FLASH';
  const doBackup = Boolean(backupBeforeFlash || restore || installCm0Boot);
  const swdSpeed = Math.max(100, Math.min(4000, Math.round(Number(swdSpeedKHz) || 2000)));
  const coreLabel = core === 'dual' ? '双核 CM7_0+CM7_1' : CORE_PROFILES[core]?.label;

  onLog(`=== 下载开始 [核: ${coreLabel} | 模式: ${mode} | SWD: ${swdSpeed} kHz | 烧前备份: ${doBackup ? '开' : '关'}] ===`);

  // Optional Windows serial pre-check when user explicitly locks a serial number
  if (process.platform === 'win32' && serial) {
    report(1, `检查指定下载器 (${serial})...`);
    const dev = cp.spawnSync('pnputil.exe', ['/enum-devices', '/connected'], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    if (dev.status === 0 && /USB\\VID_/i.test(dev.stdout) && !dev.stdout.includes(serial)) {
      throw new Error(
        `下载已停止：Windows 未识别到指定的逐飞 CMSIS-DAP（${serial}）。请重新连接 USB 数据线或在插件设置中清空 dapSerial。未写入开发板。`
      );
    }
  }

  // Phase 1: Rebuild latest firmware (0% -> 45%)
  const buildResult = await runBuild({
    reuseSdk,
    projectRoot,
    toolchain,
    core,
    concurrency,
    autoSyncCppProperties,
    sourceDiscovery,
    cancelToken,
    onLog,
    onProgress: ({ percent, message }) => {
      const mapped = Math.round(percent * 0.45);
      report(mapped, `编译: ${message}`);
    },
  });

  // Phase 2: HEX & Boot Image Integrity Verification (46% -> 50%)
  report(47, '校验 HEX 格式与地址范围...');
  const flashImages = [];
  if (core === 'dual') {
    const hi0 = verifyArmHex(buildResult.cm7_0.hexPath, CORE_PROFILES.cm7_0);
    const hi1 = verifyArmHex(buildResult.cm7_1.hexPath, CORE_PROFILES.cm7_1);
    flashImages.push({ rel: buildResult.cm7_0.hexRel, profile: CORE_PROFILES.cm7_0, hi: hi0 });
    flashImages.push({ rel: buildResult.cm7_1.hexRel, profile: CORE_PROFILES.cm7_1, hi: hi1 });
    onLog(`[48%] 双核 HEX 校验通过（CM7_0 至 0x${hi0.toString(16)}，CM7_1 至 0x${hi1.toString(16)}）`);
  } else {
    const prof = CORE_PROFILES[core] || CORE_PROFILES.cm7_0;
    const hi = verifyArmHex(buildResult.hexPath, prof);
    flashImages.push({ rel: buildResult.hexRel, profile: prof, hi });
    onLog(`[48%] ${prof.label} HEX 校验通过（结束地址 0x${hi.toString(16)}）`);
  }

  if (core === 'cm4') {
    const res = await runCm4OpenOcd({
      projectRoot, toolchain, dapSerial, swdSpeedKHz, onLog, onProgress, cancelToken, backupBeforeFlash,
    }, buildResult.hexRel);
    return { ...buildResult, ...res };
  }
  fs.mkdirSync(path.join(projectRoot, 'build-gcc'), { recursive: true });
  report(49, '校验 M0+ 引导镜像完整性...');
  if (!fs.existsSync(toolchain.p7BackupBootPath)) {
    throw new Error(`缺少原始启动备份文件: ${toolchain.p7BackupBootPath}`);
  }
  const bootBackup = fs.readFileSync(toolchain.p7BackupBootPath);
  if (crypto.createHash('sha256').update(bootBackup).digest('hex') !== EXPECTED_BOOT_BACKUP_SHA256) {
    throw new Error('P7_backup/boot_before.bin SHA256 校验不匹配，已中止下载');
  }
  const bootRel = 'build-gcc/original_m0.bin';
  fs.writeFileSync(path.join(projectRoot, bootRel), bootBackup);

  const stamp = `build-gcc/backup_${Date.now()}`;
  const cmds = [
    'echo __SF_PCT__:52',
    `adapter speed ${swdSpeed}`,
    'init',
    'targets traveo2_4m.cpu.cm0',
    'reset init',
    'echo __SF_PCT__:58',
    'if {[mrw 0x40201400] != 0x210107} {error "Unexpected device"}',
  ];

  if (doBackup) {
    cmds.push('echo __SF_PCT__:62');
    cmds.push(`dump_image ${stamp}_m0.bin 0x10000000 32768`);
    cmds.push('echo __SF_PCT__:67');
    for (const { profile, hi } of flashImages) {
      const size = Math.ceil((hi - profile.flashStart) / 32768) * 32768;
      cmds.push(`dump_image ${stamp}_${profile.id}.bin 0x${profile.flashStart.toString(16)} ${size}`);
    }
  }

  if (!fs.existsSync(toolchain.cm0BootHexPath)) {
    throw new Error(`缺少 M0+ 引导固件: ${toolchain.cm0BootHexPath}`);
  }
  const loader = fs.readFileSync(toolchain.cm0BootHexPath);
  if (crypto.createHash('sha256').update(loader).digest('hex') !== EXPECTED_CM0_BOOT_SHA256) {
    throw new Error('Seekfree_GCC/cm0_boot.hex SHA256 校验不匹配，已中止下载');
  }
  fs.writeFileSync(path.join(projectRoot, 'build-gcc/cm0_boot.hex'), loader);

  cmds.push('echo "__SF_DIAG__:m0_reset=[format 0x%08x [mrw 0x10000004]]"');
  cmds.push('echo __SF_PCT__:72');
  if (restore) {
    if (fs.existsSync(toolchain.p7OriginalHexPath)) {
      fs.copyFileSync(toolchain.p7OriginalHexPath, path.join(projectRoot, 'build-gcc/p7_original.hex'));
      cmds.push(
        `if {[mrw 0x10000004] == 0x100000c5} {verify_image build-gcc/cm0_boot.hex} elseif {[mrw 0x10000004] == 0x10000041} {verify_image build-gcc/p7_original.hex} else {verify_image ${bootRel} 0x10000000 bin}`
      );
    } else {
      cmds.push(
        `if {[mrw 0x10000004] == 0x100000c5} {verify_image build-gcc/cm0_boot.hex} else {verify_image ${bootRel} 0x10000000 bin}`
      );
    }
  } else {
    cmds.push(
      `if {[mrw 0x10000004] == 0x100000c5} {verify_image build-gcc/cm0_boot.hex} else {verify_image ${bootRel} 0x10000000 bin}`
    );
  }

  cmds.push('echo __SF_PCT__:76');
  for (const img of flashImages) {
    cmds.push(`flash write_image erase ${img.rel}`);
  }
  cmds.push('echo __SF_PCT__:90');
  for (const img of flashImages) {
    cmds.push(`verify_image ${img.rel}`);
  }

  if (restore) {
    cmds.push('echo __SF_PCT__:93');
    cmds.push(`flash write_image erase ${bootRel} 0x10000000 bin`);
    cmds.push(`verify_image ${bootRel} 0x10000000 bin`);
  } else if (installCm0Boot) {
    cmds.push('echo __SF_PCT__:93');
    cmds.push('flash write_image erase build-gcc/cm0_boot.hex');
    cmds.push('verify_image build-gcc/cm0_boot.hex');
  }

  cmds.push('echo __SF_PCT__:97');
  cmds.push('reset run');
  cmds.push('sleep 350');
  cmds.push('echo __SF_PCT__:100');
  cmds.push('shutdown');

  const adapterCfg = serial
    ? `transport select swd; adapter speed ${swdSpeed}; adapter serial ${serial}`
    : `transport select swd; adapter speed ${swdSpeed}`;

  const args = [
    '-s',
    toolchain.openocdScriptsDir.replaceAll('\\', '/'),
    '-c',
    'gdb_port disabled; tcl_port disabled; telnet_port disabled',
    '-f',
    'interface/cmsis-dap.cfg',
    '-c',
    adapterCfg,
    '-f',
    'target/traveo2_4m.cfg',
    '-c',
    cmds.join('; '),
  ];

  // Phase 3: OpenOCD Flashing (50% -> 100%)
  report(50, '正在启动 OpenOCD...');
  const rawLines = [];
  let writeTickTimer = null;
  let writeTickPct = 76;
  let flashWritten = false;
  let detectedM0Reset = null;

  const stopWriteTick = () => {
    if (writeTickTimer) {
      clearInterval(writeTickTimer);
      writeTickTimer = null;
    }
  };

  let res;
  try {
    res = await spawnAsync(toolchain.openocdExe, args, {
      cwd: projectRoot,
      env: makeChildEnv(path.dirname(toolchain.openocdExe)),
      cancelToken,
      onLine: (line) => {
        rawLines.push(line);
        const pm = line.match(/__SF_PCT__:(\d+)/);
        if (pm) {
          const pct = parseInt(pm[1], 10);
          const msg = FLASH_STAGE_LABELS[pct] || `进度 ${pct}%`;
          if (pct === 76) {
            writeTickPct = 76;
            stopWriteTick();
            writeTickTimer = setInterval(() => {
              if (writeTickPct < 87) {
                writeTickPct += 1;
                report(writeTickPct, `正在擦除并写入 ${coreLabel} Flash...`);
              }
            }, 350);
          } else if (pct >= 88) {
            flashWritten = true;
            stopWriteTick();
          }
          report(pct, msg);
          onLog(`[${pct}%] ${msg}`);
          return;
        }
        const dm = line.match(/__SF_DIAG__:m0_reset=(0x[0-9a-fA-F]+)/);
        if (dm) {
          detectedM0Reset = dm[1].toLowerCase();
          return;
        }
        const eraseMatch = line.match(/\[\s*(\d+)%\].*\[\s*Erasing\s*\]/i);
        if (eraseMatch && !flashWritten) {
          stopWriteTick();
          const ep = parseInt(eraseMatch[1], 10);
          report(76 + Math.round(ep * 0.04), `正在擦除 Flash (${ep}%)...`);
          return;
        }
        const progMatch = line.match(/\[\s*(\d+)%\].*\[\s*Programming\s*\]/i);
        if (progMatch && !flashWritten) {
          stopWriteTick();
          const pp = parseInt(progMatch[1], 10);
          report(80 + Math.round(pp * 0.08), `正在写入 Flash (${pp}%)...`);
          return;
        }
        if (/wrote \d+ bytes from file/i.test(line)) {
          flashWritten = true;
          stopWriteTick();
          report(88, 'Flash 写入完成，准备回读校验...');
        } else if (flashWritten && /verified \d+ bytes/i.test(line)) {
          report(95, '回读校验一致');
        }
        if (line.trim()) {
          onLog(line);
        }
      },
    });
  } finally {
    stopWriteTick();
  }

  const fullLog = rawLines.join('\n');
  const logPath = path.join(projectRoot, 'build-gcc', 'openocd.log');
  fs.writeFileSync(logPath, fullLog, 'utf8');

  if (res.code !== 0) {
    const friendly = classifyOpenOcdError(fullLog, serial);
    const err = new Error(friendly || `下载任务未完成 (exit ${res.code})，详见 ${logPath}`);
    err.diagnostics = buildResult.diagnostics;
    throw err;
  }

  report(100, '下载并校验完成 (100%)');
  onLog('[100%] 下载成功，芯片已复位运行。');

  return {
    ...buildResult,
    logPath,
    needsCm0BootHex: !installCm0Boot && detectedM0Reset && detectedM0Reset !== '0x100000c5',
  };
}

module.exports = {
  spawnAsync,
  syncCppProperties,
  CancelledError,
  runBuild,
  runFlash,
  runCheck,
  formatKB,
};
