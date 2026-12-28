# Fork de AlchemyAI

Este repositorio es un fork de [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app). La instancia corre en `https://social.alchemyai.tech`, en el VPS de AlchemyAI, en `/home/alchemyai/Postiz`.

## Modificaciones propias

Al sincronizar con upstream hay que conservarlas todas.

| Archivo | Cambio | Motivo |
|---|---|---|
| `libraries/nestjs-libraries/src/integrations/integration.manager.ts` | Redes que no se usan, comentadas. Las nuevas de upstream también entran comentadas. Al final de la lista, `...extraNetworks()`. | Cada provider arranca un worker de Temporal. |
| `libraries/nestjs-libraries/src/integrations/extra.networks.ts` (nuevo) | Prende redes con `EXTRA_NETWORKS`, sin otro build. Una red nueva de upstream que sirva también va aquí. Discord, Telegram y Lemmy no: su provider mezcla clientes. | API de plataforma. |
| `libraries/nestjs-libraries/src/integrations/social.abstract.ts` | Logs `[AlchemyAI]` del error crudo de cada red, pasados por `redactSecrets`, que se exporta. `beforeProviderRequest` al inicio de `fetch`. | Diagnóstico. Meta manda `access_token` en la URL. La pausa se revisa antes de cada petición que publica. |
| `libraries/nestjs-libraries/src/integrations/social/listmonk.provider.ts` | Sin los `console.log` de la conexión. | Escribían la contraseña del cliente en el log. |
| `libraries/nestjs-libraries/src/integrations/social/linkedin*.provider.ts` | Sin scopes de organización y con `prompt=consent`. | OAuth de perfil personal. |
| `libraries/nestjs-libraries/src/integrations/social/x.provider.ts` | `encodeImageForX`: el formato de la imagen coincide con `media_type`. | Upstream convierte todo a GIF y declara jpeg, y X lo rechaza. |
| `apps/frontend/src/app/colors.scss`, `new-layout/logo.tsx`, `public/alchemyai-icon.svg`, `launches.component.tsx` | Paleta oscura e ícono de AlchemyAI, sin versión en el pie. | Marca. |
| `package.json` → `pnpm.overrides` (entradas a partir de `follow-redirects@1`) y versión de `@sentry/*` | Parches de seguridad sin cambiar de versión mayor. | Ver la sección de seguridad. |
| `.github/workflows/alchemyai-*.yml` | Build de la imagen, pruebas del fork y vigilancia semanal de upstream. | Solo existen en este fork. |
| `apps/backend/src/public-api/routes/v1/public.media.reference.controller.ts` (nuevo) y su registro en `public.api.module.ts` | Ruta `POST /public/v1/upload-by-reference`. | Medios por referencia, ver abajo. |
| `libraries/nestjs-libraries/src/dtos/media/upload.reference.dto.ts` (nuevo) | DTO de la ruta. | Medios por referencia. |
| `libraries/nestjs-libraries/src/database/prisma/schema.prisma` | Columna `Media.isReference Boolean @default(false)`. Tablas `PlatformOrganization` y `PlatformEvent`, con sus relaciones en `Organization`, `Integration` y `Post`. En `Post`: `publishRunId`, `publishClaimedAt`, `scheduleVersion @default(0)` y el índice `[organizationId, updatedAt, id]`. | Medios por referencia. API de plataforma. Un post sale una sola vez por fecha. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.service.ts` | `saveReference`, `removeMediaFile` y los cortes por `isReference` en `submitProcessing` y `checkProcessing`. `getOwnMediaById` y `countMediaOfOtherOrganizations`. | Que ningún flujo borre, reemplace ni normalice el original. Un post no usa medios de otra organización. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.repository.ts` | `saveReference`, `getOwnMediaById`, `countMediaOfOtherOrganizations`. `deleteMedia` sigue siendo borrado lógico. | Lo mismo. |
| `libraries/helpers/src/utils/valid.url.path.ts` | `mediaReferenceOrigins`, `isMediaReferenceUrl`, y `isAllowedUploadPath` acepta esas URLs. | Que `MediaDto` y los posts acepten la URL del original. |
| `apps/backend/src/public-api/routes/v1/public.integrations.controller.ts` | `createPost` prepara el cuerpo con `preparePublicPost`, que revisa `RESTRICT_UPLOAD_DOMAINS` con `isAllowedUploadPath`. `GET /integrations` agrega `connectionState`. `PlatformNotFoundFilter` en la clase. | La misma regla que `MediaDto`, con referencias. `POST /posts/validate` corre el mismo código. Un id de otra organización responde 404 y no 500. |
| `alchemyai/jest.config.js`, `alchemyai/tests/` | Pruebas del fork. | Upstream quitó las suyas y su `jest.config.ts` raíz depende de `@nx/jest`, que ya no se instala. |
| `.offload/fork`, `alchemyai/verify/`, `alchemyai/jest.e2e.config.js`, `alchemyai/tests/e2e/` (nuevos) | Verificación completa fuera de la Mac: `offload fork`. | Ver «Verificar». |
| `apps/backend/src/public-api/platform/`, `apps/backend/src/public-api/routes/v1/platform.*.controller.ts`, `libraries/nestjs-libraries/src/platform/`, `libraries/nestjs-libraries/src/dtos/platform/` (nuevos) | API de plataforma. | Creatia maneja Postiz sin el panel. Ver [alchemyai/PLATFORM_API.md](alchemyai/PLATFORM_API.md). |
| `apps/orchestrator/src/platform.events.dispatcher.ts` (nuevo) y su registro en `app.module.ts` | Cada 2 segundos manda los eventos pendientes de `PlatformEvent`. No corre sin `CREATIA_EVENTS_URL`. | API de plataforma. |
| `apps/backend/src/public-api/public.api.module.ts` | Registra los controladores y servicios de la plataforma, `IntegrationsController` y `NoAuthIntegrationsController` como providers, y `PlatformConnectMiddleware` en las dos rutas de conexión de upstream. | Usar la lógica que upstream deja en esos controladores, sin copiarla. |
| `apps/backend/src/api/routes/no.auth.integrations.controller.ts` | `@UseInterceptors(PlatformConnectInterceptor)` en `connectSocialMedia`. El error de conexión se escribe en el log pasado por `redactForClient`. Elegir página sin sesión solo vale para el canal de ese `state` (`pendingChannel:`). | El navegador regresa a Creatia con el resultado. Con un `state` ajeno se podía elegir la página de otro canal. |
| `apps/frontend/src/components/launches/continue.integration.tsx` | Sigue `platformRedirect`, y toma `denied` de X como `state`. | Lo mismo, también si la persona cancela en X. |
| `apps/orchestrator/src/activities/post.activity.ts` | `PlatformPublishingService.publish` alrededor de `post`, `postPending` y `finalizePost`, y `follow` alrededor de `comment`, siempre dentro de `withHeartbeat`. Medios y webhooks de la misma organización, `fetchPublicHttps` en los webhooks, `isPendingChannel`, y `isPaused` en `processInternalPlug`. | La última revisión antes de salir: canal borrado, organización en pausa, y una sola ejecución por fecha. |
| `libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts` | `createOrUpdateIntegration` y `saveProviderPage` guardan dentro de `connecting`; el canal sin página lleva un id propio de esa conexión (`pendingInternalId`); un canal no se vuelve de otra red. `processInternalPlug` revisa que el canal exista. | Dos conexiones a la vez no se pisan, y una pausa no deja una a medias. |
| `libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts` | `connecting` (transacción que bloquea la fila de la organización). El token nuevo se copia a los otros canales del mismo inicio de sesión solo dentro de la organización, y uno de refresco vacío no reemplaza al que había. `refreshNeeded`, `setBetweenRefreshSteps` y `disconnectChannel` escriben su evento en la misma transacción. `getPlug` exige el plug activo, el canal vivo y la organización sin pausa. Los grupos, solo de la misma organización. | Upstream copia las credenciales a cualquier organización con esa cuenta. Eventos y pausa. |
| `libraries/nestjs-libraries/src/database/prisma/posts/posts.repository.ts` | `updatePost` y `changeState` solo escriben si el post es de esa ejecución, con su evento en la misma escritura. `changeDate` y `startNewSchedule` abren una fecha nueva, y fallan si el post está saliendo. `getPost` dice si la organización es de Creatia. `getPostByForWebhookId` y `editTag` filtran por organización. No se crea un post en un canal borrado. `curatedError` es público. | Una sola publicación por fecha. Upstream manda en el webhook el post de cualquiera. |
| `libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts` | 409 al editar, mover o cambiar de estado un post que está saliendo. Rechaza canales borrados y medios de otra organización; `updateMedia` recibe la organización. `getStatistics` recibe `onlyOwn`. `createPublicComment` recibe `skipCaptcha`. | Lo mismo. Las estadísticas de la API son solo de los enlaces del cliente. |
| `libraries/nestjs-libraries/src/database/prisma/webhooks/webhooks.repository.ts` | `isInconsistent`, y guardar en una sola escritura solo con canales propios. | Un webhook con canales de otra organización no se llama. |
| `libraries/nestjs-libraries/src/database/prisma/autopost/autopost.repository.ts`, `autopost.service.ts` | No corre en una organización en pausa o borrada. El feed se lee con `fetchPublicHttps`: https en cada salto, 10 MB y un minuto. | Pausa. Una redirección llegaba a la red interna. |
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

