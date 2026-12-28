#!/usr/bin/env bash
# alchemyai/deploy.sh against a real Postgres and a Temporal with real workers (the ones of `platform`), with a `docker`
# that runs here what the script asks it to run in the containers and writes down the rest. Run by `offload fork`.
set -euo pipefail
ROOT=$PWD; WORK=/tmp/deploy-test; mkdir -p "$WORK/bin" "$WORK/vps" "$WORK/images"; cp alchemyai/deploy.sh "$WORK/vps/deploy.sh"
export PATH="$WORK/bin:$PATH" WORK PGPASSWORD=v
cat > "$WORK/bin/docker" <<'SHIM'
#!/usr/bin/env bash
echo "docker $*" >> "$WORK/calls"
as_local() { # psql and pg_dump of the database container, as the user of the tests
  local args=(); for a in "$@"; do [ "$a" = alchemyai ] && a=v; args+=("$a"); done
  "${args[0]}" -h 127.0.0.1 "${args[@]:1}"
}
image() { echo "$WORK/images/$(echo "$1" | tr '/:' '__')"; }
id_of() { case "$1" in sha256:*) echo "$1" ;; *) cat "$(image "$1")" ;; esac; }
LATEST=ghcr.io/alchemyai-automations/postiz-app:latest
case "$1 $2" in
  'exec alchemyai-db') shift 2; as_local "$@" ;;
  'exec postiz-temporal') case "$5" in *health*) echo SERVING ;; *) [ ! -e "$WORK/blind" ] && bash -c "${5%--address*} --namespace platform" ;; esac ;;
  'exec postiz-app') hostname ;;
  'inspect postiz-app') cat "$WORK/running" ;;
  'image inspect') id_of "$3" ;;
  'build --quiet') cat > "$WORK/Dockerfile"; echo sha256:built0000000 > "$(image "$5")" ;;
  'pull --quiet') echo sha256:pulled000000 > "$(image "$3")" ;;
  'tag '*) id=$(id_of "$2"); echo "$id" > "$(image "$3")" ;;
  'compose up') case "$*" in
    *' postiz') id_of "$LATEST" > "$WORK/running" ;;
    *) [ ! -e "$WORK/meanwhile" ] || bash "$WORK/meanwhile" ;;
  esac ;;
esac
SHIM
# the API answers what is in the file, one line each time and then the last one
printf '#!/bin/bash\nhead -1 "$WORK/api"; [ "$(wc -l < "$WORK/api")" = 1 ] || sed -i 1d "$WORK/api"\n' > "$WORK/bin/curl"
printf '#!/bin/sh\n' > "$WORK/bin/sleep"
printf '#!/bin/sh\n/usr/bin/seq 1 3\n' > "$WORK/bin/seq"
chmod +x "$WORK"/bin/* "$WORK/vps/deploy.sh"

IMAGES="$WORK/images/ghcr.io_alchemyai-automations_postiz-app"
echo sha256:old000000000 | tee "$WORK/running" > "${IMAGES}_latest"
echo 200 > "$WORK/api"
check() { if eval "$2"; then echo "ok: $1"; else cat "$WORK/out"; echo "FAILED: $1 ($2)"; exit 1; fi; }
q() { psql -h 127.0.0.1 -U v -d postiz -qtAc "$1"; }
deploy() { : > "$WORK/calls"; (cd "$WORK/vps" && ./deploy.sh "$@") > "$WORK/out" 2>&1; }
refuses() { if deploy "${@:2}"; then cat "$WORK/out"; echo "FAILED: $1"; exit 1; fi; }

psql -h 127.0.0.1 -U v -d postgres -qc 'create role alchemyai superuser login' -c 'create database postiz' 2> /dev/null
SCHEMA=libraries/nestjs-libraries/src/database/prisma/schema.prisma
(cd /base && DATABASE_URL=postgresql://v:v@127.0.0.1:5432/postiz pnpm exec prisma db push --skip-generate --schema $SCHEMA) > "$WORK/push" 2>&1
psql -h 127.0.0.1 -U v -d postiz -v ON_ERROR_STOP=1 -q -v name=platform -f alchemyai/verify/live.seed.sql
overdue="insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\") values ('overdue', 'QUEUE', now() - interval '1 hour', 'live', 'x', 'p', 'g9', now())"

q "$overdue"
refuses 'overdue posts stop it before anything'
check 'overdue posts stop it before anything' 'grep -q "1 posts vencidos" "$WORK/out" && ! grep -qE "compose|pull|pg_dump" "$WORK/calls"'
q "delete from \"Post\" where id = 'overdue'"

echo "psql -h 127.0.0.1 -U v -d postiz -qc \"$(echo "$overdue" | sed 's/"/\\"/g')\"" > "$WORK/meanwhile"
refuses 'a post that expires while it works stops it too'
check 'the refused image is not the one that compose starts' 'grep -qx sha256:old000000000 "${IMAGES}_latest" && grep -qx sha256:old000000000 "$WORK/running"'
q "delete from \"Post\" where id = 'overdue'"

echo 'psql -h 127.0.0.1 -U v -d postiz -qc "alter table \"Post\" rename to \"Away\""' > "$WORK/meanwhile"
FORCE=1 refuses 'a question that fails stops it, also with FORCE'
check 'a question that fails stops it, also with FORCE' 'grep -q "no se pudo preguntar" "$WORK/out" && grep -qx sha256:old000000000 "$WORK/running"'
q 'alter table "Away" rename to "Post"'
rm "$WORK/meanwhile"

q "insert into \"Integration\" (id, \"internalId\", \"organizationId\", name, \"providerIdentifier\", type, token, \"updatedAt\") values ('lonely', 'l', 'live', 'n', 'pinterest', 'social', 't', now())"
refuses 'a connected network without a worker is not a deploy'
check 'and it says which one, and how to go back' 'grep -q "nadie atiende: pinterest \." "$WORK/out" && grep -q "Para volver: ./deploy.sh rollback-" "$WORK/out"'
q "delete from \"Integration\" where id = 'lonely'"
touch "$WORK/blind"
refuses 'a Temporal that does not answer is not a deploy'
check 'every queue is missing then' 'grep -q "nadie atiende: main (flujos) main .*facebook" "$WORK/out"'
rm "$WORK/blind"
printf '200\n502\n' > "$WORK/api"
refuses 'an API that falls while the queues are asked is not a deploy'
echo 200 > "$WORK/api"

deploy || { cat "$WORK/out"; exit 1; }
check 'with the API and every queue it is deployed, after a backup' 'grep -q "Desplegado" "$WORK/out" && [ "$(ls "$WORK"/vps/backups | wc -l)" -ge 1 ] && grep -qx sha256:pulled000000 "$WORK/running"'

ROLLBACK=$(grep -o 'rollback-[0-9]*-[0-9]*' "$WORK/out" | head -1)
deploy "$ROLLBACK" || { cat "$WORK/out"; exit 1; }
check 'the rollback is the previous image' 'grep -qx "FROM postiz-app:$ROLLBACK" "$WORK/Dockerfile" && grep -qx sha256:built0000000 "$WORK/running"'
check 'that does not touch the schema' '! grep -qE "prisma|db.push|pm2-run" "$WORK/Dockerfile" && grep -q "pnpm run --parallel pm2" "$WORK/Dockerfile"'
check 'the step it leaves out is still the only one in package.json' \
  '[ "$(node -p "require(\"$ROOT/package.json\").scripts[\"pm2-run\"]")" = "pm2 delete all || true && pnpm run prisma-db-push && pnpm run --parallel pm2 && pm2 logs" ]'
echo 'deploy.sh: all checks passed'
