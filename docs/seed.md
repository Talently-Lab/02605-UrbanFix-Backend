# Catálogo oficial de barrios, Golden y Volumen

El modo `catalog` carga datos oficiales de referencia y es independiente de los datasets ficticios Golden y Volume. Ningún seed se ejecuta al importar sus módulos, iniciar la API o ejecutar migraciones.

Los fixtures y las guardas versionadas definen los datos y destinos admitidos. Antes de cada operación debe verificarse el entorno efectivo; la documentación de una validación histórica no acredita su estado actual. Las bases locales de referencia conservadas contienen una versión anterior de los teléfonos: consultar [compatibilidad y preservación de fixtures](#compatibilidad-y-preservacion-de-fixtures) antes de considerar una carga.

## Fuente y validación

El CSV es un archivo de referencia proporcionado por el DA. Está versionado en `prisma/data/Barrios.csv`, conservando su nombre y contenido originales. Contiene datos oficiales de referencia, separados de los datasets ficticios.

SHA-256 de los bytes originales: `6c482b90dd3e81f6fb2b13b43f845b661291e9911ee888202167ed8d9f5bfa0e`.

Antes de construir el cliente Prisma se comprueban las columnas `id_barrio, Barrio, id_comuna`, los 48 registros, IDs únicos del 1 al 48, nombres únicos, campos completos y comunas entre 1 y 15. Una huella SHA-256 del contenido canónico verifica también los nombres y sus correspondencias con el archivo aprobado; no alcanza con tener 48 nombres distintos. La huella admite LF o CRLF y los espacios alrededor de los campos. El lector está limitado al formato simple del archivo original, sin campos entrecomillados ni comas internas.

`Barrio` se mapea a `Neighborhood.name` e `id_comuna` a `Neighborhood.comuna` como entero obligatorio. `id_barrio` se valida como parte de la fuente, pero no se persiste. Los UUID nuevos los genera Prisma. Una modificación del catálogo requiere revisar la fuente y su huella; no se actualizan automáticamente.

## Destino y ejecución

El runner exige exactamente `--mode=catalog`, `--mode=golden` o `--mode=volume`. Rechaza argumentos adicionales y el modo all. No lee `.env`, no importa `src/lib/prisma.js` y no usa `DATABASE_URL` como alternativa. Golden y Volumen solo admiten sus respectivos destinos locales o Neon expresamente autorizados, sin cruces entre datasets ni escrituras ficticias sobre los destinos conservados del catálogo.

Para una ejecución local, la variable dedicada `URBANFIX_SEED_DATABASE_URL` debe identificar exactamente uno de estos destinos PostgreSQL. La lista explícita está en `prisma/seed/target.js`; no se permiten combinaciones cruzadas de sus puertos y bases.

| Host        | Puerto  | Base                                  | Uso                                                                                                 |
| ----------- | ------- | ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `127.0.0.1` | `55432` | `urbanfix_s3_test`                    | Destino previo del runner; contiene fixtures de autenticación y queda excluido de esta integración. |
| `127.0.0.1` | `55433` | `urbanfix_seed_test`                  | Integración de catálogo: integridad, rollback y persistencia.                                               |
| `127.0.0.1` | `55433` | `urbanfix_seed_concurrency_test`      | Integración de catálogo: cargas concurrentes.                                                               |
| `127.0.0.1` | `55434` | `urbanfix_seed_cp21_test`             | Integración de catálogo y comunas: integridad, discrepancias, rollback y persistencia.                              |
| `127.0.0.1` | `55434` | `urbanfix_seed_cp21_concurrency_test` | Integración de catálogo y comunas: cargas concurrentes.                                                             |
| `127.0.0.1` | `55434` | `urbanfix_seed_cp3_golden_test`       | Referencia Golden conservada; no repetir integración sobre esta base poblada.   |
| `127.0.0.1` | `55434` | `urbanfix_seed_cp4_volume_test`       | Referencia Volume conservada; no repetir integración sobre esta base poblada.  |

Para los destinos locales se permiten los protocolos `postgresql` y `postgres` y credenciales locales de prueba. No se admiten otros hosts locales, puertos, bases, parámetros de conexión, fragmentos, rutas alternativas ni espacios. Los destinos remotos se limitan a [Neon con autorización efímera explícita](#prisma-7-y-destinos). `NODE_ENV=production` también se rechaza, pero no es la única protección. Mantener un destino en esta lista no autoriza ejecutar comandos sobre él.

La validación del modo, destino y CSV ocurre antes de cargar Prisma y construir el cliente. Dentro de la transacción, antes de consultar el catálogo, se verifican la base, el esquema `public` y el usuario efectivo contra el destino ya validado.

La base debe estar preparada previamente con las migraciones existentes. El runner no crea bases, contenedores ni tablas y no aplica migraciones. Las integraciones de tests permanecen limitadas a las bases locales admitidas; la autorización Neon del runner no amplía sus destinos. No se deben configurar túneles o redirecciones hacia servicios externos en el puerto permitido: las guardas validan la dirección y la identidad declarada de la base, no la infraestructura detrás del puerto.

Solo después de autorizar la ejecución sobre esa base aislada, configurar `URBANFIX_SEED_DATABASE_URL` mediante el mecanismo local autorizado, sin registrar su valor ni agregar credenciales a Git. Para ejecutar desde la raíz del repositorio:

```powershell
npm.cmd run seed -- --mode=catalog
```

Este comando escribe exclusivamente los barrios faltantes en el destino autorizado. No debe ejecutarse durante una investigación de solo lectura.

## Preservación, transacción y discrepancias

La carga utiliza una transacción `Serializable`, con espera máxima de 5 segundos y duración máxima de 10 segundos. Ejecuta una comprobación de identidad, una lectura de todos los barrios existentes con selección de `id`, `name` y `comuna` y, solo si faltan barrios, un único `createMany` con sus nombres y comunas. No hay consultas por fila ni operaciones de actualización o borrado.

Los nombres y las comunas existentes deben coincidir exactamente con el catálogo oficial. Si hay nombres ajenos, variantes o comunas incorrectas, se aborta antes de insertar; no se renombra, normaliza, corrige, fusiona ni elimina nada. La salida informa `CATALOG_DISCREPANCY` y `unexpectedCount`, sin volcar valores de la base. Su análisis y cualquier corrección requieren una investigación y autorización separadas.

La carga completa y la carga parcial conservan los UUID y las relaciones existentes. La segunda ejecución no inserta ni modifica registros. No se usa `skipDuplicates` para ocultar conflictos. Si una ejecución concurrente o un error de base hace fallar la transacción, esta se revierte y el proceso termina con código 1; no hay reintentos automáticos.

La salida de éxito contiene únicamente `mode`, `existing`, `inserted` y `total`. Los errores públicos utilizan `SEED_FAILED`, una razón fija y, para discrepancias, su cantidad. No se imprimen conexiones, credenciales, errores internos, SQL ni stacks. El cliente se desconecta al terminar la operación, incluso cuando falla la transacción.

## Pruebas sin conexión a bases

Los tests usan `node:test`, mocks del cliente y ejecución del entrypoint en un contexto aislado con Prisma y filesystem simulados. Cubren validación del CSV, correspondencias barrio-comuna, destinos, orden de inicialización, lotes, identidad, relaciones, idempotencia, detección de discrepancias, rollback simulado y sanitización de errores.

Para ejecutar la suite segura, preparar un proceso hijo con una lista mínima de variables del sistema, sin conexiones heredadas, variables `PG*`, `NODE_OPTIONS`, `NODE_PATH`, autorizaciones Neon ni overrides de dotenv. Dirigir `DOTENV_CONFIG_PATH` a `os.devNull`, sin leer `.env`. No reutilizar una terminal preparada para migraciones o seeds. Dentro de ese proceso aislado, deshabilitar expresamente las tres familias de integración antes de ejecutar:

```powershell
$env:URBANFIX_RUN_DB_TESTS = '0'
$env:URBANFIX_RUN_SEED_DB_TESTS = '0'
$env:URBANFIX_RUN_S5_DB_TESTS = '0'
npm.cmd test
```

Con esas precondiciones, estos comandos no habilitan conexiones a bases; los casos PostgreSQL quedan omitidos. La suite existente también verifica HTTP en loopback con dependencias simuladas. No inicia el servidor de la aplicación contra una base.

## Integración PostgreSQL

`test/seed.integration.test.js` está deshabilitado por defecto y solo se habilita con `URBANFIX_RUN_SEED_DB_TESTS=1`. Antes de cargar Prisma o construir clientes, `validateSeedIntegrationOptions` exige ambas conexiones dedicadas y admite exclusivamente las siguientes parejas:

| Entorno | `URBANFIX_SEED_DATABASE_URL`              | `URBANFIX_SEED_CONCURRENCY_DATABASE_URL`              |
| ------- | ----------------------------------------- | ----------------------------------------------------- |
| Catálogo | `127.0.0.1:55433/urbanfix_seed_test`      | `127.0.0.1:55433/urbanfix_seed_concurrency_test`      |
| Catálogo y comunas | `127.0.0.1:55434/urbanfix_seed_cp21_test` | `127.0.0.1:55434/urbanfix_seed_cp21_concurrency_test` |

La integración rechaza `urbanfix_s3_test`, las combinaciones cruzadas entre entornos, el intercambio de bases y el uso de una misma base para ambos propósitos. No utiliza `DATABASE_URL` ni carga `.env`.

Requiere las migraciones de la revisión utilizada aplicadas y verificadas en el destino y Prisma Client sincronizado con el esquema vigente. Ambas bases deben estar inicialmente vacías de registros de negocio. La suite comprueba explícitamente la ausencia de barrios y usuarios; durante la preparación del entorno se verifica además que las siete tablas de negocio estén vacías.

Si encuentra fixtures, falla sin limpiarlos. No ejecutar otras cargas o suites en paralelo sobre estas bases.

No ejecutar la suite sobre bases conservadas ni reutilizar sus datos. Las parejas corresponden a listas explícitas de la guarda, no a una comprobación de disponibilidad: si el puerto o el recurso está ocupado, detenerse sin reemplazarlo ni ampliar los destinos permitidos.

La suite comprueba:

1. Integridad referencial, discrepancias de nombres y comunas, y rollback después de un INSERT: mantienen las comprobaciones complementarias con transacciones revertidas.

2. Concurrencia: dos clientes ejecutan `seedCatalog` simultáneamente, con transacciones independientes. Debe confirmarse al menos una carga y el catálogo final debe contener exactamente las 48 correspondencias oficiales barrio-comuna con UUID únicos. Puede que ambas cargas confirmen; también se admite un conflicto `P2034` o un `P2002` que identifique específicamente la unicidad de `Neighborhood.name`. Cualquier otro error se propaga. No se reintenta ninguna carga ni se exige que el scheduler produzca un conflicto en todas las ejecuciones.

3. Persistencia: se confirman primero un barrio y sus fixtures relacionados. La primera carga confirma los 47 barrios restantes. Otro cliente lee los registros ya confirmados. La segunda carga usa otra transacción efectiva y debe insertar cero filas. Se comparan todos los registros de usuarios, perfiles, especialidades, coberturas, solicitudes, ofertas y barrios, incluidos UUID y fechas.

Los dos últimos casos conservan sus commits para inspección. Por eso usan bases distintas: la prueba concurrente necesita comenzar vacía sin borrar lo confirmado por persistencia. Para repetir la suite se requiere un entorno desechable nuevo; no hay `deleteMany`, `TRUNCATE`, reset ni limpieza automática de filas.

### Preparación y verificación de un entorno desechable

La preparación y las pruebas PostgreSQL requieren autorización específica; no forman parte de la suite segura. Utilizar un entorno nuevo y vacío compatible con las guardas. No recrear las bases históricas, reemplazar contenedores existentes ni ejecutar integraciones que requieren bases vacías sobre las referencias conservadas.

1. Comprobar Docker local en modo Linux, contexto y endpoint efectivos, imagen local, recursos y disponibilidad del nombre y puerto. No cambiar contextos automáticamente ni usar un daemon TCP remoto. Una imagen ausente requiere autorizar su descarga por separado.
2. Confirmar la pareja exacta de bases y puertos admitida por `validateSeedIntegrationOptions`. Registrar la identidad de la imagen y del contenedor y las propiedades de aislamiento. La preparación temporal usa la imagen local `postgres:18`, loopback, 1 CPU, 512 MiB y `tmpfs` de 256 MiB, sin directorios del host ni volúmenes persistentes.
3. En PostgreSQL 18, montar `/var/lib/postgresql` y fijar `PGDATA=/var/lib/postgresql/18/docker`; el layout anterior `/var/lib/postgresql/data` no corresponde a esta imagen. Comprobar el montaje efectivo con `findmnt` o `/proc/self/mountinfo`, y la coincidencia de `PGDATA` con `SHOW data_directory`. Una entrada ausente en `.Mounts` no demuestra por sí sola que falle un montaje `tmpfs`.
4. Generar una contraseña local aleatoria en memoria, sin imprimirla, persistirla ni reutilizar credenciales reales. Suministrarla al proceso hijo mediante `POSTGRES_PASSWORD`, con `--env POSTGRES_PASSWORD` literal, sin expandirla en argumentos. El acceso administrativo a Docker permite leer la configuración de inicialización: tratarlo como acceso a las credenciales.
5. Comprobar aislamiento y disponibilidad con `pg_isready` antes de continuar. Crear solo las bases autorizadas con su propietario y plantilla verificados. Ante cualquier discrepancia, detenerse; no adaptar rutas, reutilizar recursos ni reintentar automáticamente.
6. Capturar snapshots de solo lectura de datos, estructura e historial de los recursos que deban conservarse antes de escribir, mantenerlos en memoria y compararlos al finalizar. No exponer datos ni credenciales. Las siete tablas de negocio deben estar vacías cuando la suite lo exige: `User`, `Technician`, `TechnicianSpecialty`, `Neighborhood`, `TechnicianNeighborhood`, `ServiceRequest` y `ServiceOffer`.
7. Cerrar conexiones y retirar referencias a credenciales, snapshots y variables temporales mediante `finally`, incluso ante errores de preparación. La limpieza del proceso no autoriza detener contenedores ni eliminar bases.

Los recursos temporales con `--rm` y `tmpfs` pierden sus datos al detenerse. No utilizarlos para referencias que deban persistir. Las cinco bases históricas de catálogo y autenticación ya no están disponibles y sus snapshots de datos, estructura e historial no pueden reconstruirse ni compararse; esto no acredita su preservación actual.

### Migraciones y ejecución aislada

Usar el CLI local de Prisma, sin `npx`, instalaciones ni descargas implícitas. Verificar que el CLI y el motor local estén disponibles y sean compatibles. La configuración importa `dotenv/config`: proporcionar `DATABASE_URL` no impide por sí solo leer `.env`. El proceso hijo debe recibir únicamente su conexión explícita y una lista mínima de variables del sistema, con `DOTENV_CONFIG_PATH` dirigido a `os.devNull`, salida informativa deshabilitada y sin heredar otras conexiones, proxies, variables `PG*`, `NODE_OPTIONS` o `NODE_PATH`. No leer ni sobrescribir la conexión de la terminal principal.

Validar previamente las conexiones con las guardas existentes; estas no protegen el CLI de migraciones ni acreditan la infraestructura detrás de un puerto. No configurar túneles o redirecciones a servicios externos. Aplicar únicamente las migraciones autorizadas mediante `migrate deploy --config=prisma7.config.ts`, seguido de `migrate status --config=prisma7.config.ts`, de forma independiente para cada base; no aplicar archivos SQL directamente. Consultar [preparación y rollback de la migración de historial](deployment.md#preparacion-y-rollback-de-la-migracion-de-historial).

El despliegue no es atómico entre bases ni entre todas las migraciones. Ante un fallo, conservar el entorno e investigar, sin `migrate reset`, `migrate resolve` ni reintentos automáticos. Verificar los nombres y checksums de las migraciones de la revisión utilizada contra `_prisma_migrations`: finalización, ausencia de rollback y pasos aplicados; detectar filas adicionales o fallidas. No sustituye una auditoría de drift. Prisma Client debe estar previamente generado y sincronizado con `schema.prisma`, incluidas `Neighborhood.comuna` y las columnas de historial de ofertas. La presencia de archivos versionados no demuestra su aplicación en el destino.

Antes de la integración, comprobar las precondiciones de tablas vacías; no cargar un seed previo ni limpiar registros para satisfacerlas. Preparar un proceso hijo con entorno mínimo y las dos conexiones dedicadas validadas, `URBANFIX_RUN_SEED_DB_TESTS=1`, `URBANFIX_RUN_DB_TESTS=0` y `URBANFIX_RUN_S5_DB_TESTS=0`. Mantener npm offline, sin update notifier, logs persistidos, audit ni fund durante una campaña aislada.

```text
npm.cmd run test:seed:integration
```

Este comando conecta y escribe, incluidos commits efectivos. En Windows se utiliza `npm.cmd` sin modificar la política de ejecución de PowerShell. El descarte de un entorno desechable requiere autorización específica posterior y comprobación de identidad; no debe afectar recursos conservados ni ejecutarse si se necesitan sus resultados o investigar un fallo.

## Golden

### Contrato y datos

Fuente funcional: `UrbanFix_-_Escenarios_de_datos_ficticios_para_mtricas_y_Data_QA_Seed_v1.md` del DA, contrastada con la matriz de reglas aprobadas, el catálogo v0.5, las decisiones posteriores y QA V3. La matriz y las decisiones confirmadas tienen prioridad sobre propuestas o texto desactualizado de los demás documentos.

`prisma/data/golden.js` define 17 usuarios (A1, C1–C7 y T1–T9), 9 perfiles técnicos, 13 especialidades, 19 coberturas, 18 solicitudes (G01–G18) y 20 ofertas (O01–O20). Los UUID son explícitos y estables. Los sufijos numéricos de los UUID de solicitudes y ofertas corresponden a sus códigos G/O. El total insertable es 96 registros en seis tablas; el catálogo de 48 barrios permanece independiente.

La referencia fija es `R = 2026-12-07T15:00:00.000Z`. Golden usa fechas absolutas UTC con milisegundos, incluido `updatedAt`, sin depender del reloj de ejecución. Las fechas futuras respecto de R están prohibidas para hechos ocurridos; `expiresAt` es un plazo y puede ser posterior: O14 vence el 08/12 a las 10:00 UTC. Las consultas de comprobación usan R en lugar de NOW(); no se modifica el reloj de la aplicación. Volume utiliza una referencia temporal explícita independiente, descrita en su sección.

C7 y T9 tienen `isTestUser=true`; los otros 15 usuarios simulan tráfico real y tienen `false`. G18/O20 se persisten, pero se excluyen de los resultados analíticos de datos limpios, que conservan las 17 solicitudes y 19 ofertas originales. ADMIN mantiene teléfono nulo; CLIENT y TECHNICIAN tienen teléfono obligatorio. La indicación antigua de teléfono nulo para TECHNICIAN en Seed v1 y QA V3 no se aplica.

Los emails ficticios usan exclusivamente `urbanfix.golden.<código>@example.com`, sin ocupar los emails reservados en los casos QA. Las contraseñas son únicamente de prueba local: `UrbanFixGolden2026!`, almacenada como hash bcrypt de costo 10 reproducible, sin contraseñas en claro en las tablas ni en las salidas. `lastLoginAt` queda nulo. Las direcciones, teléfonos y matrículas son ficticios. T6–T8 reciben una cobertura auxiliar en Palermo para completar sus perfiles; sus estados no operativos se conservan, sin cambiar los resultados DA.

### Resultados de referencia y diferencias documentales

Se conservan las dos variantes explícitas de moderación de Seed v1, sin aprobar una definición de indicador por implementar el seed:

| Comprobación   | Con exclusión de moderación | Sin exclusión |
| -------------- | --------------------------- | ------------- |
| Cohorte madura | 13                          | 14            |
| KPI 1          | 76,92 %                     | 71,43 %       |
| Liquidez 2 h   | 30,77 %                     | 28,57 %       |
| Liquidez 24 h  | 69,23 %                     | 64,29 %       |

En la variante con exclusión, las aceptaciones son 10/13 y las aceptaciones hasta 2 h y 24 h son 4/13 y 9/13. Sin exclusión, son 10/14, 4/14 y 9/14, respectivamente.

La mediana es 150,5 minutos y el P90, 1451,1 minutos. La demanda reciente es 15, los técnicos activos del resultado DA son 5 y el ratio es 3,00. La tabla DA de respuesta de ofertas se conserva como 10 ACCEPTED de 13 ofertas elegibles, 76,92 %. Los tests verifican también los desgloses de demanda por categoría, barrio, horario y estado de Semana 5, sin agregar consultas productivas ni modificar indicadores.

Seed v1 presenta una contradicción en KPI 3: su tabla de resultados cuenta a T4 por el rechazo O06 y espera cinco técnicos; una nota final indica contar solo aceptaciones. Los documentos aportados de Métricas Core y Arquitectura son v2, aunque Seed v1 referencia v3. Se preserva expresamente el resultado Golden de cinco técnicos y no se adopta la consulta antigua ni se resuelve la definición productiva. G16 permanece en el dataset para verificar ambas variantes de moderación.

F01–F12 de Semana 5 son una propuesta de telemetría con captura pendiente, fuera de este seed transaccional. No se agregan AnalyticsEvent, respondedAt, startedAt ni escenarios de suspensión con trabajos activos.

### Carga y seguridad

El destino local Golden es `127.0.0.1:55434/urbanfix_seed_cp3_golden_test`, con protocolos `postgresql` o `postgres` y conexión dedicada en `URBANFIX_SEED_DATABASE_URL`. También se admite allí `--mode=catalog` exclusivamente para preparar el catálogo independiente. Las integraciones de tests conservan exclusivamente sus destinos locales. El runner normal admite además [Neon con autorización efímera](#prisma-7-y-destinos) para la rama `golden`; rechaza otros destinos, cruces y producción y no utiliza `DATABASE_URL` como fallback. La guarda no autoriza reejecutar cargas sobre referencias conservadas.

Antes de construir Prisma se validan modo, destino, CSV y dataset. La validación Golden comprueba cantidades, identidades, referencias, roles, teléfonos, matrículas, cobertura, estados y coherencia temporal. Comprueba que no haya trabajos superpuestos ni ofertas emitidas durante un trabajo activo y conserva el caso PENDING ya vencido O11. La ausencia de startedAt impide reconstruir el instante de inicio de trabajos; no se inventa ese hecho.

`prisma/seed/golden.js` utiliza una transacción `Serializable` con espera máxima de 5 segundos y duración máxima de 10 segundos. Verifica la identidad exacta de la base y el esquema public, lee y verifica los 48 barrios oficiales, y resuelve sus UUID existentes. Después realiza una lectura por cada una de las seis tablas y prepara todos los lotes antes de escribir. Inserta usuarios, técnicos, especialidades, coberturas, solicitudes y ofertas, en ese orden, con hasta un `createMany` por tabla. No hay consultas por registro, actualizaciones, borrados, `skipDuplicates` ni reintentos automáticos.

Una carga parcial compatible inserta solo los faltantes. Los registros ya presentes deben coincidir en todos los campos persistidos; una colisión de UUID, email sin distinguir mayúsculas, perfil técnico o clave compuesta aborta sin modificar datos. No se adopta una identidad diferente por coincidir el email. Los registros ajenos se conservan. Una segunda carga informa `existing=96`, `inserted=0`, `total=96`, sin ejecutar INSERT. La salida contiene solo modo y cantidades; los fallos usan el error público sanitizado del runner.

Solo después de autorizar y verificar el entorno aislado correspondiente:

```text
npm.cmd run seed -- --mode=golden
```

Este comando no crea infraestructura, aplica migraciones ni carga el catálogo automáticamente. No ejecutar datasets ficticios en producción.

### Verificación

Los tests con `node:test` y mocks cubren el contrato DA, sus resultados con R fijo, guardas, lotes, cargas parciales, colisiones, preservación de identidades y datos ajenos, idempotencia y rollback simulado ante fallos en cada tabla o en el commit. Esa cobertura no sustituye una ejecución PostgreSQL.

La integración PostgreSQL está en `test/seed.golden.integration.test.js`. Su comando específico es:

```text
npm.cmd run test:seed:golden:integration
```

Requiere `URBANFIX_RUN_SEED_DB_TESTS=1`, la conexión dedicada al destino Golden, las migraciones de la revisión utilizada aplicadas y verificadas, Prisma Client sincronizado, catálogo oficial completo y las seis tablas ficticias inicialmente vacías. Valida la guarda antes de construir clientes. Comprueba rollback real, conservación de un usuario ajeno, rechazo de colisiones, concurrencia, persistencia con commits independientes, comparación completa de registros y comprobaciones SQL de cohortes y percentiles. El clasificador admite `P2034` por serialización. También admite `P2002` únicamente para el modelo `User`, cuando `target` identifica solo `id` o `email`, o el adaptador informa `UniqueConstraintViolation` sobre `User_pkey` o `User_email_key`. Exige metadatos reconocidos y coherentes; rechaza modelos distintos, restricciones desconocidas, metadatos ausentes o contradictorios y otros códigos. El diagnóstico emite solo código y restricción normalizados, sin mensajes, stack ni datos recibidos. No hay reintentos.

## Dataset Volumen

### Referencia y contrato reproducible

La fuente es la sección Dataset 2 de Seed v1 del DA, con las reglas aprobadas y las decisiones posteriores. La coherencia referencial y temporal, disponibilidad histórica, especialidades, matrículas, cobertura y autorizaciones son obligatorias. Los porcentajes del DA son objetivos orientativos; no se alteran reglas ni definiciones de indicadores para alcanzarlos.

`prisma/data/volume.js` genera 62 usuarios (45 CLIENT, 15 TECHNICIAN y 2 ADMIN), 15 perfiles, 43 especialidades, 135 coberturas, 200 solicitudes y 240 ofertas. Son 695 registros persistibles en seis tablas; los 48 barrios oficiales son una precondición independiente. Los técnicos incluyen 11 APPROVED/ACTIVE, 2 PENDING/ACTIVE, 1 REJECTED/ACTIVE y 1 APPROVED/SUSPENDED sin ofertas ni trabajos. Hay siete clientes sin solicitudes y 38 con actividad, incluidos los dos clientes de prueba.

La variable dedicada `URBANFIX_SEED_REFERENCE_TIME` es obligatoria para Volumen. Debe ser un instante ISO UTC canónico con milisegundos que corresponda a lunes 00:00 de Buenos Aires (03:00 UTC), por ejemplo `2026-12-07T03:00:00.000Z`. No se toma NOW(), Date.now() ni una referencia implícita. Esta alineación permite cinco semanas completas: 25, 35, 45, 55 y 40 solicitudes, desde D−35 días hasta D−1 hora, con cortes de lunes en Argentina. Los usuarios se crean entre D−42 y D−1 días.

La misma D produce exactamente los mismos UUID, relaciones, fechas, hashes y distribuciones. Cambiar D una semana desplaza las fechas siete días y conserva las identidades; no autoriza reanclar filas existentes: la carga detecta las diferencias y aborta. Una nueva referencia necesita una base nueva autorizada. Se usa un mezclado determinista con semilla fija y una agenda conservadora por técnico. Si no hay capacidad, se desplaza la creación dentro del horario permitido y de la misma semana; las ofertas abiertas reservan capacidad hasta su resolución o vencimiento. T10 participa en los ocho escenarios controlados de liberación por D-029 y luego vuelve al conjunto de asignación general. No hay reintentos de transacciones.

Una calibración final determinista adelanta exactamente nueve aceptaciones de solicitudes maduras limpias COMPLETED, con una sola oferta inicial, a createdAt + 2 h. Se contabiliza el límite mediante <= 2 h, conforme a DA. Conserva las finalizaciones y updatedAt. También define diez rechazos en solicitudes PENDING sin reoferta que antes representaban vencimientos. Las fechas de creación y expiresAt permanecen intactas, con vigencia de 24 h; el ajuste se realiza sobre el fixture antes de persistir, sin modificar ofertas vencidas en la base. El modelo no tiene respondedAt: los tests comprueban un instante posible de rechazo un minuto después de crear la oferta, anterior a su vencimiento y sin trabajo activo. La agenda conservadora original se mantiene, sin introducir dispensas de disponibilidad. Una huella de regresión verifica que el resto de los campos no cambie.

Las tres cuentas de prueba son C44, C45 y T11 de Volumen. Están incluidas en las cantidades anteriores y tienen `isTestUser=true`; las demás tienen `false`. Las diez solicitudes de C44/C45 se dirigen exclusivamente a T11 y están incluidas en las 200. Al excluirlas quedan 190 solicitudes y 230 ofertas. Los emails usan `urbanfix.volume.<código>@example.com`, separados de Golden y de los emails QA reservados. Todos los clientes y técnicos tienen teléfono; ADMIN conserva null. La contraseña pública de prueba local es `UrbanFixVolume2026!`, persistida únicamente como hash bcrypt reproducible de costo 10. No reutilizar estas credenciales fuera del entorno ficticio aislado.

### Distribuciones obtenidas y denominadores

Estos resultados describen el fixture para cualquier D admitida, no crean consultas productivas ni resuelven indicadores pendientes. Para las tasas de madurez se usan las solicitudes de los 35 días con createdAt < D−24 h, excluyendo clientes de prueba, sin excluir moderaciones: n = 188. No es la cohorte de ocho días de los KPIs de Golden. Si se aplica además la variante de exclusión de moderación, la población baja a 183; se conservan ambos tratamientos sin elegir una definición productiva.

| Distribución                                   | Resultado y denominador         | Objetivo DA y desviación                                      |
| ---------------------------------------------- | ------------------------------- | ------------------------------------------------------------- |
| Solicitudes por semana                         | 25/35/45/55/40; total 200       | Coincide con la propuesta                                     |
| Aceptadas alguna vez, maduras limpias          | 137/188 = 72,87 %               | 70–75 %; dentro del rango                                     |
| Aceptadas en hasta 2 h, maduras limpias        | 57/188 = 30,32 %                | 30–40 %; dentro del rango                                     |
| Aceptadas en hasta 24 h, maduras limpias       | 121/188 = 64,36 %               | 60–70 %; dentro del rango                                     |
| Mediana de espera de aceptadas maduras limpias | 150 minutos; n = 137 aceptadas  | Cerca de 2,5 h; coincide                                      |
| Canceladas antes de aceptar, maduras limpias   | 25/188 = 13,30 %                | Cerca de 10 %; +3,30 puntos                                   |
| Autor de esas 25 cancelaciones                 | 20 CLIENT y 5 ADMIN: 80/20 %    | Coincide; cumple al menos cinco de Admin                      |
| Canceladas tras aceptar, maduras limpias       | 6/188 = 3,19 %, todas por Admin | Cerca de 3 %; +0,19 puntos                                    |
| PENDING sin asignación y con más de 24 h       | 26/188 = 13,83 %                | Cerca de 15 %; −1,17 puntos                                   |
| Solicitudes maduras limpias con reoferta       | 40/188 = 21,28 %                | Cerca de 20 %; +1,28 puntos; sobre total bruto: 40/200 = 20 % |
| Ofertas rechazadas limpias                     | 35/230 = 15,22 %                | Cerca de 15 %; +0,22 puntos                                   |
| Ofertas efectivamente vencidas limpias         | 23/230 = 10,00 %                | Cerca de 10 %; coincide                                       |
| PENDING guardadas pero ya vencidas             | 4 ofertas                       | Objetivo 3–5; dentro del rango                                |
| Creaciones de lunes a viernes                  | 171/200 = 85,50 %               | Mayor carga en días hábiles; sin porcentaje obligatorio       |

Categorías sobre 200 solicitudes brutas: PLUMBING 70 (35 %), ELECTRICITY 50 (25 %), LOCKSMITH 30 (15 %), GAS 30 (15 %) y MASONRY 20 (10 %), sin desviación. Sobre 190 solicitudes limpias son 69, 46, 28, 28 y 19 respectivamente: 36,32 %, 24,21 %, 14,74 %, 14,74 % y 10,00 %. Horarios preferidos brutos: ANY 100/200 (50 %), MORNING 60/200 (30 %), AFTERNOON 40/200 (20 %), sin desviación; limpios: 97/190 (51,05 %), 56/190 (29,47 %) y 37/190 (19,47 %).

Se usan nueve barrios de nueve comunas. Palermo/Caballito/Almagro concentran 100/200 solicitudes (50 %). Todas las creaciones ocurren entre 08:00 y antes de 22:00 de Buenos Aires. Los trabajos completados duran entre 2 h y 25 h 59 min desde acceptedAt, dentro del rango orientativo de 2–48 h; no se fuerza una distribución log-normal exacta.

Estados finales brutos: 138 COMPLETED, 31 CANCELLED, 28 PENDING, 1 ACCEPTED y 2 IN_PROGRESS. En datos limpios: 129 COMPLETED, 31 CANCELLED, 28 PENDING, 1 ACCEPTED y 1 IN_PROGRESS. Las 240 ofertas guardadas son 147 ACCEPTED, 35 REJECTED, 19 EXPIRED, 25 CANCELLED, 8 RELEASED y 6 PENDING. Al excluir prueba, solo cambia ACCEPTED a 137 y el total a 230. Cuatro de las seis PENDING están vencidas en D: el estado efectivo es 23 EXPIRED y dos PENDING vigentes. Sobre las 240 ofertas brutas, los rechazos son 14,58 % y los vencimientos efectivos 9,58 %. Hay 40 reofertas, siempre a un técnico diferente.

`cancellationOrigins` documenta 25 cancelaciones desde PENDING, cuatro desde ACCEPTED y dos excepcionales desde IN_PROGRESS por Admin. Es metadato del escenario y no se persiste: el modelo no registra startedAt ni el estado anterior a la cancelación. No se agrega ese campo ni se afirma poder reconstruir el inicio desde PostgreSQL. Las fechas de aceptación y la asignación se conservan al cancelar después de aceptar.

### Carga, seguridad y ejecución

El modo es `--mode=volume`; su destino local es `127.0.0.1:55434/urbanfix_seed_cp4_volume_test`. Admite preparar allí el catálogo mediante `--mode=catalog`. Las integraciones de tests solo admiten ese destino local. El runner normal admite además [Neon con autorización efímera](#prisma-7-y-destinos) para `preproduction`, sin habilitar Golden, QA, producción ni otros destinos. No hay fallback a `DATABASE_URL`; la guarda no autoriza reejecutar cargas sobre referencias conservadas.

El runner valida referencia, destino, CSV y dataset antes de construir Prisma. `prisma/seed/volume.js` verifica de nuevo la identidad exacta y el esquema public dentro de una transacción Serializable (maxWait 5 s, timeout 10 s). Lee el catálogo y las seis tablas por lotes, verifica todos los registros presentes antes de insertar y resuelve los UUID de barrio existentes. Ejecuta hasta seis createMany en orden referencial. No hay N+1, actualizaciones, borrados, skipDuplicates, adopción de UUID ajenos ni reintentos. Las colisiones se comprueban por UUID, email insensible a mayúsculas, usuario del perfil y claves compuestas. Cargas parciales compatibles insertan solo faltantes; una segunda carga conserva todos los campos y devuelve existing=695, inserted=0, total=695. El runner desconecta también ante fallos y conserva la salida pública sanitizada.

Solo tras autorizar y verificar el destino, configurar la conexión dedicada sin imprimirla y proporcionar D explícitamente:

```powershell
$env:URBANFIX_SEED_REFERENCE_TIME = '2026-12-07T03:00:00.000Z'
npm.cmd run seed -- --mode=volume
```

Este comando no crea bases ni tablas, no aplica migraciones y no carga el catálogo automáticamente. Golden no se modifica ni se mezcla con Volumen. El dataset no incorpora F01–F12 ni telemetría y no acredita por sí solo cobertura de funcionalidades de la API. No ejecutar datasets ficticios en producción.

### Verificación

Las pruebas con mocks comprueban referencia explícita, reproducción/desplazamiento, cantidades y flags, resultados descriptivos, integridad referencial/temporal, disponibilidad histórica, liberaciones, colisiones, cargas parciales, preservación, rollback por cada tabla o commit, idempotencia y ausencia de N+1. No equivalen a una validación PostgreSQL.

`test/seed.volume.integration.test.js` requiere `URBANFIX_RUN_SEED_DB_TESTS=1`, conexión exclusiva, D explícita, las migraciones de la revisión utilizada aplicadas y verificadas, Prisma Client sincronizado, catálogo oficial completo y seis tablas ficticias vacías. Comprueba rollback real, preservación de un usuario ajeno, colisiones, primera carga con commit, segunda transacción independiente, rechazo de otra D y verificaciones SQL de flags, elegibilidad, solapamientos y vigencias. Conserva los commits para inspección; no borra ni limpia registros.

```text
npm.cmd run test:seed:volume:integration
```

## Recursos locales de referencia y preservación

Las referencias locales Golden y Volume se documentaron en `urbanfix-cp5-seed-postgres`, volumen `urbanfix-cp5-seed-pgdata`, contexto `desktop-linux`, con publicación exclusiva en `127.0.0.1:55434` y usuario `urbanfix_cp21`. La configuración registrada utiliza PostgreSQL `18.6 (Debian 18.6-1.pgdg13+2)`, imagen `sha256:edb0c08dc33befd0262ab3b5cf1c4f3f8cfd8b09e88c05b45adee29d6761ddb6`, 1 CPU, 512 MiB, `AutoRemove=false`, `restart=no` y un único volumen en `/var/lib/postgresql`, con datos en `/var/lib/postgresql/18/docker`. Verificar identidad y estado efectivo antes de operar; esta descripción no es un inventario actual.

Conservar el contenedor, el volumen y ambas bases sin modificaciones automáticas. Su retención no autoriza nuevas cargas, migraciones ni limpieza; cualquier eliminación requiere evaluar respaldo y necesidad de conservación y obtener autorización específica. No recrear recursos históricos ni ejecutar suites que requieren bases vacías sobre estas bases pobladas. El entorno de integración funcional del Backend es [otro recurso independiente](deployment.md#entorno-local-persistente-de-integracion).

Para detener y volver a iniciar el mismo recurso, únicamente cuando se autorice su mantenimiento:

```powershell
docker --context desktop-linux stop urbanfix-cp5-seed-postgres
docker --context desktop-linux start urbanfix-cp5-seed-postgres
docker --context desktop-linux exec urbanfix-cp5-seed-postgres pg_isready --username=urbanfix_cp21 --dbname=postgres
```

`stop` detiene PostgreSQL; `start` reutiliza el contenedor y su volumen. Con `restart=no`, después de un apagado se requiere inicio explícito. El volumen no sustituye un backup. Las credenciales locales aleatorias se manejan solo en memoria mediante procesos hijos aislados; Docker conserva la variable de inicialización y permite leerla a quien tenga acceso administrativo. No imprimirla ni incluirla en argumentos, archivos o logs; cerrar conexiones y retirar referencias temporales mediante `finally`.

### Alcance de la evidencia PostgreSQL

Las integraciones históricas de Golden y Volume comprobaron persistencia, preservación de registros ajenos, colisiones, rollback real, contenido exacto e idempotencia mediante conexiones independientes. Las verificaciones de lectura utilizaron `default_transaction_read_only=on` y `REPEATABLE READ READ ONLY`. La tabla siguiente permite contrastar los conteos de referencia; no certifican el estado actual de una base.

La concurrencia Golden produjo `P2034` sin reintentos; `P2002` se cubrió con errores simulados del clasificador, no se observó en aquella ejecución PostgreSQL. Volume comprobó además el rechazo de otra referencia temporal sin modificar datos y verificaciones SQL de elegibilidad, disponibilidad histórica sin solapamientos y vigencia de ofertas. La comparación exacta y la suma de inserciones permanecen como aserciones, no se sustituyen por tolerar conflictos.

Esas ejecuciones utilizaron las cinco migraciones entonces versionadas y la versión anterior de teléfonos. No acreditan una nueva campaña con el esquema y los fixtures vigentes. Los snapshots históricos de las bases temporales anteriores no están disponibles para comparación; no presentar esa limitación como una validación aprobada.

| Tabla o población                              |                              Golden |                               Volumen |
| ---------------------------------------------- | ----------------------------------: | ------------------------------------: |
| User                                           | 17: 7 CLIENT, 9 TECHNICIAN, 1 ADMIN | 62: 45 CLIENT, 15 TECHNICIAN, 2 ADMIN |
| Technician                                     |                                   9 |                                    15 |
| TechnicianSpecialty                            |                                  13 |                                    43 |
| TechnicianNeighborhood                         |                                  19 |                                   135 |
| ServiceRequest                                 |                                  18 |                                   200 |
| ServiceOffer                                   |                                  20 |                                   240 |
| Neighborhood, independiente del total ficticio |                                  48 |                                    48 |
| Solicitudes / ofertas limpias                  |                             17 / 19 |                             190 / 230 |

Las cuentas de prueba de referencia son Golden C7/T9 y Volume C44/C45/T11. Las distribuciones brutas y limpias, variantes de moderación, cohortes y métricas de contraste están definidas en las secciones de cada dataset. No se elige una definición productiva distinta a partir de estas verificaciones.

## Compatibilidad y preservación de fixtures

### Teléfonos y preservación determinista

La adecuación de teléfonos de Golden comprende sus 16 teléfonos no nulos del prefijo sintético `+549110000` a `+549116400`; la de Volume comprende sus 60 teléfonos no nulos de `+549110001` a `+549116401`. Se conservan los sufijos deterministas y los tres ADMIN con null. No se modifica ningún otro campo, incluidos IDs, relaciones, hashes, cantidades, fechas, estados o referencias temporales. Los números tienen estructura válida, sin garantía de línea existente o rango reservado; no deben usarse para comunicaciones reales.

`src/validators/phone.validator.js` centraliza la validación usada por registro, PATCH de perfil y ambos validadores de seed. `src/data/argentina-area-codes.json` contiene los 300 indicativos del archivo XLS oficial de ENACOM, la URL fuente y el SHA-256 de los bytes consultados. Se reconoce primero el indicativo coincidente más largo; el abonado comienza de 2 a 9. No se normalizan entradas ni se consultan servicios externos durante la validación.

Las huellas de regresión de esa adecuación excluyen únicamente `User.phone` de la proyección de referencia; permiten detectar cambios ajenos al ajuste de teléfonos:

| Dataset | SHA-256 sin `User.phone`                                           |
| ------- | ------------------------------------------------------------------ |
| Golden  | `499e475baefc5259fd1ff227d5db35a5bdfb72282747adfb7782abbdd0c3b64a` |
| Volume  | `25c0ac412b8a3dd2fe355c0bb967c4c8de1cfb9529f0bb69af667ea8f8c4487d` |

Las bases locales de referencia conservadas contienen la versión anterior de teléfonos. Los loaders rechazan discrepancias con los fixtures vigentes: no reejecutarlos allí, ni actualizar, recrear o limpiar automáticamente esas bases. Los cambios de esquema, incluidos los timestamps de historial de ofertas, requieren evaluar por separado compatibilidad, preflight, permisos y efectos sobre las métricas según [mantenimiento del esquema](deployment.md#mantenimiento-del-esquema). No recalcular resultados ni modificar datos para superar una discrepancia.

### Prisma 7 y destinos

`package.json` declara `seed: node prisma/seed.js` y `prisma7.config.ts` declara `migrations.seed` con el mismo comando. El entrypoint delega al CLI existente de `prisma/seed/run.js`; conserva diagnósticos sanitizados, no duplica la lógica y no se ejecuta al importar. No hay hooks de startup, instalación, migración o deployment para cargar datos.

Las conexiones locales conservan la lista previa y sus puertos; las integraciones de catálogo, Golden y Volume siguen limitadas a sus destinos locales, aun cuando se proporcionen variables de autorización Neon. El runner normal admite Neon únicamente con `URBANFIX_SEED_ALLOW_NEON=1`, `URBANFIX_SEED_DATABASE_URL` dedicada y `URBANFIX_SEED_NEON_AUTHORIZATION` efímera. Esta última vincula proyecto `02605-urbanfix`, rama `golden` o `preproduction`, host exacto, base y usuario. Catálogo está permitido en ambas; Golden solo con autorización de `golden`, Volume solo con autorización de `preproduction`. `production`, combinaciones incorrectas y destinos desconocidos se rechazan.

La conexión exige TLS `sslmode=verify-full`, puerto 5432 explícito o por defecto, sin fragmentos, espacios ni parámetros no enumerados. Opcionalmente admite `channel_binding=require`. No se versionan endpoints privados ni credenciales. Si se proporciona `DATABASE_URL`, debe coincidir exactamente con la conexión dedicada para Neon; no es un fallback. El runner no verifica por sí mismo la rama en el plano de control: esa correspondencia debe comprobarse antes de emitir la autorización efímera.

Dentro de cada transacción se verifican base, esquema `public` y usuario efectivo contra el destino ya validado. No se añaden consultas por fila: se conserva la carga por lotes, sin N+1, sin actualizaciones, borrados ni reintentos. Los modos ficticios siguen exigiendo el catálogo oficial completo y rechazan contenido existente divergente.

Para ejecución, entorno mínimo, migraciones, credenciales en memoria, accesos SQL individuales y verificación remota, seguir [deployment y entrega](deployment.md). Cualquier operación persistente requiere autorización y comprobación del destino efectivo.

## Copia independiente para QA

Golden en la rama `golden` y Volume original en `preproduction` quedan reservados para DA. QA utiliza una copia independiente de Volume en la rama `qa`, con cuatro cuentas adicionales a las tres cuentas de prueba del fixture original. Esto no cambia los fixtures, sus fechas de referencia, sus conteos originales ni las guardas de los seeds: no se habilita `qa` como destino del runner.

El baseline operativo de QA, las siete cuentas y sus finalidades, los accesos, Postman y las condiciones de una única restauración excepcional están documentados en [deployment y acceso a QA](deployment.md#cuentas-y-estado-inicial-de-qa). Ese baseline no es un respaldo permanente y la ventana efectiva de recuperación no fue verificada. Las cuentas creadas por registro público no reciben automáticamente `isTestUser=true` y pueden afectar las métricas de QA. No utilizar los seeds como mecanismo de restauración ni sincronización de esta copia.
