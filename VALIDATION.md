# Seekfree Embedded IDE 0.5.7 验证记录

2027-01-01 · Windows · VS Code 隔离扩展宿主 · Cortex-Debug 1.12.1

- Node 测试 29 项通过。覆盖独立会话的 ELF 副本、清理、GDB/MI 错误，以及入口更新、产物被替换或构建中断时的提示。解包 VSIX，核对全部插件 JS、清单和 README 与工作区一致。
- 用解包插件复测了 TC264 GPIO、TC387 GPIO / UART、CYT2BL3 摄像头、CYT4BB7 双核 IPC 五个例程，另在含中文和空格的目录中复测四款芯片。各例程的构建、侧栏入口和离线自检均通过。再次构建时均跳过了编译和链接。另在关闭 SDK 缓存复用时验证了 CYT 三个核的重新编译和增量编译。
- 复现了 Windows Arm GDB 通过 MI 直接加载中文绝对路径 ELF 失败的问题。修复后，在中文工程目录下，CM4 的 `main` 定位到第 81 行，CM7_0 和 CM7_1 分别定位到各自源文件的第 79 行。TriCore 工具将 TC264 / TC387 的 `core0_main` 映射到第 71 / 73 行。行号对应本次例程。
- 在真实 VS Code 和 Cortex-Debug 中测试 CM4、CM7_0、CM7_1 的 Launch 和 Attach 共六次。用本机回环模拟已暂停的内核，核对断点已验证、指令地址、栈帧源码完整路径及行号。会话关闭后未发现残留的符号副本。
- 另用临时编译的 UTF-8 示例运行两次模拟调试。Launch、Attach 的监视表达式 `&计数器` 都返回了正确的中文符号名和与 `nm` 一致的地址。模拟内存没有装入固件数据，这项测试仅验证变量名与地址。GDB 控制台的 `info line` 仍可能报告 CP1252 到 UTF-32 转换警告，未更改系统或工具链编码。
- 未连接探针、操作实板、执行固件、烧录或复位。未验证设备连接、板上断点、OpenOCD 写入流程或 winIDEA 工作区。
- VSIX 的 SHA-256 为 `338f24155db61ca1a533636b851b9cf8e35c7b47d3b6d3d88cf6b11c1b9acc30`。

### 复测模拟调试

用独立的 VS Code 用户目录和例程副本。工作区包含上述四款芯片的中文路径工程，各自作为根文件夹，`seekfree.targetCore` 设为 `dual`。使用独立测试工具目录，保留真实编译工具、GDB 和脚本，在该测试目录中以内容恰好为 `OFFLINE TEST ONLY` 的纯文本文件占位 OpenOCD。不要覆盖已安装的工具。

先用 `--extensionTestsPath` 指向 `test/vscode.cjs` 运行构建与自检，再加载 Cortex-Debug 及其依赖，指向 `test/debug-resolve.cjs` 运行模拟调试。测试会在启动硬件适配器前拦截真实配置，仅放行连到 `127.0.0.1` 随机端口的模拟会话。模拟器仅提供断点和栈帧检查所需的寄存器与内存应答。

---

# Seekfree Embedded IDE 0.5.6 验证记录

2027-01-01 · Windows · VS Code 隔离扩展宿主

- 26 项 Node 测试通过，覆盖 JSONC 注释、BOM、尾逗号、重复生成、非法文件保护、双核选项和调试前的项目、目标核、构建与取消检查。Attach 不触发编译。
- 解包 VSIX，逐文件核对插件 JS 与源码一致。TC264 GPIO、TC387 GPIO / UART、CYT2BL3 摄像头、CYT4BB7 双核 IPC 五例程复测通过。AURIX 工具菜单与调试 ELF 定位检查通过。
- 在隔离宿主用真实构建命令测试 CYT 调试前处理，覆盖 CM4、CM7_0、CM7_1 的烧录及附加配置。离线 GDB 能将 main 映射到 main_cm4.c 第 81 行、main_cm7_0.c 和 main_cm7_1.c 第 79 行。GDB 报过 CP1252 到 UTF-32 转换警告，未验证中文符号显示。
- 测试只运行到调试配置解析和离线符号读取。未启动适配器会话、连接探针、烧录或复位，未验证实板断点及 winIDEA 工作区。
- VSIX 的 SHA-256 为 `7a7b7023da972b021217ed0545b2ca8993af0257c8747c242dd6ca91f820e717`。

