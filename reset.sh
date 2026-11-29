#!/usr/bin/env bash
# Deja la app como recién instalada: sin usuarios, cuentas, movimientos, metas ni copias.
# Uso:
#   ./reset.sh                 guarda antes una copia de lo viejo en ../finanzas-datos-viejos-FECHA
#   ./reset.sh --borrar-todo   borra todo sin guardar nada (no se puede deshacer)
set -euo pipefail
cd "$(dirname "$0")"
MODO="${1:-}"
if [ -n "$MODO" ] && [ "$MODO" != "--borrar-todo" ]; then echo "Opción desconocida: $MODO"; exit 1; fi

echo "Esto borra TODOS los usuarios y datos de esta instalación."
[ "$MODO" = "--borrar-todo" ] && echo "No se guardará ninguna copia." || echo "Antes se guardará una copia en ../finanzas-datos-viejos-<fecha>."
read -r -p 'Escribe BORRAR para continuar: ' R
[ "$R" = "BORRAR" ] || { echo "Cancelado, no se tocó nada."; exit 1; }

HAY_DOCKER=0; command -v docker >/dev/null 2>&1 && [ -f docker-compose.yml ] && HAY_DOCKER=1
[ "$HAY_DOCKER" = 1 ] && docker compose down

if [ -d data ]; then
  if [ "$MODO" = "--borrar-todo" ]; then
    rm -rf data
  else
    DEST="../finanzas-datos-viejos-$(date +%F-%H%M)"
    mv data "$DEST"
    echo "Copia de lo anterior: $(cd "$DEST" && pwd)  (bórrala tú cuando estés seguro)"
  fi
fi
mkdir -p data
echo "Listo: la app quedó en cero."

if [ "$HAY_DOCKER" = 1 ]; then
  docker compose up -d
  echo "Abre la página y crea tu usuario administrador (el primero que se registra queda como propietario)."
fi
