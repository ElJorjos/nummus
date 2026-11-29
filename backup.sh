#!/usr/bin/env bash
# Copia consistente de la base de datos (se puede ejecutar con la app encendida).
# Uso: ./backup.sh [carpeta_destino]      Conserva 30 días.  Ideal en cron: 0 3 * * * /opt/finanzas/backup.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DB="${FINANZAS_DB:-$HERE/data/finanzas.db}"
OUT="${1:-$HERE/backups}"
mkdir -p "$OUT"
FILE="$OUT/finanzas-$(date +%F-%H%M).db"
python3 - "$DB" "$FILE" <<'PY'
import sqlite3, sys
src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.close(); src.close()
PY
find "$OUT" -name 'finanzas-*.db' -mtime +30 -delete
echo "$FILE"
