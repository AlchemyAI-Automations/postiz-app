#!/usr/bin/env bash
# Despliegue de Postiz (fork AlchemyAI) en el VPS. Ver ALCHEMYAI.md.
#
# Uso, en /home/alchemyai/Postiz:
#   ./deploy.sh              despliega la ultima imagen de main
#   ./deploy.sh <sha>        despliega una imagen concreta (ghcr ...:<sha>)
#   FORCE=1 ./deploy.sh      despliega aunque haya posts vencidos en cola
# Rollback: ./deploy.sh rollback-<AAAAMMDD-HHMMSS>  (imagen local postiz-app:rollback-*)
#   Vuelve solo el codigo, la base se queda como esta. No restaura respaldos: ver «Restaurar la base» en ALCHEMYAI.md.
# Si una revision falla, se detiene. No dice «Desplegado» hasta que contesta la API y cada red conectada tiene worker.
set -euo pipefail

cd "$(dirname "$0")"
IMG=ghcr.io/alchemyai-automations/postiz-app
CANDIDATE=postiz-app:candidate
TARGET=${1:-latest}
STAMP=$(date -u +%Y%m%d-%H%M%S)
DB=alchemyai-db
log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
stop() { log "ALTO: $*"; exit 1; }
psql_postiz() { docker exec "$DB" psql -U alchemyai -d postiz -At -c "$1"; }

# Posts vencidos en cola: al arrancar el worker saldrian todos de golpe
check_overdue() {
  local overdue
  overdue=$(psql_postiz "SELECT count(*) FROM \"Post\" WHERE \"deletedAt\" IS NULL AND state='QUEUE' AND \"publishDate\" < now() - interval '5 minutes';") || stop "no se pudo preguntar por los posts vencidos."
  case "$overdue" in
    0) ;;
    '' | *[!0-9]*) stop "la cuenta de posts vencidos no es un numero: «$overdue»." ;;
    *) [ "${FORCE:-0}" = 1 ] || stop "$overdue posts vencidos en cola. Reprogramalos o cancelalos (ver incident_postiz_temporal_worker_race) o corre con FORCE=1." ;;
  esac
}
api_answers() { [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4007/api/auth/can-register || true)" = 200 ]; }
# Si el contenedor nuevo atiende una cola: los workers se llaman <proceso>@<contenedor>
polled() { # cola, tipo
  local pollers
  pollers=$(docker exec postiz-temporal sh -c "temporal task-queue describe --task-queue $1 --task-queue-type $2 --address \$(hostname -i):7233" 2>/dev/null) || return 1
  [[ $pollers == *"@$host"* ]]
}
missing_queues() {
  polled main workflow || printf 'main (flujos) '
  for queue in main $networks; do polled "$queue" activity || printf '%s ' "$queue"; done
}

# 1. Lo que se revisa antes de trabajar. Las colas salen de los canales conectados, no de lo que hoy tenga worker
check_overdue
networks=$(psql_postiz "SELECT DISTINCT lower(split_part(\"providerIdentifier\", '-', 1)) FROM \"Integration\" WHERE \"deletedAt\" IS NULL AND NOT disabled;" | tr '\n' ' ') || stop "no se pudo preguntar que redes estan conectadas."
log "redes que tienen que quedar con worker: ${networks:-ninguna}"

# 2. Respaldo de la base
mkdir -p backups
docker exec "$DB" pg_dump -U alchemyai -d postiz --no-owner | gzip > "backups/postiz-db-$STAMP.sql.gz"
chmod 600 "backups/postiz-db-$STAMP.sql.gz"
log "respaldo: backups/postiz-db-$STAMP.sql.gz"

# 3. Imagen actual etiquetada para rollback
current=$(docker inspect postiz-app -f '{{.Image}}' 2>/dev/null || true)
if [ -n "$current" ]; then
  docker tag "$current" "postiz-app:rollback-$STAMP"
  log "rollback disponible: ./deploy.sh rollback-$STAMP"
fi

# 4. Imagen nueva, con su propia etiqueta: compose levanta :latest, que sigue siendo la que corre hasta el cambio
case "$TARGET" in
  rollback-*)
    # La imagen anterior sincroniza la base con SU esquema al arrancar, y querria quitar las tablas nuevas. Es la misma
    # imagen con el arranque de siempre (pm2-run en package.json) sin ese paso (prisma-db-push).
    docker image inspect "postiz-app:$TARGET" > /dev/null
    printf 'FROM postiz-app:%s\nCMD ["sh", "-c", "nginx && (pm2 delete all || true) && pnpm run --parallel pm2 && pm2 logs"]\n' "$TARGET" |
      docker build --quiet --pull=false -t "$CANDIDATE" - > /dev/null
    ;;
  *)
    docker pull --quiet "$IMG:$TARGET"
    docker tag "$IMG:$TARGET" "$CANDIDATE"
    if [ -n "$current" ]; then docker tag "$current" "$IMG:latest"; fi
    ;;
esac
want=$(docker image inspect "$CANDIDATE" -f '{{.Id}}')
log "imagen: ${want:7:12}"

# 5. Dependencias primero; la app espera a que Temporal responda (race de julio 2026)
docker compose up -d postiz-redis temporal-elasticsearch postiz-temporal
for i in $(seq 1 36); do
  health=$(docker exec postiz-temporal sh -c 'temporal operator cluster health --address $(hostname -i):7233' 2>/dev/null || true)
  if [[ $health == *SERVING* ]]; then break; fi
  sleep 5
done
[[ $health == *SERVING* ]] || stop "temporal no responde tras 180 s."

# 6. El cambio
check_overdue
docker tag "$CANDIDATE" "$IMG:latest"
docker compose up -d postiz
running=$(docker inspect postiz-app -f '{{.Image}}')
[ "$running" = "$want" ] || stop "postiz-app corre ${running:7:12}, se esperaba ${want:7:12}."
host=$(docker exec postiz-app hostname)

# 7. Sin workers la API contesta y no se publica nada. La API se revisa al final otra vez: pudo caerse mientras tanto
missing='no se sabe'
for i in $(seq 1 120); do
  if api_answers; then
    missing=$(missing_queues)
    if [ -z "$missing" ] && api_answers; then log "Desplegado."; exit 0; fi
  elif [ "$(docker logs postiz-app 2>&1 | grep -c 'accept-data-loss')" != 0 ]; then
    docker logs postiz-app 2>&1 | grep -A6 'There might be data loss' | grep -v 'postgresql://' | head -12
    stop "prisma db push se detuvo por esa advertencia de perdida de datos. No la aceptes. Para volver: ./deploy.sh rollback-$STAMP"
  fi
  sleep 5
done
stop "NO esta desplegado tras 10 minutos: la API no contesta, o nadie atiende: ${missing:-nada falta}. Revisa docker logs postiz-app y docker exec postiz-app pm2 logs orchestrator. Para volver: ./deploy.sh rollback-$STAMP"
