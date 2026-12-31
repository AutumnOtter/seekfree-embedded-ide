'use strict';

const fs = require('fs');
const path = require('path');
const { parseGccLine } = require('./diagnostics');
const { verifyTc264Hex, verifyTc387Hex } = require('./hex');
const { planBuild } = require('./buildCache');
const { CancelledError, spawnAsync: spawnSimple, syncCppProperties } = require('./runner');

function findLatestMatchingDir(parentDir, prefix) {
  if (!fs.existsSync(parentDir)) return null;
  try {
    const dirs = fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.toLowerCase().startsWith(prefix.toLowerCase()))
      .map((d) => d.name)
      .sort()
      .reverse();
    return dirs.length > 0 ? path.join(parentDir, dirs[0]) : null;
  } catch {
    return null;
  }
}

function findBundledGnucLsl(adsRoot, chipVariant) {
  // chipVariant: TC26B, TC37A or TC38A
  const repoDir = path.join(adsRoot, 'build_system', 'bundled-artefacts-repo', 'project-initializer');
  if (!fs.existsSync(repoDir)) return null;
  const familyPrefix = chipVariant.startsWith('TC3') ? 'tricore-tc3xx' : 'tricore-tc2xx';
  const famDir = path.join(repoDir, familyPrefix);
  if (!fs.existsSync(famDir)) return null;
  try {
    const versions = fs.readdirSync(famDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse();
    for (const v of versions) {
      const candidate = path.join(famDir, v, 'Linker_conf', 'GnuC', chipVariant, 'Lcf_Gnuc_Tricore_Tc.lsl');
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    // ignore
  }
  return null;
}

function inspectAurixRoot(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir)) return null;
  const root = path.resolve(rootDir);
  const toolsDir = path.join(root, 'tools');
  const compilersDir = path.join(toolsDir, 'Compilers');

  const gccDir = findLatestMatchingDir(compilersDir, 'tricore-gcc');
  const gccBinDir = gccDir ? path.join(gccDir, 'bin') : null;
  const gccExe = gccBinDir ? path.join(gccBinDir, 'tricore-elf-gcc.exe') : null;
  const objcopyExe = gccBinDir ? path.join(gccBinDir, 'tricore-elf-objcopy.exe') : null;
  const sizeExe = gccBinDir ? path.join(gccBinDir, 'tricore-elf-size.exe') : null;
  const flasherDir = findLatestMatchingDir(toolsDir, 'AurixFlasherSoftwareTool');
  const flasherExe = flasherDir ? path.join(flasherDir, 'AURIXFlasher.exe') : null;

  if (!gccExe || !fs.existsSync(gccExe) || !fs.existsSync(objcopyExe)) {
    return null;
  }
  return {
    root,
    gccBinDir,
    gccExe,
    objcopyExe,
    sizeExe,
    flasherExe: flasherExe && fs.existsSync(flasherExe) ? flasherExe : null,
  };
}

function resolveAurixToolchain({ configuredRoot } = {}) {
  const candidates = [];
  if (configuredRoot && configuredRoot.trim()) {
    candidates.push({ dir: configuredRoot.trim(), source: '插件设置 (seekfree.aurixStudioRoot)' });
  }
  for (const base of ['C:\\Infineon', 'D:\\Infineon', 'D:\\environment parameter']) {
    const found = findLatestMatchingDir(base, 'AURIX-Studio');
    if (found) {
      candidates.push({ dir: found, source: '本机 AURIX Studio 自动发现' });
    }
  }
  for (const item of candidates) {
    const info = inspectAurixRoot(item.dir);
    if (info) {
      return { ...info, source: item.source };
    }
  }
  return null;
}

const AURIX_TARGETS = {
  tc38: { cpu: 'tc38x', label: 'TC387', archFlag: '-mcpu=tc38xx', variant: 'TC38A' },
  tc26: { cpu: 'tc26xb', label: 'TC264', archFlag: '-mcpu=tc26xx', variant: 'TC26B' },
  tc37: { cpu: 'tc37x', label: 'TC377', archFlag: '-mcpu=tc37xx', variant: 'TC37A' },
};

