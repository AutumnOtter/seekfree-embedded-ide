'use strict';

const fs = require('fs');
const path = require('path');

// Seekfree's CYT2BL3 project uses a tviibe4m device in a directory named
// tviibh4m. Use its own SDK source list, never the CYT4BB7 config.json.
function cm4Config(projectRoot, libPrefix) {
  const sdk = path.resolve(projectRoot, libPrefix, 'sdk');
  const ewp = path.join(projectRoot, 'iar/project_config/cyt2bl3.ewp');
  if (!fs.existsSync(ewp) || !fs.existsSync(path.join(sdk, 'tviibh4m/hdr/cyt2bl3cae.h'))) {
    throw new Error('请打开完整的逐飞 CYT2BL3 工程，需包含 iar/project_config/cyt2bl3.ewp 和对应的 libraries/sdk。');
  }
  const xml = fs.readFileSync(ewp, 'utf8').replaceAll('\\', '/');
  const files = new Set();
  for (const [, file] of xml.matchAll(/<name>[^<]*?\/libraries\/((?:sdk|zf_\w+)\/[\w./-]+\.c)<\/name>/gi)) {
    if (!file.includes('..')) files.add('../libraries/' + file);
  }
  files.add('../libraries/sdk/common/src/startup/gcc/startup_cm4.S');
  files.add('../libraries/sdk/common/src/drivers/syslib/gcc/cy_syslib_gcc.S');
  if (!files.has('../libraries/sdk/tviibh4m/src/system/system_tviibe4m_cm4.c')) {
    throw new Error('CYT2BL3 工程缺少 CM4 系统初始化文件。');
  }
  const inc = [
    'sdk/common/hdr', 'sdk/common/hdr/cmsis/include', 'sdk/common/src/drivers',
    'sdk/common/src/mw', 'sdk/tviibh4m/hdr', 'sdk/tviibh4m/hdr/ip',
    'sdk/tviibh4m/hdr/mcureg', 'sdk/tviibh4m/src', 'sdk/tviibh4m/src/interrupts',
    'sdk/tviibh4m/src/mw', 'sdk/tviibh4m/src/drivers', 'sdk/tviibh4m/src/system',
    'sdk/common/hdr/cmsis/dsp', 'zf_common', 'zf_driver', 'zf_device', 'zf_components',
  ].map((p) => '../libraries/' + p);
  return {
    inc: [...inc, 'user', 'code'],
    files: [...files],
    defs: ['tviibe4m', 'CYT2BL8CAE', 'CY_USE_PSVP=0', 'CY_MCU_rev_a', 'CPU_BOARD_REVC', 'CY_CORE_CM4'],
  };
}

// Matches the stock linker_directives_tviibe4m.icf Flash layout. Reserve
// 512 KiB of Code Flash and 128 KiB of SRAM for the existing CM0+ firmware.
const cm4Linker = `ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx) : ORIGIN = 0x10080000, LENGTH = 3648K
  RAM (rwx) : ORIGIN = 0x08020000, LENGTH = 384K
}
__stack_end = ORIGIN(RAM) + LENGTH(RAM);
__ecc_init_sram_start_address = ORIGIN(RAM);
__ecc_init_sram_end_address = __stack_end - 1;
SECTIONS {
  .intvec : { KEEP(*(.intvec)) } > FLASH
  .text : { *(.text*) *(.rodata*) *(.init) *(.fini) . = ALIGN(8); } > FLASH
  .ARM.extab : { *(.ARM.extab*) } > FLASH
  .ARM.exidx : { __exidx_start = .; *(.ARM.exidx*) __exidx_end = .; } > FLASH
  .intvec_ram (NOLOAD) : { KEEP(*(.intvec_ram)) } > RAM
  .data : ALIGN(8) { __data_start = .; *(.data*) . = ALIGN(8); __data_end = .; } > RAM AT> FLASH
  __data_lma = LOADADDR(.data);
  .bss (NOLOAD) : { . = ALIGN(8); __bss_start = .; *(.bss*) *(COMMON) . = ALIGN(8); __bss_end = .; } > RAM
  .noinit (NOLOAD) : { *(.noinit*) . = ALIGN(8); end = .; _end = .; } > RAM
  ASSERT(end <= __stack_end - 8192, "SRAM overflow")
}
`;

const cm4Target = 'target/traveo2_be_4m.cfg';
const cm4DeviceCheck = 'if {(([mrw 0x17000000] >> 16) & 0xffff) != 0xea02} {error "Unexpected device: expected CYT2BL3 EA02"}';
const cm4BootCheck = 'set boot [mrw 0x10000004]; if {($boot & 1) == 0 || $boot < 0x10000001 || $boot >= 0x10080000} {error "Missing CYT2BL3 CM0+ boot"}';

function cm4Commands(image, backup) {
  const cmds = ['init', 'targets traveo2_be_4m.cpu.cm0', cm4DeviceCheck];
  if (!image) return [...cmds, 'echo "CYT2BL3 EA02"', 'shutdown'];
  cmds.push(cm4BootCheck, 'reset init');
  if (backup) cmds.push(`dump_image build-gcc-cm4/backup_${Date.now()}.bin 0x10000000 0x410000`);
  cmds.push('flash write_image erase ' + image, 'verify_image ' + image, 'reset run', 'shutdown');
  return cmds;
}

module.exports = { cm4Config, cm4Linker, cm4Target, cm4DeviceCheck, cm4BootCheck, cm4Commands };
