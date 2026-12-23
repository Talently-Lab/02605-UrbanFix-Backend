# Deployment — entornos de referencia y QA

## Entornos y alcance

UrbanFix dispone de entornos independientes para Data Analytics (DA) y Quality Assurance (QA), destinados a la validación de métricas y a las pruebas funcionales de la aplicación.

| Rama Neon       | Contenido                                                           | Acceso y uso                                                       |
| --------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `golden`        | Catálogo oficial + Golden: 17 usuarios, 18 solicitudes              | Referencia reservada para DA; consultas SQL de solo lectura        |
| `preproduction` | Catálogo oficial + Volume: 62 usuarios, 200 solicitudes             | Referencia Volume reservada para DA; consultas SQL de solo lectura |
| `qa`            | Copia independiente de Volume, más cuatro cuentas específicas de QA | Pruebas funcionales de QA y del equipo mediante la API de Render   |
| `production`    | Fuera del alcance                                                   | Ninguna operación                                                  |

Verificar el commit de `develop` utilizado por Render y la versión del esquema de cada destino antes de cualquier mantenimiento autorizado.

No intervenir en `production` ni en otros entornos, bases, contenedores o volúmenes ajenos a la operación autorizada.

No almacenar URLs de conexión privadas ni credenciales en la documentación, OpenAPI, Postman o Git.

### Verificación del destino

Antes de cualquier escritura, comprobar desde el plano de control de Neon el proyecto `02605-urbanfix`, la rama y su endpoint.

Una consulta `current_database()` por sí sola no distingue ramas Neon que comparten nombre de base. Confirmar mediante SQL de solo lectura la base, el esquema, el usuario efectivo, las tablas, los registros y el historial/checksums de migraciones.

No asumir que una rama es nueva o está vacía: Neon puede contener datos heredados del punto de creación. Detenerse ante datos inesperados, conflictos o migraciones divergentes.

Para ejecutar seeds en Neon, preparar una autorización efímera por destino con los campos `project`, `branch`, `host`, `database` y `user`.

`host` debe ser el endpoint exacto verificado, sin protocolo ni puerto. Esta autorización identifica el destino previamente comprobado; no consulta ni autentica contra el plano de control de Neon por sí misma.

## Migraciones y seeds explícitos

Los seeds de referencia están destinados exclusivamente a Golden en `golden` y Volume en `preproduction`.

No se habilitan seeds en `qa` ni se utilizan como mecanismo de restauración o sincronización de ese entorno. La copia independiente de QA no modifica los fixtures originales.

### Migraciones

Solo después de verificar el destino y obtener autorización específica, ejecutar el CLI local instalado, sin `npx` que pueda descargar otra versión:

```powershell
pnpm exec prisma migrate status --config=prisma7.config.ts
pnpm exec prisma migrate deploy --config=prisma7.config.ts
pnpm exec prisma migrate status --config=prisma7.config.ts
```

`migrate deploy` escribe el esquema y `_prisma_migrations`. Ejecutarlo en un proceso hijo separado que reciba exclusivamente `DATABASE_URL` del destino autorizado y `DOTENV_CONFIG_PATH` apuntando a `os.devNull`, además de las variables del sistema necesarias.

La configuración Prisma lee `DATABASE_URL`; las guardas del seed no protegen el CLI de migraciones. Verificar su URL efectiva de manera independiente antes de invocarlo.

Aplicar únicamente las migraciones versionadas y aprobadas del repositorio. Comprobar nombres, finalización y checksums SHA-256 contra los archivos correspondientes.

En Neon QA están aplicadas las seis migraciones versionadas y su historial en `_prisma_migrations` está regularizado. Sigue pendiente confirmar su reconocimiento mediante `prisma migrate status` contra ese destino.

**Limitación conocida del CLI local:** Prisma 7.10.1 en Windows presenta P1001 al conectar con Neon QA, con causa raíz no determinada. Esta deuda técnica no bloqueante no implica un fallo de la conectividad API–Neon, ya verificada. No reaplicar migraciones para resolver el error de conectividad.

### Carga de datos de referencia

Una vez preparado el esquema, cargar el catálogo oficial y exclusivamente el dataset correspondiente al destino autorizado:

```powershell
pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=catalog

# Elegir exclusivamente uno, según la rama verificada:
pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=golden
pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=volume
```

Para el proceso hijo del seed, proporcionar exclusivamente el entorno mínimo necesario del sistema y las siguientes variables:

