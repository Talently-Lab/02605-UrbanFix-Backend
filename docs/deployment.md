# Deployment y entrega — entornos de referencia y QA

## Estado y límites

CP12 documenta el entorno independiente de QA según el estado operativo registrado por el equipo, sin repetir verificaciones remotas. La sección de verificación local conserva las evidencias históricas de la preparación de S4-07; sus pendientes corresponden a esa entrega. Ninguna URL de conexión privada ni credencial se almacena en esta guía, OpenAPI o Postman.

El usuario realiza commits, push y PR. No se cambia de rama automáticamente. Verificar el commit de `develop` utilizado por Render y la versión de esquema de cada destino antes de cualquier mantenimiento autorizado. No intervenir en `production` ni en las bases, contenedores o volúmenes locales conservados.

## Destinos autorizables

| Rama Neon | Contenido | Acceso y uso |
| --- | --- | --- |
| `golden` | Catálogo oficial + Golden: 17 usuarios, 18 solicitudes | Referencia reservada para DA; consultas SQL de solo lectura |
| `preproduction` | Catálogo oficial + Volume: 62 usuarios, 200 solicitudes | Referencia Volume reservada para DA; consultas SQL de solo lectura |
| `qa` | Copia independiente de Volume, más las cuatro cuentas específicas de QA | Pruebas funcionales de QA y del equipo mediante la API de Render |
| `production` | Fuera del alcance | Ninguna operación |

Antes de cualquier escritura, comprobar desde el plano de control de Neon el proyecto `02605-urbanfix`, la rama y su endpoint. Una consulta `current_database()` por sí sola no distingue ramas Neon que comparten nombre de base. Confirmar después mediante SQL de solo lectura base, esquema, usuario efectivo, tablas, registros e historial/checksums de migraciones. No asumir que una rama es nueva o está vacía; Neon puede contener datos heredados del punto de creación. Detenerse ante datos inesperados, conflictos o migraciones divergentes.

Preparar una autorización efímera por destino con los campos `project`, `branch`, `host`, `database` y `user`. `host` debe ser el endpoint exacto verificado, sin protocolo ni puerto; no se publica en Git. Esta autorización expresa la selección revisada por la persona operadora; no consulta ni autentica contra el plano de control de Neon por sí misma.

## Migraciones y seeds explícitos

Los comandos y guardas de seeds siguientes describen la preparación de las referencias originales: Golden en `golden` y Volume en `preproduction`. No habilitan seeds en `qa` ni constituyen un procedimiento de restauración de QA. Su copia independiente no modifica los fixtures originales.

Solo después de autorización específica y del preflight anterior, ejecutar el CLI local instalado, sin `npx` que pueda descargar otra versión. Los comandos siguientes son instrucciones para esa operación futura; no se ejecutan durante la verificación local:

```powershell
pnpm exec prisma migrate status --config=prisma7.config.ts
pnpm exec prisma migrate deploy --config=prisma7.config.ts
pnpm exec prisma migrate status --config=prisma7.config.ts
pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=catalog
# Elegir exclusivamente uno, según la rama verificada:
pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=golden
pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=volume
```

`migrate deploy` escribe el esquema y `_prisma_migrations`. Ejecutarlo en un proceso hijo separado que reciba únicamente `DATABASE_URL` del destino autorizado y `DOTENV_CONFIG_PATH` apuntando a `os.devNull`. La configuración Prisma lee `DATABASE_URL`; las guardas del seed no protegen el CLI de migraciones. Por ello se debe verificar su URL efectiva de manera independiente antes de invocarlo. Aplicar solamente las cinco migraciones existentes y comprobar nombres, finalización y SHA-256 contra los archivos locales.

Para el proceso hijo del seed, proporcionar exclusivamente el entorno mínimo necesario del sistema y:

| Variable | Uso |
| --- | --- |
| `URBANFIX_SEED_DATABASE_URL` | Conexión dedicada del destino exacto, con TLS `sslmode=verify-full` |
| `DATABASE_URL` | Solo si se usa el CLI Prisma; debe ser idéntica a la conexión dedicada |
| `URBANFIX_SEED_ALLOW_NEON=1` | Opt-in de ejecución remota |
| `URBANFIX_SEED_NEON_AUTHORIZATION` | JSON efímero de autorización del destino, sin contraseña |
| `URBANFIX_SEED_REFERENCE_TIME=2026-12-07T03:00:00.000Z` | Obligatoria para Volume; no sustituir por el reloj actual |
| `DOTENV_CONFIG_PATH` | `os.devNull`, para impedir lectura accidental de `.env` por el CLI |
| `URBANFIX_RUN_DB_TESTS=0`, `URBANFIX_RUN_SEED_DB_TESTS=0` | Mantener deshabilitadas las campañas de integración locales |

Golden utiliza su referencia fija `2026-12-07T15:00:00.000Z`. Las referencias sirven para reproducir los indicadores aprobados; no representan datos actuales. El seed rechaza `NODE_ENV=production`: usar un proceso de mantenimiento separado del proceso Render. Las URLs solo admiten parámetros TLS enumerados; no parámetros que cambien host, esquema u opciones de sesión. `channel_binding=require` es opcional si la conexión y el driver lo soportan. No desactivar la validación del certificado.

Mantener credenciales y autorización en memoria; no pegarlas en comandos, logs, historial, archivos temporales ni documentación. Un coordinador debe crear entornos mínimos de hijos y descartar las referencias en `finally`; si se usan variables temporales de proceso, retirarlas también en `finally`. No cargar conexiones mediante parámetros de línea de comandos. No reutilizar el entorno de mantenimiento para iniciar la API o ejecutar la suite.

El runner no aplica migraciones ni prepara catálogos automáticamente en modos ficticios. Primero `catalog`, después el dataset correspondiente. La identidad de base, esquema y usuario se comprueba dentro de cada transacción antes de leer/escribir datos. Se conservan lotes, transacciones Serializable, rechazo de discrepancias, ausencia de actualizaciones/borrados y ausencia de reintentos automáticos.

Comprobar persistencia con una conexión independiente de solo lectura: catálogo exacto de 48 barrios/15 comunas; Golden 17 usuarios, 9 perfiles, 18 solicitudes y 20 ofertas; Volume 62 usuarios, 15 perfiles, 200 solicitudes y 240 ofertas. Verificar métricas con las referencias aprobadas de [seed](seed.md), integridad de relaciones y ausencia de IDs/emails del otro dataset. Repetir inmediatamente el runner correspondiente debe insertar cero registros. No repetir las campañas de rollback/concurrencia de S4-05 sobre estas bases pobladas.

Realizar la comprobación de idempotencia antes de entregar acceso a la API. Login modifica `lastLoginAt`; registro y PATCH también cambian el contenido. Después de esas interacciones, los seeds deterministas pueden rechazar discrepancias: no utilizarlos como sincronización ni corregir registros automáticamente.

## Accesos individuales QA y Data Analytics

Backend administra el servicio y realiza únicamente el mantenimiento autorizado, con credenciales de aplicación y mantenimiento separadas. QA accede funcionalmente a la API de `qa` mediante sus cuentas de prueba. DA consulta las referencias `golden` y `preproduction` con accesos SQL individuales de lectura. Cualquier acceso SQL adicional de QA requiere autorización y alcance explícitos; no se comparten credenciales propietarias ni de Render. Los permisos efectivos deben verificarse antes de entregar cada acceso; esta actualización documental no los revalida.

Crear, previa autorización, un rol SQL de lectura por persona y rama necesaria, sin membresía `neon_superuser`, propiedad, `CREATEDB`, `CREATEROLE` ni privilegios de escritura. Utilizar roles creados mediante SQL con concesiones explícitas; revisar privilegios heredados y de `PUBLIC` antes de afirmar que el acceso es de solo lectura.

Conceder `CONNECT` a la base, `USAGE` al esquema y `SELECT` únicamente a las tablas/columnas aprobadas. Para `User`, excluir `passwordHash` mediante permisos por columna o una vista restringida; no conceder a ese rol `SELECT ON ALL TABLES`. No entregar el usuario propietario ni credenciales de Render. `default_transaction_read_only=on` es una defensa adicional y no sustituye los permisos.

