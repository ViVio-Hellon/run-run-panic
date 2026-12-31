@echo off
rem  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
rem  Everything above the chcp line must stay ASCII (core/tests/launch_files.rs).
chcp 932 >nul 2>&1
rem  DODGE CHAOS 起動確認の入口（ランチャー用）。0 = 使える / 2 = 準備中 / 1 = 動いていない
setlocal
set "EXE=%~dp0DodgeChaos.exe"
if not exist "%EXE%" (
    echo DodgeChaos.exe が見つかりません: %~dp0
    exit /b 1
)
start "" /b /wait "%EXE%" --status --text
exit /b %errorlevel%
