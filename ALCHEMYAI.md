# Fork de AlchemyAI

Este repositorio es un fork de [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app). La instancia corre en `https://social.alchemyai.tech`, en el VPS de AlchemyAI, en `/home/alchemyai/Postiz`.

## Modificaciones propias

Al sincronizar con upstream hay que conservarlas todas.

| Archivo | Cambio | Motivo |
|---|---|---|
| `libraries/nestjs-libraries/src/integrations/integration.manager.ts` | Redes que no se usan, comentadas. Las nuevas de upstream también entran comentadas. | Cada provider arranca un worker de Temporal. |
| `libraries/nestjs-libraries/src/integrations/social.abstract.ts` | Logs `[AlchemyAI]` del error crudo de cada red. `redactSecrets`, que se exporta, quita credenciales de esos logs y de lo que `truncateForTemporal` guarda en una falla. | Diagnóstico. Meta manda `access_token` en la URL y repite el token dentro de su error, y de ahí pasaba al historial de Temporal, a `Post.error` y a `GET /debug/posts`. |
| `libraries/nestjs-libraries/src/integrations/social/facebook.provider.ts`, `instagram.provider.ts` | `pages` falla si la red contesta con un error. | Un inicio de sesión vencido salía como una persona sin páginas. |
| `libraries/nestjs-libraries/src/integrations/social/listmonk.provider.ts` | Sin los `console.log` de la conexión. | Escribían la contraseña del cliente en el log. |
| `libraries/nestjs-libraries/src/integrations/social/linkedin*.provider.ts` | Sin scopes de organización y con `prompt=consent`. | OAuth de perfil personal. |
| `libraries/nestjs-libraries/src/integrations/social/x.provider.ts` | `encodeImageForX`: el formato de la imagen coincide con `media_type`. | Upstream convierte todo a GIF y declara jpeg, y X lo rechaza. |
| `apps/frontend/src/app/colors.scss`, `new-layout/logo.tsx`, `public/alchemyai-icon.svg`, `launches.component.tsx` | Paleta oscura e ícono de AlchemyAI, sin versión en el pie. | Marca. |
| `package.json` → `pnpm.overrides` (entradas a partir de `follow-redirects@1`) y versión de `@sentry/*` | Parches de seguridad sin cambiar de versión mayor. | Ver la sección de seguridad. |
| `.github/workflows/alchemyai-*.yml` | Build de la imagen, pruebas del fork y vigilancia semanal de upstream. | Solo existen en este fork. |
| `apps/backend/src/public-api/routes/v1/public.media.reference.controller.ts` (nuevo) y su registro en `public.api.module.ts` | Ruta `POST /public/v1/upload-by-reference`. | Medios por referencia, ver abajo. |
| `libraries/nestjs-libraries/src/dtos/media/upload.reference.dto.ts` (nuevo) | DTO de la ruta. | Medios por referencia. |
| `libraries/nestjs-libraries/src/database/prisma/schema.prisma` | Columna `Media.isReference Boolean @default(false)`. Tablas `PlatformOrganization` y `PlatformUnconfirmedChannel`, con su relación en `Organization` e `Integration`. Índice `Post.updatedAt`. | Medios por referencia. API de plataforma. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.service.ts` | `saveReference`, `removeMediaFile` y los cortes por `isReference` en `submitProcessing` y `checkProcessing`. `countMediaOfOtherOrganizations`, y `getMediaById` con organización. | Que ningún flujo borre, reemplace ni normalice el original. Un post no usa medios de otra organización. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.repository.ts` | `saveReference`, `countMediaOfOtherOrganizations`, y `getMediaById` con organización. `deleteMedia` sigue siendo borrado lógico. | Lo mismo. |
| `libraries/helpers/src/utils/valid.url.path.ts` | `mediaReferenceOrigins`, `isMediaReferenceUrl`, y `isAllowedUploadPath` acepta esas URLs. | Que `MediaDto` y los posts acepten la URL del original. |
| `apps/backend/src/public-api/routes/v1/public.integrations.controller.ts` | `createPost` prepara el cuerpo con `preparePublicPost`, que revisa `type`, `inter` y `RESTRICT_UPLOAD_DOMAINS` con `isAllowedUploadPath`. `GET /integrations` agrega `refreshNeeded`, `inBetweenSteps` y `tokenExpiration`. `PlatformNotFoundFilter` en la clase. | Un `type` mal escrito quedaba programado, y un intervalo negativo publicaba sin parar. `POST /posts/validate` corre el mismo código. Un id de otra organización responde 404 y no 500. |
| `alchemyai/jest.config.js`, `alchemyai/tests/` | Pruebas del fork. | Upstream quitó las suyas y su `jest.config.ts` raíz depende de `@nx/jest`, que ya no se instala. |
| `.offload/fork`, `alchemyai/verify/`, `alchemyai/jest.e2e.config.js`, `alchemyai/tests/e2e/` (nuevos) | Verificación completa fuera de la Mac: `offload fork`. | Ver «Verificar». |
| `apps/backend/src/public-api/platform/`, `apps/backend/src/public-api/routes/v1/platform.*.controller.ts`, `libraries/nestjs-libraries/src/platform/`, `libraries/nestjs-libraries/src/dtos/platform/` (nuevos) | API de plataforma. | Creatia maneja Postiz sin el panel. Ver [alchemyai/PLATFORM_API.md](alchemyai/PLATFORM_API.md). |
| `apps/backend/src/public-api/public.api.module.ts` | Registra los controladores y servicios de la plataforma, y `IntegrationsController` y `NoAuthIntegrationsController` como providers. | Usar la lógica que upstream deja en esos controladores, sin copiarla. |
| `apps/backend/src/api/routes/no.auth.integrations.controller.ts` | `@UseInterceptors(PlatformConnectInterceptor)` y `markWrongAccount` en `connectSocialMedia`. El error de conexión se escribe en el log pasado por `redactForClient`. | El navegador regresa a Creatia con el resultado y con el motivo. El error completo trae las credenciales. |
| `apps/frontend/src/components/launches/continue.integration.tsx` | Sigue `platformRedirect`. Si la persona cancela en X (`denied`), lo manda como error y sin código. | El navegador regresa a Creatia. En una conexión del panel, nadie intenta entrar con un código vacío. |
| `apps/orchestrator/src/activities/post.activity.ts` | Pasa la organización al buscar los medios y el post del webhook. | Con una organización por cliente, los ids de otra cruzaban datos. |
| `libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts` | Con `platformConnection()`, `createOrUpdateIntegration` guarda por `PlatformConnecting`. `needsPageSelection` reconoce el canal de Creatia que espera su página. `markWrongAccount` en `migrateIntegration`. `saveProviderPage` exige que la red devuelva la cuenta elegida, y contesta 409 si la página ya es otro canal y este tiene posts. | Baja, confirmación y dos conexiones a la vez. Para las demás conexiones es el código de upstream. Un error de la red guardaba un canal con id `undefined`. |
| `libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts` | El token nuevo se copia a los otros canales del mismo inicio de sesión solo dentro de la organización, y uno de refresco vacío no reemplaza al que había. `getIntegrationById` no da un canal sin confirmar. `needsToBeRefreshed` tampoco. `getIntegrationsList` deja fuera los que no están confirmados o no tienen página elegida, salvo que se pidan para mostrarlos. Elegir página no prende un canal ni borra posts. Los grupos, solo de la misma organización. | Upstream copia las credenciales a cualquier organización con esa cuenta. Nada usa las credenciales de alguien que nadie confirmó. Un cliente en pausa no vuelve a publicar por conectarse otra vez. |
| `libraries/nestjs-libraries/src/database/prisma/posts/posts.repository.ts` | `getPostByForWebhookId` y `editTag` filtran por organización, y el webhook encuentra un post publicado aunque luego fallara un comentario. `curatedError` es público. `changeState` guarda en `Errors` solo los campos de `errorBodyFields`. | Upstream manda en el webhook el post de cualquiera, y edita la etiqueta de cualquiera. En `Errors.body` quedaba el canal con sus tokens. |
| `libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts` | `assertOwnReferences`: los posts, los medios y las portadas de toda la petición son de la organización, antes de escribir el primer canal. Rechaza canales borrados, y al crear o programar, los que no tienen página elegida. `updateMedia` recibe la organización. Editar ajustes o adjuntos conserva `intervalInDays`. `getStatistics` recibe `onlyOwn`, y `createPublicComment`, `skipCaptcha`. | Aislamiento. Upstream quitaba la repetición al editar. Las estadísticas de la API son solo de los enlaces del cliente. |
| `libraries/nestjs-libraries/src/short-linking/short.link.service.ts`, `short-linking.interface.ts`, `providers/dub.ts` | `ownLinksStatistics`: solo los enlaces de la organización (`tenantId` de Dub). | Bastaba con escribir el enlace de otro cliente para ver sus clics. |
| `libraries/nestjs-libraries/src/database/prisma/database.module.ts` | `...platformProviders`. | API de plataforma. |

