@echo off
rem  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
rem  Everything above the chcp line must stay ASCII (core/tests/launch_files.rs).
chcp 932 >nul 2>&1
rem ===================================================================
rem  DODGE CHAOS 診断起動
rem
rem  普段は Start.vbs を使ってください。こちらは「起動しないとき」に
rem  原因を見るためのもので、コンソールを開いたまま経過を表示します。
rem
rem      start.bat            起動する（この窓を閉じるとアプリも終了します）
rem      start.bat --check    実行環境の確認だけして終わる
rem ===================================================================
setlocal
title DODGE CHAOS - 診断起動
set "EXE=%~dp0DodgeChaos.exe"
if not exist "%EXE%" (
    echo [エラー] DodgeChaos.exe が見つかりません: %~dp0
    pause
    exit /b 1
)

echo === 実行環境の確認 ===
start "" /b /wait "%EXE%" --check
if errorlevel 1 (
    echo.
    echo 上のメッセージを確認してください。
    pause
    exit /b 1
)
if "%~1"=="--check" (
    pause
    exit /b 0
)

echo.
echo === 起動 ===
echo この窓を閉じるとアプリも終了します。
echo 終了するときは stop.bat を実行するか、ブラウザーの画面を閉じてください。
echo.
start "" /b /wait "%EXE%" --browser --console %*
set "RC=%errorlevel%"
echo.
if not "%RC%"=="0" (
    echo [エラー] 起動に失敗しました。上のメッセージを確認してください。
    echo          ログの場所: %LOCALAPPDATA%\DodgeChaos\logs （日付の新しいもの）
) else (
    echo 終了しました。この窓は閉じてかまいません。
)
pause
exit /b %RC%
