@echo off
REM Arena: local Ollama server (localhost only). Started at logon via Startup shortcut -> wscript hidden.vbs
set OLLAMA_HOST=127.0.0.1:11434
set OLLAMA_NUM_PARALLEL=2
set OLLAMA_MAX_LOADED_MODELS=1
if not exist C:\dev\bt\logs mkdir C:\dev\bt\logs
"C:\dev\tools\ollama\ollama.exe" serve >> C:\dev\bt\logs\ollama.log 2>&1
