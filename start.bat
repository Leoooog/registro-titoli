@echo off
rem Avvia il Registro Titoli e apre il browser. Chiudi questa finestra per fermarlo.
rem Database e PDF vengono salvati in questa cartella.
cd /d "%~dp0app"
if "%TITOLI_PORT%"=="" set TITOLI_PORT=8765
set PY=
where py >nul 2>nul && set PY=py -3
if "%PY%"=="" where python >nul 2>nul && set PY=python
if "%PY%"=="" (
    echo Python 3 non trovato: installalo da https://www.python.org/downloads/
    echo durante l'installazione spunta "Add python.exe to PATH".
    pause
    exit /b 1
)
%PY% aggiorna.py
start "" "http://127.0.0.1:%TITOLI_PORT%"
%PY% server.py
pause
