#!/usr/bin/env bash
# alchemyai/deploy.sh against a real Postgres, with a `docker` that runs here what the script asks it to run in the
# containers and writes down the rest. Run by `offload fork`.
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
  'exec -i') shift 3; as_local "$@" ;;
  'exec alchemyai-db') shift 2; as_local "$@" ;;
  'exec postiz-temporal') echo SERVING ;;
  'inspect postiz-app') echo "sha256:$(cat "$WORK/running" 2>/dev/null || echo old00000000000)" ;;
  'image inspect') echo "sha256:$(cat "$WORK/latest" 2>/dev/null || echo new00000000000)" ;;
  'build --quiet') cat > "$WORK/Dockerfile"; echo built00000000 > "$WORK/latest" ;;
  'compose up') case "$*" in *' postiz') cp "$WORK/latest" "$WORK/running" ;; esac ;;
  'pull --quiet') echo pulled0000000 > "$WORK/latest" ;;
esac
SHIM
printf '#!/bin/sh\necho 200\n' > "$WORK/bin/curl"
chmod +x "$WORK/bin/docker" "$WORK/bin/curl" "$WORK/vps/deploy.sh"

check() { if eval "$2"; then echo "ok: $1"; else echo "FAILED: $1 ($2)"; exit 1; fi; }
q() { psql -h 127.0.0.1 -U v -d postiz -qtAc "$1"; }
deploy() { : > "$WORK/calls"; (cd "$WORK/vps" && ./deploy.sh "$@") > "$WORK/out" 2>&1; }