---

# Seekfree Embedded IDE 0.5.5 验证记录

2027-01-01 · Windows · VS Code 隔离扩展宿主

- 24 项 Node 测试通过。解包 VSIX 后在 TC387 GPIO、TC387 UART、TC264 GPIO、CYT4BB7 双核 IPC、CYT2BL3 摄像头五个例程上通过构建与增量检查。三个 AURIX 例程通过调试 ELF 源码定位检查。
- 使用 VS Code 原生 TreeItem 检查侧栏的当前目标、三个操作入口、下载确认参数、工具及例程折叠、成功任务摘要、调试 ELF 快捷入口。模拟缺失工具链和编译错误，检查提示、默认展开状态与诊断跳转命令。
- 未连接开发板，未执行检测下载器或下载。F8 保留原有直接下载行为。未验证所有主题和窗口尺寸。
- VSIX 的 SHA-256 为 `a96a331b405b90d137a7aad512d2f4e9b9e9917c9e1d092fe4a35e0e56c66aa9`。

---

# Seekfree Embedded IDE 0.5.4 验证记录

2027-01-01 · Windows · VS Code 隔离扩展宿主 · AURIX Development Studio 1.10.28

- 24 项 Node 测试通过。工具链检查在本机找到了 DAS64、tas_server.exe 和 ADS 内置的 winIDEA。这个检查只读取文件，不验证探针、服务运行状态或授权。
- 加载解包后的 VSIX，逐飞 TC387 GPIO、TC387 UART、TC264 GPIO、CYT4BB7 双核 IPC、CYT2BL3 摄像头五个例程的普通构建及重复构建全部通过。
- 三个 AURIX 例程均通过调试构建。用 TriCore nm 和 addr2line 检查 core0_main，全部映射到各自的 user/cpu0_main.c。GPIO 例程中 TC264 对应第 71 行，TC387 对应第 73 行。再次生成调试 ELF 时编译 0 个文件并跳过链接，普通 ELF、HEX 和已有的 C/C++ 配置逐字节不变。
- 未连接、烧录或复位开发板。未验证实板断点、单步和变量读取。AURIX 的 VS Code F5 调试仍未接入。
- VSIX 的 SHA-256 为 `b4704affcc817fa2983ed9434991d4377a475f893fb8524c92896e6fa7d2dbb8`。

---

# Seekfree Embedded IDE 0.5.3 验证记录

2026-12-31 · VS Code 1.151.1 · Microsoft C/C++ 1.33.1

- CYT2BL3 摄像头例程中缺少两个可选目录，C/C++ 在生成的 includePath 中报告两条路径警告。新版仅从编辑器的备用搜索路径中略过不存在的目录，保留 GCC 和编译数据库的原始参数。目录补齐后，重新编译即可同步。
- 在隔离宿主加载解包的 0.5.3，复测 TC387 GPIO、TC264 GPIO、CYT4BB7 双核 IPC 和 CYT2BL3 摄像头。四例程的构建、GBK 入口和本工程函数跳转均通过。逐项检查生成的 145、145、19 和 17 个目录，均存在。
- 在日常 VS Code 窗口中，使用专用配置重载工作区，F7 双核编译成功，问题面板清零。未连接开发板或执行 F8。
- 22 项 Node 测试通过，包含可选目录缺失、恢复、普通文件和绝对路径。VSIX 的 SHA-256 为 `2340252e18f42e6bc43f824031378cc46b8e75d21c887ac289174c5ee939f84a`。

---

# Seekfree Embedded IDE 0.5.2 验证记录

