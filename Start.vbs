' ===================================================================
'  DODGE CHAOS 起動（通常の入口）
'
'  利用者がダブルクリックするのはこのファイルだけです。
'  コンソールを出さずに起動し、画面はブラウザーに出ます。
'  起動しないときは start.bat を実行すると原因が表示されます。
'
'  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
'  WSH reads a .vbs with the system ANSI code page (932 on Japanese
'  Windows). tests/python/test_launch_files.py checks it.
' ===================================================================
Option Explicit

Const APP_NAME = "DODGE CHAOS"

Dim shell, fso, here, script, cmd
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(here, "start_app.py")

' 本体が同じフォルダーにあるか。pythonw は画面を持たないので、
' 無いまま起動すると本当に「何も起きない」ように見える
If Not fso.FileExists(script) Then
    MsgBox "start_app.py が見つかりません。" & vbCrLf & vbCrLf & _
           "探した場所: " & script & vbCrLf & vbCrLf & _
           "このファイルは、アプリ一式が入ったフォルダーの中から" & vbCrLf & _
           "実行してください（ショートカットを作るのは大丈夫です）。", _
           vbCritical, APP_NAME
    WScript.Quit 1
End If

' Python があるか先に確かめる
If shell.Run("cmd /c python --version", 0, True) <> 0 Then
    MsgBox "Python が見つかりません。" & vbCrLf & vbCrLf & _
           "https://www.python.org/downloads/ からインストールし、" & vbCrLf & _
           "インストーラーの最初の画面で「Add python.exe to PATH」に" & vbCrLf & _
           "チェックを入れてください。" & vbCrLf & vbCrLf & _
           "詳しい原因は start.bat で確認できます。", _
           vbCritical, APP_NAME
    WScript.Quit 1
End If

' 実際に使うのは画面を出さない pythonw。python はあるのに pythonw が無い入れ方もある
If shell.Run("cmd /c pythonw --version", 0, True) <> 0 Then
    MsgBox "pythonw が見つかりません。" & vbCrLf & vbCrLf & _
           "start.bat から起動してください（コンソールが開きます）。", _
           vbCritical, APP_NAME
    WScript.Quit 1
End If

' 起動後もサーバーが動き続けるので、待たずに抜ける（False）。
' 失敗したときは start_app.py がブラウザーにエラー画面を出す。
' 共有フォルダーから実行されることがあるので、パスは絶対パスで渡す
shell.CurrentDirectory = here
cmd = "pythonw " & Chr(34) & script & Chr(34)
shell.Run cmd, 0, False
