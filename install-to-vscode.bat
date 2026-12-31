@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo [1/2] 正在打包 Seekfree Embedded IDE 插件 (.vsix)...
node scripts\package-vsix.cjs
if errorlevel 1 (
    echo 打包失败，请检查 Node.js 是否可用。
    pause
    exit /b 1
)

echo [2/2] 正在安装插件到本机 VS Code...
for /f "delims=" %%F in ('node -p "require('./package.json').name + '-' + require('./package.json').version + '.vsix'"') do set "VSIX=%%F"
if not defined VSIX exit /b 1
call code --install-extension "%~dp0%VSIX%" --force
if errorlevel 1 (
    echo 自动调用 code 命令失败，你也可以在 VS Code 扩展栏右上角点击 "..." -^> "从 VSIX 安装..." 手动选择本目录生成的 .vsix 文件。
    pause
    exit /b 1
)

echo.
echo 安装完成！请重启或重新加载 VS Code 窗口即可看到底部与右上角的「编译 / 下载」按钮。
pause