En el fork están desactivados estos workflows de upstream (`gh workflow disable`): Build Containers, Build Extension, Publish Extension, Deploy to AWS, Issue Label Triggers y Resolve staging conflicts.

## Medios por referencia

El Marketing Hub y Postiz comparten el bucket R2 `marketing-hub`. Antes, el hub mandaba cada archivo a `POST /public/v1/upload-from-url` y Postiz guardaba una copia nueva en la raíz del bucket, así que cada archivo quedaba doble. Con `POST /public/v1/upload-by-reference` y `{ "url": "...", "name": "opcional" }`, Postiz:

1. Solo acepta URLs cuyo origen esté en `MEDIA_REFERENCE_DOMAINS` (lista separada por comas, de orígenes o dominios; sin esquema se asume https) o, si no existe, el origen de `CLOUDFLARE_BUCKET_URL`.
2. Exige una extensión que se publica tal cual (png, jpg, jpeg, gif, webp, mp4).
3. Hace un `HEAD` sin seguir redirecciones. El objeto tiene que existir, su `Content-Type` tiene que corresponder a la extensión y su `Content-Length` no puede pasar el límite de subida (10 MB imagen, 1 GB video).
4. Crea el registro `Media` con `path` = esa URL, `status = ready` e `isReference = true`. No descarga ni sube nada.

