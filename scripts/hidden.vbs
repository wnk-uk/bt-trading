' Run a file without a console window (Task Scheduler): wscript scripts\hidden.vbs <file>
' Closing a visible cmd window would kill the engine, so tasks launch through this.
CreateObject("WScript.Shell").Run """" & WScript.Arguments(0) & """", 0, True
