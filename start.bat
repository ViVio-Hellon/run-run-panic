@echo off
rem  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
rem  Everything above the chcp line must stay ASCII. cmd.exe parses a .bat
rem  with the console code page, so the page has to be set before the
rem  first non-ASCII byte. tests/python/test_launch_files.py enforces this.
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

rem  共有フォルダー（\\サーバー\...）は現在地にできないので pushd を使う
pushd "%~dp0" || (
    echo [エラー] このフォルダーに移動できませんでした: %~dp0
    pause
    exit /b 1
)
title DODGE CHAOS - 診断起動

python --version >nul 2>&1
if errorlevel 1 (
    echo.
    echo [エラー] Python が見つかりません。
    echo   https://www.python.org/downloads/ からインストールし、
    echo   インストーラーの最初の画面で「Add python.exe to PATH」にチェックを入れてください。
    echo.
    goto :failed
)

echo === 実行環境の確認 ===
python start_app.py --check
if errorlevel 1 (
    echo.
    echo 上のメッセージを確認してください。
    goto :failed
)

echo.
echo === 起動 ===
echo この窓を閉じるとアプリも終了します。
echo 終了するときは stop.bat を実行するか、ブラウザーの画面を閉じてください。
echo.
python start_app.py %*
if errorlevel 1 (
    echo.
    echo [エラー] 起動に失敗しました。上のメッセージを確認してください。
    echo          ログの場所: %LOCALAPPDATA%\DodgeChaos\logs （日付の新しいもの）
    echo.
    goto :failed
)

echo.
echo 終了しました。この窓は閉じてかまいません。
pause
popd
endlocal
exit /b 0

:failed
pause
popd
endlocal
exit /b 1
