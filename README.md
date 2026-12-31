# Seekfree Embedded IDE（体验版）

> [!NOTE]
> 当前版本为 **体验版（Preview）**，仍在持续迭代完善中。使用过程中遇到编译/下载报错、新版本逐飞库兼容问题或任何功能建议，欢迎通过文末渠道反馈！

面向逐飞开源库打造的**极简、免系统环境变量** VS Code 嵌入式开发插件，支持编译、下载、CYT 系列调试配置和 AURIX 调试 ELF 构建。

## 0.5.7 体验版

支持逐飞 **TC387、TC264、CYT4BB7、CYT2BL3** 工程的 GCC 编译。保留插件 ID、F7 和 F8。旧版教程中的路径仅为示例，无需迁移现有工具或修改系统 PATH。

- 在 VS Code 打开例程或上级目录。状态栏显示当前芯片和例程。单击例程名可以固定目标，切换编辑器不会改变编译和下载对象。选「自动跟随编辑器」解除固定。
- 多例程且无活动源码时，先选择目标。CYT4BB7 可切换 CM7_0、CM7_1 或双核，CYT2BL3 自动选 CM4。AURIX 按 .cproject 和 iLLD 识别，缺失或冲突时停止构建。
- 打开活动栏的 **Seekfree**，在「工作区例程」中单击例程即可固定目标。侧栏顶部显示芯片、例程和编译、下载、调试三个入口。展开完成的任务可看编译数量、跨例程复用和用量。失败时默认展开错误位置。CYT 显示各核的 Flash 和 RAM 用量估算，AURIX 显示 HEX 文件名。在「更多工具」中，「工具链检查」仅检查本机文件，「检测下载器」会尝试连接硬件。
- 编译或下载前只保存当前例程的 `user`、`code`、所用 `libraries` 目录和适用的芯片工程文件。共享库中的未保存改动也会保存。其他例程的独立文件保持原状。保存失败或目标改变时，本次操作停止。
- 升级后若构建签名变化会重新编译。后续编译检查 GCC 依赖、链接脚本和库文件。失败或取消后保留已成功的编译单元，修复后重新检查变动并重新链接。工具、编译参数或源文件列表改变时可能触发全量重编。
- 同一窗口内最多使用 48 MiB 的 SDK 目标文件缓存预算。只复用此前由该插件编译、芯片和参数匹配、依赖内容相同的 SDK 文件。全量重编会跳过缓存读取。若修改过工具链内部文件或自定义包含路径，可关闭 `seekfree.reuseSdk` 并执行全量重编。
- 中文输出优先按 UTF-8 解码，失败时尝试 GB18030。侧边栏推测当前工程内不超过 2 MiB 的 C、H、S 文件编码。若注释乱码，单击「更多工具 → 源码编码」，选择「通过编码重新打开」和 GBK。插件不会将源码另存或改写全局编码。
- 同一工作区有多个逐飞例程时，光标放在函数名上按 **Ctrl+Alt+F12** 或右键选「转到本工程函数实现」。先按 F7 生成编译数据库。仅在所选工程参与编译的 C 源文件中查找常规函数定义，多个候选时手选。该命令不展开宏、不求值条件编译，不解析头文件内联实现，原 F12 保留。
- 点击侧边栏「更多工具 → 代码补全」可检查当前配置是否启用了 C/C++、例程是否是工作区根目录，以及编译数据库是否与目标核匹配。该检查只读，不会切换配置或修改设置。「数据库已匹配」只表示配置路径正确，实际索引进度请查看 C/C++ 输出。
- 编译时生成 `compile_commands.json`。双核模式额外生成 `build-gcc/dual/compile_commands.json`，共用文件优先 CM7_0，独有文件使用各自的宏。编辑器的 includePath 会跳过不存在的可选目录，目录补齐后按 F7 自动纳入。GCC 和编译数据库仍保留完整参数。启用自动同步时仅创建或更新同名的单一 Seekfree 配置，跳过自定义名称、多配置或带注释的文件。使用 C/C++ 扩展时，建议直接打开例程根目录，或分别将各例程添加为工作区文件夹。
- 本版验证范围为源码构建、链接、HEX 检查和 VS Code 命令。**未在实板上验证下载、上电启动、外设或调试。** F8 会写入硬件。首次使用前请核对芯片、例程、供电和引导，断开电机动力。