Verificar permisos con funciones de privilegios y catálogos PostgreSQL de solo lectura, incluyendo membresías, permisos de columna, creación en esquemas y funciones ejecutables. No ensayar escrituras destructivas para demostrar restricciones. DBeaver utilizará conexión individual TLS a la rama exacta, preferentemente directa para trabajo SQL interactivo. Entregar credenciales por un canal privado, nunca por esta guía, Postman exportado o Git.

## Render

Configurar un Web Service Node desde el repositorio Backend y la rama `develop`, solo después de integrar y autorizar el deployment. Fijar versiones compatibles de Node/pnpm con el lockfile. Comando de preparación propuesto:

```text
pnpm install --frozen-lockfile --ignore-scripts && pnpm exec prisma generate --config=prisma7.config.ts
```

Este paso instala las dependencias fijadas y genera Prisma Client; no migra ni carga seeds. Startup: `pnpm start`. El servicio funcional de QA utiliza por secreto `DATABASE_URL` exclusivamente de la rama `qa`, `JWT_SECRET` aleatorio y `FRONTEND_URL` con los orígenes reales autorizados. No incorporar las variables de autorización del seed al servicio Render. Usar un rol de aplicación con permisos necesarios, separado del rol de mantenimiento y de los roles SQL de lectura. Pre-Deploy Command vacío y auto-deploy desactivado; cualquier despliegue requiere autorización.

El proceso escucha en `0.0.0.0` y utiliza `PORT` de Render; en local conserva 3000 por defecto. Health Check path: `/`. Un HTTP 200 en esa ruta comprueba disponibilidad HTTP, no conexión PostgreSQL. Verificar también `/api/barrios` y un perfil autenticado para comprobar el acceso real a datos. No exponer secretos mediante logs ni respuestas.

