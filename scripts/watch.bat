@echo off
REM BT watch: realtime TP/SL watcher for paper variants (run at logon via hidden.vbs, stays running)
cd /d C:\devt
if not exist logs mkdir logs
"C:\Program Files
odejs
ode.exe" scripts\watch.mts >> logs\watch.log 2>&1