Los clientes no abren Postiz: Creatia lo maneja por API. Cada ruta, sus errores, los eventos y lo que no se expuso están en [alchemyai/PLATFORM_API.md](alchemyai/PLATFORM_API.md).

Al sincronizar con upstream, además de conservar la tabla:

- **Controlador nuevo o ruta nueva en el panel:** agregarla a la tabla de paridad, aunque sea como «no se expone».
- **Versión nueva del workflow de posts:** no pide nada, los eventos, la pausa y el reclamo del post están en las actividades. Sí hay que revisar tres cosas: que siga pasando por `updatePost`, `changeState`, `postSocialPending`, `finalizePost` y `postComment`; que su id siga siendo `post_<id>` o `post_<id>_<algo>` (`currentRun` saca de ahí el post); y que ninguna duración máxima pase de las 3 horas de `IN_FLIGHT_MS`.
- **Actividad nueva que publique:** va dentro de `PlatformPublishingService.publish` o `follow`, y siempre dentro de `withHeartbeat`. El workflow toma una actividad sin latidos como una que nunca empezó, y la corre otra vez.
- **Red que publica con su propio cliente HTTP** y no con `SocialAbstract.fetch`: la pausa solo se revisa antes de llamar al provider. Si publica en varios pasos, llama a `beforeProviderRequest` antes de cada uno.
- **Consulta nueva por un id que manda quien llama:** con `organizationId`. Upstream tiene una organización por persona; aquí hay una por cliente, y lo que allá es un descuido aquí cruza clientes.
- **Cambio en `connectSocialMedia`:** la API usa ese mismo método y las llaves de Redis `organization:`, `login:` y `refresh:`. Si upstream cambia sus nombres, las conexiones de Creatia fallan y la prueba lo dice.
- **Cambio en cómo se guarda `Post.error`:** revisar `platform.post.error.ts`, que lo convierte en `errorCode`.
- **Red nueva:** agregar sus variables en `platform.networks.service.ts`. Si falta, sale como no configurada. Antes de ofrecerla, revisar que identifique la cuenta con algo único en toda la red, y que no comparta un bot entre clientes. Si no cumple, va en `unsafeNetworks`.

