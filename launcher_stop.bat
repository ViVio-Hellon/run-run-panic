@echo off
rem  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
rem  Everything above the chcp line must stay ASCII (core/tests/launch_files.rs).
chcp 932 >nul 2>&1
rem  DODGE CHAOS 停止の入口（ランチャー用）。0 = 止めた・動いていない / 3 = 処理中 / 1 = 失敗
setlocal
set "EXE=%~dp0DodgeChaos.exe"
if not exist "%EXE%" (
    echo DodgeChaos.exe が見つかりません: %~dp0
    exit /b 1
)
start "" /b /wait "%EXE%" --stop %*
exit /b %errorlevel%
