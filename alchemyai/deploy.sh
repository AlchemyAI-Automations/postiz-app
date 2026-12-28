#!/usr/bin/env bash
# Despliegue de Postiz (fork AlchemyAI) en el VPS. Ver ALCHEMYAI.md.
#
# Uso, en /home/alchemyai/Postiz:
#   ./deploy.sh              descarga :latest y lo levanta
#   ./deploy.sh <sha>        despliega una imagen concreta (ghcr ...:<sha>)
#   FORCE=1 ./deploy.sh      despliega aunque haya posts vencidos en cola
# Rollback: ./deploy.sh rollback-<AAAAMMDD-HHMMSS>  (imagen local postiz-app:rollback-*)
#   Vuelve solo el codigo. La base se queda como esta: el esquema nuevo solo agrega tablas, y la imagen anterior corre
#   encima sin sincronizarlo. Se niega si un cliente de Creatia tiene publicaciones pendientes. No restaura respaldos:
#   ver «Restaurar la base» en ALCHEMYAI.md.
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
    local rows
    rows=$(docker exec -e PGOPTIONS='-c default_transaction_read_only=on' "$DB" psql -U alchemyai -d postiz -At -F '  ' -v ON_ERROR_STOP=1 -c "$2") ||
      { log "la consulta fallo, no se sabe: $1"; exit 1; }
    if [ -n "$rows" ]; then echo "$1:"; echo "$rows" | sed 's/^/  /'; else echo "$1: nada"; fi
  }
  audit 'Webhooks con canales de otra organizacion (ya no se llaman hasta guardarlos otra vez)' \
    'SELECT w.id, w."organizationId", i.id FROM "Webhooks" w JOIN "IntegrationsWebhooks" x ON x."webhookId" = w.id JOIN "Integration" i ON i.id = x."integrationId" WHERE w."deletedAt" IS NULL AND i."organizationId" <> w."organizationId"'
  audit 'Canales en un grupo de otra organizacion (el grupo deja de verse)' \
    'SELECT i.id, i."organizationId", c.id FROM "Integration" i JOIN "Customer" c ON c.id = i."customerId" WHERE i."deletedAt" IS NULL AND c."orgId" <> i."organizationId"'
  audit 'Posts en cola con el id de un medio de otra organizacion (sale el archivo que ya dice el post, no el de ese medio)' \
    'SELECT p.id, p."organizationId", m.id FROM "Post" p JOIN "Media" m ON m."organizationId" <> p."organizationId" AND strpos(p.image, m.id) > 0 WHERE p.state = '"'QUEUE'"' AND p."deletedAt" IS NULL'
  audit 'El mismo inicio de sesion en varias organizaciones (cada una renueva el suyo desde ahora)' \
    'SELECT "providerIdentifier", string_agg(DISTINCT "organizationId", '"', '"') FROM "Integration" WHERE "deletedAt" IS NULL AND "rootInternalId" IS NOT NULL GROUP BY "providerIdentifier", "rootInternalId" HAVING count(DISTINCT "organizationId") > 1'
  exit 0
fi

