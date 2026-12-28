# Fork de AlchemyAI

Este repositorio es un fork de [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app). La instancia corre en `https://social.alchemyai.tech`, en el VPS de AlchemyAI, en `/home/alchemyai/Postiz`.

## Modificaciones propias

Al sincronizar con upstream hay que conservarlas todas.

| Archivo | Cambio | Motivo |
|---|---|---|
| `libraries/nestjs-libraries/src/integrations/integration.manager.ts` | Redes que no se usan, comentadas. Las nuevas de upstream también entran comentadas. Al final de la lista, `...extraNetworks()`. | Cada provider arranca un worker de Temporal. |
| `libraries/nestjs-libraries/src/integrations/extra.networks.ts` (nuevo) | Prende redes con `EXTRA_NETWORKS`, sin otro build. Una red nueva de upstream que sirva también va aquí. | API de plataforma. |
| `libraries/nestjs-libraries/src/integrations/social.abstract.ts` | Logs `[AlchemyAI]` del error crudo de cada red, pasados por `redactSecrets`, que se exporta. | Diagnóstico. Meta manda `access_token` en la URL. Los eventos usan la misma función. |
| `libraries/nestjs-libraries/src/integrations/social/linkedin*.provider.ts` | Sin scopes de organización y con `prompt=consent`. | OAuth de perfil personal. |
| `libraries/nestjs-libraries/src/integrations/social/x.provider.ts` | `encodeImageForX`: el formato de la imagen coincide con `media_type`. | Upstream convierte todo a GIF y declara jpeg, y X lo rechaza. |
| `apps/frontend/src/app/colors.scss`, `new-layout/logo.tsx`, `public/alchemyai-icon.svg`, `launches.component.tsx` | Paleta oscura e ícono de AlchemyAI, sin versión en el pie. | Marca. |
| `package.json` → `pnpm.overrides` (entradas a partir de `follow-redirects@1`) y versión de `@sentry/*` | Parches de seguridad sin cambiar de versión mayor. | Ver la sección de seguridad. |
| `.github/workflows/alchemyai-*.yml` | Build de la imagen, pruebas del fork y vigilancia semanal de upstream. | Solo existen en este fork. |
| `apps/backend/src/public-api/routes/v1/public.media.reference.controller.ts` (nuevo) y su registro en `public.api.module.ts` | Ruta `POST /public/v1/upload-by-reference`. | Medios por referencia, ver abajo. |
| `libraries/nestjs-libraries/src/dtos/media/upload.reference.dto.ts` (nuevo) | DTO de la ruta. | Medios por referencia. |
| `libraries/nestjs-libraries/src/database/prisma/schema.prisma` | Columna `Media.isReference Boolean @default(false)`. Tabla `PlatformOrganization` y su relación `Organization.platform`. | Medios por referencia. API de plataforma. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.service.ts` | `saveReference`, `removeMediaFile` y los cortes por `isReference` en `submitProcessing` y `checkProcessing`. | Que ningún flujo borre, reemplace ni normalice el original. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.repository.ts` | `saveReference`. `deleteMedia` sigue siendo borrado lógico. | Medios por referencia. |
| `libraries/helpers/src/utils/valid.url.path.ts` | `mediaReferenceOrigins`, `isMediaReferenceUrl`, y `isAllowedUploadPath` acepta esas URLs. | Que `MediaDto` y los posts acepten la URL del original. |
| `apps/backend/src/public-api/routes/v1/public.integrations.controller.ts` | `createPost` revisa `RESTRICT_UPLOAD_DOMAINS` con `isAllowedUploadPath`. `GET /integrations` agrega `connectionState`. `PlatformNotFoundFilter` en la clase. | La misma regla que `MediaDto`, con referencias. API de plataforma; un id de otra organización responde 404 y no 500. |
| `alchemyai/jest.config.js`, `alchemyai/tests/` | Pruebas del fork. | Upstream quitó las suyas y su `jest.config.ts` raíz depende de `@nx/jest`, que ya no se instala. |
| `.offload/fork`, `alchemyai/verify/`, `alchemyai/jest.e2e.config.js`, `alchemyai/tests/e2e/` (nuevos) | Verificación completa fuera de la Mac: `offload fork`. | Ver «Verificar». |
| `apps/backend/src/public-api/platform/`, `apps/backend/src/public-api/routes/v1/platform.*.controller.ts`, `libraries/nestjs-libraries/src/platform/`, `libraries/nestjs-libraries/src/dtos/platform/` (nuevos) | API de plataforma. | Creatia maneja Postiz sin el panel. Ver [alchemyai/PLATFORM_API.md](alchemyai/PLATFORM_API.md). |
| `apps/orchestrator/src/activities/platform.events.activity.ts`, `apps/orchestrator/src/workflows/platform.event.workflow.v1.ts` (nuevos) y su registro en `app.module.ts` y `workflows/index.ts` | Entrega de los eventos firmados. | API de plataforma. |
| `apps/backend/src/public-api/public.api.module.ts` | Registra los controladores y servicios de la plataforma, `IntegrationsController` y `NoAuthIntegrationsController` como providers, y `PlatformConnectMiddleware` en las dos rutas de conexión de upstream. | Usar la lógica que upstream deja en esos controladores, sin copiarla. |
| `apps/backend/src/api/routes/no.auth.integrations.controller.ts` | `@UseInterceptors(PlatformConnectInterceptor)` en `connectSocialMedia`. | El navegador regresa a Creatia con el resultado. |
| `apps/frontend/src/components/launches/continue.integration.tsx` | Sigue `platformRedirect`, y toma `denied` de X como `state`. | Lo mismo, también si la persona cancela en X. |
| `apps/orchestrator/src/activities/post.activity.ts` | `postChanged` después de `updatePost` y `changeState`. `assertCanPublish` al inicio de `postSocialInternal` y `postComment`; `isPlugPaused` en los dos plugs. | Eventos y organizaciones en pausa. |
| `libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts` | `informAboutRefreshError` avisa a `PlatformEventsService`. | Evento de canal por reconectar. |
| `libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts` | `updateIntegrationGroup` solo conecta un grupo de la misma organización. | Upstream acepta el id de cualquiera. |
| `libraries/nestjs-libraries/src/database/prisma/posts/posts.repository.ts` | `editTag` filtra por organización. `curatedError` ya no es privado. | Upstream edita la etiqueta de cualquiera. El mismo texto de error en la API y en los eventos. |
| `libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts` | `createPublicComment` recibe `skipCaptcha`. | La API ya sabe quién llama. |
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

