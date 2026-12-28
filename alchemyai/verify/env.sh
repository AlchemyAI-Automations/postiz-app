# Shared by the `.offload` recipe: throwaway services, fake settings and step reporting. Sourced, never run.
# Nothing here is a real key: the networks are fake servers that alchemyai/tests/e2e starts in this container.
export CI=1 NO_COLOR=1 NEXT_TELEMETRY_DISABLED=1 TZ=UTC
export DATABASE_URL=postgresql://v:v@127.0.0.1:5432/platform REDIS_URL=redis://127.0.0.1:6379
export JWT_SECRET=only-for-verification
export CREATIA_EVENTS_SECRET=fake-events-secret
SCHEMA=libraries/nestjs-libraries/src/database/prisma/schema.prisma

step() { # name, command…
  local name=$1 start=$SECONDS code=0; shift
  "$@" > "/tmp/$name.log" 2>&1 || code=$?
  echo "$name: exit $code · $((SECONDS - start)) s · $(grep -vE '^\s*$|npm warn|WARN|^Force exiting|^Ran all|^Time:|^Snapshots:' "/tmp/$name.log" | tail -1 | cut -c1-140)"
  [ "$code" = 0 ] || { echo "$name" >> /tmp/failed; echo "--- $name"; tail -"${LINES_ON_ERROR:-120}" "/tmp/$name.log" | cut -c1-400; echo "---"; }
  return 0
}

finish() {
  for name in fork-tests live-instance platform-api isolation publishing; do
    [ ! -s "/tmp/$name.log" ] || echo "$name · $(grep -E '^Tests:' "/tmp/$name.log")"
  done
  if [ -e /tmp/failed ]; then
    for name in platform plans live-head live-base upgrade-base upgrade-head rollback-head rollback-base; do
      for part in backend orchestrator; do
        [ ! -s "/tmp/$name-$part.log" ] || { echo "--- $name $part"; grep -iE 'error|exception' "/tmp/$name-$part.log" | grep -v 'Mapped {' | tail -15 | cut -c1-300; }
      done
    done
    echo "FAILED: $(sort -u /tmp/failed | tr '\n' ' ')"; exit 1
  fi
  echo "everything passed"
}

# The certificate of the fake networks: the servers trust it through NODE_EXTRA_CA_CERTS.
NETWORKS='graph.facebook.com www.facebook.com api.x.com api.linkedin.com www.linkedin.com dub.fake.test media.fake.test
creatia.fake.test hooks.fake.test feeds.fake.test lists.fake.test blog-one.fake.test blog-two.fake.test'
fake_certificates() {
  mkdir -p /tmp/fake-ca && cd /tmp/fake-ca || return 1
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout ca.pvt -out ca.crt -subj '/CN=fake networks'
  openssl req -newkey rsa:2048 -nodes -keyout server.pvt -out server.csr -subj '/CN=fake.test'
  printf 'subjectAltName=DNS:*.fake.test,IP:127.0.0.1' > san
  for host in $NETWORKS; do printf ',DNS:%s' "$host" >> san; done
  openssl x509 -req -days 2 -in server.csr -CA ca.crt -CAkey ca.pvt -CAcreateserial -extfile san -out server.crt
}
(fake_certificates) > /tmp/certificates.log 2>&1 || { tail -20 /tmp/certificates.log; exit 1; }
# 127.0.0.2 is the internet of this container (public.loopback.cjs); 127.0.0.1 is its private network.
echo "127.0.0.2 $(echo $NETWORKS)" >> /etc/hosts
echo '127.0.0.1 internal.fake.test' >> /etc/hosts

echo "log_line_prefix = '%a|%d|'" >> "$(ls -d /etc/postgresql/*/main/conf.d | tail -1)/verify.conf"
service postgresql start > /tmp/postgres.log 2>&1
for _ in $(seq 1 30); do su postgres -c "psql -qc 'select 1'" > /dev/null 2>&1 && break; sleep 1; done
su postgres -c "psql -qc \"create role v login superuser password 'v'\" -c 'create database platform owner v' -c 'create database live_head owner v' -c 'create database live_base owner v' -c 'create database upgrade owner v' -c 'create database rollback owner v'" > /dev/null
redis-server --daemonize yes --save '' > /tmp/redis.log 2>&1

database() { echo "postgresql://v:v@127.0.0.1:5432/$1"; }
sql() { PGPASSWORD=v psql -h 127.0.0.1 -U v -d "$1" -v ON_ERROR_STOP=1 -qtA "${@:2}"; }

