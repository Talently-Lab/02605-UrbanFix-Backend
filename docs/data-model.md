# Modelo de datos — UrbanFix Solutions (v.3)

## Relaciones

**User y Technician:** Relación 1:1 opcional mediante User.technician y Technician.userId (@unique). Permite mantener los datos comunes en User y los específicos del técnico en Technician, evitando duplicaciones.

**Technician.specialties:** Un técnico puede ofrecer varias especialidades mediante TechnicianSpecialty. Cada categoría GAS o ELECTRICITY requiere su matrícula.

**ServiceRequest.clientId:** Relación obligatoria con User. Cada solicitud pertenece a un usuario que debe tener el rol CLIENT. Esta condición se verificará mediante las reglas de autorización de Backend.

**ServiceRequest.technicianId:** Relación opcional con Technician. La solicitud queda PENDING y sin asignación hasta que el técnico destinatario acepta su oferta.

**ServiceRequest.description:** Almacena la descripción del problema proporcionada por el cliente.

**User.createdAt y ServiceRequest.createdAt:** Registran automáticamente la fecha de creación.

**ServiceRequest.updatedAt:** Registra automáticamente la fecha de última actualización.

**Identificadores:** Las entidades User, Technician y ServiceRequest utilizan identificadores únicos UUID.

**Datos de autenticación:** User.passwordHash almacena el hash de la contraseña, evitando guardar contraseñas en texto plano.

## Entidades y propósito

**User:** identidad, rol y estado de cuenta.

**Technician:** perfil técnico y estado de aprobación.

**TechnicianSpecialty:** especialidad y matrícula cuando corresponda.

**Neighborhood:** catálogo oficial de los 48 barrios de CABA y su correspondencia con las 15 comunas.

**TechnicianNeighborhood:** cobertura declarada por el Técnico.

**ServiceRequest:** solicitud, titular, asignación y estado del trabajo.

**ServiceOffer:** destinatario, vigencia y resultado de cada oferta.

## Estadísticas agregadas del panel administrativo

GET /api/admin/stats utiliza únicamente las relaciones existentes de User, Technician, ServiceRequest y ServiceOffer. D-055 define el match por existencia de una oferta ACCEPTED con unassignedAt nulo, sin multiplicar solicitudes por su historial de ofertas. Las aceptaciones desasignadas no cuentan y una nueva aceptación sí cuenta; una cancelación por Admin sigue contando si conserva la oferta aceptada sin desasignar. ServiceRequest.acceptedAt conserva la primera aceptación histórica.

R2 excluye clientes de prueba de las solicitudes, técnicos de prueba de las ofertas consideradas y sus cuentas del widget de técnicos. DQ-09 conserva las solicitudes sin cancelador al excluir únicamente moderación administrativa anterior a la primera aceptación. Una consulta SELECT agregada y parametrizada calcula los tres widgets con un reloj UTC y un snapshot; no añade tablas, vistas, campos, índices ni escrituras. Las cohortes, porcentajes y la respuesta se definen en el bloque 27 del [contrato API](api-contract.md).

Esta definición del Match Rate sustituye la fórmula anterior que contaba cualquier ServiceRequest.acceptedAt no nulo. No cambia el cálculo de Liquidez ni incorpora ServiceOffer.respondedAt, eventos o reportes de Fase 2.

## Campos

phone pertenece a User y es obligatorio en el registro de CLIENT y TECHNICIAN; permanece nulo para ADMIN. La solicitud obtiene el teléfono del cliente mediante su relación con User y el del técnico mediante Technician.user.

D-040. Todos los roles pueden editar su propio nombre mediante PATCH /api/usuarios/me. Solo CLIENT puede editar su teléfono. El teléfono del técnico no es editable en el MVP.

preferredTime es informativo y utiliza ANY por defecto.

`Neighborhood.comuna` es un atributo entero obligatorio (`Int`), con valores entre 1 y 15. Representa la comuna oficial a la que pertenece cada barrio.

La comuna se utiliza para la agrupación geográfica de métricas y reportes (D-038). El usuario selecciona el barrio, no la comuna. Su incorporación no modifica el contrato de API.

