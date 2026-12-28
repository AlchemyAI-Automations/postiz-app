# Shared by the `.offload` recipe: throwaway services, fake settings and step reporting. Sourced, never run.
# Nothing here is a real key: the networks are fake servers that alchemyai/tests/e2e starts in this container.
export CI=1 NO_COLOR=1 NEXT_TELEMETRY_DISABLED=1 TZ=UTC
export DATABASE_URL=postgresql://v:v@127.0.0.1:5432/postiz REDIS_URL=redis://127.0.0.1:6379
export TEMPORAL_ADDRESS=127.0.0.1:7233 PORT=3000 BACKEND_INTERNAL_URL=http://127.0.0.1:3000
export FRONTEND_URL=http://127.0.0.1:4200 MAIN_URL=http://127.0.0.1:4200 NEXT_PUBLIC_BACKEND_URL=http://127.0.0.1:3000
export JWT_SECRET=only-for-verification IS_GENERAL=true NOT_SECURED=true API_LIMIT=1000
export STORAGE_PROVIDER=local UPLOAD_DIRECTORY=/tmp/uploads NEXT_PUBLIC_UPLOAD_DIRECTORY=/uploads NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY=uploads
export MEDIA_REFERENCE_DOMAINS=http://media.fake.test
export FACEBOOK_APP_ID=fake-facebook-app FACEBOOK_APP_SECRET=fake-facebook-secret
export TELEGRAM_TOKEN=1:fake-telegram-token TELEGRAM_BOT_NAME=fake_bot
export EXTRA_NETWORKS=threads,bluesky
export CREATIA_REDIRECT_ORIGINS=https://creatia.fake.test
export CREATIA_EVENTS_URL=http://creatia.fake.test/api/postiz/events CREATIA_EVENTS_SECRET=fake-events-secret
# The fake networks live in this container, a private address for the guard of Postiz.
export DISABLE_SSRF_PROTECTION=true NODE_EXTRA_CA_CERTS=/tmp/fake-ca/ca.crt
SCHEMA=libraries/nestjs-libraries/src/database/prisma/schema.prisma

step() { # name, command…
  local name=$1 start=$SECONDS code=0; shift
  "$@" > "/tmp/$name.log" 2>&1 || code=$?
  echo "$name: exit $code · $((SECONDS - start)) s · $(grep -vE '^\s*$' "/tmp/$name.log" | tail -1 | cut -c1-140)"
  [ "$code" = 0 ] || { echo "$name" >> /tmp/failed; echo "--- $name"; tail -"${LINES_ON_ERROR:-80}" "/tmp/$name.log" | cut -c1-400; echo "---"; }
  return 0
}

finish() {
  grep -hE '^(Tests|Test Suites):' /tmp/fork-tests.log /tmp/platform-api.log 2>/dev/null
  if [ -e /tmp/failed ]; then
    [ ! -s /tmp/backend.log ] || { echo '--- backend'; grep -iE 'error|exception' /tmp/backend.log | tail -30 | cut -c1-300; }
    [ ! -s /tmp/orchestrator.log ] || { echo '--- orchestrator'; grep -iE 'error|exception' /tmp/orchestrator.log | tail -30 | cut -c1-300; }
    echo "FAILED: $(sort -u /tmp/failed | tr '\n' ' ')"; exit 1
  fi
  echo "everything passed"
}

# The certificate of the fake networks: the processes of Postiz trust it through NODE_EXTRA_CA_CERTS.
fake_certificates() {
  mkdir -p /tmp/fake-ca && cd /tmp/fake-ca || return 1
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout ca.pvt -out ca.crt -subj '/CN=fake networks'
  openssl req -newkey rsa:2048 -nodes -keyout server.pvt -out server.csr -subj '/CN=graph.facebook.com'
  printf 'subjectAltName=DNS:graph.facebook.com,DNS:api.telegram.org\n' > san
  openssl x509 -req -days 2 -in server.csr -CA ca.crt -CAkey ca.pvt -CAcreateserial -extfile san -out server.crt
}
(fake_certificates) > /tmp/certificates.log 2>&1 || { tail -20 /tmp/certificates.log; exit 1; }

service postgresql start > /tmp/postgres.log 2>&1
for _ in $(seq 1 30); do su postgres -c "psql -qc 'select 1'" > /dev/null 2>&1 && break; sleep 1; done
su postgres -c "psql -qc \"create role v login superuser password 'v'\" -c 'create database postiz owner v'" > /dev/null
redis-server --daemonize yes --save '' > /tmp/redis.log 2>&1

# What production does on every deploy: `prisma db push` over a database with rows, without accepting a data loss.
# The previous schema is the current one without the lines that only the platform API has.
additive_schema() {
  mkdir -p /tmp/previous
  sed -e '/^model PlatformOrganization {/,/^}/d' -e '/PlatformOrganization?/d' "$SCHEMA" > /tmp/previous/schema.prisma
  ! grep -q '^[^/]*PlatformOrganization' /tmp/previous/schema.prisma || { echo 'could not make the previous schema'; return 1; }
  pnpm exec prisma db push --skip-generate --schema /tmp/previous/schema.prisma &&
  PGPASSWORD=v psql -h 127.0.0.1 -U v -d postiz -qc "insert into \"Organization\" (id, name, \"updatedAt\") values ('before-the-platform', 'Before', now())" &&
  pnpm exec prisma db push --skip-generate --schema "$SCHEMA" &&
  PGPASSWORD=v psql -h 127.0.0.1 -U v -d postiz -tAc "select name from \"Organization\" where id = 'before-the-platform'" | grep -qx Before
}

# Next writes this file when it builds. It is versioned nowhere and tsc needs it.
frontend_types() {
  printf '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n' > apps/frontend/next-env.d.ts
  NODE_OPTIONS=--max-old-space-size=8192 pnpm exec tsc --noEmit --incremental false -p apps/frontend/tsconfig.json
}

serve() {
  mkdir -p /tmp/uploads
  echo '127.0.0.1 graph.facebook.com api.telegram.org media.fake.test creatia.fake.test blog-one.fake.test blog-two.fake.test' >> /etc/hosts
  (temporal server start-dev --headless --log-level error --search-attribute organizationId=Text --search-attribute postId=Text > /tmp/temporal.log 2>&1 &)
  for _ in $(seq 1 60); do temporal operator cluster health > /dev/null 2>&1 && break; sleep 1; done
  (cd apps/backend && node --experimental-require-module dist/apps/backend/src/main.js > /tmp/backend.log 2>&1 &)
  (cd apps/orchestrator && node --experimental-require-module dist/apps/orchestrator/src/main.js > /tmp/orchestrator.log 2>&1 &)
  for _ in $(seq 1 120); do
    node -e 'Promise.all(["http://127.0.0.1:3000/", "http://127.0.0.1:3002/health"].map((u) => fetch(u))).then((r) => process.exit(r.every((x) => x.status < 500) ? 0 : 1)).catch(() => process.exit(1))' && { echo 'backend and orchestrator are up'; return 0; }
    sleep 1
  done
  tail -40 /tmp/backend.log /tmp/orchestrator.log /tmp/temporal.log; return 1
}