function detectAurixCpu(projectRoot) {
  const cprojPath = path.join(projectRoot, '.cproject');
  const illdDir = path.join(projectRoot, 'libraries', 'infineon_libraries', 'iLLD');
  const cpus = new Set();
  try {
    if (fs.existsSync(cprojPath)) {
      const xml = fs.readFileSync(cprojPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
      for (const [tag] of xml.matchAll(/<option\b[^>]*>/gi)) {
        if (!/\bsuperClass\s*=\s*["']com\.tasking\.ctc\.cpu["']/i.test(tag)) continue;
        const raw = tag.match(/\bvalue\s*=\s*["']([^"']+)["']/i)?.[1];
        if (raw) cpus.add(raw.trim().toLowerCase());
      }
    }
    if (fs.existsSync(illdDir)) {
      for (const entry of fs.readdirSync(illdDir, { withFileTypes: true })) {
        if (entry.isDirectory() && /^TC\d/i.test(entry.name)) cpus.add(entry.name.toLowerCase());
      }
    }
  } catch {
    return { cpu: 'unknown', label: '工程信息读取失败' };
  }

  const families = new Set([...cpus].map((name) => name.slice(0, 4)));
  if (families.size === 1) {
    const target = AURIX_TARGETS[[...families][0]];
    if (target) return target;
  }
  const cpu = [...cpus].join(' / ') || 'unknown';
  return { cpu, label: families.size > 1 ? '芯片配置冲突' : `未支持 ${cpu.toUpperCase()}` };
}

function walkAurixProject(projectRoot, variant) {
  const cFiles = [];
  const incDirs = new Set();
  const libFiles = [];
  const roots = ['libraries', 'user', 'code'];
  const skipCompilerFiles = new Set([
    'compilertasking.c',
    'compilerghs.c',
    'compilerdcc.c',
    'compilerdiab.c',
    'compilerarm.c',
  ]);

  // Check if Eray register header exists (some older Seekfree TC264 libraries omit IfxEray_regdef.h)
  const hasErayRegdef = fs.existsSync(path.join(projectRoot,
    'libraries/infineon_libraries/Infra/Sfr', variant, '_Reg/IfxEray_regdef.h'));

  for (const r of roots) {
    const absStart = path.join(projectRoot, r);
    if (!fs.existsSync(absStart)) continue;
    const stack = [absStart];
    while (stack.length > 0) {
      const cur = stack.pop();
      incDirs.add(path.relative(projectRoot, cur).replaceAll('\\', '/'));
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const low = entry.name.toLowerCase();
        if (
          entry.name.startsWith('.') ||
          low === 'doc' ||
          low === 'debug' ||
          low === 'release' ||
          low.startsWith('build-')
        ) {
          continue;
        }
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          if (!hasErayRegdef && low === 'eray') continue;
          stack.push(full);
        } else if (entry.isFile()) {
          const rel = path.relative(projectRoot, full).replaceAll('\\', '/');
          if (low.endsWith('.c')) {
            if (skipCompilerFiles.has(low)) continue;
            if (!hasErayRegdef && low.startsWith('ifxeray')) continue;
            cFiles.push(rel);
          } else if (low.endsWith('.a')) {
            libFiles.push(rel);
          }
        }
      }
    }
  }
  cFiles.sort();
  libFiles.sort();
  return { cFiles, incDirs: [...incDirs].sort(), libFiles };
}

// Translate Seekfree's TASKING placement directives to the input sections
// used by the ADS GNU scripts. Keep the original line numbers for diagnostics.
function translateSections(text, variant) {
  return text.replace(/^[ \t]*#[ \t]*pragma[ \t]+section[ \t]+all\b([^\r\n]*)/gm, (line, arg) => {
    if (/^\s*restore\b/.test(arg)) return '#pragma section';
    const match = arg.match(/^\s*"cpu([0-3])_(dsram|psram)"/);
    if (!match) return '// ' + line;
    const [, cpu, region] = match;
    if (variant === 'TC26B' && Number(cpu) > 1) throw new Error('TC264 不支持指定的 CPU' + cpu);
    return region === 'dsram' ? '#pragma section ".data_cpu' + cpu + '" aw'
      : '#pragma section ".cpu' + cpu + '_psram" ax';
  });
}