Esquema de Prisma: [Esquema de Prisma](https://github.com/Talently-Lab/02605-UrbanFix-Backend/blob/develop/prisma/schema.prisma).

## Claves y relaciones

@id o @@id identifica cada registro.

Las tablas de especialidad y cobertura usan claves compuestas para evitar duplicados.

User.email es único y Technician.userId es único.

User ↔ Technician es 1 a 0..1.

User → ServiceRequest es 1 a muchos para el titular y, por separado, para quien cancela si se guarda.

Technician → ServiceRequest es 1 a muchos con asignación opcional.

Neighborhood → ServiceRequest es 1 a muchos.

ServiceRequest y Technician tienen cada uno una relación 1 a muchos con ServiceOffer.

Technician y Neighborhood se vinculan mediante TechnicianNeighborhood.

TechnicianSpecialty vincula al Técnico con una categoría del enum.

El esquema conserva las acciones referenciales implícitas de Prisma para PostgreSQL. Al borrar un registro referenciado, las relaciones obligatorias aplican Restrict y las opcionales SetNull.

El MVP documenta suspensión de cuentas y cancelación de solicitudes; no define un flujo de borrado físico.

Las operaciones de negocio conservan el historial.

## Estados y fechas

Solicitud: PENDING → ACCEPTED → IN_PROGRESS → COMPLETED. CANCELLED se alcanza desde PENDING por el cliente titular o Admin, desde ACCEPTED por Admin y desde IN_PROGRESS solo por Admin en casos excepcionales (D-025, D-026 y RN-027). Solo el Técnico que aceptó inicia y solo el asignado completa.

Oferta: PENDING hasta que se acepte, rechace o venza. ACCEPTED, REJECTED y EXPIRED conservan el resultado.

RELEASED identifica las ofertas vigentes liberadas al aceptar (D-029) o al suspender al técnico (D-049), y CANCELLED para una oferta abierta invalidada al cancelar la solicitud.

ServiceRequest.createdAt registra la creación.

ServiceOffer.createdAt registra la emisión en la operación que confirma la elección y hace disponible la oferta al destinatario. expiresAt se calcula como ese instante más 24 horas corridas.

Distinguir duración de oferta (24 h corridas desde elección confirmada) y tiempo desde creación hasta aceptación.

Desde expiresAt se trata como EXPIRED aunque aún figure PENDING.

El servidor escribe acceptedAt, completedAt y cancelledAt una sola vez, cuando ocurre el hecho correspondiente. Quedan nulos antes del hecho y se conservan para el historial. updatedAt indica la última modificación.

Conservar acceptedAt al cancelar permite medir aceptación previa. cancelledAt registra cancelaciones autorizadas por CLIENT o ADMIN.

PENDING conserva technicianId nulo.

ServiceOffer.technicianId identifica al destinatario.

Como regla general, Backend asigna ServiceRequest.technicianId al aceptar una oferta y lo conserva tras finalizar o cancelar una solicitud ya aceptada. La excepción es D-041: al suspender al técnico con una solicitud ACCEPTED, esta vuelve a PENDING y technicianId queda en null.

D-041. Al suspender al técnico de una solicitud ACCEPTED, la solicitud vuelve a PENDING y technicianId queda nulo. Si está IN_PROGRESS, Admin debe confirmar la cancelación. Esta regla corresponde a la suspensión y es independiente de la liberación de otras ofertas por aceptación de D-029.

ServiceRequest.acceptedAt conserva la primera aceptación histórica y nunca se sobrescribe ni se elimina al volver a PENDING o aceptar otra oferta. ServiceOffer.acceptedAt registra la aceptación de esa oferta específica. ServiceOffer.unassignedAt registra exclusivamente la retirada de la asignación por D-041; no representa finalización, cancelación ordinaria ni liberación de ofertas pendientes.

La oferta retirada conserva ACCEPTED y sus timestamps. Una nueva selección crea otra oferta. ServiceRequest.technicianId identifica la asignación vigente, mientras que las ofertas aceptadas permiten atribuir cada aceptación histórica a su técnico. ACCEPTED, REJECTED y EXPIRED conservan sus resultados históricos. Los dos nuevos campos son internos y no amplían las respuestas de API.

El modelo conserva el historial requerido por la suspensión, aceptación, rechazo y reselección implementadas; sus condiciones se describen en el [contrato API](api-contract.md). La aplicación de la migración y su verificación requieren autorización y comprobación del entorno de destino. D-054 excluye de la misma solicitud al técnico cuya asignación fue retirada por suspensión, incluso después de reactivarlo. Se identifica por ServiceOffer.status ACCEPTED y unassignedAt no nulo, sin modificar el historial ni agregar campos.

D-049. Al suspender al técnico, sus ofertas pendientes y vigentes pasan a RELEASED y las ya vencidas a EXPIRED. Las solicitudes correspondientes quedan PENDING y sin asignación.

D-052. Al suspender al cliente, sus solicitudes PENDING y ACCEPTED se cancelan. Para las IN_PROGRESS, Admin debe confirmar la cancelación. Se conservan el historial y las fechas de aceptación; se aplican las reglas de cierre de ofertas. S6-04 define confirmInProgressCancellation como booleano estricto opcional en la petición de suspensión. Si existen IN_PROGRESS y no es true, la transacción devuelve 409 sin modificaciones. Con true, cancelación y suspensión son atómicas. No se agrega un campo persistido ni se cambian timestamps de ofertas aceptadas por una cancelación ordinaria.

D-053. La reactivación restablece el acceso según las condiciones vigentes, sin restaurar solicitudes ni ofertas anteriores.

Se almacenan instantes con timestamptz(3). El 3 indica tres decimales de segundo, la misma precisión que usa Date en JavaScript. PostgreSQL conserva el instante y la zona original queda fuera del dato almacenado.

La API devuelve cada fecha como texto ISO 8601 en UTC, por ejemplo 2026-11-06T15:00:00.000Z. La Z indica UTC. Así Backend, Frontend, QA y Datos pueden comparar el mismo instante, y Frontend puede mostrarlo en la hora local que corresponda.

preferredTime conserva MORNING, AFTERNOON o ANY; se muestra al técnico con la descripción y no determina su disponibilidad.

## Integridad y concurrencia

Backend rechaza emails con mayúsculas en registro y login mediante HTTP 400. Frontend puede convertir el valor antes de enviarlo.

La comparación de emails y la unicidad son insensibles a mayúsculas; un duplicado produce HTTP 409. Backend conserva el email aceptado en minúsculas sin convertir el valor recibido.

Para Gas y Electricidad exige matrícula por especialidad desde el registro y la verifica antes de aprobar.

Los barrios pertenecen al catálogo oficial de CABA. Cada barrio tiene un nombre único y una comuna obligatoria entre 1 y 15. El seed valida que cada correspondencia barrio-comuna coincida con el catálogo aprobado.

El registro de un técnico crea la cuenta, el perfil, las especialidades y las relaciones con los barrios en una única transacción. Backend verifica que todos los `neighborhoodIds` existan en el catálogo de CABA. Si un UUID válido no corresponde a un barrio existente, devuelve HTTP 404 y revierte la operación completa.

Índices de oferta: (requestId, technicianId, status) apoya la exclusión por rechazo o vencimiento; (technicianId, status, expiresAt) apoya la consulta de ofertas vigentes y su liberación.

PostgreSQL agrega los índices únicos parciales documentados en Migraciones.

Crear la solicitud y su oferta inicial forma una sola transacción.

La reoferta verifica titularidad, elegibilidad y vigencia; registra EXPIRED si la oferta anterior venció y todavía figura PENDING. D-050. Una oferta RELEASED permite volver a seleccionar al técnico si es elegible y está disponible; se mantienen las exclusiones por rechazo o vencimiento previo (RN-008) y por asignación retirada por suspensión (D-054).

La aceptación verifica estado, vigencia y disponibilidad, asigna el trabajo y libera las demás ofertas vigentes en una transacción.

Crear y aceptar ofertas se coordinan sobre el mismo Técnico para evitar carreras.

La cancelación cambia la solicitud y deja inoperable su oferta abierta en la misma transacción.

Un Técnico tiene como máximo un trabajo en ACCEPTED o IN_PROGRESS.

El Cliente puede tener varias solicitudes activas sin un límite definido para el MVP.

## Datos sensibles

Guardar únicamente el hash de la contraseña en passwordHash. El valor no sale en respuestas.

Guardar street, streetNumber, floor, apartment y directions por separado del barrio. D-043. El técnico asignado accede a la dirección exacta y al teléfono del cliente solo durante ACCEPTED e IN_PROGRESS; quedan excluidos en COMPLETED y CANCELLED. Guardar phone en User, obligatorio en el registro de CLIENT y TECHNICIAN y nulo para ADMIN.

S6-04 autoriza description íntegro en la consulta administrativa, manteniendo excluidos los campos estructurados de dirección y teléfono. El texto libre no se redacta automáticamente y puede contener datos personales introducidos por el cliente; ese riesgo residual está documentado en el contrato. Esta proyección no modifica el modelo almacenado ni las métricas.

El nombre y el teléfono del técnico son visibles para el CLIENT titular únicamente después de que el técnico acepte la solicitud, conforme a RN-015 y RN-032. La búsqueda de técnicos mediante GET /api/tecnicos excluye ambos datos de la respuesta. Esta visibilidad no modifica D-043, que regula el acceso del técnico a los datos del cliente.

La dirección utiliza el formato estructurado del contrato. La API controla los campos que recibe cada rol.

La matrícula se guarda por especialidad.

Admin revisa perfiles manualmente y consulta todas las solicitudes; recibe el barrio y el email de moderación, excluyendo dirección exacta y teléfono (D-032 y D-033).

El acceso de ADMIN a `description` está aprobado con las restricciones y el riesgo residual de texto libre descritos en esta sección y en el [contrato API](api-contract.md).

D-042. La reevaluación de perfiles técnicos y el cambio de una decisión de aprobación o rechazo ya emitida quedan fuera del MVP. Se conserva la evaluación inicial de perfiles PENDING.

Aplicar permisos mínimos de base de datos y separar la cuenta de la aplicación de la cuenta de migraciones.

Excluir de logs y errores contraseñas, hashes, tokens, dirección exacta, matrícula, cuerpos y parámetros SQL.

El error público 500 utiliza RFC 9457, un mensaje genérico y traceId para correlación.

El diagnóstico interno solo conserva datos sanitizados.

## Validaciones y seguridad

Descripción obligatoria de 20 a 500 caracteres. Calle y número obligatorios; el número admite S/N. Piso, departamento e indicaciones son opcionales. Las entradas opcionales omitidas se guardan como null; enviar null, texto vacío o espacios produce HTTP 400.

El teléfono utiliza el número argentino internacional completo, sin separadores ni normalización: fijo `+54` más 10 dígitos nacionales o móvil `+549` más 10 dígitos nacionales. Se comprueba el indicativo oficial ENACOM de 2 a 4 dígitos y el abonado de 6 a 8 dígitos con inicio entre 2 y 9. No se admiten prefijos nacionales `0`/`15`. CLIENT y TECHNICIAN deben informar phone al registrarse; solo CLIENT puede editarlo posteriormente (D-040); ADMIN permanece en null. El formato se valida en Backend mediante el mismo validador que utilizan Golden y Volume. No se comprueba existencia de línea, unicidad ni titularidad. La columna String? y la restricción por rol se conservan: este ajuste no requiere cambios del schema ni migraciones. Ver [contrato API](api-contract.md) y [catálogo ENACOM](https://www.enacom.gob.ar/indicativos-interurbanos_p143).

El JWT dura 1 hora desde el login y devuelve expiresIn 3600.

Backend comprueba el estado actual de la cuenta y los permisos en cada petición protegida. D-051. Una cuenta suspendida no puede iniciar sesión ni acceder a rutas protegidas, incluso con un JWT vigente.

La oferta conserva su plazo independiente de 24 horas.

D-029. Al aceptar una oferta, se liberan inmediatamente las demás ofertas pendientes y vigentes del técnico. Sus solicitudes quedan PENDING, sin técnico asignado. Las ofertas liberadas se registran como RELEASED y las ya vencidas como EXPIRED.

Los reintentos de PATCH autorizados conservan las fechas originales y evitan efectos duplicados.

Los conflictos de estado producen HTTP 409.

La recepción de dos peticiones simultáneas debe mantener una única asignación y un trabajo activo por técnico.

GET /api/tecnicos comprueba que category y neighborhoodId coincidan con requestId cuando este se informa.

El cliente debe ser titular de la solicitud PENDING.

Un perfil técnico ACTIVE puede iniciar sesión y consultar su identidad y aprobación. Para ofertas y trabajos requiere APPROVED.

## Migraciones e índices

Versionar en Git los cambios de estructura y revisar el SQL, las claves, los índices y el impacto sobre datos existentes.

Con Prisma ORM 7, las migraciones pueden generarse mediante `prisma migrate dev` en desarrollo o prepararse manualmente mediante SQL cuando se requieren restricciones específicas o transformaciones de datos existentes.

Utilizar `prisma migrate deploy` para aplicar migraciones previamente revisadas y aprobadas en el entorno autorizado.

`prisma7.config.ts` configura Prisma. La carga inicial del catálogo se ejecuta mediante `npm run seed -- --mode=catalog`, siguiendo las protecciones y condiciones documentadas en [Seed](./seed.md).

Los índices únicos parciales incorporados en las migraciones SQL protegen las reglas cuando hay operaciones simultáneas. Solo puede haber una oferta PENDING y una ACCEPTED no retirada por solicitud, y un solo trabajo activo por técnico. Las aceptaciones históricas retiradas no ocupan el índice de asignación vigente.

Registrar primero como EXPIRED una oferta vencida permite crear otra sin usar la hora actual como condición del índice.

Si dos operaciones simultáneas entran en conflicto, Backend devuelve el error previsto en el contrato y revierte los cambios de la transacción que falló.

```sql

CREATE UNIQUE INDEX "ServiceOffer_one_pending_per_request"
  ON "ServiceOffer" ("requestId") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "ServiceOffer_one_accepted_per_request"
  ON "ServiceOffer" ("requestId") WHERE "status" = 'ACCEPTED' AND "unassignedAt" IS NULL;
CREATE UNIQUE INDEX "ServiceRequest_one_active_per_technician"
  ON "ServiceRequest" ("technicianId")
  WHERE "technicianId" IS NOT NULL
  AND "status" IN ('ACCEPTED', 'IN_PROGRESS');
CREATE UNIQUE INDEX "User_email_case_insensitive"
  ON "User" (lower("email"));
ALTER TABLE "User" ADD CONSTRAINT "User_phone_by_role"
  CHECK (("role" IN ('CLIENT', 'TECHNICIAN') AND "phone" IS NOT NULL
  AND length(trim("phone")) > 0)
  OR ("role" = 'ADMIN' AND "phone" IS NULL));
```

La migración versionada `20261205_preserve_offer_acceptance_history` añade únicamente dos columnas nullable timestamptz(3) a ServiceOffer, comprueba la correspondencia inequívoca con la aceptación anterior y completa acceptedAt sin modificar ServiceRequest. unassignedAt permanece nulo. Los CHECK exigen acceptedAt exclusivamente en ACCEPTED, aceptación desde createdAt inclusive hasta expiresAt exclusive, y retirada únicamente tras una aceptación y en un instante igual o posterior. Las restricciones de oferta pendiente, trabajo activo y claves foráneas se conservan. Su presencia en el repositorio no acredita su aplicación en un entorno: comprobar el historial y los checksums del destino. Ver [preparación y rollback local](deployment.md#preparacion-y-rollback-de-la-migracion-de-historial).

El índice de email garantiza unicidad sin distinguir mayúsculas, incluso ante registros simultáneos. Antes de aplicar las migraciones se revisan posibles duplicados, registros incompatibles y el impacto sobre los datos existentes. Su aplicación en cada entorno requiere autorización.

La migración `20261125_require_technician_phone` incorpora la decisión aprobada para TECHNICIAN. La restricción `User_phone_by_role` exige un teléfono no nulo ni vacío para CLIENT y TECHNICIAN, y nulo para ADMIN. La validación del formato del teléfono corresponde a Backend.

### Integridad de las comunas

La migración `20261126_add_neighborhood_commune` incorpora el atributo `comuna`, completa los registros existentes según el catálogo oficial y conserva sus UUID y relaciones.

La columna es obligatoria (`NOT NULL`) y PostgreSQL garantiza el rango permitido mediante:

```sql

CONSTRAINT "Neighborhood_comuna_range"
CHECK ("comuna" BETWEEN 1 AND 15)
```

Si existe un barrio que no pertenece al catálogo oficial, la migración aborta y revierte la transacción completa.

La correspondencia exacta entre barrio y comuna se verifica adicionalmente durante la ejecución del seed.

## Correspondencia con el embudo de adquisición

El modelo conserva User.createdAt y User.role. Estos campos permiten contar los registros por fecha y por rol CLIENT o TECHNICIAN, de acuerdo con el Mapeo del Embudo de Adquisición.

Los eventos de vistas, intentos y resultados de autenticación corresponden a la definición de telemetría y a su mecanismo de captura. No se incorpora una tabla histórica de logins en el MVP.

**R1 — Último login.** `User.lastLoginAt` es un campo `DateTime?` con precisión de milisegundos y zona horaria. Permanece en `null` hasta el primer login exitoso. En cada autenticación correcta, Backend obtiene el valor anterior para la respuesta de `POST /api/auth/login` y registra la fecha y hora del login actual. Las consultas posteriores a `GET /api/usuarios/me` devuelven el último login registrado. Los intentos fallidos no modifican el campo.

**R2 — Cuentas de prueba.** `User.isTestUser` es un campo `Boolean` con valor predeterminado `false`. Permite identificar cuentas de prueba y excluirlas de las consultas de métricas correspondientes. No puede establecerse ni modificarse desde el registro público. La identificación y administración de cuentas de prueba debe realizarse mediante un mecanismo autorizado. No se requiere registrar eventos adicionales por cada login.

La fecha de creación de la cuenta es el hecho persistido que confirma el registro. El rol se conserva en User.role. Los resultados de login y los errores se comunican mediante las respuestas del contrato API.