Cualquier rechazo responde 400 con `{ msg }`, igual que `upload-from-url`. Un 404 significa que la ruta no existe, y el hub cae a la copia.

El archivo de un medio por referencia es del hub. Lo protegen:

- `MediaService.removeMediaFile`, el único camino para borrar el archivo de un medio, no hace nada con una referencia.
- `submitProcessing` y `checkProcessing` liberan una referencia sin mandarla al normalizador, que sobrescribe el archivo, ni renombrarla.
- `deleteMedia` solo marca `deletedAt`. El objeto en R2 se queda.

Las pruebas de `alchemyai/tests/media-reference.spec.ts` fallan si alguno de estos puntos cambia. Al sincronizar con upstream, si upstream empieza a borrar archivos en otro flujo, ese flujo tiene que pasar por `removeMediaFile`.

En producción no hace falta variable nueva: `CLOUDFLARE_BUCKET_URL` ya es el dominio público del bucket que usa el hub (`R2_PUBLIC_URL`). `prisma db push` agrega la columna en el despliegue. Para volver a una imagen anterior, usa `./deploy.sh rollback-<stamp>`, que no toca la base. Si se quitara la columna, al volver a desplegar las referencias ya no estarían marcadas y quedarían sin protección.

## API de plataforma (Creatia)

Los clientes no abren Postiz: Creatia lo maneja por API. Cada ruta, sus errores, cómo se entera de los cambios, cómo se pausa a un cliente y lo que no se expuso están en [alchemyai/PLATFORM_API.md](alchemyai/PLATFORM_API.md).

**Todas las organizaciones publican con el motor de upstream.** No hay nada propio en los workflows ni en las actividades de publicar, y así tiene que seguir: es lo que publica a diario lo de clientes reales.

