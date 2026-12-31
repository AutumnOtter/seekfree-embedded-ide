'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { detectAurixCpu } = require('../src/aurix');
const { getProjectFamily, discoverWorkspaceProjects, selectRoot } = require('../src/project');
const { generateDebugConfigs } = require('../src/debug');
const { planBuild } = require('../src/buildCache');
const { cm4Commands } = require('../src/cyt2bl3');
const { verifyTc387Hex, verifyArmHex } = require('../src/hex');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seekfree-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, content = '') => {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
  };
  return { root, write };
}

test('multi-project workspace requires selection, respects pin, and follows editor on release', (t) => {
  const { root, write } = fixture(t);
  const m4 = path.join(root, 'example', 'm4');
  const main = write('example/m4/user/main_cm4.c');
  const m7 = write('m7/user/main_cm7_0.c');
  write('tc/user/cpu0_main.c');
  write('libraries/unused/user/main_cm4.c');
  assert.deepEqual(discoverWorkspaceProjects([root]).map(getProjectFamily).sort(),
    ['aurix', 'cyt2bl3', 'cyt4bb7']);
  assert.equal(selectRoot(null, null, [root]), null);
  assert.equal(selectRoot(m4, m7, [root]), m4);
  assert.equal(selectRoot(null, main, [root]), m4);
  assert.equal(selectRoot(path.join(root, 'missing'), main, [root]), null);
});

test('AURIX selection uses metadata and rejects conflicting or unknown hardware', (t) => {
  const { root, write } = fixture(t);
  assert.equal(detectAurixCpu(root).archFlag, undefined);
  write('.cproject', '<option value="tc38x" name="Processor" superClass="com.tasking.ctc.cpu"/>');
  assert.equal(detectAurixCpu(root).archFlag, '-mcpu=tc38xx');
  write('libraries/infineon_libraries/iLLD/TC26B/Ifx.h');
  assert.equal(detectAurixCpu(root).archFlag, undefined);
  write('.cproject', '<option superClass="com.tasking.ctc.cpu" value="tc26xb"/>');
  assert.equal(detectAurixCpu(root).label, 'TC264');
});

test('cache checks real dependencies, link inputs, output changes and failed signature changes', (t) => {
  const { root, write } = fixture(t);
  const plan = (signature = 'a') => planBuild({ projectRoot: root, buildRel: 'build',
    stem: 'build/app', sources: ['a.c', 'b.c'], objects: ['build/a.o', 'build/b.o'],
    linkInputs: ['link.ld'], signature });
  const header = write('test dir/x.h');
  const ld = write('link.ld');
  for (const s of ['a','b']) {
    write(s + '.c');
    write('build/' + s + '.o.d', s === 'a' ? 'C:/build/a.o: a.c \\\r\n test\\ dir/x.h\ntest\\ dir/x.h:\n' : 'b.o: b.c\n');
    write('build/' + s + '.o', 'obj');
  }
  write('build/app.elf', 'elf');
  write('build/app.hex', 'hex');
  const cold = plan();
  assert.deepEqual(cold.dirtyFlags, [true,true]);
  cold.commit();
  assert.equal(plan().skipLink, true);
  write('build/app.hex', 'truncated');
  assert.equal(plan().skipLink, false);
  plan().commit();
  const later = new Date(Date.now() + 10000);
  fs.utimesSync(ld, later, later);
  const relink = plan();
  assert.deepEqual(relink.dirtyFlags, [false,false]);
  assert.equal(relink.skipLink, false);
  relink.commit();
  fs.utimesSync(header, later, later);
  assert.deepEqual(plan().dirtyFlags, [true,false]);
  assert.deepEqual(plan('b').dirtyFlags, [true,true]);
  assert.deepEqual(plan().dirtyFlags, [true,true]);
});

test('CM4 connection and application download never write a boot image', () => {
  assert.doesNotMatch(cm4Commands().join(' '), /write_image|erase|reset/);
  const flash = cm4Commands('build-gcc-cm4/cyt2bl3_cm4.hex', true).join(' ');
  assert.match(flash, /0xea02.*CM0\+ boot.*dump_image.*write_image erase build-gcc-cm4.*verify_image.*reset run/);
  assert.doesNotMatch(flash, /cm7|cm0_boot/);
});

