#!/bin/sh
# Pubblica una nuova versione: ./pubblica.sh 1.1.0 "cosa è cambiato"
set -e
cd "$(dirname "$0")"
[ $# -eq 2 ] || { echo 'Uso: ./pubblica.sh 1.1.0 "cosa è cambiato"'; exit 1; }
echo "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "Versione non valida: $1"; exit 1; }
echo "$1" > app/VERSIONE
git add -A
git commit -m "v$1: $2"
git push
gh release create "v$1" --title "v$1" --notes "$2" --target "$(git rev-parse HEAD)"
