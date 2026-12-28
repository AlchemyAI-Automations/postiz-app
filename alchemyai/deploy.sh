#!/usr/bin/env bash
# Despliegue de Postiz (fork AlchemyAI) en el VPS. Ver ALCHEMYAI.md.
#
# Uso, en /home/alchemyai/Postiz:
#   ./deploy.sh              descarga :latest y lo levanta
#   ./deploy.sh <sha>        despliega una imagen concreta (ghcr ...:<sha>)
#   FORCE=1 ./deploy.sh      despliega aunque haya posts vencidos en cola
# Rollback: ./deploy.sh rollback-<AAAAMMDD-HHMMSS>  (imagen local postiz-app:rollback-*)
#   Vuelve solo el codigo. La base se queda como esta: el esquema nuevo solo agrega, y la imagen anterior corre
#   encima sin sincronizarlo. No se restaura ningun respaldo.
# Restaurar la base (ultimo recurso, se pierde lo escrito despues del respaldo):
#   RESTORE_DB=si-pierdo-lo-posterior ./deploy.sh restore-db backups/postiz-db-<fecha>.sql.gz
#   Detiene Postiz, restaura, y antes de poder arrancar los workers marca como publicado lo que ya salio, para que
#   ningun post salga dos veces. Deja Postiz apagado; se levanta con ./deploy.sh <imagen>.
# Revision: ./deploy.sh audit
#   Solo lee. Lista lo que ya cruza de una organizacion a otra, o que esta version deja de publicar.
set -euo pipefail

cd "$(dirname "$0")"
IMG=ghcr.io/alchemyai-automations/postiz-app
TARGET=${1:-latest}
STAMP=$(date -u +%Y%m%d-%H%M%S)
DB=alchemyai-db
log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
psql_postiz() { docker exec "$DB" psql -U alchemyai -d postiz -At -c "$1"; }

if [ "$TARGET" = audit ]; then
  audit() { # titulo, consulta
    local rows; rows=$(docker exec "$DB" psql -U alchemyai -d postiz -At -F '  ' -v ON_ERROR_STOP=1 -c 'SET default_transaction_read_only = on' -c "$2" | grep -vx SET || true)
    if [ -n "$rows" ]; then echo "$1:"; echo "$rows" | sed 's/^/  /'; else echo "$1: nada"; fi
  }
  audit 'Webhooks con canales de otra organizacion (ya no se llaman hasta guardarlos otra vez)' \
    'SELECT w.id, w."organizationId", i.id FROM "Webhooks" w JOIN "IntegrationsWebhooks" x ON x."webhookId" = w.id JOIN "Integration" i ON i.id = x."integrationId" WHERE w."deletedAt" IS NULL AND i."organizationId" <> w."organizationId"'
  audit 'Canales en un grupo de otra organizacion (el grupo deja de verse)' \
    'SELECT i.id, i."organizationId", c.id FROM "Integration" i JOIN "Customer" c ON c.id = i."customerId" WHERE i."deletedAt" IS NULL AND c."orgId" <> i."organizationId"'
  audit 'Posts en cola con medios de otra organizacion (fallan al salir)' \
    'SELECT p.id, p."organizationId", m.id FROM "Post" p JOIN "Media" m ON m."organizationId" <> p."organizationId" AND strpos(p.image, m.id) > 0 WHERE p.state = '"'QUEUE'"' AND p."deletedAt" IS NULL'
  audit 'Posts en cola de un canal borrado (fallan al salir)' \
    'SELECT p.id, p."organizationId", p."publishDate" FROM "Post" p JOIN "Integration" i ON i.id = p."integrationId" WHERE p.state = '"'QUEUE'"' AND p."deletedAt" IS NULL AND i."deletedAt" IS NOT NULL'
  audit 'El mismo inicio de sesion en varias organizaciones (cada una renueva el suyo desde ahora)' \
    'SELECT "providerIdentifier", string_agg(DISTINCT "organizationId", '"', '"') FROM "Integration" WHERE "deletedAt" IS NULL AND "rootInternalId" IS NOT NULL GROUP BY "providerIdentifier", "rootInternalId" HAVING count(DISTINCT "organizationId") > 1'
  exit 0