## Verificar

`offload fork` corre todo en la DGX, en un contenedor sin red que se borra al terminar. Tarda unos 15 minutos:

| Paso | Qué prueba |
|---|---|
| `schema` | `prisma db push` sobre una base hecha con el esquema de `origin/main`, con organizaciones, canales, posts y medios, sin aceptar pérdida de datos |
| `build-*`, `types-frontend` | Compilar backend y orquestador, y los tipos del frontend |
| `fork-tests` | Las pruebas que no necesitan servicios |
| `deploy-script` | `deploy.sh`: el rollback no toca la base, y restaurar no vuelve a publicar lo que ya salió |
| `live-instance` | Una instancia sin ninguna variable nueva junto a otra de `origin/main`, con los mismos datos: publican en las cuatro redes, fallan, mueven y avisan, y se compara todo lo que mandan |
| `platform-api`, `isolation`, `publishing` | La API de plataforma, que ningún cliente llegue a lo de otro, y que cada post salga una sola vez o ninguna |

Las redes son falsas y viven dentro de la prueba (`alchemyai/tests/e2e/fake.networks.ts`). La protección contra direcciones internas queda prendida: `alchemyai/verify/public.loopback.cjs` hace que 127.0.0.2 sea el internet y 127.0.0.1 la red interna.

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
./deploy.sh                    # :latest
./deploy.sh <sha>              # una imagen concreta
./deploy.sh rollback-<stamp>   # volver a la imagen anterior, sin tocar la base
./deploy.sh audit              # solo lee: datos que cruzan de una organización a otra
```

### Antes de desplegar la API de plataforma

1. Agrega las variables al `.env` del VPS **antes** de desplegar. Sin ellas la imagen arranca igual, pero Creatia no puede conectar canales ni recibe eventos:

   | Variable | Valor |
   |---|---|
   | `CREATIA_REDIRECT_ORIGINS` | El origen de Creatia, por ejemplo `https://mkt.alchemyai.tech`. Varios se separan con comas. |
   | `CREATIA_EVENTS_URL` | La ruta de Creatia que recibe los eventos. |
   | `CREATIA_EVENTS_SECRET` | `openssl rand -hex 32`. El mismo valor va en Creatia. |
   | `EXTRA_NETWORKS` | Opcional. Redes que se prenden además de las de siempre. |

   Si el compose lista las variables una por una, agrégalas también ahí.
