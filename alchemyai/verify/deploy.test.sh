#!/usr/bin/env bash
# alchemyai/deploy.sh against a real Postgres and a Temporal with real workers (the ones of live-head), with a `docker`
# that runs here what the script asks it to run in the containers and writes down the rest. Run by `offload fork`.
set -euo pipefail
ROOT=$PWD; WORK=/tmp/deploy-test; mkdir -p "$WORK/bin" "$WORK/vps"; cp alchemyai/deploy.sh "$WORK/vps/deploy.sh"
export PATH="$WORK/bin:$PATH" WORK PGPASSWORD=v
cat > "$WORK/bin/docker" <<'SHIM'
#!/usr/bin/env bash
echo "docker $*" >> "$WORK/calls"
as_local() { # psql and pg_dump of the database container, as the user of the tests
  local args=(); for a in "$@"; do [ "$a" = alchemyai ] && a=v; args+=("$a"); done
  "${args[0]}" -h 127.0.0.1 "${args[@]:1}"
}
case "$1 $2" in
  'exec -e') export "$3"; shift 4; as_local "$@" ;;
  'exec alchemyai-db') shift 2; as_local "$@" ;;
  'exec postiz-temporal') case "$5" in *health*) echo SERVING ;; *) bash -c "${5%--address*} --namespace live-head" ;; esac ;;
  'exec postiz-app') cat "$WORK/host" ;;
  'inspect postiz-app') echo "sha256:$(cat "$WORK/running" 2>/dev/null || echo old00000000000)" ;;
  'image inspect') echo "sha256:$(cat "$WORK/latest" 2>/dev/null || echo new00000000000)" ;;
  'build --quiet') cat > "$WORK/Dockerfile"; echo built00000000 > "$WORK/latest" ;;
  'compose up') case "$*" in *' postiz') cp "$WORK/latest" "$WORK/running"; [ ! -e "$WORK/next-host" ] || mv "$WORK/next-host" "$WORK/host" ;; esac ;;
  'pull --quiet') echo pulled0000000 > "$WORK/latest" ;;
esac
SHIM
printf '#!/bin/sh\necho 200\n' > "$WORK/bin/curl"
printf '#!/bin/sh\n' > "$WORK/bin/sleep"
chmod +x "$WORK/bin/docker" "$WORK/bin/curl" "$WORK/bin/sleep" "$WORK/vps/deploy.sh"
hostname > "$WORK/host"

check() { if eval "$2"; then echo "ok: $1"; else cat "$WORK/out"; echo "FAILED: $1 ($2)"; exit 1; fi; }
q() { psql -h 127.0.0.1 -U v -d postiz -qtAc "$1"; }
deploy() { : > "$WORK/calls"; (cd "$WORK/vps" && ./deploy.sh "$@") > "$WORK/out" 2>&1; }