| Variable                                                                                | Uso                                                                    |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `URBANFIX_SEED_DATABASE_URL`                                                            | Conexión dedicada del destino exacto, con TLS `sslmode=verify-full`    |
| `DATABASE_URL`                                                                          | Solo si se usa el CLI Prisma; debe ser idéntica a la conexión dedicada |
| `URBANFIX_SEED_ALLOW_NEON=1`                                                            | Opt-in de ejecución remota                                             |
| `URBANFIX_SEED_NEON_AUTHORIZATION`                                                      | JSON efímero de autorización del destino, sin contraseña               |
| `URBANFIX_SEED_REFERENCE_TIME=2026-12-07T03:00:00.000Z`                                 | Obligatoria para Volume; no sustituir por el reloj actual              |
| `DOTENV_CONFIG_PATH`                                                                    | `os.devNull`, para impedir la lectura accidental de `.env` por el CLI  |
| `URBANFIX_RUN_DB_TESTS=0`, `URBANFIX_RUN_SEED_DB_TESTS=0`, `URBANFIX_RUN_S5_DB_TESTS=0` | Mantener deshabilitadas las tres familias de pruebas de integración    |

Golden utiliza su referencia fija `2026-12-07T15:00:00.000Z`. Las referencias permiten reproducir los indicadores aprobados; no representan datos actuales.

El seed rechaza `NODE_ENV=production`. Utilizar un proceso de mantenimiento separado del proceso Render.

Las URLs solo admiten los parámetros TLS autorizados, sin parámetros que cambien el host, el esquema o las opciones de sesión. `channel_binding=require` es opcional si la conexión y el driver lo soportan. No desactivar la validación del certificado.

### Seguridad de ejecución

Mantener las credenciales y la autorización en memoria. No incluirlas en comandos, logs, historial, archivos temporales ni documentación.

Utilizar procesos hijos con entornos mínimos y descartar las referencias a credenciales mediante `finally`. Si se utilizan variables temporales de proceso, retirarlas también en `finally`.

No proporcionar conexiones mediante argumentos de línea de comandos ni reutilizar el entorno de mantenimiento para iniciar la API o ejecutar la suite de tests.

El runner no aplica migraciones ni prepara catálogos automáticamente en los modos ficticios. Primero se ejecuta `catalog` y después el dataset correspondiente.

La identidad de la base, el esquema y el usuario se comprueba dentro de cada transacción antes de leer o escribir datos.

La carga utiliza operaciones por lotes y transacciones `Serializable`, rechaza discrepancias y no realiza actualizaciones, borrados ni reintentos automáticos.

### Verificación de los datos

Comprobar la persistencia mediante una conexión independiente de solo lectura:

| Dataset  | Contenido esperado                                               |
| -------- | ---------------------------------------------------------------- |
| Catálogo | 48 barrios y 15 comunas                                          |
| Golden   | 17 usuarios, 9 perfiles técnicos, 18 solicitudes y 20 ofertas    |
| Volume   | 62 usuarios, 15 perfiles técnicos, 200 solicitudes y 240 ofertas |

Verificar las métricas con las referencias aprobadas de [seed](seed.md), la integridad de las relaciones y la ausencia de IDs y emails pertenecientes al otro dataset.

La repetición inmediata del runner correspondiente debe insertar cero registros.

Las pruebas de integración que requieren bases vacías, incluyendo pruebas de rollback y concurrencia, deben ejecutarse exclusivamente en entornos aislados destinados a ese propósito.

Realizar la comprobación de idempotencia antes de entregar acceso a la API. Login modifica `lastLoginAt`; registro y PATCH también cambian el contenido.

Después de estas interacciones, los seeds deterministas pueden rechazar discrepancias. No utilizarlos como mecanismo de sincronización ni corregir registros automáticamente.

## Accesos individuales de QA y Data Analytics

Backend administra el servicio y realiza únicamente el mantenimiento autorizado, con credenciales de aplicación y mantenimiento separadas.

QA accede funcionalmente a la API de `qa` mediante sus cuentas de prueba. DA consulta las referencias `golden` y `preproduction` mediante accesos SQL individuales de lectura.

Cualquier acceso SQL adicional de QA requiere autorización y alcance explícitos. No compartir credenciales propietarias ni de Render.

### Permisos SQL

Crear, previa autorización, un rol SQL de lectura por persona y rama necesaria, sin membresía `neon_superuser`, propiedad, `CREATEDB`, `CREATEROLE` ni privilegios de escritura.

Utilizar roles creados mediante SQL con concesiones explícitas. Revisar los privilegios heredados y de `PUBLIC` antes de considerar que el acceso es de solo lectura.

Conceder:

- `CONNECT` a la base.
- `USAGE` al esquema.
- `SELECT` únicamente a las tablas y columnas aprobadas.