2026-12-31 · VS Code 1.151.1 · Microsoft C/C++ 1.33.1 · 四个独立工作区文件夹

## 补全与本工程函数跳转

同一窗口打开四个例程副本。初次索引期间，C/C++ 的定义提供程序有一次从 CYT2BL3 的 ips200_init 返回 TC264 的同名函数。新命令 `seekfree.goToProjectFunction` 使用当前例程和目标核的编译数据库限定候选源文件。原 F12 保留，新增 Ctrl+Alt+F12。

在隔离扩展宿主中加载解包版和 C/C++，依次打开下列入口、检查数据库、执行编译、将光标定位到调用处并执行新命令。断言目标路径属于原工程、文件名正确且选中文本等于函数名。

| 目标 | 入口 | 函数 | 实测目标文件 |
| --- | --- | --- | --- |
| TC387 GPIO | cpu0_main.c | gpio_init | TC387 工程的 zf_driver_gpio.c |
| TC264 GPIO | cpu0_main.c | gpio_init | TC264 工程的 zf_driver_gpio.c |
| CYT4BB7 IPC 双核 | main_cm7_0.c | ipc_send_data | zf_driver_ipc.c |
| CYT2BL3 摄像头 | main_cm4.c | ips200_init | zf_device_ips200.c |

四个入口均识别为 GBK，中文可读，数据库路径匹配，四项编译与本工程跳转均通过。验证调用了命令，没有模拟物理按键。该跳转查找 C 文件中的常规函数实现，不执行预处理或处理头文件内联函数。配置检查不表示索引完成，也不替代 C/C++ 语义分析。未验证硬件下载、启动或断点。

`npm test` 通过 21 项测试。逐项核对包内清单、README、脚本和图标。VSIX 的 SHA-256 为 `e2e16ac547f7fbb7de3002c2f7f519c8f3a9909836ecff75fdca0f21eebfecb7`。

---

# Seekfree Embedded IDE 0.5.1 验证记录

2026-12-31 · Windows · 独立 VS Code 扩展宿主 · 5 个逐飞例程副本

## 结果

VSIX 的 SHA-256 为 `2ae6f2bf0acbb1cfd61fa28475c65d817dec2c2719735c8e338096b7dc16e857`。比对了清单、README 和全部 13 个源码及图标文件。以下数据来自该包解压后在新的独立工作区内连续构建，统计包含命令调度，单次结果仅供参考。

| 例程 | 编译 / 总数 | 首次构建 | 未修改复编 |
| --- | ---: | ---: | ---: |
| TC387 GPIO | 228 / 228 | 42.970 s | 91 ms |
| TC387 UART | 127 / 228 | 23.502 s | 91 ms |
| TC264 GPIO | 214 / 214 | 25.088 s | 79 ms |
| CYT4BB7 IPC 双核 | 233 / 233 | 28.022 s | 198 ms |
| CYT2BL3 MT9V03X + IPS200 | 96 / 96 | 7.634 s | 83 ms |

- 核对 6 对非空 ELF / HEX、目标芯片、编译数据库和双核入口宏。TC387 UART 复用 101 个 SDK 文件，HEX 与 0.5.0 的全量重编结果逐字节一致。
- 同时编辑 TC387、TC264 的测试头文件，固定 TC387 后编译。TC387 改动已保存，TC264 文件仍为未保存状态，磁盘原文不变。另测 TC387 错误跳转至原文件第 140 行，恢复后仅重编一个文件。
- 18 项 Node 测试通过，涵盖保存失败、共享库选择、TC264 启动头和入口缺失、越界、乱序、地址别名及向量表外数据重叠等场景。TC264 仅检查逐飞默认布局和校验字段配对，未重算启动头 CRC。
- 全程未连接开发板。尚未验证 F8、启动和断点，其他实板注意事项见下方历史记录。

## 在隔离 VS Code 中复测