En producción no hace falta variable nueva: `CLOUDFLARE_BUCKET_URL` ya es el dominio público del bucket que usa el hub (`R2_PUBLIC_URL`). `prisma db push` agrega la columna en el despliegue. Un rollback a una imagen anterior intentaría quitarla y se detiene por la advertencia de pérdida de datos. No la aceptes: al volver a desplegar, las referencias ya no estarían marcadas y quedarían sin protección. Restaura el respaldo, como dice «Desplegar».

## API de plataforma (Creatia)

Los clientes no abren Postiz: Creatia lo maneja por API. Cada ruta, sus errores, los eventos y lo que no se expuso están en [alchemyai/PLATFORM_API.md](alchemyai/PLATFORM_API.md).

Al sincronizar con upstream, además de conservar la tabla:

- **Controlador nuevo o ruta nueva en el panel:** agregarla a la tabla de paridad, aunque sea como «no se expone».
- **Versión nueva del workflow de posts:** no pide nada, los eventos y la pausa están en las actividades. Sí hay que revisar que siga pasando por `updatePost`, `changeState`, `postSocialPending` y `postComment`. Una actividad nueva que publique necesita `assertCanPublish`.
- **Cambio en `connectSocialMedia`:** la API usa ese mismo método y las llaves de Redis `organization:`, `login:` y `refresh:`. Si upstream cambia sus nombres, las conexiones de Creatia fallan y la prueba lo dice.
- **Cambio en cómo se guarda `Post.error`:** revisar `platform.post.error.ts`, que lo convierte en `errorCode`.
- **Red nueva:** agregar sus variables en `platform.networks.service.ts`. Si falta, sale como no configurada.

## Verificar

`offload fork` corre todo en la DGX, en un contenedor sin red que se borra al terminar: tipos y builds de backend y orquestador, tipos del frontend, `prisma db push` sobre una base con datos sin aceptar pérdida, las pruebas del fork, y la API de plataforma de punta a punta con Postgres, Redis, Temporal y redes falsas. Tarda unos 5 minutos.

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
./deploy.sh rollback-<stamp>   # volver a la imagen anterior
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
2. `prisma db push` crea la tabla `PlatformOrganization` y no toca las que ya existen: no pide aceptar pérdida de datos.
3. Un rollback a una imagen anterior sí intentaría borrar esa tabla y se detiene. No lo aceptes: sin ella, Creatia ya no sabe qué organización es de cada cliente. Restaura el respaldo.
4. Creatia usa la llave de la organización super admin, que actúa como cualquier cliente. Va solo en su servidor.

Para conectar Meta (Facebook Page e Instagram con Facebook Business), crea la app como se explica abajo y guarda sus credenciales desde tu terminal con `ssh -t alchemyai /home/alchemyai/Postiz/set-meta-app.sh`. El script pide el App ID y el App secret, este último sin mostrarlo en pantalla, y recrea la app.

Con el rollback, `prisma db push` intentará quitar las columnas nuevas y se detendrá por la advertencia de pérdida de datos. En ese caso hay que restaurar el respaldo de la base de ese despliegue.

El script hace esto, en orden:
1. Respalda la base.
2. Etiqueta la imagen actual para poder hacer rollback.
3. Se detiene si hay posts vencidos en cola.
4. Descarga la imagen nueva y levanta Temporal antes que la app.
5. Verifica la API.

Si `prisma db push` se detiene por una advertencia de pérdida de datos, el script la muestra y no la acepta solo.
