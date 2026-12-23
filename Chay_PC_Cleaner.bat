@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
    echo Dang cai dat Electron lan dau...
    call npm.cmd install --no-audit --no-fund
    if not exist "node_modules\electron\dist\electron.exe" (
        node node_modules\electron\install.js
    )
)
start "" "node_modules\electron\dist\electron.exe" .
