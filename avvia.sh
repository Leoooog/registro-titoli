#!/bin/sh
# Avvia il Registro Titoli e apre il browser. Chiudi con Ctrl+C.
# Database e PDF vengono salvati in questa cartella.
cd "$(dirname "$0")/app" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
    echo "Python 3 non trovato: installalo (vedi LEGGIMI.txt)."
    exit 1
fi
python3 aggiorna.py
URL="http://127.0.0.1:${TITOLI_PORT:-8765}"
if command -v xdg-open >/dev/null 2>&1; then APRI=xdg-open; else APRI=open; fi
(sleep 1 && "$APRI" "$URL" >/dev/null 2>&1) &
exec python3 server.py