运行 `npm test` 可执行不需要开发板或编译器的 Node 测试。另有 `test/vscode.cjs` 用于配好本机工具链后的四平台回归，需事先准备逐飞例程副本。脚本通过 VS Code 打开侧边栏、按编辑器检查目标、执行编译并核对第二次构建跳过编译和链接。任一平台缺失或断言失败都会导致测试失败。测试只调用 F7 对应的构建命令，不下载固件。

将四种目标各至少一份完整例程副本直接添加为多根工作区文件夹。CYT4BB7 使用带两个入口的双核工程。把工作区的 `seekfree.targetCore` 设为 `dual`，按需指定 `seekfree.toolchainRoot` 和 `seekfree.aurixStudioRoot`，保存为 `examples.code-workspace`。构建会在副本中生成编译产物和 C/C++ 配置。建议将工作区保存在仓库外。以下 PowerShell 命令在仓库根目录执行，最后一项换成测试工作区路径。

```powershell
$profileDir = Join-Path $env:TEMP ("seekfree-test-" + [guid]::NewGuid())
code --new-window --wait --disable-extensions --disable-updates `
  --user-data-dir "$profileDir/user" --extensions-dir "$profileDir/extensions" `
  --extensionDevelopmentPath "$PWD" --extensionTestsPath "$PWD/test/vscode.cjs" `
  "D:/examples/examples.code-workspace"
