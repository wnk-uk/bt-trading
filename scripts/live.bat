@echo off
REM BT live engine: realtime virtual trading for the investor league (run at logon, stays running)
cd /d C:\dev\bt
if not exist logs mkdir logs
"C:\Program Files\nodejs\node.exe" scripts\live.mts >> logs\live.log 2>&1
