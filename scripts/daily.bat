@echo off
REM BT daily: Upbit candle collect + live paper trading (run after KST 09:00 daily candle close)
cd /d C:\dev\bt
if not exist logs mkdir logs
echo ===== %DATE% %TIME% daily start >> logs\daily.log
call "C:\Program Files\nodejs\npm.cmd" run daily >> logs\daily.log 2>&1
echo ===== %DATE% %TIME% daily end (exit %ERRORLEVEL%) >> logs\daily.log