test('Cortex-Debug uses the selected target, preserves other entries and JSONC comments', (t) => {
  const { root, write } = fixture(t);
  const toolchain = { openocdExe: 'openocd', gdbExe: 'gdb', openocdScriptsDir: 'scripts' };
  const debug = (core) => generateDebugConfigs({ projectRoot: root, core, toolchain });
  const file = write('.vscode/launch.json', '{"configurations":[{"name":"Other"}]}');
  debug('cm7_1');
  debug('cm4');
  const cm4 = debug('cm4');
  const cfg = JSON.parse(fs.readFileSync(file)).configurations;
  assert.equal(cfg.length, 5);
  assert.equal(cfg[0].device, 'CYT2BL3');
  assert.match(cfg[0].executable, /cyt2bl3_cm4\.elf/);
  assert.match(cfg[2].executable, /cyt4bb7_cm7_1\.elf/);
  assert.match(fs.readFileSync(cm4.ocdCfgAbs,'utf8'), /traveo2_be_4m\.cfg/);
  const raw = '{// custom\n"configurations":[]}';
  write('.vscode/launch.json',raw);
  debug('cm4');
  assert.match(fs.readFileSync(file,'utf8'), /custom/);
});

function record(type, offset, data) {
  const bytes = [data.length, offset >> 8, offset & 255, type, ...data];
  bytes.push(-bytes.reduce((a,b) => a+b,0) & 255);
  return ':' + Buffer.from(bytes).toString('hex');
}

test('TC387 HEX excludes UCB, validates checksum and EOF', (t) => {
  const { write } = fixture(t);
  const image = [record(4,0,[0xa0,0]),record(0,0,[1,2,3,4]),record(1,0,[])];
  const verify = (records) => verifyTc387Hex(write('app.hex', records.join('\n')));
  verify(image);
  assert.throws(() => verify(image.slice(0,2)));
  assert.throws(() => verify([image[0],image[1].slice(0,-2)+'00',image[2]]));
  assert.throws(() => verify([...image.slice(0,2),record(4,0,[0xaf,0x40]),...image.slice(1)]));
});

test('CM4 accepts variable record widths and rejects wrong SRAM or flash offsets', (t) => {
  const { write } = fixture(t);
  const v = Buffer.alloc(128);
  v.writeUInt32LE(0x08080000);
  v.writeUInt32LE(0x10080081,4);
  const verify = (offset) => verifyArmHex(write('app.hex',
    [record(4,0,[0x10,8]),record(0,offset,v),record(1,0,[])].join('\n')),
    { flashStart: 0x10080000, flashEnd: 0x10410000, expectedMsp: 0x08080000 });
  verify(0);
  assert.throws(() => verify(4));
  v.writeUInt32LE(0x28080000);
  assert.throws(() => verify(0));
});

test('TriCore section mappings retain CPU numbers and restore the default section', () => {
  const { translateSections } = require('../src/aurix');
  const stmts = ['#pragma section all "cpu1_dsram"', '#pragma section all restore',
    '#pragma section all "cpu3_psram" // text', '#pragma section all restore'];
  assert.equal(translateSections(stmts.join('\n'), 'TC38A'),
    '#pragma section ".data_cpu1" aw\n#pragma section\n#pragma section ".cpu3_psram" ax\n#pragma section');
  assert.throws(() => translateSections(stmts.join('\n'), 'TC26B'));
});