# Lo que no puede quedar a medias al cambiar de imagen. Se pregunta al principio, para no trabajar de balde, y otra
# vez justo antes de cambiarla.
nothing_pending() {
  local overdue pending platform own=
  platform=$(psql_postiz "SELECT to_regclass('\"PlatformPublication\"');")
  # Posts vencidos en cola: al arrancar el worker saldrian todos de golpe. Los de Creatia no: tienen su limite de atraso.
  [ -z "$platform" ] || own='AND "organizationId" NOT IN (SELECT "organizationId" FROM "PlatformOrganization")'
  overdue=$(psql_postiz "SELECT count(*) FROM \"Post\" WHERE \"deletedAt\" IS NULL AND state='QUEUE' AND \"publishDate\" < now() - interval '5 minutes' $own;")
  if [ "$overdue" != "0" ]; then
    log "ALTO: $overdue posts vencidos en cola. Reprogramalos o cancelalos (ver incident_postiz_temporal_worker_race) o corre con FORCE=1."
    [ "${FORCE:-0}" = 1 ] || return 1
  fi
  case "$TARGET" in rollback-*) [ -n "$platform" ] || return 0 ;; *) return 0 ;; esac
  # La imagen anterior no conoce las publicaciones de Creatia: no las manda a su hora, y las vencidas las toma como
  # propias sin saber si ya iban en camino.
  pending=$(psql_postiz "SELECT count(*) FROM \"PlatformPublication\" p JOIN \"Post\" t ON t.id = p.\"postId\" WHERE p.open AND t.\"deletedAt\" IS NULL;")
  if [ "$pending" != "0" ]; then
    log "ALTO: $pending publicaciones pendientes de clientes de Creatia. La imagen anterior no las manda a su hora y puede repetir las que van en camino."
    psql_postiz "SELECT '  ' || o.\"externalId\" || ': ' || count(*) || ', la primera ' || min(p.\"dueAt\") FROM \"PlatformPublication\" p JOIN \"Post\" t ON t.id = p.\"postId\" JOIN \"PlatformOrganization\" o ON o.\"organizationId\" = p.\"organizationId\" WHERE p.open AND t.\"deletedAt\" IS NULL GROUP BY o.\"externalId\" ORDER BY min(p.\"dueAt\");"
    log "Pasalas a borrador (PUT /public/v1/posts/<id>/status con draft) y vuelve a intentar, o corre con FORCE=1."
    [ "${FORCE:-0}" = 1 ] || return 1
  fi
}

# Que contenedor atiende cada cola de Temporal: los workers se llaman <proceso>@<contenedor>
polled_by() { # cola, contenedor
  docker exec postiz-temporal sh -c "temporal task-queue describe --task-queue $1 --address \$(hostname -i):7233" 2>/dev/null | grep -q "@$2"
}
queues_of() { # contenedor
  local queue
  for queue in $(psql_postiz "SELECT DISTINCT lower(split_part(\"providerIdentifier\", '-', 1)) FROM \"Integration\" WHERE \"deletedAt\" IS NULL;"); do
    if polled_by "$queue" "$1"; then echo "$queue"; fi
  done
}

nothing_pending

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

# 3. Las redes que hoy tienen quien publique: la imagen nueva tiene que atender las mismas
QUEUES="main $(if [ -n "$current" ]; then queues_of "$(docker exec postiz-app hostname 2>/dev/null || echo ninguno)"; fi | tr '\n' ' ')"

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
nothing_pending || { log "no se cambio nada, pero :latest ya es la imagen nueva en este equipo"; exit 1; }
docker compose up -d postiz
running=$(docker inspect postiz-app -f '{{.Image}}')
if [ "$running" != "$want" ]; then
  log "postiz-app corre ${running:7:12}, se esperaba ${want:7:12}"
  exit 1
fi
for i in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4007/api/auth/can-register || true)
  if [ "$code" = "200" ]; then
    log "API 200. Falta que los workers atiendan sus colas: $QUEUES"
    break
  fi
  if docker logs --since "$((i * 5 + 30))s" postiz-app 2>&1 | grep -q 'accept-data-loss'; then
    log "prisma db push se detuvo por una advertencia de perdida de datos:"
    docker logs postiz-app 2>&1 | grep -A6 'There might be data loss' | grep -v 'postgresql://' | head -12
    log "No la aceptes ni restaures la base. Para volver: ./deploy.sh rollback-$STAMP (ver ALCHEMYAI.md)."
    exit 2
  fi
  sleep 5
done
[ "$code" = "200" ] || { log "la API no respondio en 300 s; revisa: docker logs postiz-app"; exit 1; }

# 7. Sin workers la API contesta y no se publica nada
host=$(docker exec postiz-app hostname)
for i in $(seq 1 60); do
  missing=
  for queue in $QUEUES; do polled_by "$queue" "$host" || missing="$missing $queue"; done
  [ -n "$missing" ] || { log "Desplegado."; exit 0; }
  sleep 5
done
log "NO esta desplegado: nadie atiende$missing tras 300 s; lo de esas colas no sale. Revisa: docker exec postiz-app pm2 logs orchestrator"
exit 1
