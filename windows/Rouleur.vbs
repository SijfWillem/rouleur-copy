' Rouleur launcher - opens the app in your default browser, no console window.
' The app lives one folder up (the same files the Mac build uses) - there is
' deliberately no second copy in here to drift out of date.
Dim fso, shell, here, root, target
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
root = fso.GetParentFolderName(here)
target = fso.BuildPath(root, "index.html")

If Not fso.FileExists(target) Then
  MsgBox "Couldn't find index.html in:" & vbCrLf & root & vbCrLf & vbCrLf & _
         "Keep this 'windows' folder inside the Rouleur folder.", 16, "Rouleur"
  WScript.Quit 1
End If

shell.Run """" & target & """", 1, False