La URL base de QA es [https://urbanfix-api-test.onrender.com](https://urbanfix-api-test.onrender.com), con [Swagger](https://urbanfix-api-test.onrender.com/docs/) y [OpenAPI](https://urbanfix-api-test.onrender.com/openapi.json). Los recursos de Swagger se sirven desde la dependencia local; el validador externo está deshabilitado y no se persiste la autorización en el navegador. Los ejemplos no contienen credenciales reales. Cerrar la sesión/pestaña y retirar tokens después de probar.

## Postman y CORS

Importar [colección](postman/UrbanFix.postman_collection.json) y [plantilla de entorno](postman/UrbanFix.postman_environment.json), denominada «UrbanFix QA - completar localmente». Esta actualización documental no ejecuta requests contra el deployment.

Completar localmente `baseUrl` y `approvedBaseUrl` con `https://urbanfix-api-test.onrender.com`, sin barra final; conservar `target=qa`. Mantener `allowWrites`, `allowRegistration` y `allowRequestCreation` en `false` por defecto. No usar Golden ni Volume original. La guarda omite requests sin destino aprobado y omite POST/PATCH mientras `allowWrites` no sea `true`. Requiere una versión de Postman compatible con `pm.execution.skipRequest()`; comprobar esa compatibilidad antes de usarla. Las guardas no reemplazan la comprobación de que el deployment apunta a la rama correcta.

Seleccionar conscientemente las requests: consultas públicas primero; luego login y perfil de cada rol con `expectedRole` correcto. Login escribe `lastLoginAt`, incluso si solo se pretende consultar el perfil. Los registros requieren además `allowRegistration=true`, emails ficticios nuevos y un UUID de barrio real del catálogo para TECHNICIAN. La creación de solicitudes requiere además `allowRequestCreation=true`. Las altas no se limpian automáticamente. Las pruebas PATCH usan exclusivamente cuentas designadas de QA y dejan los cambios de nombre/teléfono documentados. Tras el payload mixto inválido, consultar el perfil para confirmar conservación de valores. No ejecutar toda la colección como si fuera una suite con rollback.

Las cuentas creadas mediante registro público no reciben automáticamente `isTestUser=true`; pueden afectar las métricas del entorno QA. Coordinar esas altas y su interpretación con DA y QA, sin modificar automáticamente los registros ni las definiciones de métricas.

Mantener email/password/token en valores locales privados; los secretos de la plantilla están vacíos. El login captura el Bearer únicamente tras una respuesta correcta. No exportar el entorno rellenado ni compartir tokens. Para probar los tres roles, cambiar cuenta y token conscientemente; ADMIN no se registra mediante la API pública.

Comprobar CORS con `Origin` permitido y rechazado y preflight `OPTIONS` con `Access-Control-Request-Method: PATCH` y `Access-Control-Request-Headers: authorization,content-type`. El permitido debe recibir su origen exacto y el preflight 204; el rechazado no recibe autorización CORS. No se usan cookies ni `Access-Control-Allow-Credentials`. Un cliente Postman no aplica las restricciones del navegador: completar la verificación desde Frontend cuando esté disponible o documentar esa limitación.

## Cuentas y estado inicial de QA

Estado inicial registrado: `2026-12-03T23:34:55.160687Z`, con **66 usuarios, 17 técnicos, 200 solicitudes, 240 ofertas y siete cuentas de prueba**. Es un registro operativo proporcionado para CP12, no una verificación remota realizada en esta actualización. Es distinto de la fecha analítica de referencia de Volume, `2026-12-07T03:00:00.000Z`.

Todas las cuentas siguientes tienen `isTestUser=true`. Los estados corresponden al baseline inicial y pueden cambiar durante las pruebas.

| Email | Role | AccountStatus | ApprovalStatus | Finalidad |
| --- | --- | --- | --- | --- |
| `urbanfix.volume.c44@example.com` | CLIENT | ACTIVE | — | Pruebas funcionales de cliente |
| `urbanfix.volume.c45@example.com` | CLIENT | ACTIVE | — | Cuenta destinada a las pruebas de suspensión |
| `urbanfix.volume.t11@example.com` | TECHNICIAN | ACTIVE | APPROVED | Flujos de técnico aprobado, sujetos a su disponibilidad |
| `urbanfix.qa.a1@example.com` | ADMIN | ACTIVE | — | Autenticación y permisos de ADMIN |
| `urbanfix.qa.t1@example.com` | TECHNICIAN | ACTIVE | PENDING | Restricciones de técnico pendiente de aprobación |
| `urbanfix.qa.t2@example.com` | TECHNICIAN | ACTIVE | REJECTED | Restricciones de técnico rechazado |
| `urbanfix.qa.c1@example.com` | CLIENT | SUSPENDED | — | Restricción de acceso por suspensión |

Las credenciales se entregan por canal privado; no incluir contraseñas, hashes ni tokens en documentación o exportaciones. Los estados preparados no implican que estén implementadas las operaciones administrativas de aprobación, rechazo, suspensión y reactivación: permanecen pendientes del Sprint 6. C45 está ACTIVE en el baseline; su finalidad no acredita una suspensión ya ejecutada. La copia de Volume conserva solicitudes y ofertas que pueden limitar la disponibilidad de T11.

### Restauración excepcional

El baseline registrado no constituye un respaldo permanente. Se contempla una única restauración excepcional, solamente si QA la solicita, previa coordinación con Backend y DA y condicionada a que el punto de recuperación siga disponible dentro de la ventana de hasta seis horas indicada para el plan gratuito de Neon. La ventana efectiva de recuperación no fue verificada. No se garantiza que el timestamp del baseline sea recuperable ni una recuperación permanente. No ejecutar restauraciones, seeds, resets ni limpiezas automáticas como parte de las pruebas.

### JWT vencido

Mantener la duración de **3600 segundos**. Obtener un JWT mediante login normal con una cuenta ACTIVE de QA y conservarlo sin cambios en una variable local privada de Postman; evitar que otro login sobrescriba ese valor. Esperar su expiración natural, más de 3600 segundos desde la emisión, y enviar el mismo token mediante `Authorization: Bearer <token>` a `GET /api/usuarios/me`, sin renovar la sesión. El secreto de firma del servicio debe conservarse durante la espera.

La respuesta esperada es HTTP **401**, `type: "/problems/token-expired"`, `Content-Type: application/problem+json` y `WWW-Authenticate: Bearer realm="urbanfix", error="invalid_token"`. Para ejecutar el login en Postman se necesita `allowWrites=true` porque actualiza `lastLoginAt`; volver a deshabilitarlo después. No alterar `exp`, acortar la duración global, compartir el token ni introducir endpoints de prueba.

### Mantenimiento del esquema

Mantener alineado el esquema de `golden`, `preproduction` y `qa`. Antes de cada migración, evaluar su impacto sobre los datos existentes, los fixtures y las métricas de DA; coordinar el orden y verificar el destino efectivo con autorización específica para cada rama. Las guardas de seeds no protegen las migraciones. La actualización del esquema no autoriza reejecutar seeds, modificar los datasets originales ni restablecer QA.

## Evidencias y entrega pendiente

Registrar, sin secretos: commit desplegado de `develop`, versión de runtime, identidad verificada de cada rama, migraciones/checksums, resultados de carga y segunda ejecución, métricas, permisos SQL, HTTP/errores/privacidad y CORS. Entregar URL base, URL Swagger, colección Postman, cuentas ficticias designadas e instrucciones privadas de acceso SQL. Marcar pendiente cualquier verificación no ejecutada.

Los teléfonos sintéticos no acreditan líneas existentes o reservadas: no usarlos para llamadas/SMS. Las cuentas de prueba conocidas y los datos ficticios pertenecen exclusivamente a estos entornos. La integración con Frontend y la revisión de su campo telefónico/origen siguen pendientes hasta disponer del entorno.

Los recursos locales `urbanfix-cp5-seed-postgres` y `urbanfix-cp5-seed-pgdata` se conservan. Su evaluación y eventual eliminación al cierre del Sprint 4 requiere autorización específica; esta guía no ordena eliminarlos.

Fuentes operativas: [Prisma 7 seed explícito](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/seeding), [Render Web Services](https://render.com/docs/web-services), [Neon roles](https://neon.com/docs/manage/roles), [Postman skipRequest](https://learning.postman.com/docs/tests-and-scripts/write-scripts/postman-sandbox-reference/pm-execution/).

## Verificación local de esta entrega

Las evidencias y los pendientes siguientes corresponden exclusivamente a la preparación histórica de S4-07; no describen el estado actual de QA ni verificaciones repetidas durante CP12.

Se ejecutó una única suite completa mediante `pnpm test` (`node --test`) en un proceso hijo con entorno mínimo, sin URLs de conexión, dotenv dirigido a `os.devNull` y ambas guardas de integración en `0`: **309 tests, 302 aprobados, 0 fallidos y 7 omitidos**. Las omisiones corresponden a dos integraciones de autenticación, una de catálogos, una de perfil y tres de seed; se mantienen deshabilitadas deliberadamente para preservar los entornos existentes.

La revisión final amplió los casos del test de guardas Neon para rechazar propiedades heredadas como nombre de rama, ramas de tipo incorrecto y bases omitidas. Se verificó RED y se corrigió la guarda; después pasaron los **63 tests específicos** de guardas, runner, catálogo, Golden, Volume y entrypoint. No se repitió la suite completa. Los resultados anteriores no representan conexiones ni validación remota de Neon.

También se comprobaron sintaxis de los 26 archivos JavaScript/configuración afectados, parseo de los cinco JSON nuevos/modificados y referencias internas OpenAPI. No hay scripts configurados de lint, type checking o build; el Backend JavaScript se ejecuta directamente. No se instalaron herramientas adicionales para esas comprobaciones.

**Preparación local lista para revisión. S4-07 pendiente de entrega remota.** Quedan integración Git por el usuario, preflight y autorización de Neon, migraciones/cargas/verificaciones, roles individuales, deployment Render, Postman remoto, CORS e integración con Frontend. No se realizaron migraciones, seeds, operaciones Docker, accesos a bases reales ni cambios de Git durante esta preparación.

## Entorno local persistente de integración — Sprints 6 a 8

Este entorno es independiente de Neon, Render, QA y los recursos históricos S3/CP5. Conservarlo hasta el cierre del Sprint 8; eliminar el contenedor o el volumen requiere autorización específica. No crear bases adicionales ni aplicar migraciones pendientes sin autorización. El volumen conserva los datos al detener el contenedor, pero no sustituye un backup.

| Recurso | Configuración |
| --- | --- |
| Contexto Docker | `desktop-linux`, daemon local mediante named pipe |
| Contenedor | `urbanfix-integration-postgres` |
| Volumen | `urbanfix-integration-pgdata`, montado en `/var/lib/postgresql` |
| PostgreSQL | 18.6, imagen local `sha256:edb0c08dc33befd0262ab3b5cf1c4f3f8cfd8b09e88c05b45adee29d6761ddb6` |
| Publicación | Exclusivamente `127.0.0.1:55435` hacia `5432/tcp` |
| Recursos y ciclo de vida | 1 CPU, 512 MiB, `AutoRemove=false`, `restart=no` |
| Base inicial | `urbanfix_s5_integration_test`, schema `public` |

### Cuentas y recuperación de credenciales

| Cuenta | Uso y permisos | Credencial conservada en el contenedor |
| --- | --- | --- |
| `urbanfix_integration_maintenance` | Propietaria de la base, schema, tablas y enums. LOGIN y CREATEDB; sin SUPERUSER, CREATEROLE, REPLICATION ni BYPASSRLS. Crear otra base requiere autorización específica. | `POSTGRES_PASSWORD` |
| `urbanfix_s5_integration` | LOGIN, CONNECT, USAGE del schema y SELECT/INSERT/UPDATE/DELETE en las siete tablas funcionales. Solo SELECT en `_prisma_migrations`. Sin CREATE, TEMP, TRUNCATE, REFERENCES ni TRIGGER. | `URBANFIX_S5_INTEGRATION_PASSWORD` |
| `urbanfix_integration_owner` | Bootstrap original, OID 10. Conserva SUPERUSER obligatorio para ese rol en PostgreSQL 18, pero tiene NOLOGIN y contraseña nula. | Ninguna contraseña utilizable |

`POSTGRES_USER` conserva el nombre histórico del bootstrap; no identifica la cuenta de mantenimiento actual. `POSTGRES_PASSWORD` corresponde ahora a `urbanfix_integration_maintenance`. Ambas cuentas operativas carecen de membresías y no pueden asumir el bootstrap. No existen grants de PUBLIC sobre la base, el schema `public` o sus tablas.

Las credenciales se recuperan únicamente en memoria desde los metadatos del contenedor; quien accede a Docker puede leer esos secretos. No imprimir `docker inspect` completo ni sus valores de entorno, copiar conexiones a `.env`, guardarlas en archivos temporales o pasarlas como argumentos. Usar procesos hijos con una lista mínima de variables, contexto Docker explícito y `DOTENV_CONFIG_PATH` dirigido a `os.devNull`; retirar las referencias a secretos al terminar.

Mantenimiento no puede crear roles, conceder privilegios administrativos del clúster, asumir el bootstrap ni cerrar sesiones de otras cuentas sin permisos adicionales. No hay un login superusuario operativo. Cualquier recuperación administrativa excepcional requiere un procedimiento y autorización específicos; no reactivar el bootstrap, recrear recursos ni cambiar autenticación automáticamente.

### Reutilización y migraciones

1. Comprobar el daemon local, identidad del contenedor, imagen, volumen y publicación. Si está detenido, iniciar el mismo contenedor, sin recrearlo:

   ```powershell
   docker --context desktop-linux start urbanfix-integration-postgres
   ```

2. Recuperar la credencial correspondiente en memoria y comprobar mediante lectura identidad, permisos efectivos, ausencia de membresías hacia bootstrap, vaciedad de las siete tablas funcionales e historial/checksums de migraciones. La base puede reutilizarse solo si cumple las precondiciones del test. Si hay fixtures residuales o discrepancias, detenerse; no ejecutar resets, seeds ni limpieza automática fuera del test autorizado.
3. Para mantenimiento de migraciones previamente aprobado, proporcionar únicamente la conexión local de `urbanfix_integration_maintenance` como `DATABASE_URL` a un proceso hijo aislado, con dotenv deshabilitado. Usar el CLI local de Prisma mediante `require.resolve('prisma/build/index.js')`: `migrate status --config=prisma7.config.ts` y, solo cuando esté autorizado, `migrate deploy --config=prisma7.config.ts`. No reutilizar la conexión de integración como conexión de mantenimiento. Verificar después nombres, finalización, SHA-256 exacto de los archivos y diff contra el schema. La guarda del test no protege el CLI.
4. Revisar y conceder expresamente los permisos necesarios sobre objetos nuevos tras una migración autorizada; no existen grants automáticos para tablas futuras. No anticipar cambios de Sprints 7 u 8.

La preparación del 04/12/2026 verificó propiedad explícita de 17 objetos —base, schema, ocho tablas y siete enums—, siete tablas funcionales vacías, cinco migraciones terminadas con checksums exactos, diff de schema vacío y cero conexiones bootstrap. Los permisos de integración se conservaron. No se ejecutaron fixtures de integración S6-01 durante esta preparación.

### Integración PostgreSQL S6-01 — resultado verificado

La ejecución autorizada del 04/12/2026 obtuvo 4 tests aprobados y 0 fallos. La limpieza de fixtures se completó; una conexión independiente de solo lectura confirmó las siete tablas funcionales vacías y las cinco migraciones conservadas.

El siguiente comando PowerShell recupera solo la credencial de integración en memoria y ejecuta Node con un entorno mínimo. Cada futura ejecución con inserción y limpieza de fixtures requiere autorización específica. Conserva el padre principal, precondiciones, preparación, subtest S6-01 y limpieza `t.after`; omite los demás casos y el bloque de ofertas recibidas. La limpieza utiliza `deleteMany` limitado a los fixtures creados por el test.

```powershell
@'
const cp = require('node:child_process');
const os = require('node:os');
const env = {};
for (const key of ['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramData','SystemDrive','COMSPEC']) {
  const actual = Object.keys(process.env).find(name => name.toLowerCase() === key.toLowerCase());
  if (actual) env[actual] = process.env[actual];
}
let variables;
let childEnv;
try {
  const host = cp.execFileSync('docker', ['--context','desktop-linux','context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}'], {
    env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'], timeout: 15000,
  }).trim();
  if (!host.startsWith('npipe://')) throw new Error();
  const result = cp.execFileSync('docker', ['--context','desktop-linux','inspect','--format','{{json .Config.Env}}','urbanfix-integration-postgres'], {
    env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'], timeout: 15000,
  });
  variables = Object.fromEntries(JSON.parse(result).filter(value => value.startsWith('URBANFIX_S5_INTEGRATION_PASSWORD=')).map(value => {
    const split = value.indexOf('='); return [value.slice(0, split), value.slice(split + 1)];
  }));
  const password = variables.URBANFIX_S5_INTEGRATION_PASSWORD;
  if (!password || !/^[a-f0-9]{64}$/.test(password)) throw new Error();
  childEnv = { ...env, DOTENV_CONFIG_PATH: os.devNull, URBANFIX_RUN_DB_TESTS: '0', URBANFIX_RUN_SEED_DB_TESTS: '0', URBANFIX_RUN_S5_DB_TESTS: '1',
    URBANFIX_S5_DATABASE_URL: 'postgresql://urbanfix_s5_integration:' + encodeURIComponent(password) + '@127.0.0.1:55435/urbanfix_s5_integration_test' };
  const skip = 'guardas S5:|integraci.n PostgreSQL S5 ofertas recibidas:|S6-02[.]A:|S6-02[.]B:|S6-02[.]C:|S6-03:|S6-04:|GET t.cnicos:|GET propios y detalle:|autenticaci.n, RBAC|SQL real:|POST |rollback PostgreSQL|dos POST|bloqueos reales|trabajo activo concurrente|suspensi.n concurrente';
  const test = cp.spawnSync(process.execPath, ['--test','--test-skip-pattern=' + skip,'test/sprint5.integration.test.js'], { env: childEnv, stdio: 'inherit' });
  process.exitCode = test.error ? 1 : test.status ?? 1;
} catch {
  console.error('No se pudo preparar la ejecucion local S6-01; no se muestran credenciales ni errores originales.');
  process.exitCode = 1;
} finally {
  if (childEnv) delete childEnv.URBANFIX_S5_DATABASE_URL;
  if (variables) for (const key of Object.keys(variables)) delete variables[key];
}
'@ | node
```

<a id="s6-02a--migración-local-propuesta-no-ejecutada"></a>

### S6-02.A — migración y validación PostgreSQL verificadas

La migración [20261205_preserve_offer_acceptance_history](../prisma/migrations/20261205_preserve_offer_acceptance_history/migration.sql) fue aplicada una sola vez mediante el CLI local de Prisma el 05/12/2026, exclusivamente sobre el entorno local autorizado. El preflight, el backfill y los dos subtests S6-02.A fueron verificados en PostgreSQL real. Estado: LISTO PARA REVISIÓN. Cada futura ejecución con fixtures requiere autorización específica. Los contenedores, volúmenes y datasets originales Golden/Volume se preservan.

Resultados efectivamente verificados:

- Respaldo previo de estructura, datos e historial: 25.943 bytes; ocho tablas y cinco migraciones verificadas mediante pg_restore sin restaurar una base. Archivo `%LOCALAPPDATA%\UrbanFix\integration-backups\urbanfix-s602a-before-2026-12-05T19-59-54-395Z.dump`; SHA-256 `84ce557e9b37f25586f4a5abe225108872793a3440d9dc94990a31b15fe98ad7`. El manifiesto contiguo conserva la referencia y el snapshot inicial, sin credenciales.
- Cuatro casos negativos rechazados con SQLSTATE 23514: solicitud aceptada sin oferta, técnico distinto, aceptación exactamente en expiresAt y PENDING con aceptación histórica incompatible. Los cuatro ROLLBACK explícitos y las comparaciones de snapshots confirmaron ausencia de cambios residuales en datos, columnas, restricciones, índices e historial. Cada fixture se limpió por IDs; se conservaron las cinco migraciones originales y la vaciedad de las siete tablas.
- Backfill sobre seis ofertas compatibles: una ACCEPTED recibió la fecha original de su solicitud; las otras cinco conservaron acceptedAt nulo y los seis unassignedAt quedaron nulos. Todos los campos anteriores, IDs, relaciones y estados coincidieron con el snapshot previo. Los fixtures se limpiaron por IDs.
- Seis migraciones completadas con checksums exactos; diff de Prisma contra schema con exit 0. Tres CHECK instalados e índice parcial de aceptación actualizado; las demás restricciones e índices permanecieron idénticos. Los subtests reales verificaron tratamiento de NULL, aceptación desde createdAt inclusive hasta expiresAt exclusive, retirada igual o posterior a la aceptación, unicidad de aceptación no retirada y conservación de los índices de oferta PENDING y trabajo activo por técnico.
- Conexión final independiente de solo lectura con urbanfix_s5_integration: siete tablas funcionales vacías, cero conexiones adicionales y propietarios, atributos de roles, membresías, permisos efectivos y ausencia de grants PUBLIC conservados. Bootstrap NOLOGIN, credencial anterior rechazada y ambas cuentas operativas sin MEMBER ni SET hacia bootstrap; no se consultaron hashes de contraseña. El respaldo conservó su SHA-256.
- El primer intento del coordinador produjo SyntaxError antes de abrir conexiones por la conversión de un símbolo Unicode de una expresión regular del resumen en `?`. Se corrigió únicamente esa expresión usando `\u2139`, manteniendo ASCII en el código del coordinador; su sintaxis se comprobó antes de ejecutarlo. No fue necesario modificar implementación, migración ni tests.
- La ejecución autorizada seleccionó exclusivamente los dos subtests S6-02.A, conservando padre, precondiciones, preparación y limpieza: 5 tests aprobados, 0 fallos. Se verificaron aceptaciones sucesivas con técnicos distintos, conservación de la primera aceptación de ServiceRequest, retorno a PENDING sin borrar historia y privacidad según la asignación vigente. Los escenarios nuevos se revirtieron y los fixtures comunes se limpiaron por IDs. Una conexión independiente de solo lectura confirmó después siete tablas vacías, seis migraciones con checksums exactos, columnas, CHECK e índices intactos y permisos idénticos al snapshot previo. No se repitieron el preflight, el backfill, la migración ni las pruebas unitarias aprobadas durante esta ejecución final.
- Node emitió una advertencia de deprecación de pg por consultas concurrentes sobre un mismo cliente, sin fallos ni efectos residuales. No se actualizaron dependencias ni se amplió el alcance.

Orden de la migración: BEGIN, lock_timeout de 5 segundos, bloqueo exclusivo de ServiceRequest y ServiceOffer, preflight de las correspondencias históricas, incorporación de columnas, un UPDATE de ofertas ACCEPTED desde la primera aceptación de su solicitud, CHECK, sustitución exclusiva del índice de aceptación y COMMIT. No modifica IDs, relaciones, estados ni timestamps anteriores; no calcula retiradas y no usa updatedAt. Aborta con un mensaje fijo sin datos de los registros si falta la oferta aceptada, existe ambigüedad, no coincide el técnico, la solicitud ya volvió a PENDING con aceptación histórica o la fecha está fuera de la vigencia. No intenta reparar estos casos.

Procedimiento de la campaña autorizada, exclusivamente en `urbanfix-integration-postgres`, `127.0.0.1:55435`, `urbanfix_s5_integration_test`: los pasos 1 a 5 finalizaron. No repetir los casos negativos ni aplicar nuevamente la migración sobre esta base, que ahora conserva seis migraciones. Para futuras ejecuciones de los subtests, revalidar ese estado y obtener autorización específica para sus fixtures; los pasos previos siguientes conservan el registro del procedimiento ya ejecutado.

Reservar una ventana sin tráfico de aplicación: los bloqueos exclusivos y la reconstrucción del índice bloquean lecturas y escrituras; lock_timeout limita la espera por el bloqueo, no la duración total. Mientras la base conserve cinco migraciones, preparar y observar los fixtures mediante SQL con pg, sin utilizar operaciones del Prisma Client regenerado que soliciten columnas nuevas. Utilizar el cliente nuevo después de aplicar la sexta migración.

1. Revalidar daemon local, identidad, roles efectivos, siete tablas funcionales vacías y cinco migraciones previas con sus checksums. Recuperar las credenciales en memoria según la sección anterior; usar un entorno mínimo para cada proceso hijo y `DOTENV_CONFIG_PATH` apuntando al dispositivo nulo. No reutilizar DATABASE_URL del shell. Conservar un respaldo local verificado de estructura, datos e historial de migraciones antes de aplicar cambios; no publicar sus contenidos ni credenciales.
2. Con fixtures previos mínimos e identificables, comprobar los casos incompatibles antes de aplicar la migración: aceptación sin oferta, técnico distinto, aceptación fuera de ventana y PENDING con aceptación histórica. Ejecutar el SQL propuesto directamente mediante una conexión de mantenimiento para estos fallos esperados, sin registrar una aplicación en Prisma. Ante cada error, ROLLBACK explícito, comparación del snapshot y limpieza por IDs. Detenerse ante resultados inesperados. No debilitar el índice anterior para fabricar duplicados históricos imposibles en el esquema vigente.
3. Preparar fixtures inequívocos de aceptación y de estados no aceptados, usando el rol de integración. Aplicar una sola vez la migración mediante el CLI local de Prisma, `migrate deploy --config prisma7.config.ts`, en un proceso aislado con la URL explícita del usuario de mantenimiento. Esta operación requiere autorización: el comando no identifica por sí solo un destino seguro. Verificar que las aceptaciones de oferta coincidan con las fechas originales de solicitud, que todas las retiradas sean nulas y que el snapshot de los campos anteriores sea idéntico. Limpiar por IDs. No ejecutar seeds, resets ni correcciones automáticas de migraciones.
4. Verificar seis migraciones completadas y sus checksums. Con el rol de integración, ejecutar únicamente los nuevos subtests `S6-02.A:` de `test/sprint5.integration.test.js`, conservando precondiciones, preparación y limpieza. Reutilizar el coordinador seguro de S6-01, sustituyendo exclusivamente su filtro `skip` por el siguiente; no ejecutarlo sin autorización:

   ```javascript
   const skip = 'guardas S5:|integraci.n PostgreSQL S5 ofertas recibidas:|S6-01:|S6-02[.]B:|S6-02[.]C:|S6-03:|S6-04:|GET t.cnicos:|GET propios y detalle:|autenticaci.n, RBAC|SQL real:|POST |rollback PostgreSQL|dos POST|bloqueos reales|trabajo activo concurrente|suspensi.n concurrente';
   ```

   Los dos subtests nuevos prueban los CHECK, los índices únicos de aceptación no retirada, oferta pendiente y trabajo activo, la primera aceptación, una segunda aceptación con otro técnico y la privacidad D-043. Sus escenarios adicionales se revierten; los fixtures comunes se limpian por identificadores. No prueban endpoints nuevos. Revisar el filtro si cambian los nombres de los subtests.
5. Comprobar de forma independiente las siete tablas vacías, seis migraciones intactas, propietarios y permisos efectivos sobre las columnas nuevas. Los roles y grants existentes no se modifican en la migración. Para futuras regresiones SQL de Golden/Volume, autorizar previamente un destino local aislado compatible con sus guardas; nunca ejecutar estas suites sobre los datasets originales conservados ni ampliar sus guardas para facilitar una ejecución.

Rollback: los cuatro rechazos del preflight con ROLLBACK explícito no dejaron cambios parciales en datos, columnas, restricciones, índices ni historial; también se verificaron el rollback de los escenarios de los subtests y la limpieza de sus fixtures comunes. El SQL conserva BEGIN/COMMIT explícitos. Si falla Prisma, puede quedar una entrada de migración fallida: no ejecutar migrate resolve ni volver a aplicar automáticamente. Tras un COMMIT exitoso no existe rollback automático. El índice anterior solo sería recuperable si no hay varias ACCEPTED por solicitud; eliminar las columnas perdería historia de aceptación y retirada. Cualquier recuperación exige autorización, evaluar los datos nuevos y validar el respaldo. No borrar historia para permitir volver al modelo anterior.

Regresión DA: conservar los resultados y aserciones actuales Golden/Volume, incluidas ambas variantes de moderación. Las nuevas columnas representan hechos ya existentes en los generadores; todos los unassignedAt de referencia son nulos. Los escenarios de reasignación son fixtures independientes. Los seeds siguen rechazando discrepancias sin modificar registros existentes y mantienen lecturas e inserciones por lotes.

Adaptaciones para comunicar a DA, sin editar sus documentos: atribuir la activación del técnico a ServiceOffer.technicianId y ServiceOffer.acceptedAt, manteniendo EXISTS, filtros, cohortes y operadores temporales; usar los intervalos de cada oferta aceptada y su unassignedAt para disponibilidad histórica. ServiceRequest.acceptedAt sigue siendo la fuente de primera aceptación para aceptación, liquidez, mediana, P90 y match rate. Técnicos activos conserva aceptaciones y rechazos y su ventana actual sobre ServiceOffer.createdAt; no filtrar el historial por unassignedAt nulo. No se modifican fórmulas ni se implementan métricas o endpoints analíticos.

### S6-02.B — reselección y rechazo: validación local

Base de trabajo `e5e89b1`, rama `feat/request-assignment-and-administration`. Se implementaron exclusivamente POST /api/solicitudes/:id/ofertas y PATCH /api/solicitudes/:id/rechazar según el contrato existente. La aceptación y la liberación transaccional no forman parte de esta entrega. No se modificaron schema, migraciones, roles, permisos, infraestructura ni datos Golden/Volume.

Ambas operaciones adquieren locks en el orden cuentas, técnico, solicitud y ofertas, y capturan un único instante después de adquirirlos. La reselección revalida titularidad, estado, elegibilidad, disponibilidad y exclusiones RN-008; RELEASED no constituye exclusión por D-050. El vencimiento de ofertas PENDING se materializa solo dentro de una creación confirmada. El rechazo modifica únicamente la oferta dirigida; el reintento devuelve el rechazo previo sin alterar la solicitud ni ofertas posteriores. Los nuevos campos históricos permanecen internos.

Resultados del 05/12/2026:

- TDD con mocks: RED por funciones y rutas ausentes; GREEN de servicio y HTTP, incluidos límites exactos, autorización previa al parser, preservación del historial, errores sanitizados y rollback. Una regresión adicional confirmó y corrigió la evasión de RN-008 por variantes de mayúsculas de un mismo UUID. OpenAPI y Postman cuentan con pruebas de contrato y scripts de respuesta ejecutados localmente, sin peticiones remotas.
- Suite estándar con las tres campañas persistentes deshabilitadas y dotenv dirigido al dispositivo nulo: 726 tests, 717 aprobados, 0 fallos y 9 integraciones omitidas. Las regresiones de Golden/Volume conservan fórmulas, hashes y resultados esperados, incluidas las variantes de moderación.
- PostgreSQL real exclusivamente en `urbanfix-integration-postgres`, `127.0.0.1:55435`, `urbanfix_s5_integration_test`, usuario restringido `urbanfix_s5_integration`. Se comprobaron identidad, siete tablas vacías, seis migraciones con checksums exactos y permisos antes de introducir fixtures. Credenciales solo en memoria y procesos hijos con entorno mínimo.
- Cinco subtests funcionales aprobados: flujo HTTP e idempotencia; RN-008, elegibilidad y límites de vigencia; carreras de reselección/rechazo; atomicidad y conteo SQL constante; espera real por lock con revalidación de disponibilidad y captura posterior del reloj. Se ejecutaron en dos grupos para no repetir los dos bloques ya satisfactorios; la ejecución final de los tres restantes contabilizó 6 tests aprobados y 0 fallos incluyendo padre, precondiciones y preparación.
- Se corrigió exclusivamente la instrumentación de una aserción: el contador anterior incluía SELECT FOR UPDATE como escritura. El conteo DML confirmó una única mutación ante dos rechazos concurrentes. También se evitó que el filtro de casos anteriores omitiera por coincidencia de nombre el nuevo bloque de atomicidad. No hubo cambios de implementación por estas incidencias ni se modificaron resultados funcionales esperados.
- Conexión final independiente de solo lectura: siete tablas funcionales vacías, seis migraciones con checksums exactos, columnas, restricciones e índices idénticos al snapshot previo, propietarios y permisos conservados, sin grants PUBLIC ni otras conexiones a la base. La limpieza utilizó exclusivamente los identificadores de los fixtures. No se repitieron preflight, backfill, migraciones ni respaldo de S6-02.A.

Para futuras ejecuciones, obtener autorización específica para fixtures y reutilizar el coordinador seguro anterior con las tres banderas de integración explícitas, dotenv deshabilitado y la conexión restringida al destino local. El filtro para seleccionar únicamente S6-02.B, conservando padre, precondiciones, preparación y limpieza, es:

```javascript
const skip = 'guardas S5:|integraci.n PostgreSQL S5 ofertas recibidas:|S6-01:|S6-02[.]A:|S6-02[.]C:|S6-03:|S6-04:|GET t.cnicos:|GET propios y detalle:|autenticaci.n, RBAC|SQL real:|POST |rollback PostgreSQL|dos POST|bloqueos reales|trabajo activo concurrente|suspensi.n concurrente';
```

Verificar por lectura que los cinco nombres S6-02.B no coincidan con el filtro antes de ejecutarlo; no usar el coordinador para repetir campañas ya aprobadas por formalidad. Las operaciones de Postman permanecen protegidas por allowWrites=false por defecto; la colección no fue ejecutada contra QA ni otros destinos remotos.

Pendiente funcional acotado: PM debe definir la reselección del mismo técnico cuya asignación fue retirada por D-041. No se añade ni se certifica una regla específica para ese escenario, ni se extiende RN-008 a una retirada por suspensión. El flujo de suspensión no está implementado en S6-02.B. Esta limitación no impide revisar los dos endpoints y sus comportamientos ya definidos; no representa una autorización para habilitar el caso pendiente en un checkpoint posterior.

### S6-02.C — aceptación y liberación atómicas: validación local

Base `707416b`, rama `feat/request-assignment-and-administration`, working tree limpio al iniciar. PATCH /api/solicitudes/:id/aceptar fue implementado según el contrato aprobado. No se modificaron schema, migraciones, roles, permisos, infraestructura ni datos o métricas de Golden/Volume. Estado del alcance definido: LISTO PARA REVISIÓN; la decisión de reselección del mismo técnico después de D-041 continúa pendiente del PM.

La aceptación comparte con rechazo la validación y los locks de cuentas y técnico. Bloquea después la solicitud y, en una sola lectura ordenada por ID, todas las ofertas de esa solicitud y las demás PENDING del técnico. El reloj se captura una sola vez después de adquirir esos locks. La operación acepta la oferta, asigna la solicitud, registra su primera aceptación solo si era nula y clasifica el resto de las ofertas PENDING por lotes como RELEASED o EXPIRED. Las solicitudes relacionadas y los estados históricos de ofertas no se sobrescriben. El reintento en ACCEPTED devuelve la aceptación vigente sin repetir escrituras ni liberaciones; otros estados devuelven conflicto.

Verificaciones del 05/12/2026:

- TDD: 26 casos de servicio inicialmente RED por ausencia de acceptServiceOffer; 60 tests de servicio GREEN después de implementar, incluidas regresiones de reselección y rechazo. HTTP: 9 fallos esperados antes de incorporar la ruta y 40 tests GREEN después. Los dos nuevos tests de OpenAPI/Postman también fueron RED antes de publicar sus definiciones locales; el grupo de contrato, Swagger y Postman terminó con 18 aprobados.
- Suite estándar con las tres campañas persistentes deshabilitadas, sin DATABASE_URL heredada y con dotenv dirigido al dispositivo nulo: 767 tests, 758 aprobados, 0 fallos y 9 integraciones omitidas. Las comprobaciones de Golden/Volume conservaron sus resultados y hashes esperados. No existen scripts de lint, type checking o build configurados para esta aplicación JavaScript.
- PostgreSQL real, únicamente `urbanfix-integration-postgres`, `127.0.0.1:55435`, base `urbanfix_s5_integration_test`, rol restringido `urbanfix_s5_integration`. Se reutilizó el coordinador seguro anterior con entorno mínimo y credenciales en memoria; no se repitieron campañas S6-02.A/B, preflight, backfill, migraciones ni respaldo.
- Siete bloques S6-02.C aprobados; 10 tests contabilizados con padre, precondiciones y preparación, 0 fallos. Se verificaron asignación y liberación, vencimiento exacto, autorización y elegibilidad, primera aceptación histórica, aceptación sucesiva por otro técnico, privacidad del asignado, idempotencia sin efectos adicionales y conflictos tras cambiar de estado.
- Cinco fallos controlados, posteriores a la actualización de oferta, solicitud, liberación, expiración y antes del commit, revirtieron íntegramente los cambios mediante comparación de snapshots. Los fixtures se limpiaron exclusivamente por IDs.
- Conteo SQL real de aceptación: 12 consultas tanto con cero como con treinta ofertas adicionales. No se introduce N+1; la liberación y la expiración usan dos updateMany agrupados.
- Carreras aprobadas: dos aceptaciones de la misma oferta, destinatarios distintos de una solicitud con una sola oferta PENDING, dos solicitudes del mismo técnico, aceptación contra rechazo, reselección y creación de una solicitud. La unicidad de asignación y trabajo activo se mantuvo. La creación concurrente o bien confirma antes y su oferta queda RELEASED, o devuelve conflicto por trabajo activo; no deja inserciones parciales.
- Un bloqueo real sobre otra oferta PENDING detuvo la operación antes de consultar el reloj. Esa oferta venció durante la espera y se almacenó como EXPIRED, demostrando que el instante se toma después de todos los locks. Su solicitud permaneció idéntica.
- Una conexión final independiente de solo lectura confirmó siete tablas funcionales vacías, seis migraciones con checksums exactos, columnas, restricciones, índices, propietarios y permisos idénticos al snapshot previo, ausencia de grants PUBLIC y cero conexiones adicionales. Las credenciales no se imprimieron ni persistieron.

Para una futura ejecución autorizada, reutilizar el coordinador seguro de esta sección con seis migraciones y cambiar únicamente su filtro. El padre principal, precondiciones, preparación y limpieza se mantienen; los siete nombres S6-02.C deben quedar seleccionados y las campañas anteriores excluidas:

```javascript
const skip = 'guardas S5:|integraci.n PostgreSQL S5 ofertas recibidas:|S6-01:|S6-02[.]A:|S6-02[.]B:|S6-03:|S6-04:|GET t.cnicos:|GET propios y detalle:|autenticaci.n, RBAC|SQL real:|POST |rollback PostgreSQL|dos POST|bloqueos reales|trabajo activo concurrente|suspensi.n concurrente';
```

OpenAPI y la colección Postman describen la aceptación sin body y con la respuesta existente; los timestamps de ServiceOffer siguen siendo internos. Postman conserva las escrituras deshabilitadas por defecto. No se realizaron pruebas remotas ni despliegues y no se avanzó a S6-03. La reselección del mismo técnico tras retirada D-041 no queda aprobada por estas pruebas.

### S6-03 — ciclo de vida y trabajos asignados: validación local

Base `337cad0`, rama `feat/request-assignment-and-administration`, working tree limpio al iniciar. Se implementaron PATCH /api/solicitudes/:id/iniciar, /completar y /cancelar para sus actores autorizados, y GET /api/tecnico/trabajos según el contrato existente. No se modificaron schema, migraciones, métricas, datasets ni resultados esperados. Las cancelaciones administrativas y las suspensiones permanecen fuera de S6-03.

Fuentes contrastadas: catálogo vigente RN-004/005, RN-007, RN-016, RN-018, RN-021 y RN-026; HU v5.0 del 30/11/2026, HU-014/015/023 y condiciones de acceso de HU-004/012; FUN-12 del plan QA v3; contrato, modelo y RBAC del repositorio, incluidas D-025, D-028 y D-043. Las historias mantienen estado Borrador y complementan las reglas aprobadas. No se sustituyeron por historias anteriores ni se resolvió la decisión pendiente de PM sobre reselección del mismo técnico tras D-041.

Decisiones de implementación:

- Inicio y finalización reutilizan locks de cuentas → técnico → solicitud → ofertas. La cancelación PENDING toma cuenta del cliente → solicitud → ofertas; no hay técnico vigente que bloquear. Todas capturan un único instante después de adquirir los locks y revalidan permisos y estado.
- Inicio registra updatedAt y finalización registra completedAt/updatedAt, preservando primera aceptación, técnico e historial. Los reintentos autorizados no escriben ni cambian las fechas originales. La disponibilidad se deriva de los estados, sin añadir flags.
- La cancelación del titular conserva una aceptación histórica retirada D-041. Solo las ofertas PENDING cambian: vigentes a CANCELLED y vencidas, incluido el instante exacto, a EXPIRED mediante operaciones agrupadas.
- No ser técnico asignado produce 404 en inicio/finalización; ser destinatario de una oferta no equivale a esa asignación. Con asignación propia comprobada, un estado incompatible produce 409. Se conserva el orden de validación del contrato. D-043 permanece en el detalle existente; el listado de trabajos nunca entrega contactos ni dirección exacta.

Resultados PostgreSQL del 05/12/2026, exclusivamente en `urbanfix-integration-postgres`, volumen `urbanfix-integration-pgdata`, `127.0.0.1:55435`, base `urbanfix_s5_integration_test`, rol restringido `urbanfix_s5_integration`:

- Se reutilizó el coordinador seguro, con daemon local, identidad/imagen/mount/puerto y nombres de variables verificados, entorno mínimo, credenciales recuperadas solo en memoria y dotenv dirigido al dispositivo nulo. Antes de insertar: siete tablas vacías, seis migraciones con checksums correctos, permisos/propietarios/PUBLIC comparados con la referencia y cero conexiones adicionales.
- Primera ejecución: aprobaron ciclo HTTP/disponibilidad/privacidad y cancelación/vigencia/historial D-041. El bloque siguiente detectó una expectativa errónea de 409 para un técnico no asignado; se corrigió exclusivamente a 404 conforme al contrato. La limpieza dejó las siete tablas vacías y conservó seis migraciones.
- Reanudación autorizada: solo los cinco bloques afectados o pendientes, con 8 tests contabilizados incluyendo padre y preparación; 8 aprobados, 0 fallos. No se repitieron los dos bloques ya satisfactorios. Los siete bloques S6-03 quedaron verificados entre ambas ejecuciones.
- Se verificaron reintentos sin escrituras, timestamps, preservación histórica, cancelación en expiresAt -1 ms/exacto/+1 ms, titularidad, cuenta activa, aprobación, RBAC, privacidad y disponibilidad después de completar. Seis fallos controlados posteriores a escrituras o antes del commit revirtieron íntegramente los snapshots.
- Conteo SQL real con cardinalidades 1 y 31: cancelación 7/7 consultas, listado de trabajos 2/2. El listado no realizó escrituras y mantuvo su proyección mínima. No se introduce N+1.
- Carreras aprobadas: doble inicio, doble finalización, doble cancelación, cancelación contra aceptación/rechazo/reselección, inicio contra finalización y finalización contra aceptación de otro trabajo del técnico. Se preservaron atomicidad e índices de unicidad.
- Un bloqueo real sobre la oferta demoró el reloj de cancelación hasta después de obtener los locks. Al vencer durante la espera, la oferta pasó a EXPIRED. Limpieza limitada a los IDs de fixtures.
- La conexión final independiente de solo lectura confirmó siete tablas funcionales vacías, seis migraciones con checksums correctos y esquema, constraints, índices, propietarios, roles, membresías, permisos efectivos y PUBLIC idénticos al snapshot inicial. Cero conexiones adicionales y ningún fixture residual.

Para una futura ejecución se requiere autorización específica de fixtures. Reutilizar el coordinador seguro anterior y las verificaciones previas/finales, con seis migraciones; sustituir exclusivamente el filtro por el siguiente. Deben seleccionarse siete bloques S6-03, más padre, precondiciones y preparación, manteniendo limpieza. Las campañas anteriores quedan excluidas:

```javascript
const skip = 'guardas S5:|integraci.n PostgreSQL S5 ofertas recibidas:|S6-01:|S6-02[.]A:|S6-02[.]B:|S6-02[.]C:|S6-04:|GET t.cnicos:|GET propios y detalle:|autenticaci.n, RBAC|SQL real:|POST |rollback PostgreSQL|dos POST|bloqueos reales|trabajo activo concurrente|suspensi.n concurrente';
```

La reanudación puntual añadió `|S6-03: ciclo HTTP|S6-03: cancelacion, limites` para omitir los dos bloques ya aprobados. No conservar esas dos exclusiones para una campaña completa futura. El filtro es ASCII y los nombres seleccionados deben comprobarse antes de ejecutar; no usar test-name-pattern de modo que omita la preparación del padre.

OpenAPI y Postman se actualizaron sin campos públicos adicionales. La colección mantiene la guarda allowWrites y no se ejecutó contra QA. No hubo migraciones, seeds, cambios de permisos o infraestructura, operaciones remotas, staging, commits ni despliegues.

TDD local: inicio RED 4 → GREEN 4; finalización y controles adicionales RED por ausencia de completeServiceRequest → GREEN 24; cancelación RED 13 → GREEN 37; listado RED 1 → GREEN 38. Tras incorporar las regresiones explícitas de asignación ausente, el servicio suma 40 aprobados. HTTP pasó de rutas ausentes a 45 tests aprobados; contrato/OpenAPI/Postman tuvo cinco tests RED antes de incorporar las definiciones y scripts. Los tres archivos específicos suman 91 aprobados, incluidos scripts Postman ejecutados con respuestas simuladas válidas e inválidas, sin peticiones. Suite estándar final `pnpm test`, con entorno mínimo, dotenv deshabilitado y las tres banderas persistentes en 0: 858 tests, 849 aprobados, 0 fallos, 9 integraciones omitidas; Golden/Volume mantienen sus aserciones, hashes y resultados. La sintaxis se verificó con node --check. No existen scripts de lint, type checking ni build en esta aplicación JavaScript. Estado del alcance definido: LISTO PARA REVISIÓN, exclusivamente local.

### S6-04 — administración y moderación: validación local

Base `7612259`, rama `feat/request-assignment-and-administration`, working tree limpio al iniciar. Se implementaron los listados de usuarios y solicitudes con filtros, listado/detalle de perfiles técnicos para revisión manual, aprobación/rechazo inicial, suspensión y reactivación. La cancelación administrativa utiliza la ruta compartida PATCH /api/solicitudes/:id/cancelar, conservando las restricciones del cliente. No se implementó un PATCH administrativo de estados arbitrarios ni endpoints de métricas.

Precisiones expresamente aprobadas para este checkpoint:

- Usuarios: únicamente role y accountStatus opcionales, combinados con AND. Solicitudes: únicamente status opcional. Enums exactos; valores inválidos, vacíos, repetidos o parámetros adicionales producen 400.
- Suspensión: body opcional, exclusivamente confirmInProgressCancellation booleano estricto. Si hay IN_PROGRESS y falta o es false, 409 sin escrituras; true confirma la cancelación de todos los trabajos en curso afectados y la suspensión atómica. ADMIN no puede ser suspendido ni reactivado por estos endpoints.
- ADMIN recibe description íntegro, sin redacción automática. Se excluyen los campos estructurados de dirección exacta y teléfono. Riesgo residual aceptado: el texto libre puede contener datos personales introducidos por el cliente.
- La reselección del mismo técnico después de retirar su asignación por D-041 sigue pendiente de PM: no se agregó una exclusión ni se certificó ese escenario.

La implementación revalida ADMIN ACTIVE dentro de las transacciones. Bloquea las cuentas relacionadas, luego técnicos, solicitudes y ofertas, siempre por ID. Descubre nuevamente los participantes después de bloquear las cuentas: si apareció una cuenta no bloqueada, responde 409 sin efectos, evitando adquirir locks fuera del orden global. Un único reloj posterior a todos los bloqueos determina los timestamps y la clasificación de vencimientos. Solicitudes y ofertas se actualizan por lotes.

D-041 conserva la primera aceptación de ServiceRequest, mantiene ACCEPTED y acceptedAt de la oferta histórica y registra unassignedAt solo para la retirada. D-049 clasifica las ofertas PENDING del técnico como RELEASED o EXPIRED. D-052 cancela las solicitudes del cliente, con confirmación para IN_PROGRESS y cierre de ofertas PENDING como CANCELLED/EXPIRED. La cancelación ordinaria conserva la asignación y no utiliza unassignedAt. D-053 solo restablece ACTIVE. Los reintentos válidos no vuelven a escribir ni cambian fechas.

La nueva prueba RED de login concurrente detectó que una lectura ACTIVE anterior podía quedar desactualizada durante la comparación de contraseña. S6-04 condiciona la escritura existente de lastLoginAt a accountStatus ACTIVE; si falla porque la cuenta pasó a SUSPENDED, no devuelve el JWT. Otros errores Prisma conservan su identidad y diagnóstico. No se cambió el vencimiento de 3600 segundos ni la comprobación actual de cuenta en el middleware.

Verificaciones realizadas:

- TDD de validadores: RED por módulo ausente → 18 aprobados. Listados y aprobación: RED por funciones ausentes → 9 aprobados; con suspensión/reactivación/cancelación, 30 tests de servicio aprobados. HTTP: cinco fallos funcionales esperados antes de incorporar las rutas y autorización ADMIN de cancelación → 40 aprobados. Contrato/OpenAPI/Postman: 3 RED → GREEN, incluidos scripts ejecutados con respuestas simuladas y detección de campos privados. Login concurrente: RED por falta de rechazo → GREEN, conservando la regresión de errores originales Prisma.
- Suite estándar con entorno mínimo, DOTENV_CONFIG_PATH al dispositivo nulo y las tres banderas de integración persistente en 0: 949 tests, 940 aprobados, 0 fallos, 9 integraciones omitidas. La primera ejecución detectó una expectativa histórica de 404 en una ruta administrativa antes reservada; se actualizó a 200 con una respuesta explícita, conservando las denegaciones de otros roles, y la suite final pasó. Golden/Volume conservaron sus aserciones, hashes y resultados esperados.
- Se verificó sintaxis con node --check. No hay scripts de lint, type checking o build configurados. No se generó Prisma Client ni se modificaron schema, migraciones o dependencias.
- PostgreSQL real exclusivamente en `urbanfix-integration-postgres`, volumen `urbanfix-integration-pgdata`, `127.0.0.1:55435`, base `urbanfix_s5_integration_test`, rol restringido `urbanfix_s5_integration`. El coordinador existente verificó daemon local, identidad, imagen, publicación, volumen, nombres de variables permitidas, permisos, ausencia de tráfico y seis migraciones/checksums antes de los fixtures. Credenciales solo en memoria, entorno mínimo y dotenv deshabilitado.
- Trece bloques S6-04 aprobados en una campaña; 16 tests contabilizados incluyendo padre, precondiciones y preparación, 0 fallos. Se excluyeron las campañas anteriores. Cubrieron filtros/RBAC/privacidad, requisitos y decisiones iniciales, D-041/D-049/D-052/D-053, confirmación para ambos roles, historial de aceptaciones sucesivas por otro técnico, cancelación administrativa, timestamps e idempotencia.
- Diecisiete fallos controlados posteriores a las escrituras o antes del commit verificaron rollback completo mediante snapshots: retirada, retorno a PENDING, cierre de ofertas, suspensión, cancelación administrativa, reactivación y aprobación.
- Carreras aprobadas: suspensión contra aceptación, rechazo, reselección de otro técnico, creación, inicio, finalización y cancelación del cliente; cancelación administrativa contra aceptación; doble suspensión/reactivación y aprobación contra rechazo. Una inserción independiente durante el descubrimiento verificó el 409 sin efectos ante un participante nuevo. No se reintentó automáticamente.
- Conteo SQL real con cardinalidades 1 y 31: usuarios 1/1, solicitudes 5/5, perfiles 5/5 y suspensión del cliente 19/19. Los GET no realizaron escrituras y mantuvieron sus proyecciones. No se introdujo N+1.
- Un bloqueo real de oferta demoró el único reloj de suspensión. La oferta vencida durante la espera pasó a EXPIRED. Login concurrente con suspensión y uso de JWT anterior fueron rechazados; una cuenta ADMIN desactualizada se rechazó también dentro de la transacción.
- Limpieza por IDs de fixtures. Una conexión final independiente de solo lectura confirmó siete tablas funcionales vacías, seis migraciones con checksums exactos, esquema/constraints/índices/propietarios/roles/membresías/permisos efectivos/PUBLIC iguales al snapshot inicial y cero conexiones adicionales.

Se observó un DeprecationWarning de pg sobre client.query mientras otra consulta está ejecutándose. No produjo fallos; no se atribuyó a una capa específica ni se modificaron el driver o sus dependencias. Una actualización futura de pg deberá revisar ese aviso fuera de este checkpoint.

Cada futura campaña con fixtures requiere autorización específica y las mismas precondiciones y comprobación final independiente. Reutilizar el coordinador seguro anterior con seis migraciones, sustituyendo únicamente el filtro por el siguiente. Deben quedar seleccionados los trece bloques S6-04 y la preparación, excluidos todos los checkpoints anteriores y el segundo padre de ofertas recibidas:

```javascript
const skip = 'guardas S5:|integraci.n PostgreSQL S5 ofertas recibidas:|S6-01:|S6-02[.]A:|S6-02[.]B:|S6-02[.]C:|S6-03:|GET t.cnicos:|GET propios y detalle:|autenticaci.n, RBAC|SQL real:|POST |rollback PostgreSQL|dos POST|bloqueos reales|trabajo activo concurrente|suspensi.n concurrente';
```

Verificar por lectura los nombres antes de ejecutarlo. El bloque nuevo de rollback se denomina «S6-04: atomicidad PostgreSQL» para no coincidir con el filtro histórico de rollback S5. Postman conserva la guarda de escrituras y añade targetUserId vacío como variable de colección; requiere IDs de fixtures y token ADMIN seleccionados expresamente. No se ejecutó Postman contra QA ni se accedió a entornos remotos o CP5. No hubo cambios de infraestructura, permisos, seeds, migraciones, staging, commits o despliegues. Estado: LISTO PARA REVISIÓN, únicamente local; no se avanzó a S6-05.