Para `User`, excluir `passwordHash` mediante permisos por columna o una vista restringida. No conceder a ese rol `SELECT ON ALL TABLES`.

`default_transaction_read_only=on` constituye una defensa adicional y no sustituye los permisos.

Verificar los permisos efectivos antes de entregar cada acceso mediante funciones de privilegios y catálogos PostgreSQL de solo lectura, incluyendo membresías, permisos de columna, creación en esquemas y funciones ejecutables.

No ejecutar escrituras destructivas para demostrar las restricciones.

DBeaver utiliza una conexión individual TLS a la rama exacta, preferentemente directa para trabajo SQL interactivo.

Las credenciales SQL y de infraestructura deben entregarse exclusivamente por un canal privado. No incluirlas en documentación, exportaciones de Postman o Git.

## Render

El Backend de QA se despliega como un Web Service Node desde el repositorio Backend y la rama `develop`.

Las versiones de Node y pnpm deben ser compatibles con el lockfile del proyecto.

### Configuración del servicio

| Parámetro          | Configuración |
| ------------------ | ------------- |
| Branch             | `develop`     |
| Start Command      | `pnpm start`  |
| Pre-Deploy Command | Vacío         |
| Auto-Deploy        | Desactivado   |
| Health Check Path  | `/`           |

**Build Command:**

```text
pnpm install --frozen-lockfile --ignore-scripts && pnpm exec prisma generate --config=prisma7.config.ts
```

El Build Command instala las dependencias fijadas y genera Prisma Client. No aplica migraciones ni ejecuta seeds.

El deployment se realiza manualmente mediante **Manual Deploy → Deploy latest commit**, después de integrar los cambios en `develop` y obtener la autorización correspondiente.

### Variables de entorno

| Variable       | Finalidad                                 |
| -------------- | ----------------------------------------- |
| `DATABASE_URL` | Conexión exclusiva a la rama `qa` de Neon |
| `JWT_SECRET`   | Secreto aleatorio para la firma de JWT    |
| `NODE_ENV`     | `production` en el servicio Render QA     |
| `FRONTEND_URL` | Orígenes de Frontend autorizados          |
| `PORT`         | Puerto proporcionado por Render           |

No incorporar las variables de autorización del seed al servicio Render.

Utilizar un rol de aplicación con los permisos necesarios, separado del rol de mantenimiento y de los roles SQL de lectura.

El proceso escucha en `0.0.0.0` y utiliza `PORT` de Render. En local conserva el puerto 3000 por defecto.

### URLs de QA