### 离线调试自检

在「更多工具 → 调试自检」检查本地 ELF，不用接开发板。先在 CYT 工程按 F7，或在 AURIX 工程选择「生成调试 ELF」。

- CYT 在本地 GDB 中按源码路径解析 `main` 断点。双核工程逐核报告，TC264 和 TC387 通过 TriCore 工具将 `core0_main` 地址反查到源码行。不启动下载器、不执行固件，也不执行 `launch.json` 中的指令。
- 自检会提示缺失的 ELF、比 ELF 更新的入口文件和未完成的插件构建。它不判断所有依赖是否最新，也不验证芯片中运行的固件、探针连接和实板断点。
- 在 Windows 的中文工程目录中，CYT 调试会临时复制 ELF 到英文路径并映射回原源码。只调整本次 GDB 会话，原来的 HEX、OpenOCD 工作目录和系统 PATH 保持不变。正常会话结束时清理副本。若扩展存储目录和临时目录均不含可用的纯英文路径，插件会提示更换工程路径。

### CYT 调试

- 将例程作为工作区根文件夹打开，安装 [Cortex-Debug](https://marketplace.visualstudio.com/items?itemName=marus25.cortex-debug)，选择「生成调试配置」。插件保留 `launch.json` 中的其他配置与注释。含未保存编辑或无法安全合并的配置会提示处理。升级旧版本或更换工具目录、探针序列号、SWD 速度后请重新生成。
- CYT2BL3 生成 CM4 的两项配置。CYT4BB7 双核模式会同时生成 CM7_0 和 CM7_1 的四项配置。在「运行和调试」选择例程及目标核。一次调试一个核，双核模式会编译两个核，但只烧录所选核。
- **烧录并调试** 会使用当前工程自动增量编译、校验目标和文件，随后由 Cortex-Debug 调用 OpenOCD 写入并复位。取消、构建失败或项目不匹配会中止。保留生成的配置名称，自动编译由插件提供，无需额外的 tasks.json。
- **Attach** 不编译、不烧录，但会暂停目标核。请确保现有 ELF 与板上固件一致。
- CYT 配置使用 CMSIS-DAP / SWD，AURIX 的 miniWiggler 使用独立的调试流程。

### TC264 / TC387 使用 DAP miniWiggler

1. 在 Seekfree 侧栏选中例程，运行「更多工具 → 工具链检查」。检查只查找本机 DAS、服务程序和 ADS 内置 winIDEA 文件，不探测硬件或验证授权。
2. 选择「生成调试 ELF」，完成后点「定位调试 ELF」。独立构建使用 `-Og -g3`，文件位于 `build-aurix/debug/tc264_app.elf` 或 `build-aurix/debug/tc387_app.elf`。首次会重新编译 SDK，保留原始源码路径。
3. 在 AURIX Development Studio 或支持该探针的外部调试器中核对芯片、目标板和探针配置，使用同一份调试 ELF 加载程序和符号。可在 `user/cpu0_main.c` 的 `core0_main` 设置断点。若只附加到已运行的程序，请确认固件与符号匹配。F7 / F8 仍使用普通构建。

此命令不连接、复位或烧录开发板。「更多工具 → winIDEA 配置」可打开 [TASKING 扩展](https://marketplace.visualstudio.com/items?itemName=TASKING-winIDEA.TASKING-winIDEA) 的配置面板。仍需与目标板匹配的 .xjrf 工作区。Seekfree 不会自动创建 AURIX 的 F5 会话。独立使用 winIDEA 前请确认授权，参见 [TASKING 的 miniWiggler 支持说明](https://www.tasking.com/documentation/winidea/infineon-dap-miniwiggler.html)。

### 逐飞例程验证

下表汇总 0.4.0 至 0.5.7 的本机测试。各版本的具体范围见 [验证记录](VALIDATION.md)。

| 目标 | 本机测试例程 | 输出路径 |
| --- | --- | --- |
| TC264 | E01 GPIO | `build-aurix/tc264_app.hex` |
| TC387 | E01 GPIO、E02 UART、E12 中断、E14 内存分区 | `build-aurix/tc387_app.hex` |
| CYT4BB7 | E01 GPIO、E13 IPC，两例均为双核 | `build-gcc/cyt4bb7_cm7_0.hex` 和 `build-gcc-cm7_1/cyt4bb7_cm7_1.hex` |
| CYT2BL3 | E01 GPIO、E8_05 MT9V03X + IPS200 | `build-gcc-cm4/cyt2bl3_cm4.hex` |

TC264 和 TC387 的 GCC 兼容副本会转换逐飞常用 RAM 分区指令。因此即使原始源码未改，固件也可能与 0.3.4 不同。TC264 E01 的 led_state 和 delay_time 已在映射文件中核对到 CPU0 DSRAM。

四个目标的 HEX 均检查数据记录校验和、结束记录和地址重叠。TC264 按当前 TC26B 链接脚本的程序 Flash 范围检查，要求完整的 BMHD0、启动标识、校验字段与反码配对、偏移 0x20 处存在入口数据。自定义启动布局可能被拒绝。该检查不重算 BMHD CRC。

TC387 使用 TC38A GNU 链接脚本和 `-mcpu=tc38xx`，下载用的 HEX 排除 BMHD/UCB，仅接受程序 Flash 地址。需已有可启动的引导配置。E12 中断服务核以 isr_config.h 的实际宏为准。兼容常见 cpuN_dsram、cpuN_psram 声明，优化器仍可能移除未使用的变量或空延时循环。

CYT2BL3 使用随例程提供的 `iar/project_config/cyt2bl3.ewp` 选择库源文件，同时扫描 user、code，优先使用工程内的 libraries。采用逐飞默认 CM4 分区（Flash 起点 0x10080000，RAM 起点 0x08020000）。自定义分区请先核对链接脚本。下载仅适用于 EA02 和已有匹配 CM0+ 引导的开发板，入口检查不能保证引导会启动 CM4。禁止套用 CYT4BB7 引导。

本地回归测试运行 `npm test`，打包运行 `npm run package`，均无需安装 npm 依赖。

---

## 核心特性

- **极简交互，专注代码**
  - **底部状态栏**显示当前例程、芯片与目标核。工具图标用于编译，闪电图标用于确认下载。未找到工具链时显示目录选择入口。
  - **编辑器右上角**：打开 `.c / .h / .s / .S / .ld` 文件时显示编译、下载和调试图标。调试图标在 CYT 工程生成调试配置，在 AURIX 工程生成调试 ELF。
- **实时 `0% → 100%` 进度与内存占用可视化**
  - 状态栏显示任务百分比，完成后短暂显示用时。点击任务可查看输出日志。默认自动打开的输出面板保留 Flash / RAM 用量条。
    ```text
    [100%] CM7_0 编译完成: build-gcc/cyt4bb7_cm7_0.hex
           Flash:  29.5 KB / 2048.0 KB ( 1.4%) [█░░░░░░░░░░░░░░░░░░░]
           RAM:    58.9 KB /  384.0 KB (15.3%) [███░░░░░░░░░░░░░░░░░]
    ```
- **秒级增量构建与自动依赖扫描**
  - 基于 `.d` 头文件依赖缓存与构建签名，无改动时跳过全部编译与链接（冷编译约 9s → 增量 < 1s）。
  - `auto` 模式下自动递归扫描 `libraries/zf_*` 与 `user/`、`code/` 子目录，并自动同步 `compile_commands.json` 与 `.vscode/c_cpp_properties.json`。
- **CYT4BB7 深度适配（单核 + 双核）**
  - 内置 `HF0 = 160 MHz` / `HF1 = 250 MHz` / `HF2 = 80 MHz` / `CLK_PERI = 80 MHz` 三路时钟自动修复（自动避让已有自定义时钟工程，不重复改写激活中的 PLL）。
  - 自动链接 `zf_device_config.lib`（解决摄像头 `mt9v03x_sccb_*` 未定义符号）。
  - 支持 `CM7_0`（`0x10080000`）、`CM7_1`（`0x10280000`）单核或**一键双核联合编译烧录**，`CM7_0` 启动时自动检测并唤醒 `CM7_1`。
  - 多重安全校验：向量表校验、HEX 地址范围校验、M0+ 引导区只读校验（日常下载不擦写 M0+）、烧录后回读校验。
- **CYT 一键 `F5` 单步调试（Cortex-Debug）**
  - 一键生成 `.vscode/launch.json`（含「烧录并调试」与「附着并暂停目标核 Attach」两种模式）及专用 OpenOCD 脚本，自动屏蔽其他核的 GDB 端口，避免误读 M0+ 旧值。
- **AURIX TC264 / TC387 编译与下载**
  - 自动识别 `user/cpu0_main.c` 工程，调用开源 `tricore-elf-gcc` 11 + 官方 GNU 链接脚本 + `AURIXFlasher`（默认 `-ucb off`）。
  - 零修改用户源码自动兼容 `#pragma section all`、旧版库 `uint32` 重定义、`isr_config.h` 优先级 `0` 中断宏及 `BMHD0` 启动地址。
- **绿色便携（零系统环境变量）**
  - 不依赖 Windows `PATH` 或任何系统环境变量，工具链目录可随时整体迁移到任意盘符（支持带空格路径），在插件右下角重新选择目录即可生效。

---

## 给 AI 助手的一键安装与配置提示词

下面是主动安装时才使用的示例。只评估新版时，可直接在独立 VS Code 测试配置中加载源码，保留已有用户设置。

如果你正在使用 **Antigravity / Codex / Claude Code / Cursor** 等 AI 编程助手，可以直接复制下面这段提示词发给它，让它帮你全自动下载、安装插件并配好本地工具链：

````markdown
请帮我下载、安装并配置 VS Code 插件 `Seekfree Embedded IDE`（仓库地址：https://github.com/AutumnOtter/seekfree-embedded-ide.git），请严格按以下步骤执行，全程**不要修改 Windows 系统环境变量 PATH**，也不要修改我的逐飞官方例程源码：

1. **拉取并安装插件**
   - 将仓库克隆到一个干净的便携目录（例如 `D:\Seekfree_Tools\seekfree-embedded-ide`，或询问我希望存放的路径）。
   - 在仓库根目录执行 `node scripts/package-vsix.cjs` 打包生成 `.vsix`（零 npm 依赖，只需本机有 Node.js），再执行 `code --install-extension seekfree-cyt4bb7-ide-0.5.7.vsix --force` 安装到 VS Code，并用 `code --list-extensions --show-versions` 确认安装成功。

2. **配置对应芯片的工具链（免系统环境变量）**
   - **如果我要开发 CYT2BL3**，需要包含 ARM GCC、GDB 和英飞凌 OpenOCD（带 target/traveo2_be_4m.cfg）的 ArmTools，工程保留逐飞原有的 iar 与 libraries 目录。无需 CYT4BB7 的引导文件。
   - **如果我要开发 CYT4BB7**：
     - 帮我检查本机是否已有包含 `ArmTools/gcc`（ARM GNU Toolchain 13.3）、`ArmTools/openocd`（OpenOCD 0.12.0）、`Seekfree_GCC`（`config.json`、`cm7.ld`、`cm0_boot.hex`）与 `P7_backup/boot_before.bin` 的便携工具目录。
     - 如果还没有，请指导我下载/准备好上述目录；准备好后，将绝对路径写入 VS Code 用户设置 `settings.json` 的 `"seekfree.toolchainRoot"` 字段（不要写系统环境变量）。
   - **如果我要开发 AURIX TC264 或 TC387**：
     - 检查本机是否已安装英飞凌 `AURIX Development Studio`（默认位于 `C:\Infineon\AURIX-Studio-*`，需包含内置开源 `tools/Compilers/tricore-gcc*` 与 `tools/AurixFlasherSoftwareTool*\AURIXFlasher.exe`）。
     - 如果安装在自定义盘符，将该目录写入 VS Code 用户设置的 `"seekfree.aurixStudioRoot"`。

3. **CYT 可选：开启 F5 单步调试**
   - 检查 VS Code 是否已安装 `marus25.cortex-debug`，未安装时提醒我一键安装。

4. **验证可用性**
   - 让我指定一个本地逐飞例程目录，试编译一次确认能成功生成 `.hex` 且无报错；完成后提醒我在 VS Code 中执行 `Ctrl+Shift+P` → `Reload Window`，即可用底部状态栏按钮或 `F7`（编译）/ `F8`（下载）开始开发。
````

---

## 支持芯片与工具链一览

| 芯片平台 | 识别标志 | 编译器 | 烧录工具 | 调试支持 |
| --- | --- | --- | --- | --- |
| **CYT4BB7** (`CM7_0` / `CM7_1` / 双核) | `user/main_cm7_0.c` 或 `main_cm7_1.c` | ARM GNU Toolchain 13.3 (`arm-none-eabi-gcc`) | OpenOCD 0.12.0 + CMSIS-DAP | `F5` Cortex-Debug + `arm-none-eabi-gdb` |
| **CYT2BL3** (CM4) | `user/main_cm4.c` + 逐飞 EWP | ARM GNU Toolchain 13.3 | 英飞凌 OpenOCD + CMSIS-DAP | Cortex-Debug 配置 |
| **AURIX TC387** | `user/cpu0_main.c` + TC38A / tc38x | TriCore GCC 11 | AURIXFlasher，UCB 关闭 | 调试 ELF，外部调试器 |
| **AURIX TC264** | `user/cpu0_main.c` | 开源 TriCore GCC 11 (`tricore-elf-gcc`) | `AURIXFlasher` (DAS / DAP miniWiggler) | 调试 ELF，外部调试器 |

---

## 快速开始

### 1. 安装插件（提供现成 `.vsix` 安装包）

- **方式 A（推荐，直接安装 `.vsix` 安装包）**：
  若已发布，从本仓库右侧 **Releases** 下载对应的 `seekfree-cyt4bb7-ide-*.vsix`，然后在 VS Code 中：
  - 图形界面：左侧「扩展 (Extensions)」面板右上角 `...` → **从 VSIX 安装 (Install from VSIX...)** → 选中 `.vsix` 文件；
  - 或命令行执行：
    ```powershell
    code --install-extension seekfree-cyt4bb7-ide-0.5.7.vsix --force
    ```
- **方式 B（从源码一键打包安装，零 npm 依赖）**：
  克隆仓库后双击 `install-to-vscode.bat`，或在终端执行：
  ```powershell
  node scripts/package-vsix.cjs
  code --install-extension seekfree-cyt4bb7-ide-0.5.7.vsix --force
  ```
安装完成后在 VS Code 中执行 `Ctrl+Shift+P` → `Reload Window`。

### 2. 准备工具链目录

- **CYT4BB7 便携工具目录**（任意位置，点击侧栏「更多工具」中的 `选择工具目录` 选中即可）：
  ```text
  Seekfree_CYT4BB7/
  ├── ArmTools/
  │   ├── gcc/bin/arm-none-eabi-gcc.exe ...
  │   └── openocd/bin/openocd.exe & scripts/
  ├── Seekfree_GCC/
  │   ├── config.json
  │   ├── cm7.ld
  │   └── cm0_boot.hex
  └── P7_backup/
      └── boot_before.bin
  ```
- **AURIX TC264 / TC387**：本机安装英飞凌 `AURIX Development Studio` 后，插件会自动探测其内置的开源 `tricore-gcc` 与 `AURIXFlasher`（也可在设置 `seekfree.aurixStudioRoot` 手动指定）。

### 3. 日常使用快捷键

| 快捷键 / 按钮 | 功能 |
| --- | --- |
| `F7` / 底部工具图标 | 增量编译当前工程 |
| `F8` / 底部闪电图标 | F8 直接执行编译和下载。底部及侧栏按钮先确认目标，再执行下载 |
| 更多工具 → 检测下载器 | CYT 检测芯片连接，CYT4BB7 另查时钟。AURIX 检测工具与设备列表 |
| TC264 / TC387 右上角调试图标 | 生成调试 ELF，供外部调试器使用 |
| CYT 右上角调试图标 / 命令面板 `生成单步调试配置` | 一键生成 `.vscode/launch.json`，随后按 `F5` 调试 |

---

## 插件配置项

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `seekfree.toolchainRoot` | `""` | CYT 系列便携工具根目录（留空自动探测） |
| `seekfree.aurixStudioRoot` | `""` | AURIX Studio 安装目录（留空自动探测） |
| `seekfree.targetCore` | `"cm7_0"` | CYT4BB7 目标核：`cm7_0` / `cm7_1` / `dual`（双核） |
| `seekfree.sourceDiscovery` | `"auto"` | `auto` 自动递归扫描 `libraries/zf_*` 与 `user/code` 子目录；`config` 严格按 `config.json` |
| `seekfree.swdSpeedKHz` | `2000` | OpenOCD SWD 速率（kHz），长排线不稳定时可降至 `500` 或 `1000` |
| `seekfree.backupBeforeFlash` | `false` | 日常下载前是否全量备份原 Flash（涉及 M0+ 写入的高级模式始终强制备份） |
| `seekfree.dapSerial` | `""` | 可选：锁定指定 CMSIS-DAP 序列号 |
| `seekfree.buildConcurrency` | `6` | 并行编译任务数 |
| `seekfree.autoOpenOutput` | `true` | 开始编译/下载时自动展开底部输出面板（不抢占编辑器焦点） |
| `seekfree.reuseSdk` | `true` | 当前窗口跨例程复用已编译的 SDK 文件 |
| `seekfree.autoSyncCppProperties` | `true` | 编译时同步插件管理的 `.vscode/c_cpp_properties.json`。关闭后仍生成编译数据库 |

---

## 目录结构

```text
seekfree-ide-ext/
├── package.json              # 插件清单、命令、菜单、快捷键与配置项
├── install-to-vscode.bat     # Windows 一键打包并安装脚本
├── scripts/
│   └── package-vsix.cjs      # 零依赖纯 Node.js VSIX 打包器
└── src/
    ├── extension.js          # VS Code 状态栏、进度条、命令与问题面板入口
    ├── project.js            # 多芯片工程自动识别（CYT4BB7 / AURIX）
    ├── toolchain.js          # 免环境变量便携工具链定位
    ├── dashboard.js          # 例程树、离线检查和构建信息
    ├── diagnostics.js        # 中文输出及 GCC 诊断
    ├── sdkCache.js           # 窗口内 SDK 文件复用
    ├── buildCache.js         # GCC 头文件依赖与增量链接
    ├── hex.js                # Intel HEX、向量与地址范围检查
    ├── cyt2bl3.js            # 逐飞 CM4 工程、链接和 OpenOCD 参数
    ├── runner.js             # CYT4BB7 (CM7_0/CM7_1/双核) 编译、时钟修复与 OpenOCD 烧录
    ├── aurix.js              # AURIX (TC264 / TC387) TriCore GCC 编译与 AURIXFlasher 烧录
    └── debug.js              # Cortex-Debug (launch.json) 与单核 GDB 端口配置生成器
```

---

## 路线图

- [x] CYT4BB7 `CM7_0` 极简编译 / 安全烧录 / 三路时钟修复
- [x] 秒级增量编译、动态库扫描与 Flash / RAM 占用条
- [x] 一键 `F5` Cortex-Debug 单步调试配置
- [x] CYT4BB7 `CM7_1` 与双核联合编译烧录
- [x] AURIX `TC264` 开源 TriCore GCC 编译与安全烧录
- [ ] AURIX `TC377` 实机验证与适配
- [x] TC387 / CYT2BL3 例程编译与链接
- [ ] 四平台实板下载、冷启动和外设回归
- [ ] 集成轻量串口监视器

## 问题与意见反馈

当前插件处于 **体验版** 阶段，非常欢迎大家提交 Bug 报告或功能建议：

- **联系与反馈**：[a3187657152@gmail.com](mailto:a3187657152@gmail.com)
- **GitHub Issues**：[提交 Issue](https://github.com/AutumnOtter/seekfree-embedded-ide/issues)

反馈问题时如果能顺手附上 **芯片型号（CYT4BB7 / CYT2BL3 / TC264 / TC387）**、**例程名称** 以及底部 `Seekfree` 输出面板的报错日志，会更方便快速定位修复。

## License

MIT
