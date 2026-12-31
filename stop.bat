@echo off
rem  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
rem  Everything above the chcp line must stay ASCII (core/tests/launch_files.rs).
chcp 932 >nul 2>&1
rem ===================================================================
rem  DODGE CHAOS 停止（人が使う入口）
rem
rem      stop.bat            停止する
rem      stop.bat --status   動いているか確認するだけ
rem      stop.bat --force    応答しないときに強制終了する
rem
rem  戻り値: 0 = 止めた・動いていない / 3 = 処理中のため止めなかった / 1 = 失敗
rem ===================================================================
setlocal
set "EXE=%~dp0DodgeChaos.exe"
if not exist "%EXE%" (
    echo DodgeChaos.exe が見つかりません: %~dp0
    exit /b 1
)
start "" /b /wait "%EXE%" --stop %*
exit /b %errorlevel%