async function runAurixBuild({
  projectRoot,
  debugBuild = false,
  aurixToolchain,
  concurrency = 6,
  forceRebuild = false,
  autoSyncCppProperties = true,
  reuseSdk = true,
  onProgress = () => {},
  onLog = () => {},
  cancelToken,
}) {
  const { cpu, label, archFlag, variant } = detectAurixCpu(projectRoot);
  if (!archFlag) {
    throw new Error(`无法确定受支持的 AURIX 目标（${cpu}），已停止构建。请核对 .cproject 和 iLLD 芯片目录。`);
  }
  const report = (p, msg) => onProgress({ percent: Math.max(0, Math.min(100, Math.round(p))), message: msg });

  report(0, `初始化 AURIX ${label} (TriCore GCC) 构建环境...`);
  onLog(`=== 编译开始 [AURIX ${label} (${cpu}) | TriCore GCC 11] ===`);
  onLog(`工程目录: ${projectRoot}`);
  onLog(`工具目录: ${aurixToolchain.root} (${aurixToolchain.source})`);

  // Debug symbols must resolve to this checkout, even with an identical SDK elsewhere.
  if (debugBuild) {
    reuseSdk = false;
    onLog('[调试构建] -Og -g3，保留工程路径，仅生成文件，不连接开发板。');
  }
  const buildRel = debugBuild ? 'build-aurix/debug' : 'build-aurix';
  const buildAbs = path.join(projectRoot, buildRel);
  fs.mkdirSync(buildAbs, { recursive: true });

  // Locate GNU linker script: prefer project's Lcf_Gnuc_Tricore_Tc.lsl, else ADS bundled official GNU script
  let lslPath = path.join(projectRoot, 'Lcf_Gnuc_Tricore_Tc.lsl');
  if (!fs.existsSync(lslPath)) {
    lslPath = findBundledGnucLsl(aurixToolchain.root, variant);
  }
  if (!lslPath || !fs.existsSync(lslPath)) {
    throw new Error(`未找到 ${label} GNU 链接脚本 (Lcf_Gnuc_Tricore_Tc.lsl)`);
  }

  report(4, '扫描 AURIX 源文件与头文件目录...');
  const { cFiles, incDirs, libFiles } = walkAurixProject(projectRoot, variant);
  if (cFiles.length === 0) {
    throw new Error('未在工程中找到任何 .c 源文件');
  }

  const compatHeaderRel = `${buildRel}/sf_aurix_compat.h`;
  const compatHeaderContent = `#ifndef SF_AURIX_COMPAT_H
#define SF_AURIX_COMPAT_H
#ifndef IFX_INTERRUPT_INTERNAL
#define IFX_INTERRUPT_INTERNAL(isr, vectabNum, prio) \\
__asm__ (".ifndef .intr.entry.include                        \\n"\\
        ".altmacro                                           \\n"\\
        ".macro .int_entry.2 intEntryLabel, name             \\n"\\
        "\\t.pushsection .\\\\intEntryLabel,\\"ax\\",@progbits   \\n"\\
        "\\t__\\\\intEntryLabel :                              \\n"\\
        "\\t\\tsvlcx                                           \\n"\\
        "\\t\\tmovh.a  %a14, hi:\\\\name                        \\n"\\
        "\\t\\tlea     %a14, [%a14]lo:\\\\name                  \\n"\\
        "\\t\\tji      %a14                                    \\n"\\
        "\\t.popsection                                      \\n"\\
        ".endm                                               \\n"\\
        ".macro .int_entry.1 prio,vectabNum,u,name           \\n"\\
        "\\t.if (\\\\prio) != 0                                 \\n"\\
        "\\t\\t.int_entry.2 intvec_tc\\\\vectabNum\\\\u\\\\prio,(name) \\n"\\
        "\\t.endif                                            \\n"\\
        ".endm                                               \\n"\\
        ".macro .intr.entry name,vectabNum,prio              \\n"\\
        "\\t.int_entry.1 %(prio),%(vectabNum),_,name          \\n"\\
        ".endm                                               \\n"\\
        ".intr.entry.include:                                \\n"\\
        ".endif                                              \\n"\\
        ".intr.entry "#isr","#vectabNum","#prio               );\\
extern void __attribute__ ((interrupt_handler)) isr(void); \\
void isr (void)
#endif
#endif
`;
  const compatHeaderAbs = path.join(projectRoot, compatHeaderRel);
  if (!fs.existsSync(compatHeaderAbs) || fs.readFileSync(compatHeaderAbs, 'utf8') !== compatHeaderContent) {
    fs.writeFileSync(compatHeaderAbs, compatHeaderContent, 'utf8');
  }

  // Older Seekfree TC264 libraries redefine uint32 as `unsigned int` after Platform_Types.h defines it as `unsigned long`.
  // Shadow zf_common_typedef.h into build-aurix/compat_inc/ without modifying the user's source files.
  const compatIncRel = `${buildRel}/compat_inc`;
  const extraInc = [];
  const origTypedefPath = path.join(projectRoot, 'libraries', 'zf_common', 'zf_common_typedef.h');
  if (fs.existsSync(origTypedefPath)) {
    const tdRaw = fs.readFileSync(origTypedefPath, 'latin1');
    if (/typedef\s+unsigned\s+int\s+uint32\s*;/.test(tdRaw)) {
      const compatIncAbs = path.join(projectRoot, compatIncRel);
      fs.mkdirSync(compatIncAbs, { recursive: true });
      const tdPatched = tdRaw.replace(
        /^([ \t]*typedef\s+unsigned\s+(?:char|short\s+int|int|long\s+long)\s+uint(?:8|16|32|64)\s*;[^\r\n]*)/gm,
        '// [seekfree-gcc-compat] $1'
      );
      const tdOut = path.join(compatIncAbs, 'zf_common_typedef.h');
      if (!fs.existsSync(tdOut) || fs.readFileSync(tdOut, 'latin1') !== tdPatched) {
        fs.writeFileSync(tdOut, tdPatched, 'latin1');
      }
      extraInc.push('-include', `${compatIncRel}/zf_common_typedef.h`);
    }
  }

  // TC3xx's service-provider enum skips 1 (DMA). The GNU assembler
  // cannot evaluate the C cast/ternary from Seekfree's vector macros.
  const isrConfig = path.join(projectRoot, 'user/isr_config.h');
  if (variant !== 'TC26B' && fs.existsSync(isrConfig)) {
    const raw = fs.readFileSync(isrConfig, 'latin1');
    const vectors = raw.replace(
      /^([ \t]*#define[ \t]+\w+_VECTAB_NUM[ \t]+)\(int\)(\w+_SERVICE)\s*>\s*0\s*\?\s*\(int\)\2\s*-\s*1\s*:\s*\(int\)\2/gm,
      '$1SF_VECTOR($2)'
    );
    if (raw !== vectors) {
      const patched = [
        '#define SF_VECTOR_ID(x) SF_VECTOR_##x',
        '#define SF_VECTOR(x) SF_VECTOR_ID(x)',
        ...[0, 1, 2, 3].map((n) => '#define SF_VECTOR_IfxSrc_Tos_cpu' + n + ' ' + n),
        '#define SF_VECTOR_IfxSrc_Tos_dma 0',
        vectors,
      ].join('\n');
      const dest = path.join(buildAbs, 'sf_vectors.h');
      if (!fs.existsSync(dest) || fs.readFileSync(dest, 'latin1') !== patched) {
        fs.writeFileSync(dest, patched, 'latin1');
      }
      extraInc.push('-include', buildRel + '/sf_vectors.h');
    }
  }

  const opts = [
    archFlag,
    '-D__HIGHTEC__',
    '-std=gnu99',
    debugBuild ? '-Og' : '-O2',
    '-g3',
    '-fno-common',
    '-ffunction-sections',
    '-fdata-sections',
    '-fstrict-volatile-bitfields',
    '-Wno-unknown-pragmas',
    '-include',
    compatHeaderRel,
    ...extraInc,
    ...incDirs.map((d) => `-I${d}`),
  ];

  const objs = cFiles.map((f, i) => `${buildRel}/${i}_${path.basename(f, '.c')}.o`);
  const dbFile = path.join(buildAbs, 'compile_commands.json');
  const db = JSON.stringify(cFiles.map((src, i) => ({
    directory: projectRoot,
    file: path.resolve(projectRoot, src),
    arguments: [aurixToolchain.gccExe, ...opts, '-c', src, '-o', objs[i]],
  })));
  if (!fs.existsSync(dbFile) || fs.readFileSync(dbFile, 'utf8') !== db) fs.writeFileSync(dbFile, db);
  if (autoSyncCppProperties && !debugBuild) {
    syncCppProperties(projectRoot, aurixToolchain, incDirs, ['__HIGHTEC__'], label, buildRel);
  }
  const env = {
    ...process.env,
    PATH: aurixToolchain.gccBinDir + path.delimiter + (process.env.PATH || ''),
  };

  const stem = `${buildRel}/${label.toLowerCase()}_app`;
  const cache = planBuild({
    projectRoot, buildRel, stem, forceRebuild, reuseSdk, onLog,
    sources: cFiles, objects: objs, linkInputs: [lslPath, ...libFiles],
    signature: { cpu, opts, cFiles, libFiles, lslPath, gcc: aurixToolchain.gccExe, bmhdFix: 1, sectionMapping: 1 },
  });
  const { dirtyFlags } = cache;
  const dirtyCount = dirtyFlags.filter(Boolean).length;
  const total = cFiles.length;
  const diagnostics = [];
  const activeChildren = new Set();
  let nextIdx = 0;
  let completed = 0;
  let errors = 0;
  let lastLoggedPct = -10;

  if (dirtyCount === 0) {
    report(85, `全部 ${total} 个文件无改动，跳过编译`);
    onLog(`[85%] 增量检查：全部 ${total} 个文件均为最新，跳过编译。`);
  } else {
    report(6, `增量编译：需编译 ${dirtyCount}/${total} 个文件...`);
    onLog(`[6%] 正在编译 ${dirtyCount}/${total} 个文件（并发度 ${concurrency}）...`);
    const workers = Math.max(1, Math.min(concurrency, dirtyCount));
    await cache.runWorkers(
      Array.from({ length: workers }, async () => {
        while (nextIdx < total && errors < 5) {
          if (cancelToken && cancelToken.isCancellationRequested) throw new CancelledError();
          const j = nextIdx++;
          if (!dirtyFlags[j]) {
            completed++;
            continue;
          }
          const src = cFiles[j];
          const obj = objs[j];
          let compileSrc = src;
          const rawText = fs.readFileSync(path.join(projectRoot, src), 'latin1');
          const needsPragmaFix = /^[ \t]*#[ \t]*pragma[ \t]+section[ \t]+all\b/m.test(rawText);
          const needsBmhdFix = variant === 'TC26B' &&
            path.basename(src).toLowerCase() === 'ifxcpu_cstart0.c' &&
            /0x00000000u,\s*\/\*\s*STADBM/i.test(rawText) &&
            /0x791eb864u/i.test(rawText);
          if (needsPragmaFix || needsBmhdFix) {
            const compatDir = path.join(buildAbs, 'compat');
            fs.mkdirSync(compatDir, { recursive: true });
            const compatRel = `${buildRel}/compat/${j}_${path.basename(src)}`;
            let patched = rawText;
            if (needsPragmaFix) {
              patched = translateSections(patched, variant);
            }
            if (needsBmhdFix) {
              // TC26x BootROM requires valid uncached STADABM=0xA0000020 + matching IEEE CRC32
              patched = patched
                .replace(/0x00000000u,(\s*\/\*\s*STADBM)/gi, '0xa0000020u,$1')
                .replace(/0x791eb864u/gi, '0x5db996acu')
                .replace(/0x86e1479bu/gi, '0xa2466953u');
            }
            // The pragma/BMHD translation keeps line counts intact. Attribute
            // the translated code to its original source in the DWARF line table.
            if (debugBuild) {
              const directive = '#line 1 ' + JSON.stringify(src.replaceAll('\\', '/')) + '\n';
              patched = Buffer.from(directive, 'utf8').toString('latin1') + patched;
            }
            fs.writeFileSync(path.join(projectRoot, compatRel), patched, 'latin1');
            compileSrc = compatRel;
          }
          const res = await spawnSimple(
            aurixToolchain.gccExe,
            [...opts, ...(reuseSdk ? ['-fdebug-prefix-map=' + path.resolve(projectRoot) + '=.'] : []), '-MMD', '-MP', '-MF', obj + '.d', '-c', compileSrc, '-o', obj],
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
                const d = parseGccLine(line, projectRoot);
                if (d) {
                  if (d.file === path.resolve(projectRoot, compileSrc)) d.file = path.resolve(projectRoot, src);
                  if (d.file === path.join(buildAbs, 'sf_vectors.h') && d.line >= 7) {
                    d.file = isrConfig;
                    d.line -= 7;
                  }
                  diagnostics.push(d);
                }
                if (/\berror:/i.test(line)) onLog(line);
              },
            }
          );
          completed++;
          const pct = 6 + Math.round((completed / total) * 79);
          if (res.code !== 0) {
            errors++;
            onLog(`[错误] 编译失败: ${src} (exit ${res.code})`);
          } else {
            cache.compiled(j);
            report(pct, `编译 (${completed}/${total}) ${path.basename(src)}`);
            if (pct >= lastLoggedPct + 10 || completed === total) {
              lastLoggedPct = pct;
              onLog(`[${pct}%] 已处理 ${completed}/${total} (${path.basename(src)})`);
            }
          }
        }
      })
    );
  }

  if (cancelToken && cancelToken.isCancellationRequested) {
    for (const c of activeChildren) { try { c.kill(); } catch { /* ignore */ } }
    throw new CancelledError();
  }
  if (errors > 0) {
    const err = new Error(`AURIX ${label} 编译失败（共 ${errors} 个文件报错）`);
    err.diagnostics = diagnostics;
    throw err;
  }

  const elfAbs = path.join(projectRoot, `${stem}.elf`);
  const hexAbs = path.join(projectRoot, `${stem}.hex`);

  if (cache.skipLink) {
    report(95, 'ELF/HEX 均为最新，跳过链接');
    onLog('[95%] 增量检查：ELF 与 HEX 均为最新，跳过链接与转档。');
  } else {
    report(88, `正在链接生成 ${label} ELF...`);
    onLog(`[88%] 正在链接 ${stem}.elf ...`);
    const rspPath = path.join(buildAbs, 'link.rsp');
    fs.writeFileSync(rspPath, [...objs, ...libFiles].map((f) => `"${f}"`).join('\n') + '\n', 'utf8');

    const linkRes = await spawnSimple(
      aurixToolchain.gccExe,
      [
        archFlag,
        '-nocrt0',
        '-T',
        lslPath.replaceAll('\\', '/'),
        `-Wl,--gc-sections,-Map=${stem}.map`,
        `@${buildRel}/link.rsp`,
        '-lm',
        '-o',
        `${stem}.elf`,
      ],
      {
        cwd: projectRoot,
        env,
        cancelToken,
        onLine: (l) => { if (l.trim()) onLog(l); },
      }
    );
    if (linkRes.code !== 0) {
      const err = new Error(`AURIX ${label} 链接失败 (exit ${linkRes.code})`);
      err.diagnostics = diagnostics;
      throw err;
    }

    report(94, `正在生成 ${label} HEX 固件...`);
    const ocRes = await spawnSimple(
      aurixToolchain.objcopyExe,
      ['-O', 'ihex', ...(variant === 'TC26B' ? [] : ['-R', '.bmhd*']), `${stem}.elf`, `${stem}.hex`],
      { cwd: projectRoot, env, cancelToken, onLine: (l) => { if (l.trim()) onLog(l); } }
    );
    if (ocRes.code !== 0 || !fs.existsSync(hexAbs)) {
      throw new Error(`tricore-elf-objcopy 生成 HEX 失败 (exit ${ocRes.code})`);
    }

  }
  if (variant === 'TC26B') verifyTc264Hex(hexAbs);
  if (variant === 'TC38A') verifyTc387Hex(hexAbs);
  cache.commit();

  const hexKB = (fs.statSync(hexAbs).size / 1024).toFixed(1);
  report(100, `${label} 编译完成 (${hexKB} KB HEX)`);
  onLog(`[100%] AURIX ${label} 编译完成: ${stem}.hex (${hexKB} KB)`);

  if (debugBuild) onLog('[调试 ELF] ' + elfAbs);
  return {
    debugBuild,
    cpu,
    label,
    hexRel: `${stem}.hex`,
    hexPath: hexAbs,
    elfPath: elfAbs,
    diagnostics,
    stats: { total, compiled: dirtyCount, reused: cache.reused, linked: !cache.skipLink },
  };
}