2. Copia el `alchemyai/deploy.sh` nuevo al VPS **antes** de desplegar. Con el anterior, el rollback no arranca: su imagen intenta quitar lo que esta agrega.
3. Corre `./deploy.sh audit`. Solo lee, y lista lo que ya cruzaba de una organización a otra: esta versión lo corta, así que conviene arreglarlo antes.
4. `prisma db push` crea dos tablas (`PlatformOrganization`, `PlatformEvent`), agrega tres columnas a `Post` y le crea un índice. No pide aceptar pérdida de datos. Mientras se crea el índice, nadie puede escribir en `Post`: segundos con las filas de hoy, y la app todavía no arranca.
5. Creatia usa la llave de la organización super admin, que actúa como cualquier cliente. Va solo en su servidor.

Para conectar Meta (Facebook Page e Instagram con Facebook Business), crea la app como se explica abajo y guarda sus credenciales desde tu terminal con `ssh -t alchemyai /home/alchemyai/Postiz/set-meta-app.sh`. El script pide el App ID y el App secret, este último sin mostrarlo en pantalla, y recrea la app.

El script hace esto, en orden:
1. Respalda la base.
2. Etiqueta la imagen actual para poder hacer rollback.
3. Se detiene si hay posts vencidos en cola.
4. Descarga la imagen nueva y levanta Temporal antes que la app.
5. Verifica la API.

Si `prisma db push` se detiene por una advertencia de pérdida de datos, el script la muestra y no la acepta solo.

### Volver atrás

`./deploy.sh rollback-<stamp>` regresa el código y deja la base como está. Corre la imagen anterior con su arranque de siempre, menos `prisma db push`. Funciona porque el esquema nuevo solo agrega: tablas que la imagen anterior no conoce y columnas con valor por omisión. Al volver a desplegar, todo sigue ahí.

**No restaures el respaldo para volver atrás.** Los posts que salieron después del respaldo volverían a estar en cola y saldrían otra vez en las cuentas de los clientes.

Si de verdad se dañó la base: `RESTORE_DB=si-pierdo-lo-posterior ./deploy.sh restore-db backups/<archivo>`. Sin esa variable se niega. Detiene Postiz, respalda lo que había, carga el respaldo aparte, copia encima el resultado de cada post que ya había salido, y marca como «sin confirmar» los que ya vencieron y no constan. Deja Postiz apagado para que alguien revise esa lista antes de levantarlo.
