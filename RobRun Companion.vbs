' RobRun Companion - silent launcher (no console window).
' Double-click this file or use the desktop shortcut. Extra arguments are passed to Electron.
Option Explicit
Dim fso, sh, base, exe, argLine, i
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

base = fso.GetParentFolderName(WScript.ScriptFullName)
exe = base & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(exe) Then
  MsgBox "Electron not found:" & vbCrLf & exe & vbCrLf & vbCrLf & _
         "Open a terminal in " & base & " and run: npm install", vbExclamation, "RobRun Companion"
  WScript.Quit 1
End If

argLine = """" & base & """"
For i = 0 To WScript.Arguments.Count - 1
  argLine = argLine & " " & WScript.Arguments(i)
Next

sh.CurrentDirectory = base
sh.Run """" & exe & """ " & argLine, 1, False
