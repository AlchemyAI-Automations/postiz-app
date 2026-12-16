# Fork de AlchemyAI

Este repositorio es un fork de [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app). La instancia corre en `https://social.alchemyai.tech`, en el VPS de AlchemyAI, en `/home/alchemyai/Postiz`.

## Modificaciones propias

Al sincronizar con upstream hay que conservarlas todas.

| Archivo | Cambio | Motivo |
|---|---|---|
| `libraries/nestjs-libraries/src/integrations/integration.manager.ts` | Redes que no se usan, comentadas. Las nuevas de upstream también entran comentadas. | Cada provider arranca un worker de Temporal. |
| `libraries/nestjs-libraries/src/integrations/social.abstract.ts` | Logs `[AlchemyAI]` del error crudo de cada red, pasados por `redactSecrets`. | Diagnóstico. Meta manda `access_token` en la URL. |
| `libraries/nestjs-libraries/src/integrations/social/linkedin*.provider.ts` | Sin scopes de organización y con `prompt=consent`. | OAuth de perfil personal. |
| `libraries/nestjs-libraries/src/integrations/social/x.provider.ts` | `encodeImageForX`: el formato de la imagen coincide con `media_type`. | Upstream convierte todo a GIF y declara jpeg, y X lo rechaza. |
| `apps/frontend/src/app/colors.scss`, `new-layout/logo.tsx`, `public/alchemyai-icon.svg`, `launches.component.tsx` | Paleta oscura e ícono de AlchemyAI, sin versión en el pie. | Marca. |
| `package.json` → `pnpm.overrides` (entradas a partir de `follow-redirects@1`) y versión de `@sentry/*` | Parches de seguridad sin cambiar de versión mayor. | Ver la sección de seguridad. |
| `.github/workflows/alchemyai-*.yml` | Build de la imagen, pruebas del fork y vigilancia semanal de upstream. | Solo existen en este fork. |
| `apps/backend/src/public-api/routes/v1/public.media.reference.controller.ts` (nuevo) y su registro en `public.api.module.ts` | Ruta `POST /public/v1/upload-by-reference`. | Medios por referencia, ver abajo. |
| `libraries/nestjs-libraries/src/dtos/media/upload.reference.dto.ts` (nuevo) | DTO de la ruta. | Medios por referencia. |
| `libraries/nestjs-libraries/src/database/prisma/schema.prisma` | Columna `Media.isReference Boolean @default(false)`. | Medios por referencia. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.service.ts` | `saveReference`, `removeMediaFile` y los cortes por `isReference` en `submitProcessing` y `checkProcessing`. | Que ningún flujo borre, reemplace ni normalice el original. |
| `libraries/nestjs-libraries/src/database/prisma/media/media.repository.ts` | `saveReference`. `deleteMedia` sigue siendo borrado lógico. | Medios por referencia. |
| `libraries/helpers/src/utils/valid.url.path.ts` | `mediaReferenceOrigins`, `isMediaReferenceUrl`, y `isAllowedUploadPath` acepta esas URLs. | Que `MediaDto` y los posts acepten la URL del original. |
| `apps/backend/src/public-api/routes/v1/public.integrations.controller.ts` | `createPost` revisa `RESTRICT_UPLOAD_DOMAINS` con `isAllowedUploadPath`. | La misma regla que `MediaDto`, con referencias. |
| `alchemyai/jest.config.js`, `alchemyai/tests/` | Pruebas del fork. | Upstream quitó las suyas y su `jest.config.ts` raíz depende de `@nx/jest`, que ya no se instala. |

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

Correr las pruebas del fork: `pnpm exec jest -c alchemyai/jest.config.js`.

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

Para conectar Meta (Facebook Page e Instagram con Facebook Business), crea la app como se explica abajo y guarda sus credenciales desde tu terminal con `ssh -t alchemyai /home/alchemyai/Postiz/set-meta-app.sh`. El script pide el App ID y el App secret, este último sin mostrarlo en pantalla, y recrea la app.

Con el rollback, `prisma db push` intentará quitar las columnas nuevas y se detendrá por la advertencia de pérdida de datos. En ese caso hay que restaurar el respaldo de la base de ese despliegue.

El script hace esto, en orden:
1. Respalda la base.
2. Etiqueta la imagen actual para poder hacer rollback.
3. Se detiene si hay posts vencidos en cola.
4. Descarga la imagen nueva y levanta Temporal antes que la app.
5. Verifica la API.

Si `prisma db push` se detiene por una advertencia de pérdida de datos, el script la muestra y no la acepta solo.