Al sincronizar con upstream, además de conservar la tabla:

- **Consulta nueva por un id que manda quien llama:** con `organizationId`. Upstream tiene una organización por persona; aquí hay una por cliente, y lo que allá es un descuido aquí cruza clientes.
- **Versión nueva del workflow de posts:** revisar que «How a post goes out» siga siendo cierto.
- **Cambio en `connectSocialMedia`:** la API usa ese mismo método y las llaves de Redis `organization:`, `login:` y `refresh:`. Si upstream cambia sus nombres, las conexiones de Creatia fallan y la prueba lo dice.
- **Cambio en cómo se guarda `Post.error`:** revisar `platform.post.error.ts`, que lo convierte en `errorCode`.
- **Red nueva:** descomentarla en `integration.manager.ts` y agregar sus variables en `platform.networks.service.ts`. Si faltan, sale como no configurada. Antes de ofrecerla, revisar que identifique la cuenta con algo único en toda la red, y que no comparta un bot entre clientes. Si no cumple, va en `unsafeNetworks`.

## Verificar

`offload fork` corre todo en la DGX, en un contenedor sin red que se borra al terminar. Tarda unos 10 minutos:

| Paso | Qué prueba |
|---|---|
| `schema` | `prisma db push` sobre una base hecha con el esquema de `origin/main`, con datos: no cambia ni una tabla, una columna, un índice o una fila de las que había |
| `build-*`, `types-frontend` | Compilar backend y orquestador, y los tipos del frontend |
| `fork-tests` | Las pruebas que no necesitan servicios |
| `deploy-script` | `deploy.sh`: uno a la vez, cada revisión que falla lo detiene, la imagen rechazada no queda en `:latest`, y sin la API o sin un worker por red no dice que desplegó |
| `publishing` | Un post de la organización de siempre y uno de un cliente de Creatia salen una sola vez en cada una de las cuatro redes, cada uno con su cuenta. Mover, pausar y enterarse de los cambios |
| `version` | Lo que programó `origin/main` sale con esta versión, y al revés, como en un rollback |
| `platform-api`, `isolation` | Las rutas, y que ningún cliente ni aplicación con OAuth llegue a lo de otro |

Las redes son falsas y viven dentro de la prueba (`alchemyai/tests/e2e/fake.networks.ts`). Rechazan una petición con el token de otra cuenta, sin su encabezado de versión, o con una foto o un contenedor que no dieron antes. La protección contra direcciones internas queda prendida: `alchemyai/verify/public.loopback.cjs` hace que 127.0.0.2 sea el internet y 127.0.0.1 la red interna.

Solo las pruebas que no necesitan servicios, que son las que corren en GitHub: `pnpm exec jest -c alchemyai/jest.config.js`.

## Sincronizar con upstream

1. Cada lunes, el workflow `alchemyai-upstream-watch.yml` hace un merge de prueba (no sube nada) y abre o actualiza el issue «Upstream pending». El issue trae los commits nuevos, los archivos en conflicto, los avisos de seguridad de la semana y el resultado de `pnpm audit`. El merge real se hace a mano porque `GITHUB_TOKEN` no puede subir cambios de upstream a `.github/workflows`.
2. Para hacerlo a mano:
   ```
   git fetch upstream
   git switch -c sync/upstream-AAAAMMDD origin/main
   git merge upstream/main
   ```
   Al resolver un conflicto, conserva el cambio de upstream y vuelve a aplicar la modificación de la tabla.
3. Si hay conflicto en `pnpm-lock.yaml`, toma el de upstream y regenera el lockfile con las overrides:
   ```
   git checkout --theirs pnpm-lock.yaml
   pnpm install --lockfile-only --ignore-scripts
   ```
4. Mergea el PR con **merge commit**, nunca con squash. El squash borra la relación con la historia de upstream y la siguiente sincronización vuelve a chocar en todo.

## Seguridad

- Antes de desplegar, revisa los avisos de Postiz:
  ```
  gh api repos/gitroomhq/postiz-app/security-advisories
  ```