```

---

# Seekfree Embedded IDE 0.5.0 验证记录

2026-12-29 至 2026-12-30 · Windows · VS Code 1.151.1 · 逐飞例程副本

## 最终安装包

使用独立用户目录和扩展目录从解包的 VSIX 启动扩展开发宿主。逐项比对清单、README、12 个 JavaScript 模块和活动栏图标。测试进程正常退出。VSIX 的 SHA-256 为 `e3423f32843d76d814de9791cd6e01a04a09e01018b9865174f0f559874d6e79`。

以下在同一窗口按表中顺序运行，每个工程先编译一次，再立即执行一次无改动构建。计时包含 VS Code 命令调度和产物检查。调用的是绑定 F7 的 `seekfree.build`，未模拟实体按键。单次本机测量不能代表其他电脑的耗时。

| 芯片和逐飞例程 | 本轮编译 / 总数 | 跨例程复用 | 首轮 | 无改动 |
| --- | ---: | ---: | ---: | ---: |
| TC387 E01 GPIO | 228 / 228 | 0 | 44.128 s | 94 ms |
| TC387 E02 UART | 127 / 228 | 101 | 24.622 s | 96 ms |
| TC264 E01 GPIO | 214 / 214 | 0 | 26.754 s | 79 ms |
| CYT4BB7 E13 IPC 双核 | 117 + 116 / 233 | 0 | 26.572 s | 192 ms |
| CYT2BL3 E8_05 MT9V03X + IPS200 | 96 / 96 | 0 | 8.591 s | 92 ms |

- 五个工程共 6 对 ELF / HEX。核对了目标、路径和文件大小。每次无改动重试均跳过编译与链接。TC387 UART 的 HEX 与该工程此前强制全量重编的 HEX 逐字节相同。此前同一轮 Node 试验中，UART 复用构建用时 29.176 s，全量用时 51.016 s。
- 通过 VS Code 命令聚焦工程视图、固定和解除固定、按活动编辑器选例程、离线检查工具链。TC387 的测试副本临时引入未声明标识符，确认中文诊断和跳转均定位到原始 `user/cpu0_main.c` 第 140 行。按原字节恢复后重编 1 个文件并清除错误。
- 检查五个工程的 C/C++ 配置指向有效的编译数据库。CYT4BB7 双核入口各自匹配 CY_CORE_CM7_0、CY_CORE_CM7_1。五个被测入口文件均推测为 GBK / GB18030。未验证不同版本 C/C++ 扩展的实际补全和「转到定义」行为。
- `npm test` 共 14 项通过。新增取消恢复、跨例程缓存命中与失效、中文分块解码与错误解析、配置保留测试。窗口内缓存只复用符合条件的 SDK 文件，重启窗口后不保留。关闭跨例程复用仍可使用当前工程的增量构建。
- 测试未触发 F8，未验证上板下载、启动、外设、断点或多核时序。实板注意事项和既有告警见下方 0.4.0 记录。演示使用隔离配置，日常使用的 VS Code 插件没有升级。

---

# Seekfree Embedded IDE 0.4.0 验证记录

2026-12-29 · Windows · VS Code 1.151.1 · TriCore GCC 11.3.1 · Arm GNU Toolchain 13.3.1

## 验证结论

四款 MCU 的 8 个逐飞工程副本均通过编译和链接。两个 CYT4BB7 工程各生成两份固件，共核对 10 对 ELF 和 HEX。未连接硬件，未测试烧录、启动、外设和断点。

VSIX 解压后核对了 9 个 JS 模块、清单和 README 的字节内容。在临时用户数据和扩展目录里加载解压版，通过 VS Code API 依次打开入口文件、执行 F7 绑定的 `seekfree.build`，检查所选芯片、产物路径和非零文件大小。以下为同一轮无改动复测，耗时包含命令调度，两个核合并计时。没有测量实体键盘输入。

| 芯片 | 逐飞示例 | 编译单元数 | 无改动耗时 |
| --- | --- | ---: | ---: |
| TC264 | E01 GPIO | 214 | 382 ms |
| TC387 | E01 GPIO | 228 | 250 ms |
| TC387 | E12 中断，CPU1 测试副本 | 228 | 155 ms |
| TC387 | E14 变量与代码分区 | 228 | 297 ms |
| CYT4BB7 | E01 GPIO | 117 + 116 | 320 ms |
| CYT4BB7 | E13 IPC | 117 + 116 | 392 ms |
| CYT2BL3 | E01 GPIO | 96 | 241 ms |
| CYT2BL3 | E8_05 MT9V03X 与 IPS200 | 96 | 376 ms |

## 可复查的行为

- 在 TC264 E01 副本中给 user/isr_config.h 添加一条 #error。0.3.4 仍跳过 214 个编译单元。加入依赖检查后识别出 10 个受影响单元，编译报错并停止。恢复头文件后重新构建通过。
- E12 原始配置将 CCU6_0_CH0_INT_SERVICE 设为 IfxSrc_Tos_cpu0。先按原配置编译，再在副本中改为 IfxSrc_Tos_cpu1。链接映射中，优先级 50 从 .intvec_tc0_50 转到了 .intvec_tc1_50。
- E14 的目标文件中 test_value 位于 .data_cpu0，delay_tset 位于 .cpu0_psram。示例空延时循环可被 -O2 优化，链接器也会移除无引用段。目标文件分区正确不能证明实机延时正确。
- TC264 的 led_state 和 delay_time 现在位于 0x70000000 和 0x70000002。转换分区指令后最终 HEX 与 0.3.4 存在差异，启动头一致。
- 带中文和空格的路径另测了 TC387 和 CYT2BL3 GPIO 的全量构建。运行 `npm test` 可重复执行 10 项不依赖开发板和编译器的自动化测试。

## 实板前需要确认

- CYT2BL3 限逐飞默认分区、EA02 目标和已适配 CM4 的 CM0+ 引导。TC387 的应用 HEX 排除 UCB，依赖已有引导。未测试自定义分区。
- 例程构建仍有告警，包括 TriCore 的 RWX 加载段、部分 CYT 库的 wchar_t 宽度差异、Flash 指针类型、M_PI 重定义和未实现的系统调用。需要依实际工程核对这些接口，尤其是串口重定向、工作 Flash 与预编译库。
- 首次上板宜从 GPIO 开始，核对下载回读、断电重启和时钟，再逐项测中断、双核通信、摄像头和调试。AURIX 的 F5 调试尚未实现。

VSIX SHA-256 为 `29e9f9d63a4c32f3e7d8f32a698c727d4536ea66e17c06c0453a7f51db3f115d`。