# What production does on the day of the deploy: a database made by the schema of origin/main, with a client, its
# channels, scheduled and published posts and media, and `prisma db push` without accepting a data loss.
upgrade_schema() {
  local tables='"Organization" "User" "UserOrganization" "Integration" "Post" "Media" "Webhooks" "Tags" "Customer"' table name
  for name in live_head live_base upgrade rollback; do
    (cd /base && DATABASE_URL=$(database $name) pnpm exec prisma db push --skip-generate --schema "$SCHEMA") &&
    sql $name -v name=${name#live_} -f alchemyai/verify/live.seed.sql || return 1
  done
  # which statements each instance runs (live-instance.e2e.ts)
  for name in live_head live_base; do sql $name -c "alter database $name set log_statement = 'all'"; done
  columns() { sql live_head -c "select table_name, column_name, data_type from information_schema.columns where table_schema = 'public'" | LC_ALL=C sort; }
  for table in $tables; do echo "$table"; sql live_head -c "select row_to_json(t) from $table t order by t.id"; done > /tmp/rows.before
  columns > /tmp/columns.before
  DATABASE_URL=$(database live_head) pnpm exec prisma db push --skip-generate --schema "$SCHEMA" &&
  DATABASE_URL=$(database rollback) pnpm exec prisma db push --skip-generate --schema "$SCHEMA" &&
  DATABASE_URL=$(database platform) pnpm exec prisma db push --skip-generate --schema "$SCHEMA" || return 1
  # and for the tables that already existed, nothing at all
  [ -z "$(LC_ALL=C comm -13 /tmp/columns.before <(sql live_head -c "select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' and table_name not like 'Platform%'" | LC_ALL=C sort))" ] ||
    { echo 'a table of upstream has new columns'; return 1; }
  sql live_head -c "select tablename || ' ' || indexname from pg_indexes where schemaname = 'public' and tablename not like 'Platform%'" | LC_ALL=C sort > /tmp/indexes.head
  sql live_base -c "select tablename || ' ' || indexname from pg_indexes where schemaname = 'public'" | LC_ALL=C sort | cmp - /tmp/indexes.head || { echo 'a table of upstream has other indexes'; return 1; }
  columns > /tmp/columns.after
  # nothing that existed is gone or has another type, and every row says the same
  [ -z "$(LC_ALL=C comm -23 /tmp/columns.before /tmp/columns.after)" ] || { echo 'a column changed or disappeared:'; LC_ALL=C comm -23 /tmp/columns.before /tmp/columns.after; return 1; }
  node -e '
    const { execFileSync } = require("node:child_process");
    const query = (sql) => execFileSync("psql", ["-h","127.0.0.1","-U","v","-d","live_head","-qtAc",sql], { env: { ...process.env, PGPASSWORD: "v" } }).toString();
    let table, count = 0;
    for (const line of require("node:fs").readFileSync("/tmp/rows.before", "utf8").split("\n").filter(Boolean)) {
      if (line.startsWith("\"")) { table = line; continue; }
      const before = JSON.parse(line), after = JSON.parse(query(`select row_to_json(t) from ${table} t where t.id = $x$${before.id}$x$`));
      for (const key of Object.keys(before)) if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) throw new Error(`${table} ${before.id} ${key} changed`);
      count++;
    }
    if (count < 15) throw new Error("the seed is missing");
    console.log(`${count} rows of origin/main kept`);
  ' && echo "columns added: $(LC_ALL=C comm -13 /tmp/columns.before /tmp/columns.after | cut -d'|' -f1 | sort | uniq -c | tr -s ' ' | tr '\n' ',')"
}

build_base() { (cd /base && pnpm run build:backend && pnpm run build:orchestrator); }

# Next writes this file when it builds. It is versioned nowhere and tsc needs it.
frontend_types() {
  printf '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n' > apps/frontend/next-env.d.ts
  NODE_OPTIONS=--max-old-space-size=4096 pnpm exec tsc --noEmit --incremental false -p apps/frontend/tsconfig.json
}

# Writes how to start an instance: name, root, database, redis database, first port. The variables that only the
# platform has go before, in PLATFORM. The namespace is the name, except for the ones that change of version.
instance() {
  local name=$1 root=$2 port=$5 namespace=${NAMESPACE:-$1} part
  local settings=(
    REDIS_URL="redis://127.0.0.1:6379/$4" TEMPORAL_ADDRESS=127.0.0.1:7233 TEMPORAL_NAMESPACE="$namespace"
    PORT="$port" ORCHESTRATOR_PORT=$((port + 2)) BACKEND_INTERNAL_URL="http://127.0.0.1:$port" NEXT_PUBLIC_BACKEND_URL="http://127.0.0.1:$port"
    FRONTEND_URL=http://127.0.0.1:4200 MAIN_URL=http://127.0.0.1:4200 IS_GENERAL=true NOT_SECURED=true API_LIMIT=1000 RUN_CRON=true
    STORAGE_PROVIDER=local UPLOAD_DIRECTORY="/tmp/uploads-$namespace" NEXT_PUBLIC_UPLOAD_DIRECTORY=/uploads NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY=uploads
    MEDIA_REFERENCE_DOMAINS=https://media.fake.test FACEBOOK_APP_ID=fake-facebook-app FACEBOOK_APP_SECRET=fake-facebook-secret
    X_API_KEY=fake-x-key X_API_SECRET=fake-x-secret LINKEDIN_CLIENT_ID=fake-linkedin LINKEDIN_CLIENT_SECRET=fake-linkedin-secret
    TELEGRAM_TOKEN=1:fake-telegram-token NODE_EXTRA_CA_CERTS=/tmp/fake-ca/ca.crt
    NODE_OPTIONS="--require $PWD/alchemyai/verify/public.loopback.cjs"
  )
  mkdir -p "/tmp/uploads-$namespace"
  temporal operator namespace create --namespace "$namespace" > /dev/null 2>&1
  for part in backend orchestrator; do
    printf 'cd %q && exec env %s node --experimental-require-module dist/apps/%s/src/main.js >> /tmp/%s-%s.log 2>&1\n' \
      "$root/apps/$part" "$(printf '%q ' "${PLATFORM[@]}" "${settings[@]}" "DATABASE_URL=$(database "$3")?application_name=$part")" "$part" "$name" "$part" > "/tmp/$name-$part.sh"
  done
}
run() { # name, parts: the tests stop them and start them again (support.ts)
  local part
  for part in ${2:-backend orchestrator}; do (bash "/tmp/$1-$part.sh" & echo $! > "/tmp/$1-$part.pid"); done
}

serve_all() {
  env -u DATABASE_URL temporal server start-dev --headless --log-level error > /tmp/temporal.log 2>&1 &
  for _ in $(seq 1 60); do temporal operator cluster health > /dev/null 2>&1 && break; sleep 1; done
  # The live instance: what runs today and this branch, both with none of the variables of Creatia.
  PLATFORM=(-u CREATIA_EVENTS_SECRET)
  instance live-base /base live_base 1 3200; run live-base
  instance live-head "$PWD" live_head 2 3100; run live-head
  # What one version left half done, for the other one: the day of the deploy, and the day of a rollback.
  NAMESPACE=upgrade instance upgrade-base /base upgrade 4 3400; run upgrade-base
  NAMESPACE=upgrade instance upgrade-head "$PWD" upgrade 4 3400
  NAMESPACE=rollback instance rollback-head "$PWD" rollback 5 3500; run rollback-head
  NAMESPACE=rollback instance rollback-base /base rollback 5 3500
  PLATFORM=(
    EXTRA_NETWORKS=threads,bluesky,listmonk,discord,lemmy CREATIA_REDIRECT_ORIGINS=https://creatia.fake.test
    CREATIA_EVENTS_URL=http://creatia.fake.test/api/postiz/events CREATIA_EVENTS_SECRET=fake-events-secret
    DUB_TOKEN=fake-dub-token DUB_API_ENDPOINT=https://dub.fake.test DUB_SHORT_LINK_DOMAIN=dub.fake.test
  )
  instance platform "$PWD" platform 3 3000; run platform
  # the same clients, with plans that limit the channels and a network that is being replaced
  PLATFORM+=(STRIPE_PUBLISHABLE_KEY=fake STRIPE_SECRET_KEY=fake MIGRATE_PROVIDERS=linkedin:threads)
  instance plans "$PWD" platform 3 3300; run plans backend
  for _ in $(seq 1 150); do
    node -e 'Promise.all([3000, 3002, 3100, 3102, 3200, 3202, 3300, 3400, 3402, 3500, 3502].map((p) => fetch(`http://127.0.0.1:${p}/${p % 100 ? "health/status" : ""}`))).then((r) => process.exit(r.every((x) => x.ok) ? 0 : 1)).catch(() => process.exit(1))' && { echo 'every instance is up'; return 0; }
    sleep 1
  done
  tail -n 30 /tmp/*-backend.log /tmp/*-orchestrator.log /tmp/temporal.log; return 1
}