- Revisa también las dependencias:
  ```
  pnpm audit --prod
  ```
  Solo se parchan con overrides las versiones dentro de la misma versión mayor. Las que exigen subir de mayor se dejan a upstream.
- Riesgo residual aceptado el 2026-11-25:

  | Paquete | Dónde se usa | Por qué no es crítico |
  |---|---|---|
  | `zod` 3 | Validación de los SDK de IA | No recibe entrada de usuarios anónimos |
  | `graphql-scalars` 1 | CopilotKit | Ruta con login |
  | `decode-uri-component` 0.2 | `query-string` de WalletConnect | Solo corre en el navegador |
  | `node-forge` | `google-p12-pem` | Solo lee llaves propias |
  | `request` y `tough-cookie` | — | Están abandonados; no hay versión corregida |

- La alerta crítica de `@sentry/nextjs` solo aplica si se usa `tunnelRoute`, y aquí no se usa. Aun así se actualizó.

## Desplegar

El build de `main` publica `ghcr.io/alchemyai-automations/postiz-app:latest` y `:<sha>`. El script versionado es `alchemyai/deploy.sh` y se copia al VPS como `/home/alchemyai/Postiz/deploy.sh`.

```
./deploy.sh                    # la última imagen de main
./deploy.sh <sha>              # una imagen concreta
./deploy.sh rollback-<stamp>   # volver a la imagen anterior, sin tocar la base
```

El script corre uno a la vez (`.deploy.lock`) y hace esto, en orden. Se detiene en lo primero que falle, y si no terminó en «Desplegado» deja `:latest` en la última imagen que sí terminó así. Su id está en `.deployed-image`; mientras no exista ese archivo, es la que corre:
1. Revisa que no haya posts vencidos en cola y anota qué redes tienen canales conectados.
2. Respalda la base y etiqueta esa imagen para poder volver. Si no puede, no sigue. Sin contenedor `postiz-app` solo sigue si la base no tiene posts: es una primera instalación.
3. Descarga la imagen nueva y anota su id, que es lo que usa de ahí en adelante. `:latest`, que es la que levanta compose, sigue siendo la que corre.
4. Levanta Temporal y espera a que responda.
5. Revisa otra vez los posts vencidos, cambia `:latest` y levanta la app sin descargar nada.
6. Espera a que la API responda y a que el contenedor nuevo atienda la cola de `main` y la de cada red conectada. Hasta entonces no dice «Desplegado».