psql -h 127.0.0.1 -U v -d postgres -qc 'create role alchemyai superuser login' -c 'create database postiz' 2> /dev/null
SCHEMA=libraries/nestjs-libraries/src/database/prisma/schema.prisma
(cd /base && DATABASE_URL=postgresql://v:v@127.0.0.1:5432/postiz pnpm exec prisma db push --skip-generate --schema $SCHEMA) > "$WORK/push" 2>&1
psql -h 127.0.0.1 -U v -d postiz -v ON_ERROR_STOP=1 -q -v name=head -f alchemyai/verify/live.seed.sql
q "insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\") values
  ('goes-out', 'QUEUE', now() + interval '1 hour', 'live', 'x', 'p', 'g1', now()),
  ('moved-and-out', 'QUEUE', now() + interval '30 days', 'live', 'x', 'p', 'g2', now()),
  ('due-meanwhile', 'QUEUE', now() + interval '1 second', 'live', 'x', 'p', 'g3', now())"

echo '--- audit'
deploy audit
check 'a clean instance has nothing to fix' '[ "$(grep -c ": nada$" "$WORK/out")" = 5 ]'
q "insert into \"Organization\" (id, name, \"updatedAt\") values ('foreign', 'Foreign', now())"
q "insert into \"Customer\" (id, name, \"orgId\", \"updatedAt\") values ('foreign-group', 'G', 'foreign', now())"
q "insert into \"Media\" (id, name, path, \"organizationId\", \"updatedAt\") values ('foreign-media', 'm', 'https://media.fake.test/m.png', 'foreign', now())"
q "insert into \"Integration\" (id, \"internalId\", \"rootInternalId\", \"organizationId\", name, \"providerIdentifier\", type, token, \"updatedAt\", \"customerId\", \"deletedAt\") values
  ('same-login', 'li', 'head-li', 'foreign', 'n', 'linkedin', 'social', 't', now(), null, null),
  ('crossed-group', 'xx', 'xx', 'live', 'n', 'x', 'social', 't', now(), 'foreign-group', null),
  ('gone', 'yy', 'yy', 'live', 'n', 'x', 'social', 't', now(), null, now())"
q "insert into \"IntegrationsWebhooks\" (\"integrationId\", \"webhookId\") values ('same-login', 'webhook')"
q "insert into \"Post\" (id, state, \"publishDate\", \"organizationId\", \"integrationId\", content, \"group\", \"updatedAt\", image) values
  ('crossed-media', 'QUEUE', now() + interval '1 day', 'live', 'x', 'p', 'a1', now(), '[{\"id\":\"foreign-media\"}]'),
  ('gone-channel', 'QUEUE', now() + interval '1 day', 'live', 'gone', 'p', 'a2', now(), '[]')"
deploy audit
check 'it finds every crossed row' '(for id in same-login crossed-group crossed-media gone-channel "foreign, live"; do grep -q "$id" "$WORK/out" || exit 1; done) && ! grep -q ": nada$" "$WORK/out"'
check 'and only reads' '! grep -qiE "update|insert|delete from|compose|pg_dump" "$WORK/calls"'
q "delete from \"Post\" where id in ('crossed-media', 'gone-channel')"

# A deploy of the new version, with its backup
deploy
check 'a deploy backs the database up' 'ls "$WORK"/vps/backups/postiz-db-*.sql.gz > /dev/null'
BACKUP=$(ls "$WORK"/vps/backups/postiz-db-*.sql.gz | head -1); ROLLBACK=$(grep -o 'rollback-[0-9]*-[0-9]*' "$WORK/out" | head -1)
DATABASE_URL=postgresql://v:v@127.0.0.1:5432/postiz pnpm exec prisma db push --skip-generate --schema $SCHEMA > "$WORK/push" 2>&1
q "insert into \"Organization\" (id, name, \"updatedAt\") values ('client', 'Client', now())"
q "insert into \"PlatformOrganization\" (\"organizationId\", \"externalId\", \"updatedAt\") values ('client', 'client-1', now())"
# and then posts go out
q "update \"Post\" set state = 'PUBLISHED', \"releaseId\" = '1', \"releaseURL\" = 'https://x.com/1' where id = 'goes-out'"
q "update \"Post\" set state = 'PUBLISHED', \"releaseId\" = '2', \"releaseURL\" = 'https://x.com/2', \"publishDate\" = now() where id = 'moved-and-out'"

echo '--- rollback'
deploy "$ROLLBACK"
check 'the image is the previous one' 'grep -qx "FROM postiz-app:$ROLLBACK" "$WORK/Dockerfile"'
check 'it starts without touching the schema' '! grep -qE "prisma|db.push|pm2-run" "$WORK/Dockerfile" && grep -q "pnpm run --parallel pm2" "$WORK/Dockerfile"'
check 'the step it leaves out is still the only one in package.json' \
  '[ "$(node -p "require(\"$ROOT/package.json\").scripts[\"pm2-run\"]")" = "pm2 delete all || true && pnpm run prisma-db-push && pnpm run --parallel pm2 && pm2 logs" ]'
check 'no backup is restored' '! grep -qE "exec -i|DROP|postiz_restored" "$WORK/calls"'
check 'the clients of Creatia are still there' '[ "$(q "select \"externalId\" from \"PlatformOrganization\"")" = client-1 ]'
check 'what went out is still published' '[ "$(q "select count(*) from \"Post\" where id in ('"'goes-out','moved-and-out'"') and state = '"'PUBLISHED'"'")" = 2 ]'

echo '--- restore'
if deploy restore-db "$BACKUP"; then echo 'FAILED: it restored without being asked'; exit 1; fi
check 'a restore has to be asked for in so many words' 'grep -q RESTORE_DB "$WORK/out" && ! grep -qE "compose stop|DROP" "$WORK/calls"'
echo broken > "$WORK/broken.sql.gz"
if RESTORE_DB=si-pierdo-lo-posterior deploy restore-db "$WORK/broken.sql.gz"; then echo 'FAILED: it took a broken backup'; exit 1; fi
check 'a broken backup changes nothing' '! grep -qE "compose stop|DROP" "$WORK/calls"'
sleep 1
RESTORE_DB=si-pierdo-lo-posterior deploy restore-db "$BACKUP" || { cat "$WORK/out"; exit 1; }
check 'the workers stop before anything else' '[ "$(grep -nE "compose stop postiz" "$WORK/calls" | cut -d: -f1)" -lt "$(grep -n postiz_restored "$WORK/calls" | head -1 | cut -d: -f1)" ]'
check 'and they are not started' '! grep -q "compose up" "$WORK/calls"'
check 'what went out after the backup stays published, with its address' \
  '[ "$(q "select string_agg(id || state || \"releaseURL\", '"' '"' order by id) from \"Post\" where id in ('"'goes-out','moved-and-out'"')")" = "goes-outPUBLISHEDhttps://x.com/1 moved-and-outPUBLISHEDhttps://x.com/2" ]'
check 'what was due meanwhile waits for a person' '[ "$(q "select state from \"Post\" where id = '"'due-meanwhile'"'")" = ERROR ]'
check 'what is due later is still scheduled' '[ "$(q "select state from \"Post\" where id = '"'scheduled'"'")" = QUEUE ]'
check 'nothing that is due can go out on its own' '[ "$(q "select count(*) from \"Post\" where state = '"'QUEUE'"' and \"publishDate\" <= now()")" = 0 ]'
echo 'deploy.sh: all checks passed'