| Recurso | URL                                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------------- |
| API     | [https://urbanfix-api-test.onrender.com](https://urbanfix-api-test.onrender.com)                           |
| Swagger | [https://urbanfix-api-test.onrender.com/docs/](https://urbanfix-api-test.onrender.com/docs/)               |
| OpenAPI | [https://urbanfix-api-test.onrender.com/openapi.json](https://urbanfix-api-test.onrender.com/openapi.json) |

Los recursos de Swagger se sirven desde la dependencia local. El validador externo está deshabilitado y la autorización no se persiste en el navegador.

No incluir credenciales reales en los ejemplos. Cerrar la sesión o pestaña y retirar los tokens después de las pruebas.

## Configuración y uso de Postman

Importar la [colección](postman/UrbanFix.postman_collection.json) y la [plantilla de entorno](postman/UrbanFix.postman_environment.json), denominada «UrbanFix QA - completar localmente».

Completar localmente las siguientes variables:

| Variable               | Valor                                    |
| ---------------------- | ---------------------------------------- |
| `baseUrl`              | `https://urbanfix-api-test.onrender.com` |
| `approvedBaseUrl`      | `https://urbanfix-api-test.onrender.com` |
| `target`               | `qa`                                     |
| `allowWrites`          | `false`                                  |
| `allowRegistration`    | `false`                                  |
| `allowRequestCreation` | `false`                                  |

Las URLs deben configurarse sin barra final. No utilizar Golden ni Volume original para pruebas funcionales.

La guarda omite requests sin destino aprobado y omite POST/PATCH mientras `allowWrites` no sea `true`.

Utilizar una versión de Postman compatible con `pm.execution.skipRequest()`.

Las guardas no sustituyen la comprobación de que el deployment apunta a la rama correcta.

### Ejecución de requests

Comenzar por las consultas públicas y continuar con login y perfil de cada rol, utilizando el valor correcto de `expectedRole`.

Login escribe `lastLoginAt`, incluso cuando solo se pretende consultar el perfil.

Los registros requieren adicionalmente `allowRegistration=true`, emails ficticios nuevos y un UUID de barrio válido del catálogo para TECHNICIAN.

La creación de solicitudes requiere adicionalmente `allowRequestCreation=true`.

Las altas no se limpian automáticamente. Las pruebas PATCH deben utilizar exclusivamente cuentas designadas de QA y mantener un registro de los cambios realizados.

Después de probar un payload mixto inválido, consultar el perfil para comprobar la conservación de los valores anteriores.

No ejecutar toda la colección como si fuera una suite con rollback.

Las cuentas creadas mediante registro público no reciben automáticamente `isTestUser=true` y pueden afectar las métricas del entorno QA. Coordinar estas altas y su interpretación con DA y QA, sin modificar automáticamente los registros ni las definiciones de métricas.

Mantener email, password y token en valores locales privados. Los secretos de la plantilla están vacíos.

El login captura el Bearer únicamente tras una respuesta correcta. No exportar el entorno rellenado ni compartir tokens.

Para probar distintos roles, utilizar la cuenta y el token correspondientes. ADMIN no se registra mediante la API pública.

### CORS

Los orígenes permitidos se configuran mediante `FRONTEND_URL`.

La autenticación utiliza Bearer tokens, sin cookies ni `Access-Control-Allow-Credentials`.

Postman no aplica las restricciones CORS del navegador. La validación de la integración con Frontend debe realizarse también desde un navegador.

## Cuentas y estado inicial de QA

El entorno QA dispone de una copia independiente de Volume, con tres cuentas de prueba originales del dataset y cuatro cuentas adicionales destinadas a las pruebas funcionales.

El baseline inicial corresponde a `2026-12-03T23:34:55.160687Z`:

| Entidad           | Cantidad inicial |
| ----------------- | ---------------: |
| Usuarios          |               66 |
| Técnicos          |               17 |
| Solicitudes       |              200 |
| Ofertas           |              240 |
| Cuentas de prueba |                7 |

Este baseline constituye una referencia del estado inicial, no un inventario actualizado de QA. Es independiente de la fecha analítica de referencia de Volume, `2026-12-07T03:00:00.000Z`.

Todas las cuentas siguientes tienen `isTestUser=true`. Los estados corresponden al baseline inicial y pueden cambiar durante las pruebas.

| Email                             | Role       | AccountStatus | ApprovalStatus | Finalidad                                               |
| --------------------------------- | ---------- | ------------- | -------------- | ------------------------------------------------------- |
| `urbanfix.volume.c44@example.com` | CLIENT     | ACTIVE        | —              | Pruebas funcionales de cliente                          |
| `urbanfix.volume.c45@example.com` | CLIENT     | ACTIVE        | —              | Pruebas de suspensión                                   |
| `urbanfix.volume.t11@example.com` | TECHNICIAN | ACTIVE        | APPROVED       | Flujos de técnico aprobado, sujetos a su disponibilidad |
| `urbanfix.qa.a1@example.com`      | ADMIN      | ACTIVE        | —              | Autenticación y permisos de ADMIN                       |
| `urbanfix.qa.t1@example.com`      | TECHNICIAN | ACTIVE        | PENDING        | Restricciones de técnico pendiente de aprobación        |
| `urbanfix.qa.t2@example.com`      | TECHNICIAN | ACTIVE        | REJECTED       | Restricciones de técnico rechazado                      |
| `urbanfix.qa.c1@example.com`      | CLIENT     | SUSPENDED     | —              | Restricción de acceso por suspensión                    |

Las cuentas ficticias de QA están destinadas a las pruebas funcionales del equipo. Sus credenciales pueden compartirse internamente entre los integrantes autorizados.

No incluir credenciales privadas, hashes ni tokens en documentación o exportaciones. Las contraseñas ficticias y públicas de los fixtures Golden y Volume constituyen una excepción limitada a los entornos de prueba designados.

La cuenta Volume T11 forma parte del dataset Volume y tiene solicitudes y ofertas preexistentes. Aunque su cuenta esté `ACTIVE` y su perfil `APPROVED`, esto no garantiza su disponibilidad para recibir o aceptar nuevas solicitudes. Por ejemplo, si tiene un trabajo en estado `ACCEPTED` o `IN_PROGRESS`, las reglas de negocio impiden que acepte otra solicitud.

Durante las pruebas funcionales, estas restricciones de disponibilidad deben considerarse un comportamiento esperado del sistema y no un bug, siempre que respeten las reglas de negocio aprobadas.

Los teléfonos sintéticos no acreditan líneas existentes o reservadas. No utilizarlos para llamadas o SMS.

Las cuentas de prueba y los datos ficticios pertenecen exclusivamente a los entornos designados.

## Restauración excepcional

El baseline inicial de QA no constituye un respaldo permanente.

Se contempla una única restauración excepcional, solamente si QA la solicita, previa coordinación con Backend y DA y autorización específica.

Antes de realizarla, comprobar la ventana efectiva de recuperación disponible en Neon y la disponibilidad del punto de restauración correspondiente.

No se garantiza que el timestamp del baseline sea recuperable ni que exista una recuperación permanente.

No ejecutar restauraciones, seeds, resets ni limpiezas automáticas como parte de las pruebas.

## Pruebas con JWT vencido

La duración del JWT es de **3600 segundos**.

Para comprobar el comportamiento de la API ante un token vencido:

1. Obtener un JWT mediante login normal con una cuenta `ACTIVE` de QA.
2. Conservarlo sin cambios en una variable local privada de Postman, evitando que otro login sobrescriba su valor.
3. Esperar su expiración natural, más de 3600 segundos desde la emisión.
4. Enviar el mismo token mediante `Authorization: Bearer <token>` a `GET /api/usuarios/me`, sin renovar la sesión.

El secreto de firma del servicio debe conservarse durante la espera.

Respuesta esperada:

| Elemento         | Valor                                            |
| ---------------- | ------------------------------------------------ |
| HTTP Status      | `401`                                            |
| Type             | `/problems/token-expired`                        |
| Content-Type     | `application/problem+json`                       |
| WWW-Authenticate | `Bearer realm="urbanfix", error="invalid_token"` |

Para ejecutar el login en Postman se necesita `allowWrites=true` porque actualiza `lastLoginAt`. Volver a deshabilitarlo después.

No alterar `exp`, acortar la duración global, compartir el token ni introducir endpoints de prueba.

## Entorno local persistente de integración

Este entorno es independiente de Neon, Render, QA y las bases locales conservadas para autenticación y datasets de referencia. Debe conservarse hasta el cierre del Sprint 8; eliminar el contenedor o el volumen requiere autorización específica. No crear bases adicionales ni aplicar migraciones pendientes sin autorización. El volumen conserva los datos al detener el contenedor, pero no sustituye un backup.

### Identidad y aislamiento

La siguiente configuración identifica el entorno previsto. Su estado efectivo debe comprobarse antes de cada operación.

| Recurso                  | Configuración                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------- |
| Contexto Docker          | `desktop-linux`, daemon local mediante named pipe                                      |
| Contenedor               | `urbanfix-integration-postgres`                                                        |
| Volumen                  | `urbanfix-integration-pgdata`, montado en `/var/lib/postgresql`                        |
| PostgreSQL               | 18.6, imagen `sha256:edb0c08dc33befd0262ab3b5cf1c4f3f8cfd8b09e88c05b45adee29d6761ddb6` |
| Publicación              | Exclusivamente `127.0.0.1:55435` hacia `5432/tcp`                                      |
| Recursos y ciclo de vida | 1 CPU, 512 MiB, `AutoRemove=false`, `restart=no`                                       |
| Base                     | `urbanfix_s5_integration_test`, schema `public`                                        |

Comprobar el daemon local, la identidad del contenedor, la imagen, el volumen, el directorio de datos y la publicación. Si el contenedor está detenido y corresponde reutilizarlo, iniciar el mismo recurso sin recrearlo:

```powershell
docker --context desktop-linux start urbanfix-integration-postgres
```

### Cuentas y gestión de credenciales

| Cuenta                             | Uso y permisos                                                                                                                                                                          | Variable conservada en el contenedor |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `urbanfix_integration_maintenance` | Propietaria de la base, schema, tablas y enums. LOGIN y CREATEDB; sin SUPERUSER, CREATEROLE, REPLICATION ni BYPASSRLS. Crear otra base requiere autorización específica.                | `POSTGRES_PASSWORD`                  |
| `urbanfix_s5_integration`          | LOGIN, CONNECT, USAGE del schema y SELECT/INSERT/UPDATE/DELETE en las siete tablas funcionales. Solo SELECT en `_prisma_migrations`. Sin CREATE, TEMP, TRUNCATE, REFERENCES ni TRIGGER. | `URBANFIX_S5_INTEGRATION_PASSWORD`   |
| `urbanfix_integration_owner`       | Bootstrap original, OID 10. Conserva SUPERUSER obligatorio para ese rol en PostgreSQL 18, pero tiene NOLOGIN y contraseña nula.                                                         | Ninguna contraseña utilizable        |

`POSTGRES_USER` conserva el nombre histórico del bootstrap; no identifica la cuenta de mantenimiento. `POSTGRES_PASSWORD` corresponde a `urbanfix_integration_maintenance`. Ambas cuentas operativas carecen de membresías y no pueden asumir el bootstrap. Verificar que no existan grants de `PUBLIC` sobre la base, el schema `public` o sus tablas.

Las credenciales se recuperan únicamente en memoria desde los metadatos del contenedor. Quien accede a Docker puede leer esos secretos. No imprimir `docker inspect` completo ni sus valores de entorno, copiar conexiones a `.env`, guardarlas en archivos temporales o pasarlas como argumentos. Utilizar procesos hijos con una lista mínima de variables, contexto Docker explícito y `DOTENV_CONFIG_PATH` dirigido a `os.devNull`; retirar las referencias a secretos al terminar.

La cuenta de mantenimiento no puede crear roles, conceder privilegios administrativos del clúster, asumir el bootstrap ni cerrar sesiones de otras cuentas sin permisos adicionales. No hay un login superusuario operativo. Una recuperación administrativa excepcional requiere un procedimiento y autorización específicos; no reactivar el bootstrap, recrear recursos ni cambiar la autenticación automáticamente.

### Preparación de pruebas PostgreSQL

Las pruebas de `test/sprint5.integration.test.js` incluyen operaciones HTTP reales, escrituras y limpieza de fixtures. No forman parte de una verificación de solo lectura.

Antes de cada campaña autorizada:

1. Verificar el destino efectivo, los roles y permisos, la ausencia de membresías hacia bootstrap y el historial/checksums de las migraciones. Comparar las propiedades del entorno con la configuración prevista.
2. Confirmar ausencia de tráfico ajeno y las precondiciones de datos del test. Las siete tablas funcionales deben estar vacías cuando la suite lo exige. Ante fixtures residuales o discrepancias, detenerse; no ejecutar resets, seeds ni limpieza automática fuera del test autorizado.
3. Confirmar que Prisma Client sea compatible con el schema de destino. La integración que utiliza `ServiceOffer.acceptedAt` y `ServiceOffer.unassignedAt` requiere la migración de historial aplicada.
4. Preparar el proceso hijo con las variables mínimas del sistema, dotenv deshabilitado y la conexión dedicada al rol de integración en `URBANFIX_S5_DATABASE_URL`. Habilitar `URBANFIX_RUN_S5_DB_TESTS=1` y mantener `URBANFIX_RUN_DB_TESTS=0` y `URBANFIX_RUN_SEED_DB_TESTS=0`. No heredar conexiones alternativas, variables `PG*`, `NODE_OPTIONS` o `NODE_PATH`.
5. Revisar los nombres y el alcance de los casos seleccionados en el código vigente. Conservar el test padre, las precondiciones, la preparación y la limpieza. No reutilizar filtros de ejecuciones anteriores ni lanzar la suite completa contra un destino persistente sin revisar sus efectos.
6. Limitar la limpieza a los identificadores de los fixtures creados por la campaña. Los fallos controlados y la comparación de snapshots deben comprobar que las transacciones no dejan cambios parciales.
7. Cerrar las conexiones y retirar credenciales y referencias temporales mediante `finally`. Una conexión independiente de solo lectura debe comprobar al finalizar los datos esperados, las migraciones/checksums, las restricciones, los índices, los propietarios, los permisos, `PUBLIC` y la ausencia de conexiones o fixtures residuales.

No utilizar las referencias Golden/Volume conservadas para campañas que requieren bases vacías. Los escenarios de reasignación son fixtures independientes; no deben obtenerse alterando los datasets de referencia.

### Mantenimiento del entorno de integración

Para migraciones previamente autorizadas, proporcionar únicamente la conexión local de `urbanfix_integration_maintenance` como `DATABASE_URL` a un proceso hijo aislado, con dotenv deshabilitado. No utilizar la conexión del rol de integración para mantenimiento.

Usar el CLI local de Prisma; en un coordinador Node puede localizarse mediante `require.resolve('prisma/build/index.js')`. Ejecutar `migrate status --config=prisma7.config.ts` y, solo cuando corresponda al alcance autorizado, `migrate deploy --config=prisma7.config.ts`. Verificar después nombres, finalización, checksums SHA-256 y correspondencia con el schema. La guarda del test no protege el CLI de migraciones.

Revisar y conceder expresamente los permisos necesarios sobre objetos nuevos después de una migración autorizada. No existen grants automáticos para tablas futuras. No anticipar cambios de esquema ajenos a la revisión autorizada.

## Mantenimiento del esquema

Mantener alineado el esquema de `golden`, `preproduction` y `qa`.

Antes de cada migración:

- Evaluar el impacto sobre los datos existentes, los fixtures y las métricas de DA.
- Evaluar la necesidad de respaldo y las posibilidades de recuperación.
- Coordinar el orden de actualización de los entornos.
- Verificar el destino efectivo.
- Obtener autorización específica para cada rama.
- Comprobar el historial y los checksums de las migraciones.

Las guardas de seeds no protegen las migraciones.

La actualización del esquema no autoriza reejecutar seeds, modificar los datasets originales ni restablecer QA.

### Preparación y rollback de la migración de historial

La migración [20261205_preserve_offer_acceptance_history](https://github.com/Talently-Lab/02605-UrbanFix-Backend/blob/develop/prisma/migrations/20261205_preserve_offer_acceptance_history/migration.sql) incorpora `ServiceOffer.acceptedAt` y `ServiceOffer.unassignedAt`. La semántica de primera aceptación y retirada se describe en el [modelo de datos](data-model.md). Verificar el historial del destino antes de aplicar cualquier cambio; no reaplicar una migración ya completada.

#### Preparación y aplicación

1. Verificar identidad, estado del schema, historial/checksums, roles efectivos y permisos. Preparar un respaldo de estructura, datos e historial, validar que pueda leerse y registrar su checksum en el seguimiento operativo, sin publicar datos ni credenciales.
2. Reservar una ventana sin tráfico de aplicación. La migración bloquea `ServiceRequest` y `ServiceOffer` en modo `ACCESS EXCLUSIVE` y reconstruye un índice. `lock_timeout` de 5 segundos limita la espera por el bloqueo, no la duración total.
3. Comprobar las precondiciones del backfill. La primera aceptación de cada solicitud debe corresponder inequívocamente a una oferta aceptada del mismo técnico y a un instante dentro de su vigencia. El preflight rechaza ausencia o ambigüedad de la oferta, técnico incompatible, fechas fuera de rango y estados históricos incompatibles; no repara registros automáticamente.
4. Mientras el destino conserve el schema anterior, utilizar SQL con `pg` para las comprobaciones previas que no puedan realizarse con el Prisma Client actualizado. No solicitar columnas nuevas antes de crearlas. Utilizar el cliente compatible con el nuevo schema después de la migración.
5. Aplicar el archivo versionado mediante el CLI local de Prisma y la conexión de mantenimiento explícita en un proceso aislado. No editar el SQL, fabricar duplicados históricos, ejecutar seeds ni modificar datos para forzar el cumplimiento de las precondiciones.
6. Verificar el historial y los checksums, las columnas, las restricciones, el índice actualizado y la correspondencia con el schema. Confirmar los permisos efectivos sobre las columnas nuevas y conservar las demás restricciones e índices.

El SQL utiliza `BEGIN/COMMIT` explícitos. Después del preflight añade las dos columnas y completa `ServiceOffer.acceptedAt` de las ofertas ACCEPTED desde la primera aceptación de su solicitud. `unassignedAt` permanece nulo. No modifica IDs, relaciones, estados ni timestamps anteriores, no calcula retiradas y no utiliza `updatedAt` para reconstruir hechos.

Los CHECK exigen aceptación exclusivamente en ACCEPTED, un instante desde `createdAt` inclusive hasta `expiresAt` exclusive y una retirada igual o posterior a la aceptación. El índice parcial permite una sola aceptación no retirada por solicitud; se conservan los índices de oferta PENDING por solicitud y trabajo activo por técnico.

#### Fallos y recuperación

Ante un fallo, conservar el entorno y analizar el estado de la transacción y de `_prisma_migrations`. Prisma puede registrar una migración fallida: no ejecutar `migrate resolve`, reaplicar ni reparar automáticamente.

Después de un COMMIT exitoso no existe rollback automático. El índice anterior solo puede recuperarse si los datos no contienen varias ofertas ACCEPTED por solicitud; eliminar las columnas perdería historia de aceptación y retirada. Una recuperación requiere autorización específica, evaluar los datos creados después de la migración y validar el respaldo. No borrar historia para permitir volver al modelo anterior.

Las regresiones SQL requieren un destino local aislado compatible con sus guardas y sus propias precondiciones. No ejecutar esas suites sobre los datasets originales conservados ni ampliar las guardas para facilitar una ejecución.

#### Golden, Volume y Data Analytics

Conservar los resultados y aserciones de Golden/Volume, incluidas ambas variantes de moderación. Las nuevas columnas representan hechos ya existentes en los generadores y los `unassignedAt` de referencia son nulos. Los seeds conservan la carga por lotes y el rechazo de discrepancias, sin actualizar registros existentes.

Para atribuir la activación del técnico, utilizar `ServiceOffer.technicianId` y `ServiceOffer.acceptedAt`, manteniendo `EXISTS`, filtros, cohortes y operadores temporales. La disponibilidad histórica utiliza los intervalos de cada oferta aceptada y su `unassignedAt`.

`ServiceRequest.acceptedAt` conserva la primera aceptación histórica y continúa siendo la fuente para liquidez, mediana y P90. El Match Rate aplica D-055: cuenta cada solicitud una sola vez si existe una oferta `ServiceOffer` en estado `ACCEPTED` con `unassignedAt` nulo, conforme a los filtros y cohortes del [contrato API](api-contract.md). Una aceptación desasignada no cuenta; una nueva aceptación no desasignada restablece el match y una cancelación por Admin lo conserva mientras esa aceptación siga sin desasignar. La primera aceptación de la solicitud permanece intacta. Técnicos activos conserva aceptaciones y rechazos y su ventana sobre `ServiceOffer.createdAt`; ese historial no se limita a ofertas con `unassignedAt` nulo. Esta distinción no modifica las definiciones de Liquidez, mediana, P90 ni técnicos activos.

## Verificación del deployment

Después de cada despliegue, comprobar:

- Commit desplegado de `develop`.
- Finalización correcta del build y arranque del servicio.
- Compatibilidad de la versión del esquema con el código desplegado.
- Disponibilidad HTTP mediante `GET /`.
- Acceso a PostgreSQL mediante `GET /api/barrios`.
- Autenticación y acceso al perfil correspondiente.
- Funcionamiento de los endpoints afectados por los cambios.
- Permisos, respuestas HTTP, manejo de errores y protección de datos.
- Disponibilidad de Swagger y OpenAPI.
- Integración con Frontend y configuración CORS, cuando corresponda.

Un HTTP `200` en `/` comprueba la disponibilidad HTTP del servicio, pero no acredita por sí solo la conexión a PostgreSQL.

Las verificaciones que requieren escrituras deben realizarse exclusivamente sobre el entorno QA, con las cuentas designadas y la autorización correspondiente.

Registrar los resultados y las verificaciones pendientes en los registros de seguimiento del proyecto, sin incluir secretos.

### Validación funcional y concurrencia

Contrastar las respuestas con el [contrato API](api-contract.md), la [matriz RBAC](rbac-matrix.md) y el [modelo de datos](data-model.md). La aceptación, el rechazo, la reselección y el ciclo de vida utilizan transacciones `ReadCommitted` y bloqueos explícitos; no confundirlos con las transacciones `Serializable` del runner de seeds.

Verificar especialmente:

- Orden de bloqueos de cuentas, técnicos, solicitudes y ofertas, con ordenación por ID cuando hay varios participantes. El instante de operación se captura una sola vez después de adquirir los locks y los permisos y estados se revalidan dentro de la transacción.
- En moderación, descubrimiento actualizado de participantes después de bloquear cuentas. Un participante nuevo que exigiría adquirir locks fuera del orden global produce 409 sin efectos; no se reintenta automáticamente.
- Atomicidad, idempotencia, conservación del historial y respuestas ante conflictos de aceptación, reselección y ciclo de vida, conforme al [contrato API](api-contract.md) y a las restricciones del [modelo de datos](data-model.md#integridad-y-concurrencia).
- Moderación, cancelación administrativa, confirmaciones y proyecciones de datos según el [contrato API](api-contract.md) y la [matriz RBAC](rbac-matrix.md). Incluir los filtros y parámetros inválidos definidos para cada operación.
- Login concurrente con suspensión: la actualización de `lastLoginAt` exige cuenta ACTIVE; si la cuenta deja de estar activa, no se entrega JWT. Se mantiene la expiración de 3600 segundos y la comprobación de cuenta en cada petición protegida.

La posibilidad de reseleccionar al mismo técnico después de una retirada D-041 continúa pendiente de definición funcional. No inferir su aprobación a partir de una campaña de pruebas ni extender automáticamente las exclusiones de RN-008.

## Referencias técnicas

- [Prisma 7 — Seeding](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/seeding)
- [Render — Web Services](https://render.com/docs/web-services)
- [Neon — Roles](https://neon.com/docs/manage/roles)
- [Postman — Script execution](https://learning.postman.com/docs/tests-and-scripts/write-scripts/postman-sandbox-reference/pm-execution/)