psql -h 127.0.0.1 -U v -d postgres -qc 'create role alchemyai superuser login' -c 'create database postiz' 2> /dev/null
SCHEMA=libraries/nestjs-libraries/src/database/prisma/schema.prisma
(cd /base && DATABASE_URL=postgresql://v:v@127.0.0.1:5432/postiz pnpm exec prisma db push --skip-generate --schema $SCHEMA) > "$WORK/push" 2>&1
psql -h 127.0.0.1 -U v -d postiz -v ON_ERROR_STOP=1 -q -v name=head -f alchemyai/verify/live.seed.sql
q "insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\") values
  ('goes-out', 'QUEUE', now() + interval '1 hour', 'live', 'x', 'p', 'g1', now())"

echo '--- audit'
deploy audit
check 'a clean instance has nothing to fix' '[ "$(grep -c ": nada$" "$WORK/out")" = 4 ]'
q "insert into \"Organization\" (id, name, \"updatedAt\") values ('foreign', 'Foreign', now())"
q "insert into \"Customer\" (id, name, \"orgId\", \"updatedAt\") values ('foreign-group', 'G', 'foreign', now())"
q "insert into \"Media\" (id, name, path, \"organizationId\", \"updatedAt\") values ('foreign-media', 'm', 'https://media.fake.test/m.png', 'foreign', now())"
q "insert into \"Integration\" (id, \"internalId\", \"rootInternalId\", \"organizationId\", name, \"providerIdentifier\", type, token, \"updatedAt\", \"customerId\") values
  ('same-login', 'li', 'head-li', 'foreign', 'n', 'linkedin', 'social', 't', now(), null),
  ('crossed-group', 'xx', 'xx', 'live', 'n', 'x', 'social', 't', now(), 'foreign-group')"
q "insert into \"IntegrationsWebhooks\" (\"integrationId\", \"webhookId\") values ('same-login', 'webhook')"
q "insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\", image) values
  ('crossed-media', 'QUEUE', now() + interval '1 day', 'live', 'x', 'p', 'a1', now(), '[{\"id\":\"foreign-media\"}]')"
deploy audit
check 'it finds every crossed row' '(for id in same-login crossed-group crossed-media "foreign, live"; do grep -q "$id" "$WORK/out" || exit 1; done) && ! grep -q ": nada$" "$WORK/out"'
check 'and only reads' '! grep -qiE "update|insert|delete from|compose|pg_dump" "$WORK/calls"'
q 'alter table "Webhooks" rename to "Away"'
if deploy audit; then echo 'FAILED: an audit that could not ask said that all is well'; exit 1; fi
check 'a question that fails is not a "nothing"' 'grep -q "no se sabe" "$WORK/out" && ! grep -q ": nada$" "$WORK/out"'
q 'alter table "Away" rename to "Webhooks"'

echo '--- deploy'
deploy || { cat "$WORK/out"; exit 1; }
check 'a deploy backs the database up' 'ls "$WORK"/vps/backups/postiz-db-*.sql.gz > /dev/null'
check 'and ends when the workers of every network that had one ask for work' 'grep -q "Desplegado" "$WORK/out" && grep -q "colas: main .*facebook.* x" "$WORK/out"'
ROLLBACK=$(grep -o 'rollback-[0-9]*-[0-9]*' "$WORK/out" | head -1)
# the API answers and the workers never came: the container that is running now is another one
echo another-container > "$WORK/next-host"
if deploy; then cat "$WORK/out"; echo 'FAILED: it said that it was deployed without workers'; exit 1; fi
hostname > "$WORK/host"
check 'an API without workers is not a deploy' 'grep -q "NO esta desplegado: nadie atiende main" "$WORK/out"'
q "insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\") values
  ('overdue', 'QUEUE', now() - interval '1 hour', 'live', 'x', 'p', 'g9', now())"
if deploy; then echo 'FAILED: it started a worker with overdue posts'; exit 1; fi
check 'overdue posts stop it before anything' 'grep -q "1 posts vencidos" "$WORK/out" && ! grep -qE "compose|pull" "$WORK/calls"'
q "delete from \"Post\" where id = 'overdue'"

DATABASE_URL=postgresql://v:v@127.0.0.1:5432/postiz pnpm exec prisma db push --skip-generate --schema $SCHEMA > "$WORK/push" 2>&1
q "insert into \"Organization\" (id, name, \"updatedAt\") values ('client', 'Client', now())"
q "insert into \"PlatformOrganization\" (\"organizationId\", \"externalId\", \"updatedAt\") values ('client', 'client-1', now())"
q "insert into \"Integration\" (id, \"internalId\", \"organizationId\", name, \"providerIdentifier\", type, token, \"updatedAt\") values ('channel', 'c', 'client', 'n', 'x', 'social', 't', now())"
q "insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\") values
  ('of-the-client', 'QUEUE', now() - interval '2 hours', 'client', 'channel', 'p', 'g5', now())"
q "insert into \"PlatformPublication\" (id, \"organizationId\", \"postId\", \"dueAt\", \"updatedAt\") values ('publication', 'client', 'of-the-client', now(), now())"
# and then one goes out
q "update \"Post\" set state = 'PUBLISHED', \"releaseId\" = '1', \"releaseURL\" = 'https://x.com/1' where id = 'goes-out'"

echo '--- rollback'
if deploy "$ROLLBACK"; then echo 'FAILED: it went back with publications of a client pending'; exit 1; fi
check 'publications of a client that are pending stop it, and it says whose' 'grep -q "1 publicaciones pendientes" "$WORK/out" && grep -q "client-1: 1, la primera" "$WORK/out" && ! grep -qE "compose|build" "$WORK/calls"'
q "update \"PlatformPublication\" set open = null, phase = 'cancelled'"
deploy "$ROLLBACK" || { cat "$WORK/out"; exit 1; }
check 'the image is the previous one' 'grep -qx "FROM postiz-app:$ROLLBACK" "$WORK/Dockerfile"'
check 'it starts without touching the schema' '! grep -qE "prisma|db.push|pm2-run" "$WORK/Dockerfile" && grep -q "pnpm run --parallel pm2" "$WORK/Dockerfile"'
check 'the step it leaves out is still the only one in package.json' \
  '[ "$(node -p "require(\"$ROOT/package.json\").scripts[\"pm2-run\"]")" = "pm2 delete all || true && pnpm run prisma-db-push && pnpm run --parallel pm2 && pm2 logs" ]'
check 'no backup is restored' '! grep -qE "DROP|gunzip|RESTORE" "$WORK/calls"'
check 'the clients of Creatia are still there' '[ "$(q "select \"externalId\" from \"PlatformOrganization\"")" = client-1 ]'
check 'what went out is still published' '[ "$(q "select state from \"Post\" where id = '"'goes-out'"'")" = PUBLISHED ]'
echo 'deploy.sh: all checks passed'
