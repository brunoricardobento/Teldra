Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
appDir = fso.GetParentFolderName(scriptDir)
shell.CurrentDirectory = appDir
nodeExe = "node"
If fso.FileExists(appDir & "\node\node.exe") Then nodeExe = """" & appDir & "\node\node.exe"""
shell.Run nodeExe & " server.js serve --porta 8388 --montar auto", 0, False