fi

if [ "$TARGET" = restore-db ]; then
  FILE=${2:-}
  [ -s "$FILE" ] || { log "falta el respaldo: ./deploy.sh restore-db backups/postiz-db-<fecha>.sql.gz"; exit 1; }
  if [ "${RESTORE_DB:-}" != si-pierdo-lo-posterior ]; then
    log "ALTO: restaurar borra lo que se escribio despues del respaldo (posts, canales, organizaciones de Creatia)."
    log "Para volver a la imagen anterior no hace falta: ./deploy.sh rollback-<fecha>."
    log "Si de verdad es la base lo que hay que regresar: RESTORE_DB=si-pierdo-lo-posterior ./deploy.sh restore-db $FILE"
    exit 1
  fi
  gunzip -t "$FILE" || { log "el respaldo esta danado, no se toco nada"; exit 1; }

  # Nada publica mientras tanto, ni lo que ya estaba corriendo en Temporal
  docker compose stop postiz
  mkdir -p backups
  docker exec "$DB" pg_dump -U alchemyai -d postiz --no-owner | gzip > "backups/postiz-db-$STAMP-antes-de-restaurar.sql.gz"
  chmod 600 "backups/postiz-db-$STAMP-antes-de-restaurar.sql.gz"
  log "lo que habia: backups/postiz-db-$STAMP-antes-de-restaurar.sql.gz"

  # El respaldo se carga aparte: si falla, la base sigue como estaba
  docker exec "$DB" psql -U alchemyai -d postgres -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE IF EXISTS postiz_restored" -c "CREATE DATABASE postiz_restored"
  gunzip -c "$FILE" | docker exec -i "$DB" psql -U alchemyai -d postiz_restored -v ON_ERROR_STOP=1 -q > /dev/null

  # Que paso con cada post desde el respaldo: esos resultados mandan sobre lo que diga el respaldo
  docker exec "$DB" psql -U alchemyai -d postiz -v ON_ERROR_STOP=1 -q \
    -c "COPY (SELECT id, state, \"releaseId\", \"releaseURL\" FROM \"Post\" WHERE state IN ('PUBLISHED','ERROR')) TO STDOUT" \
    > "backups/postiz-results-$STAMP.tsv"
  chmod 600 "backups/postiz-results-$STAMP.tsv"
  {
    echo 'BEGIN;'
    echo 'CREATE TEMP TABLE results (id text PRIMARY KEY, state "State", "releaseId" text, "releaseURL" text);'
    echo 'COPY results FROM STDIN;'
    cat "backups/postiz-results-$STAMP.tsv"
    echo '\.'
    echo 'UPDATE "Post" p SET state = r.state, "releaseId" = r."releaseId", "releaseURL" = r."releaseURL" FROM results r WHERE p.id = r.id AND p.state <> r.state;'
    # Lo que ya vencio y no consta como publicado pudo salir justo entonces: lo decide una persona
    echo "UPDATE \"Post\" SET state = 'ERROR', error = 'Could not confirm the post status' WHERE state = 'QUEUE' AND \"publishDate\" <= now();"
    echo 'COMMIT;'
  } | docker exec -i "$DB" psql -U alchemyai -d postiz_restored -v ON_ERROR_STOP=1 -q

  docker exec "$DB" psql -U alchemyai -d postgres -v ON_ERROR_STOP=1 -q \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postiz'" > /dev/null
  docker exec "$DB" psql -U alchemyai -d postgres -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE postiz" -c "ALTER DATABASE postiz_restored RENAME TO postiz"
  log "base restaurada y conciliada con lo ya publicado. Por revisar a mano:"
  psql_postiz "SELECT '  ' || id || '  ' || \"publishDate\" FROM \"Post\" WHERE error = 'Could not confirm the post status' AND state = 'ERROR' AND \"deletedAt\" IS NULL ORDER BY \"publishDate\" DESC LIMIT 50;"
  log "Postiz quedo apagado. Revisa la lista y levantalo con ./deploy.sh <imagen>."
  exit 0