Si se detiene después del paso 5, la app nueva sigue corriendo: el script dice cómo [volver](#volver-atrás).

Si `prisma db push` se detiene por una advertencia de pérdida de datos, el script la muestra y no la acepta solo. Un canal conectado de una red que esta imagen ya no trae también lo detiene: ese canal no puede publicar, hay que apagarlo.

### La primera vez con la API de plataforma

1. Agrega `CREATIA_REDIRECT_ORIGINS` al `.env` del VPS **antes** de desplegar: el origen de Creatia, por ejemplo `https://mkt.alchemyai.tech`. Varios se separan con comas. Sin ella la imagen arranca igual, pero Creatia no puede conectar canales. Si el compose lista las variables una por una, agrégala también ahí.
2. Copia el `alchemyai/deploy.sh` nuevo al VPS **antes** de desplegar. Con el anterior, el rollback no arranca: su imagen intenta quitar las tablas nuevas.
3. `prisma db push` crea dos tablas `Platform…` y un índice en `Post`. No pide aceptar pérdida de datos.
4. Creatia usa la llave de la organización super admin, que actúa como cualquier cliente. Va solo en su servidor.
5. Desde esta versión, un post usa solo medios de su organización. Esta consulta, que solo lee, dice si hay alguno en cola que dependa de uno ajeno y no tenga guardada su dirección; ese no saldría, hay que volver a ponerle el archivo:
   ```
   docker exec alchemyai-db psql -U alchemyai -d postiz -c "SELECT p.id, p.\"organizationId\", i->>'id' AS media FROM \"Post\" p, json_array_elements(p.image::json) i LEFT JOIN \"Media\" m ON m.id = i->>'id' WHERE p.\"deletedAt\" IS NULL AND (p.state = 'QUEUE' OR p.\"intervalInDays\" > 0) AND p.image LIKE '[%' AND i->>'path' IS NULL AND m.\"organizationId\" IS DISTINCT FROM p.\"organizationId\""
   ```

Para conectar Meta (Facebook Page e Instagram con Facebook Business), crea la app como se explica abajo y guarda sus credenciales desde tu terminal con `ssh -t alchemyai /home/alchemyai/Postiz/set-meta-app.sh`. El script pide el App ID y el App secret, este último sin mostrarlo en pantalla, y recrea la app.

### Volver atrás

`./deploy.sh rollback-<stamp>` regresa el código y deja la base como está. Corre la imagen anterior con su arranque de siempre, menos `prisma db push`. Funciona porque el esquema nuevo solo agrega: la imagen anterior no conoce esas tablas y no las toca. Al volver a desplegar, todo sigue ahí.

Los posts no lo notan, ni los nuestros ni los de los clientes de Creatia: los publica el mismo código en las dos versiones. Lo que deja de contestar es la API de plataforma, y un canal sin confirmar se queda apagado. No vuelvas con `./deploy.sh <sha viejo>`: esa imagen sí sincroniza la base al arrancar.

**Tampoco con `docker compose`**, aunque después de un despliegue fallido `:latest` ya sea la imagen de antes. Es la imagen tal cual: al arrancar corre `prisma db push` con su esquema viejo sobre una base que ya tiene las tablas nuevas, y querría quitarlas. `./deploy.sh rollback-<stamp>` arranca esa misma imagen sin ese paso.

### Restaurar la base

A mano, y solo si de verdad se dañó. **No es la forma de volver atrás:** los posts que salieron después del respaldo volverían a estar en cola y saldrían otra vez en las cuentas de los clientes. Un script no puede saber qué pasó con cada uno, así que lo decide una persona:

1. `docker compose stop postiz postiz-temporal`, para que nada publique mientras tanto.
2. Respalda lo que hay, aunque esté dañado. Es lo único que dice qué salió después del respaldo.
3. Carga el respaldo en otra base (`postiz_restored`), no encima.
4. **Anota lo que se repite.** Vive en workflows que el paso 7 termina, y nada lo vuelve a crear solo. De la base dañada si se puede leer, y si no, de la restaurada:
   ```
   SELECT id, "organizationId", "publishDate", "intervalInDays" FROM "Post" WHERE "deletedAt" IS NULL AND "parentPostId" IS NULL AND "intervalInDays" > 0 AND state IN ('PUBLISHED', 'QUEUE');
   SELECT id, "organizationId", title FROM "AutoPost" WHERE "deletedAt" IS NULL AND active;
   ```
   La siguiente fecha de cada post es `publishDate` más las veces que haga falta `intervalInDays` para quedar en el futuro.
5. Compara las dos bases: todo post que en la dañada esté en `PUBLISHED`, que tenga otro `releaseId`, otra fecha u otro estado, o que haya vencido desde el respaldo. Cada uno se revisa en la cuenta de la red.
6. En la restaurada, deja en `DRAFT` **todo** lo que esté en `QUEUE`.
7. Los workflows de Temporal siguen apuntando a lo de antes. Levanta solo Temporal y termínalos todos (`temporal workflow terminate --query 'ExecutionStatus="Running"'`).
8. Cambia el nombre de las bases y levanta con `./deploy.sh <imagen>`.
9. **Vuelve a programar**, con la llave de super admin y `X-Postiz-Org`:
   - lo que se confirme que no salió, uno por uno: se borra (`DELETE /public/v1/posts/<id>`) y, solo si contestó bien, se crea otra vez con su fecha (`POST /public/v1/posts`). El `id` cambia;
   - cada post que se repite: igual, con su siguiente fecha y su intervalo en `inter`;
   - cada autopost: `PUT /public/v1/autoposts/<id>/active` con `{ "active": true }`. Si contesta 503, repítelo.
