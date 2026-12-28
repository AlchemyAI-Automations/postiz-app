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
DEPLOYED=.deployed-image
TARGET=${1:-latest}
DB=alchemyai-db
log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
stop() { log "ALTO: $*"; exit 1; }
# Uno a la vez, y antes del sello: el respaldo y la etiqueta de rollback llevan su nombre
exec 9> .deploy.lock
flock --nonblock 9 || stop "hay otro despliegue en curso."
STAMP=$(date -u +%Y%m%d-%H%M%S)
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
# Completa: una respuesta cortada tambien trae su 200
api_answers() {
  local code
  code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' http://127.0.0.1:4007/api/auth/can-register) && [ "$code" = 200 ]
}
# La palabra completa: NOT_SERVING tambien la trae
temporal_serves() {
  local health
  health=$(docker exec postiz-temporal sh -c 'temporal operator cluster health --address $(hostname -i):7233' 2>/dev/null) && [[ " ${health//[^A-Z_]/ } " == *' SERVING '* ]]
}
# Cada red con un canal conectado y prendido, aunque hoy no tenga worker
connected_networks() {
  psql_postiz "SELECT DISTINCT lower(split_part(\"providerIdentifier\", '-', 1)) FROM \"Integration\" WHERE \"deletedAt\" IS NULL AND NOT disabled;" | tr '\n' ' '
}
# Si el contenedor nuevo atiende una cola: los workers se llaman <proceso>@<contenedor>
polled() { # cola, tipo
  local pollers
  pollers=$(docker exec postiz-temporal sh -c "temporal task-queue describe --task-queue $1 --task-queue-type $2 --address \$(hostname -i):7233" 2>/dev/null) || return 1
  [[ $pollers == *"@$host"* ]]
}
missing_queues() {
  local networks
  networks=$(connected_networks) || { echo 'no se sabe que redes estan conectadas'; return; }
  polled main workflow || printf 'main (flujos) '
  for queue in main $networks; do polled "$queue" activity || printf '%s ' "$queue"; done
}

# 1. Lo que se revisa antes de trabajar
check_overdue
networks=$(connected_networks) || stop "no se pudo preguntar que redes estan conectadas."
log "redes que tienen que quedar con worker: ${networks:-ninguna}"

# 2. Respaldo de la base
mkdir -p backups
docker exec "$DB" pg_dump -U alchemyai -d postiz --no-owner | gzip > "backups/postiz-db-$STAMP.sql.gz"
chmod 600 "backups/postiz-db-$STAMP.sql.gz"
log "respaldo: backups/postiz-db-$STAMP.sql.gz"

# 3. A que imagen se vuelve: la ultima que termino en «Desplegado», y si no esta anotada, la que corre. La que corre pudo
# quedar de un intento que fallo
containers=$(docker ps -a --format '{{.Names}}') || stop "docker no dice que contenedores hay."
previous=
if grep -qx postiz-app <<< "$containers"; then
  if [ -s "$DEPLOYED" ]; then
    previous=$(cat "$DEPLOYED")
  else
    previous=$(docker inspect postiz-app -f '{{.Image}}') || stop "no se pudo leer que imagen corre."
  fi
  docker tag "$previous" "postiz-app:rollback-$STAMP" || stop "no se pudo etiquetar la imagen ${previous:7:12}: no habria como volver."
  log "rollback disponible: ./deploy.sh rollback-$STAMP"
else
  posts=$(psql_postiz 'SELECT count(*) FROM "Post";') || stop "no se pudo preguntar cuantos posts hay."
  [ "$posts" = 0 ] || stop "la base tiene $posts posts y no hay contenedor postiz-app: no es una primera instalacion, y no se sabe a que imagen volver."
  log "primera instalacion: no hay imagen a la cual volver"
fi
# compose levanta :latest. Si esto no termina en «Desplegado», es otra vez la de antes. Y si la nueva ya arranco, su
# esquema esta en la base: solo el rollback de este script arranca la de antes sin sincronizar el suyo
is_deployed=
is_switched=
on_exit() {
  [ -z "$is_deployed" ] || return 0
  if [ -z "$previous" ]; then log "No hay version anterior a la cual volver."; return 0; fi
  docker tag "$previous" "$IMG:latest" || log "OJO: $IMG:latest no volvio a la imagen de antes."
  [ -z "$is_switched" ] || log "Para volver, solo ./deploy.sh rollback-$STAMP. Nunca con docker compose: ver «Volver atras» en ALCHEMYAI.md."
}
trap on_exit EXIT
trap 'exit 1' HUP INT TERM

# 4. Imagen nueva. Se usa su id: una etiqueta la puede mover otro, y la de candidata solo evita que alguien la limpie
case "$TARGET" in
  rollback-*)
    # La imagen anterior sincroniza la base con SU esquema al arrancar, y querria quitar las tablas nuevas. Es la misma
    # imagen con el arranque de siempre (pm2-run en package.json) sin ese paso (prisma-db-push).
    docker image inspect "postiz-app:$TARGET" > /dev/null
    want=$(printf 'FROM postiz-app:%s\nCMD ["sh", "-c", "nginx && (pm2 delete all || true) && pnpm run --parallel pm2 && pm2 logs"]\n' "$TARGET" |
      docker build --quiet --pull=false -t "$CANDIDATE" -)
    ;;
  *)
    docker pull --quiet "$IMG:$TARGET"
    want=$(docker image inspect "$IMG:$TARGET" -f '{{.Id}}')
    docker tag "$want" "$CANDIDATE"
    # la descarga pudo mover :latest, y hasta el cambio es la que corre
    if [ -n "$previous" ]; then docker tag "$previous" "$IMG:latest"; fi
    ;;
esac
[[ $want == sha256:* ]] || stop "no se sabe que imagen es la nueva: «$want»."
log "imagen: ${want:7:12}"

# 5. Dependencias primero; la app espera a que Temporal responda (race de julio 2026)
docker compose up -d postiz-redis temporal-elasticsearch postiz-temporal
for i in $(seq 1 36); do
  if temporal_serves; then break; fi
  sleep 5
done
temporal_serves || stop "temporal no responde tras 180 s."

# 6. El cambio
check_overdue
is_switched=1
docker tag "$want" "$IMG:latest"
docker compose up -d --pull never postiz
running=$(docker inspect postiz-app -f '{{.Image}}')
[ "$running" = "$want" ] || stop "postiz-app corre ${running:7:12}, se esperaba ${want:7:12}."
host=$(docker exec postiz-app hostname)

# 7. Sin workers la API contesta y no se publica nada. La API se revisa al final otra vez: pudo caerse mientras tanto
missing='no se sabe'
for i in $(seq 1 120); do
  if api_answers; then
    missing=$(missing_queues)
    if [ -z "$missing" ] && api_answers; then
      echo "$want" > "$DEPLOYED"
      is_deployed=1
      log "Desplegado."
      exit 0
    fi
  elif [ "$(docker logs postiz-app 2>&1 | grep -c 'accept-data-loss')" != 0 ]; then
    docker logs postiz-app 2>&1 | grep -A6 'There might be data loss' | grep -v 'postgresql://' | head -12
    stop "prisma db push se detuvo por esa advertencia de perdida de datos. No la aceptes."
  fi
  sleep 5
done
stop "NO esta desplegado tras 10 minutos: la API no contesta, o nadie atiende: ${missing:-nada falta}. Revisa docker logs postiz-app y docker exec postiz-app pm2 logs orchestrator."