test('CM4 library selection uses EWP and GCC startup, never the M7 tool profile', (t) => {
  const { cm4Config } = require('../src/cyt2bl3');
  const { root, write } = fixture(t);
  write('libraries/sdk/tviibh4m/hdr/cyt2bl3cae.h');
  write('iar/project_config/cyt2bl3.ewp', [
    '<name>$PROJ_DIR$/../../../libraries/sdk/tviibh4m/src/system/system_tviibe4m_cm4.c</name>',
    '<name>$PROJ_DIR$/../../../libraries/zf_device/camera.c</name>',
    '<name>$PROJ_DIR$/../../../libraries/sdk/common/src/startup/iar/startup_cm4.s</name>',
  ].join('\n'));
  const config = cm4Config(root, 'libraries');
  assert.ok(config.files.includes('../libraries/zf_device/camera.c'));
  assert.match(config.files.join(' '), /gcc\/startup_cm4\.S/);
  assert.doesNotMatch(config.files.join(' '), /\/iar\/|cm7/);
  assert.ok(config.defs.includes('CY_CORE_CM4'));
});

test('CYT2BL3 rejects the CYT4BB7 boot installer before invoking a tool', async () => {
  const { runFlash } = require('../src/runner');
  await assert.rejects(runFlash({ core: 'cm4', mode: 'INSTALL_CM0_BOOT_AND_FLASH' }), /CYT4BB7/);
});

test('cancelled workers retain only successful units and never reuse an old link', async (t) => {
  const { root, write } = fixture(t);
  const opts = { projectRoot: root, buildRel: 'out', stem: 'out/app',
    signature: {}, sources: ['a.c', 'b.c'], objects: ['out/a.o', 'out/b.o'], linkInputs: [] };
  for (const letter of ['a', 'b']) {
    write(letter + '.c', 'int a;');
    write('out/' + letter + '.o.d', 'file.o: ' + letter + '.c\n');
    write('out/' + letter + '.o', 'binary');
  }
  write('out/app.elf', 'elf');
  write('out/app.hex', 'hex');
  const plan = planBuild(opts);
  await assert.rejects(plan.runWorkers([
    Promise.reject(new Error('cancel')),
    Promise.resolve().then(() => plan.compiled(1)),
  ]), /cancel/);
  const retry = planBuild(opts);
  assert.deepEqual(retry.dirtyFlags, [true, false]);
  retry.compiled(0);
  await retry.runWorkers([]);
  const relink = planBuild(opts);
  assert.deepEqual(relink.dirtyFlags, [false, false]);
  assert.equal(relink.skipLink, false);
  relink.commit();
  assert.equal(planBuild(opts).skipLink, true);
});

test('SDK reuse is gated by compiler options, exact headers, opt-out and forced rebuild', (t) => {
  const { root, write } = fixture(t);
  const gcc = write('compiler', 'gcc');
  const src = 'libraries/sdk/foo.c';
  const setup = (dir, header = 'int bar;', opts = ['-Iinc']) => {
    write(dir + '/' + src, '#include "x.h"');
    write(dir + '/inc/x.h', header);
    write(dir + '/out/marker');
    return { projectRoot: path.join(root, dir), buildRel: 'out', stem: 'out/app',
      signature: { gcc, opts, core: 'cm4' }, sources: [src], objects: ['out/a.o'], linkInputs: [] };
  };
  const cold = planBuild(setup('first'));
  write('first/out/a.o.d', 'out/a.o: ' + src + ' inc/x.h\n');
  write('first/out/a.o', 'binary');
  cold.compiled(0);
  const hit = planBuild(setup('second'));
  assert.equal(hit.reused, 1);
  assert.equal(hit.skipLink, false);
  assert.equal(fs.readFileSync(path.join(root, 'second/out/a.o'), 'utf8'), 'binary');
  assert.equal(planBuild(setup('different', 'int baz;')).reused, 0);
  assert.equal(planBuild(setup('flags', undefined, ['-Iinc', '-DFOO'])).reused, 0);
  assert.equal(planBuild({ ...setup('force'), forceRebuild: true }).reused, 0);
  assert.equal(planBuild({ ...setup('disabled'), reuseSdk: false }).reused, 0);
  const more = setup('shadow');
  write('shadow/inc/new.h');
  assert.equal(planBuild(more).reused, 0);
});