fi

# 1. Respaldo de la base
mkdir -p backups
docker exec "$DB" pg_dump -U alchemyai -d postiz --no-owner | gzip > "backups/postiz-db-$STAMP.sql.gz"
chmod 600 "backups/postiz-db-$STAMP.sql.gz"
log "respaldo: backups/postiz-db-$STAMP.sql.gz"

# 2. Imagen actual etiquetada para rollback
current=$(docker inspect postiz-app -f '{{.Image}}' 2>/dev/null || true)
if [ -n "$current" ]; then
  docker tag "$current" "postiz-app:rollback-$STAMP"
  log "rollback disponible: ./deploy.sh rollback-$STAMP"
fi

# 3. Posts vencidos en cola: al arrancar el worker saldrian todos de golpe
overdue=$(psql_postiz "SELECT count(*) FROM \"Post\" WHERE \"deletedAt\" IS NULL AND state='QUEUE' AND \"publishDate\" < now() - interval '5 minutes';")
if [ "$overdue" != "0" ] && [ "${FORCE:-0}" != "1" ]; then
  log "ALTO: $overdue posts vencidos en cola. Reprogramalos o cancelalos (ver incident_postiz_temporal_worker_race) o corre con FORCE=1."
  exit 1
fi

# 4. Imagen nueva (compose usa :latest)
# (comandos sueltos: dentro de una cadena && un fallo no detiene set -e)
case "$TARGET" in
  rollback-*)
    # La imagen anterior sincroniza la base con SU esquema al arrancar: querria quitar las tablas y columnas nuevas.
    # Es la misma imagen con el arranque de siempre menos ese paso (pm2-run en package.json, sin prisma-db-push).
    docker image inspect "postiz-app:$TARGET" -f '{{.Id}}' > /dev/null
    printf 'FROM postiz-app:%s\nCMD ["sh", "-c", "nginx && (pm2 delete all || true) && pnpm run --parallel pm2 && pm2 logs"]\n' "$TARGET" |
      docker build --quiet --pull=false -t "$IMG:latest" - > /dev/null
    log "rollback sin sincronizar el esquema: la base se queda como esta"
    ;;
  latest)
    docker pull --quiet "$IMG:latest"
    ;;
  *)
    docker pull --quiet "$IMG:$TARGET"
    docker tag "$IMG:$TARGET" "$IMG:latest"
    ;;
esac
want=$(docker image inspect "$IMG:latest" -f '{{.Id}}')
log "imagen: ${want:7:12}"

# 5. Dependencias primero; la app espera a que Temporal responda (race de julio 2026)
docker compose up -d postiz-redis temporal-elasticsearch postiz-temporal
for i in $(seq 1 36); do
  if docker exec postiz-temporal sh -c 'temporal operator cluster health --address $(hostname -i):7233' 2>/dev/null | grep -q SERVING; then
    log "temporal SERVING"
    break
  fi
  [ "$i" = 36 ] && { log "temporal no responde tras 180 s"; exit 1; }
  sleep 5
done

# 6. App (comprueba que el contenedor corre la imagen pedida, no la anterior)
docker compose up -d postiz
running=$(docker inspect postiz-app -f '{{.Image}}')
if [ "$running" != "$want" ]; then
  log "postiz-app corre ${running:7:12}, se esperaba ${want:7:12}"
  exit 1
fi
for i in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4007/api/auth/can-register || true)
  if [ "$code" = "200" ]; then
    log "API 200. Desplegado."
    exit 0
  fi
  if docker logs --since "$((i * 5 + 30))s" postiz-app 2>&1 | grep -q 'accept-data-loss'; then
    log "prisma db push se detuvo por una advertencia de perdida de datos:"
    docker logs postiz-app 2>&1 | grep -A6 'There might be data loss' | grep -v 'postgresql://' | head -12
    log "No la aceptes ni restaures la base. Para volver: ./deploy.sh rollback-$STAMP (ver ALCHEMYAI.md)."
    exit 2
  fi
  sleep 5
done
log "la API no respondio en 300 s; revisa: docker logs postiz-app"
exit 1
