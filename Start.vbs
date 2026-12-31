' ===================================================================
'  DODGE CHAOS 起動（通常の入口）
'
'  利用者がダブルクリックするのはこのファイルだけです。
'  コンソールを出さずに起動し、画面はブラウザーに出ます。
'  起動しないときは start.bat を実行すると原因が表示されます。
'
'  --- keep this file in CP932 (Shift-JIS) with CRLF line endings ---
'  WSH reads a .vbs with the system ANSI code page (932 on Japanese
'  Windows). core/tests/launch_files.rs checks it.
' ===================================================================
Option Explicit

Const APP_NAME = "DODGE CHAOS"

Dim shell, fso, here, exe
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
exe = fso.BuildPath(here, "DodgeChaos.exe")

If Not fso.FileExists(exe) Then
    MsgBox "DodgeChaos.exe が見つかりません。" & vbCrLf & vbCrLf & _
           "探した場所: " & exe & vbCrLf & vbCrLf & _
           "このファイルは、アプリ一式が入ったフォルダーの中から" & vbCrLf & _
           "実行してください（ショートカットを作るのは大丈夫です）。", _
           vbCritical, APP_NAME
    WScript.Quit 1
End If

' 起動後も動き続けるので、待たずに抜ける（False）。
' 失敗したときは、EXE がブラウザーに理由の画面を出す
shell.Run Chr(34) & exe & Chr(34) & " --browser", 0, False