async function runAurixFlash({
  autoSyncCppProperties = true,
  reuseSdk = true,
  projectRoot,
  aurixToolchain,
  concurrency = 6,
  onProgress = () => {},
  onLog = () => {},
  cancelToken,
}) {
  if (!aurixToolchain.flasherExe) {
    throw new Error('未找到 AURIXFlasher.exe，请检查 AURIX Development Studio 安装目录。');
  }
  const report = (p, msg) => onProgress({ percent: Math.max(0, Math.min(100, Math.round(p))), message: msg });
  const buildRes = await runAurixBuild({
    autoSyncCppProperties,
    reuseSdk,
    projectRoot,
    aurixToolchain,
    concurrency,
    cancelToken,
    onLog,
    onProgress: ({ percent, message }) => report(Math.round(percent * 0.45), `编译: ${message}`),
  });

  report(50, '正在启动 AURIXFlasher 连接芯片...');
  onLog('[50%] 正在调用 AURIXFlasher 烧录并校验（不写入 UCB）...');

  const res = await spawnSimple(
    aurixToolchain.flasherExe,
    ['-hex', buildRes.hexPath, '-erase', 'on', '-prog', 'on', '-ver', 'on', '-ucb', 'off', '-start', 'on'],
    {
      cwd: projectRoot,
      env: process.env,
      cancelToken,
      onLine: (line) => {
        if (line.trim()) onLog(line);
        if (/eras/i.test(line)) report(65, '正在擦除 AURIX Flash...');
        else if (/program/i.test(line)) report(78, '正在写入 AURIX Flash...');
        else if (/verif/i.test(line)) report(92, '正在回读校验 AURIX Flash...');
        else if (/start/i.test(line)) report(97, '校验通过，正在复位运行...');
      },
    }
  );
  if (res.code !== 0) {
    throw new Error(`AURIXFlasher 烧录失败 (exit ${res.code})，请检查 DAP 下载器、DAS 驱动及主板供电。`);
  }
  report(100, `${buildRes.label} 下载并校验完成 (100%)`);
  onLog(`[100%] AURIX ${buildRes.label} 下载成功，芯片已复位运行。`);
  return buildRes;
}