test('GBK and UTF-8 split across stdout chunks decode per line with actionable diagnostics', () => {
  const { lineReader, parseGccLine, explain } = require('../src/diagnostics');
  const lines = [];
  const accept = lineReader((s) => lines.push(s));
  const input = Buffer.concat([Buffer.from('中文\n'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])]);
  for (const b of input) accept(Buffer.from([b]));
  accept();
  assert.deepEqual(lines, ['中文', '中文']);
  const d = parseGccLine('user/a.c:27: fatal error: b.h: No such file or directory', '.');
  assert.equal(d.line, 26);
  assert.equal(d.col, 0);
  assert.match(d.message, /头文件.*\nb\.h/);
  assert.match(explain('undefined reference to foo'), /链接/);
  assert.equal(parseGccLine('a.c:1:2: warning: test', '.').col, 1);
});

test('TriCore completion uses matching dialect and preserves custom C++ configuration files', (t) => {
  const { root, write } = fixture(t);
  const { syncCppProperties } = require('../src/runner');
  const sync = () => syncCppProperties(root, { gccExe: 'gcc' }, ['user'], ['__HIGHTEC__'], 'TC387', 'build-aurix');
  const file = path.join(root, '.vscode/c_cpp_properties.json');
  sync();
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8')).configurations[0];
  assert.equal(cfg.cStandard, 'gnu99');
  assert.equal(cfg.intelliSenseMode, undefined);
  assert.match(cfg.compileCommands, /build-aurix/);
  for (const text of ['// personal\n{}', '{"configurations":[{"name":"mine"}]}', '{"configurations":[{},{}]}']) {
    write('.vscode/c_cpp_properties.json', text);
    sync();
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('TC264 requires BMHD0, CPU0 entry and a non-overlapping TC26B program image', (t) => {
  const { write } = fixture(t);
  const { verifyTc264Hex } = require('../src/hex');
  const header = Buffer.from('200000a0700059b300000000000000000000000000000000ac96b95d536946a2', 'hex');
  const check = (rows) => verifyTc264Hex(write('tc264.hex', [...rows, record(1,0,[])].join('\n')));
  const bank = record(4,0,[0x80,0]);
  const boot = record(0,0,header);
  const code = record(0,32,[0x91,0,0,0x28]);
  const image = [bank, boot, code];
  check(image);
  check([bank, code, record(0,16,header.subarray(16)), record(0,0,header.subarray(0,16))]);
  assert.throws(() => check([bank, code]), /BMHD0/);
  assert.throws(() => check([bank, boot]), /启动代码/);
  assert.throws(() => check([...image, record(4,0,[0x80,0x18]), code]), /Flash/);
  assert.throws(() => check([...image, record(4,0,[0xa0,0]), code]), /重叠/);
  for (const i of [0, 6, 24, 28]) {
    const changed = Buffer.from(header);
    changed[i] ^= 1;
    assert.throws(() => check([bank, record(0,0,changed), code]), /BMHD0/);
  }
});

test('HEX overlaps are rejected beyond vectors and across TriCore cached aliases', (t) => {
  const { write } = fixture(t);
  const file = (rows) => write('image.hex', [...rows, record(1,0,[])].join('\n'));
  const bytes = [1,2,3,4];
  assert.throws(() => verifyTc387Hex(file([
    record(4,0,[0x80,0]), record(0,0,bytes), record(4,0,[0xa0,0]), record(0,2,bytes),
  ])), /重叠/);
  const vectors = Buffer.alloc(128);
  vectors.writeUInt32LE(0x08080000);
  vectors.writeUInt32LE(0x10080081,4);
  assert.throws(() => verifyArmHex(file([
    record(4,0,[0x10,8]),record(0,0,vectors),record(0,130,bytes),record(0,128,bytes),
  ]), { flashStart: 0x10080000, flashEnd: 0x10410000, expectedMsp: 0x08080000 }), /重叠/);
});

test('build saves only selected inputs including the resolved CYT shared library', async (t) => {
  const { root, write } = fixture(t);
  const { saveBuildInputs } = require('../src/project');
  const selected = path.join(root, 'cars', 'A');
  const saved = [];
  const dirty = (name, scheme = 'file') => ({
    isDirty: true, uri: { scheme, fsPath: write(name) },
    async save() { this.isDirty = false; saved.push(name); return true; },
  });
  const workspace = { textDocuments: [
    dirty('cars/A/user/main_cm4.c'), dirty('cars/B/user/main_cm4.c'),
    dirty('cars/A/code/sub/control.h'), dirty('cars/A/code_old/control.h'),
    dirty('cars/A/iar/project_config/cyt2bl3.ewp'), dirty('cars/A/notes.md'),
    dirty('cars/libraries/sdk/driver.h'), dirty('libraries/sdk/other.h'),
    dirty('cars/A/user/untitled.c', 'untitled'), dirty('cars/A/.vscode/settings.json'),
  ] };
  assert(await saveBuildInputs(workspace, selected, 'cyt2bl3'));
  assert.deepEqual(saved, ['cars/A/user/main_cm4.c', 'cars/A/code/sub/control.h',
    'cars/A/iar/project_config/cyt2bl3.ewp', 'cars/libraries/sdk/driver.h']);
  assert(workspace.textDocuments[1].isDirty);
});

test('failed or re-dirtied saves must stop the build', async (t) => {
  const { root, write } = fixture(t);
  const { saveBuildInputs } = require('../src/project');
  const doc = { uri: { scheme: 'file', fsPath: write('.cproject') }, isDirty: true };
  for (const saved of [false, true]) {
    doc.save = async () => saved;
    assert.equal(await saveBuildInputs({ textDocuments: [doc] }, root, 'aurix'), false);
  }
});

test('completion checks the profile, workspace scope and database for the selected core', (t) => {
  const { root, write } = fixture(t);
  const { inspectCompletion } = require('../src/completion');
  const inspect = (overrides = {}) => inspectCompletion({
    root, folder: root, installed: true, family: 'cyt4bb7',
    cfg: { targetCore: 'dual', autoSyncCppProperties: true }, ...overrides,
  }).status;
  assert.equal(inspect({ installed: false }), 'missing');
  assert.equal(inspect({ engine: 'disabled' }), 'engine');
  assert.equal(inspect({ engine: 'Tag Parser' }), 'engine');
  assert.equal(inspect({ folder: path.dirname(root) }), 'nested');
  assert.equal(inspect(), 'build');
  write('build-gcc/dual/compile_commands.json', '[]');
  assert.equal(inspect(), 'properties');
  const file = write('.vscode/c_cpp_properties.json', '// custom\n{}');
  assert.equal(inspect(), 'custom');
  assert.equal(fs.readFileSync(file, 'utf8'), '// custom\n{}');
  const set = (dir) => fs.writeFileSync(file, JSON.stringify({ configurations: [{
    name: 'Seekfree-CYT4BB7-GCC', compileCommands: '$' + '{workspaceFolder}/' + dir + '/compile_commands.json',
  }] }));
  set('build-gcc');
  assert.equal(inspect(), 'mismatch');
  set('build-gcc/dual');
  assert.equal(inspect(), 'matched');
  for (const [family, dir] of [['cyt2bl3','build-gcc-cm4'], ['aurix','build-aurix']]) {
    write(dir + '/compile_commands.json', '[]');
    set(dir);
    assert.equal(inspect({ family }), 'matched');
  }
});

test('project lookup skips comments, macro examples, calls and prototypes', () => {
  const { functionPositions } = require('../src/definitions');
  const src = [
    '// void demo() {}', '/* demo(a) { } */', 'void demo(void);', '#define demo(a) { a; }',
    'char *s = "demo() {";', 'if (demo()) {}', 'static int demo (void (*cb)(int))', '{ return 1; }',
  ].join('\n');
  assert.deepEqual(functionPositions(src, 'demo'), [{ line: 6, col: 11 }]);
  assert.deepEqual(functionPositions(src, 'demo.*'), []);
});

test('project lookup stays within selected sources and considers unsaved edits', async (t) => {
  const { findFunctions } = require('../src/definitions');
  const { root, write } = fixture(t);
  const file = write('A/libraries/driver.c', 'void sensor(void) {}');
  const other = write('B/libraries/driver.c', 'void sensor(void) {}');
  write('A/code/ignored.c', 'void sensor(void) {}');
  const database = write('A/build-aurix/compile_commands.json', JSON.stringify([{ file }, { file }, { file: other }]));
  const opts = { root: path.join(root, 'A'), database, family: 'aurix', name: 'sensor' };
  assert.deepEqual(await findFunctions(opts), [{ file, line: 0, col: 5 }]);
  assert.deepEqual(await findFunctions({ ...opts, openText: () => '\nvoid sensor(void) {}' }), [{ file, line: 1, col: 5 }]);
});

test('editor include paths follow optional SDK folders without changing compiler inputs', (t) => {
  const { root, write } = fixture(t);
  const { syncCppProperties } = require('../src/runner');
  const optional = 'libraries/sdk/tviibh4m/src/mw';
  const absolute = path.join(root, 'sdk absolute');
  const includes = Object.freeze(['user', optional, 'user/main_cm4.c', absolute]);
  write('user/main_cm4.c');
  write('sdk absolute/api.h');
  const getPaths = () => {
    syncCppProperties(root, { gccExe: 'gcc' }, includes, [], 'CYT2BL3', 'build-gcc-cm4');
    return JSON.parse(fs.readFileSync(path.join(root, '.vscode/c_cpp_properties.json'), 'utf8'))
      .configurations[0].includePath;
  };
  const prefix = '$' + '{workspaceFolder}/';
  const abs = absolute.replaceAll('\\', '/');
  assert.deepEqual(getPaths(), [prefix + 'user', abs]);
  write(optional + '/api.h');
  assert.deepEqual(getPaths(), [prefix + 'user', prefix + optional, abs]);
  assert.equal(includes.length, 4);
});

test('AURIX offline check reports missing and partially installed miniWiggler tools', (t) => {
  const { inspectMiniWiggler } = require('../src/aurixDebug');
  const { root, write } = fixture(t);
  const ads = path.join(root, 'ads');
  const env = { ProgramFiles: root };
  const empty = { das: null, server: null, winIDEA: null };
  assert.deepEqual(inspectMiniWiggler(ads, env), empty);
  const das = path.join(root, 'DAS64');
  write('DAS64/clients/das_api.dll');
  assert.deepEqual(inspectMiniWiggler(ads, env), { ...empty, das });
  const server = write('DAS64/servers/tas_server.exe');
  const winIDEA = write('ads/winIDEA/winIDEA.exe');
  assert.deepEqual(inspectMiniWiggler(ads, env), { das, server, winIDEA });
  assert.deepEqual(inspectMiniWiggler(undefined, { DAS64_HOME: das }), { ...empty, das, server });
});

test('debug commands are scoped to separate VS Code project families', () => {
  const { commands, menus } = require('../package.json').contributes;
  for (const menu of [commands, menus.commandPalette, menus['editor/title']]) {
    const condition = (id) => {
      const entry = menu.find((row) => row.command === 'seekfree.' + id);
      return entry.when || entry.enablement;
    };
    assert.match(condition('aurixDebugBuild'), /seekfree.family == 'aurix'/);
    assert.doesNotMatch(condition('aurixDebugBuild'), /cyt/);
    assert.doesNotMatch(condition('setupDebug'), /aurix/);
    assert.match(condition('setupDebug'), /cyt4bb7.*cyt2bl3/);
  }
});

test('JSONC merge preserves comments, trailing commas, BOM and unrelated entries', (t) => {
  const { root, write } = fixture(t);
  const other = '{"name":"Other","args":["//a/*b*/",",]",],}';
  const raw = '\uFEFF{\r\n  /* 项目 */ "configurations": [\r\n    // 保留\r\n    ' + other + ',\r\n  ],\r\n}';
  const file = write('.vscode/launch.json', raw);
  const setup = () => generateDebugConfigs({ projectRoot: root, core: 'dual',
    toolchain: { gdbExe: 'D:/Arm/bin/gdb.exe', openocdExe: 'openocd', openocdScriptsDir: 'scripts' } });
  const { profiles } = setup();
  const first = fs.readFileSync(file, 'utf8');
  assert(first.startsWith('\uFEFF{\r\n  /* 项目 */'));
  assert(first.includes('// 保留\r\n    ' + other));
  assert.equal((first.match(/"type": "cortex-debug"/g) || []).length, 4);
  assert.equal(profiles[0].configs[0].armToolchainPath, 'D:/Arm/bin');
  assert.match(profiles[1].configs[0].executable, /cm7_1\.elf$/);
  assert.match(profiles[1].ocdText, /cm70 configure -gdb-port disabled/);
  setup();
  assert.equal(fs.readFileSync(file, 'utf8'), first);
  const invalid = '{"configurations":[{"name":}]}';
  write('.vscode/launch.json', invalid);
  write(profiles[0].ocdCfgRel, 'unchanged');
  assert.throws(setup, /launch.json/);
  assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  assert.equal(fs.readFileSync(profiles[0].ocdCfgAbs, 'utf8'), 'unchanged');
});

test('F5 validates the project, selected core and build, Attach never compiles', async (t) => {
  const { resolveSeekfreeDebug } = require('../src/debugSession');
  const { root, write } = fixture(t);
  const tool = { gdbExe: write('gcc/gdb', 'gdb'), gccBinDir: path.join(root, 'gcc'),
    openocdExe: write('openocd', 'exe'), openocdScriptsDir: path.join(root, 'scripts') };
  for (const file of ['gcc/arm-none-eabi-nm.exe','gcc/arm-none-eabi-objdump.exe',
    'scripts/interface/cmsis-dap.cfg', 'scripts/target/traveo2_4m.cfg']) write(file, 'ok');
  const { profiles } = generateDebugConfigs({ projectRoot: root, toolchain: tool, core: 'dual' });
  const { core, configs, elfRel, hexRel } = profiles[1];
  const cfg = { targetCore: 'dual' };
  let n = 0;
  const options = { root, config: configs[0], state: () => ({ root, tool, cfg, chip: 'CYT4BB7' }),
    build: async () => {
      n++;
      return { core: 'dual', cm7_1: { core, elfPath: write(elfRel, 'elf'), hexPath: write(hexRel, 'hex') } };
    } };
  const run = (overrides) => resolveSeekfreeDebug({ ...options, ...overrides });
  const other = { type: 'cortex-debug', name: 'Custom' };
  assert.equal(await run({ config: other }), other);
  await assert.rejects(run({ root: path.join(root, 'other') }), /不一致/);
  cfg.targetCore = 'cm7_0';
  await assert.rejects(run(), /不一致/);
  cfg.targetCore = 'dual';
  await assert.rejects(run({ config: configs[1] }), /缺少/);
  assert.equal(await run({ token: { isCancellationRequested: true } }), undefined);
  assert.equal(await run({ build: async () => undefined }), undefined);
  assert.equal((await run()).request, 'launch');
  assert.equal((await run({ config: configs[1] })).request, 'attach');
  assert.equal(n, 1);
  await assert.rejects(run({ build: async () => ({ core: 'cm7_0' }) }), /不一致/);
  await assert.rejects(run({ build: async () => { cfg.targetCore = 'cm7_0'; return {}; } }), /不一致/);
  cfg.targetCore = 'dual';
  cfg.dapSerial = 'newProbe';
  await assert.rejects(run(), /重新/);
});

test('Windows GDB maps non-ASCII symbols without changing the HEX, project or other sessions', (t) => {
  const { needsSymbolCopy, createSymbolStore } = require('../src/debugSymbols');
  assert(!needsSymbolCopy('C:/test project', 'win32'));
  assert(!needsSymbolCopy('/home/开发', 'linux'));
  assert(needsSymbolCopy('D:/逐飞/例程 1', 'win32'));
  const { root, write } = fixture(t);
  const project = path.join(root, '相机 例程');
  const elf = write('相机 例程/build-gcc-cm4/cyt2bl3_cm4.elf', 'old image');
  const file = write('相机 例程/build-gcc-cm4/cyt2bl3_cm4.hex', 'keep me');
  const store = createSymbolStore([project, path.join(root, 'Symbols Here')]);
  t.after(() => store.dispose());
  const original = { request: 'launch', cwd: project, executable: elf,
    preLaunchCommands: ['set print pretty on'], overrideLaunchCommands: ['monitor halt'] };
  const first = store.prepare(original, project, elf);
  fs.writeFileSync(elf, 'new image');
  const next = store.prepare({ request: 'attach' }, project, elf);
  assert.notEqual(first.executable, next.executable);
  assert.match(first.executable, /^[\x20-\x7e]+$/);
  assert.equal(fs.readFileSync(first.executable, 'utf8'), 'old image');
  assert.equal(fs.readFileSync(next.executable, 'utf8'), 'new image');
  assert.equal(first.cwd, original.cwd);
  assert.deepEqual(first.overrideLaunchCommands, original.overrideLaunchCommands);
  assert.deepEqual(original.preLaunchCommands, ['set print pretty on']);
  assert.match(first.preLaunchCommands[0], /^-environment-cd "/);
  assert.match(next.preAttachCommands[1], /substitute-path \. ".*相机 例程"$/);
  assert.equal(first.preLaunchCommands[2], 'set print pretty on');
  assert.equal(next.preLaunchCommands, undefined);
  store.started(first.executable);
  store.release(elf);
  store.release(first.executable);
  store.release(first.executable);
  assert(!fs.existsSync(path.dirname(first.executable)));
  assert(fs.existsSync(next.executable));
  store.dispose();
  assert(!fs.existsSync(next.executable));
  assert.equal(fs.readFileSync(elf, 'utf8'), 'new image');
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep me');
  assert.throws(() => createSymbolStore([project]).prepare(original, project, elf), /英文/);
  assert.throws(() => store.prepare(original, project + '\n', elf), /字符/);
  assert.throws(() => store.prepare(original, project, elf + '.missing'), /ENOENT/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'Symbols Here')), []);
});

test('offline MI check rejects failed loads, unresolved breakpoints and unrelated records', () => {
  const { parseBreakpoint } = require('../src/debugCheck');
  const match = '4^done,bkpt={number="1",addr="0x10080102",func="main",line="73"}\r\n';
  assert.deepEqual(parseBreakpoint(match, 4), { address: '0x10080102', line: 73, charsetWarning: false });
  assert(parseBreakpoint('warning: could not convert main to UTF-32\n' + match, 4).charsetWarning);
  assert.throws(() => parseBreakpoint('2^error,msg="bad filename"\n' + match, 4), /bad filename/);
  assert.throws(() => parseBreakpoint(match, 3), /未返回/);
  assert.throws(() => parseBreakpoint(match.replace('0x10080102', '<PENDING>'), 4), /未返回/);
});

test('offline symbol check separates missing and out-of-date outputs without invoking a debugger', async (t) => {
  const { checkDebugSymbols } = require('../src/debugCheck');
  const { root, write } = fixture(t);
  const elf = write('build-gcc/cyt4bb7_cm7_0.elf', 'out of date');
  fs.utimesSync(elf, 1, 1);
  write('user/main_cm7_0.c');
  const rows = await checkDebugSymbols({ root, chip: 'CYT4BB7', family: 'cyt4bb7', tool: {}, cfg: { targetCore: 'dual' } });
  assert.match(rows[0].error, /入口源码比 ELF 新/);
  assert.match(rows[1].error, /F7/);
  const options = { root, chip: 'CYT4BB7', family: 'cyt4bb7', tool: {}, cfg: { targetCore: 'cm7_0' } };
  write('build-gcc/cyt4bb7_cm7_0.elf', 'new image');
  for (const marker of ['{"pending":[1]}', '{"outputs":[[9,0]]}', '{']) {
    write('build-gcc/.build_sig', marker);
    assert.match((await checkDebugSymbols(options))[0].error, /构建未完成或 ELF 已被替换/);
  }
  const [tc] = await checkDebugSymbols({ root, chip: 'TC387', family: 'aurix', tool: {}, cfg: {} });
  assert.match(tc.error, /生成调试 ELF/);
});