async function runAurixCheck({ aurixToolchain, onProgress = () => {}, onLog = () => {}, cancelToken }) {
  if (!aurixToolchain.flasherExe) {
    throw new Error('未找到 AURIXFlasher.exe');
  }
  onProgress({ percent: 25, message: '检测 AURIX TriCore GCC 与 AURIXFlasher...' });
  onLog(`=== 检测 AURIX 工具链 ===`);
  onLog(`编译器: ${aurixToolchain.gccExe}`);
  onLog(`烧录器: ${aurixToolchain.flasherExe}`);
  const res = await spawnSimple(aurixToolchain.flasherExe, ['-l'], {
    cwd: path.dirname(aurixToolchain.flasherExe),
    env: process.env,
    cancelToken,
    onLine: (l) => { if (/AURIX|DAS|Error/i.test(l)) onLog(l); },
  });
  if (res.code !== 0) {
    throw new Error(`AURIXFlasher 检测失败 (exit ${res.code})`);
  }
  onProgress({ percent: 100, message: 'AURIX 工具链就绪' });
  onLog('[100%] AURIX TriCore GCC 11 与 AURIXFlasher 工具链检测正常。');
  return {};
}

module.exports = {
  findBundledGnucLsl,
  translateSections,
  resolveAurixToolchain,
  inspectAurixRoot,
  detectAurixCpu,
  runAurixBuild,
  runAurixFlash,
  runAurixCheck,
};
