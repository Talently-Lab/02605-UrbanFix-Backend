# Matriz RBAC — UrbanFix Solutions (v.3)

## Matriz de roles y permisos

Permisos mínimos del MVP según RN-016. Cada Sí requiere cuenta activa y las condiciones indicadas. Los catálogos y el registro tienen el acceso público documentado.

| Acción o recurso                                | Cliente | Técnico | Admin | Condición                                                                                                                                                                                                                     |
| ----------------------------------------------- | :-----: | :-----: | :---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registrarse públicamente (C)                    |   Sí    |   Sí    |  No   | Alta pública CLIENT o TECHNICIAN; Admin se crea fuera del registro.                                                                                                                                                           |
| Iniciar sesión y consultar identidad (R)        |   Sí    |   Sí    |  Sí   | Cuenta ACTIVE. Perfil técnico pendiente puede consultar su aprobación. D-051: una cuenta suspendida no puede iniciar sesión ni acceder a rutas protegidas, incluso con JWT vigente.                                           |
| Editar nombre propio (U)                        |   Sí    |   Sí    |  Sí   | D-040. PATCH /api/usuarios/me; únicamente la cuenta propia.                                                                                                                                                                   |
| Editar teléfono propio (U)                      |   Sí    |   No    |  No   | D-040. El teléfono técnico se exige al registrarse y no es editable en el MVP.                                                                                                                                                |
| Ver teléfono del técnico (R)                    |   Sí    |   No    |  No   | Cliente titular, únicamente después de que el técnico acepte la solicitud (RN-015 y RN-032).                                                                                                                                  |
| Consultar catálogos (R)                         |   Sí    |   Sí    |  Sí   | Especialidades y barrios de CABA. Acceso público.                                                                                                                                                                             |
| Crear solicitud y oferta inicial (C)            |   Sí    |   No    |  No   | Solicitud propia; técnico aprobado y disponible; servicio y barrio coinciden.                                                                                                                                                 |
| Consultar solicitudes propias (R)               |   Sí    |   No    |  No   | Solo el cliente titular.                                                                                                                                                                                                      |
| Buscar y elegir técnico (R/C)                   |   Sí    |   No    |  No   | Aprobado y disponible. Con requestId, filtros coinciden con la solicitud propia. La búsqueda no devuelve el nombre ni el teléfono del técnico (RN-015 y RN-032).                                                              |
| Elegir otro técnico (C)                         |   Sí    |   No    |  No   | Solicitud propia PENDING, sin asignación ni oferta vigente. Aplicar RN-008, D-050 y D-054: RELEASED permite reselección si el técnico sigue siendo elegible y disponible, sin levantar exclusiones por rechazo, vencimiento previo o asignación retirada por suspensión. |
| Consultar oferta o trabajo (R)                  |   No    |   Sí    |  No   | Aprobado; destinatario de oferta vigente o técnico asignado.                                                                                                                                                                  |
| Aceptar oferta (U)                              |   No    |   Sí    |  No   | Destinatario aprobado; oferta vigente y sin otro trabajo activo. D-029.                                                                                                                                                       |
| Rechazar oferta (U)                             |   No    |   Sí    |  No   | Destinatario aprobado; oferta vigente y sin trabajo activo, según RN-016.                                                                                                                                                     |
| Ver dirección exacta y teléfono del cliente (R) |   No    |   Sí    |  No   | D-043. Solo el técnico asignado durante ACCEPTED e IN_PROGRESS.                                                                                                                                                               |
| Iniciar trabajo (U)                             |   No    |   Sí    |  No   | Solo asignado; ACCEPTED → IN_PROGRESS (RN-026).                                                                                                                                                                               |
| Completar trabajo (U)                           |   No    |   Sí    |  No   | Solo asignado; IN_PROGRESS → COMPLETED (D-028).                                                                                                                                                                               |
| Cancelar solicitud propia (U)                   |   Sí    |   No    |  No   | Cliente titular; únicamente PENDING (D-025).                                                                                                                                                                                  |
| Cancelar por moderación (U)                     |   No    |   No    |  Sí   | PENDING o ACCEPTED (D-026).                                                                                                                                                                                                   |
| Cancelar solicitud en curso (U)                 |   No    |   No    |  Sí   | IN_PROGRESS, solo en casos excepcionales (D-026 y RN-027).                                                                                                                                                                    |
| Consultar todas las solicitudes (R)             |   No    |   No    |  Sí   | Barrio como única ubicación estructurada; sin campos estructurados de dirección ni teléfono (D-032/033). S6-04 autoriza description íntegro, sin redacción automática.                                                                 |
| Listar usuarios (R)                             |   No    |   No    |  Sí   | Email para moderación. Excluir teléfono del cliente y passwordHash.                                                                                                                                                           |
| Consultar estadísticas del panel (R)            |   No    |   No    |  Sí   | GET /api/admin/stats. ADMIN ACTIVE; tres widgets agregados, sin datos personales ni escrituras. Excluir cuentas de prueba; Match Rate conforme a D-055 y corrección NULL DQ-09. Sin parámetros de simulación temporal. |
| Revisar y aprobar perfiles (R/U)                |   No    |   No    |  Sí   | Evaluación inicial manual de PENDING. Reevaluación fuera del MVP (D-042).                                                                                                                                                     |
| Suspender cuentas (U)                           |   No    |   No    |  Sí   | CLIENT y TECHNICIAN (D-027); efectos según D-041, D-049, D-051 y D-052.                                                                                                                                                       |
| Reactivar cuentas (U)                           |   No    |   No    |  Sí   | Cuentas CLIENT y TECHNICIAN suspendidas (D-027). D-053: restablece el acceso según las condiciones vigentes, sin restaurar solicitudes ni ofertas.                                                                            |

C = Crear · R = Leer · U = Actualizar · D = Eliminar.

D-029.

Al aceptar una oferta, se liberan inmediatamente las demás ofertas pendientes y vigentes del técnico. Sus solicitudes quedan PENDING, sin técnico asignado. Las ofertas liberadas se registran como RELEASED y las ya vencidas como EXPIRED.

RN-008. Si el técnico rechaza una solicitud o pasan 24 horas sin respuesta, queda excluido de esa solicitud, pero puede recibir otras. La solicitud vuelve a estar disponible sin técnico asignado. El motivo se conserva por separado mediante REJECTED o EXPIRED. D-050. RELEASED permite volver a seleccionar al técnico si es elegible y está disponible, siempre que no exista exclusión previa por RN-008 o D-054.

D-041. Al suspender un técnico con solicitud ACCEPTED, esta vuelve a PENDING sin técnico asignado. Si está IN_PROGRESS, Admin debe confirmar la cancelación. Esta regla de suspensión es independiente de D-029.

D-049. Al suspender un técnico, sus ofertas pendientes y vigentes pasan a RELEASED y las ya vencidas a EXPIRED. Las solicitudes correspondientes quedan PENDING y sin asignación.

D-052. Al suspender un cliente, sus solicitudes PENDING y ACCEPTED se cancelan. Para las IN_PROGRESS, Admin debe confirmar la cancelación. Se conserva el historial.

D-053. La reactivación no restaura solicitudes ni ofertas anteriores.

D-043. En COMPLETED y CANCELLED, el técnico ya no recibe la dirección exacta ni el teléfono del cliente.

## Controles y correspondencia con el contrato

El servidor comprueba rol, cuenta activa, titularidad, destinatario, asignación, aprobación y estado en cada operación.

D-051. El estado actual de la cuenta se comprueba en cada petición protegida, incluso con un JWT emitido antes de la suspensión.

User.role mantiene el rol y User.accountStatus permite aplicar suspensiones. Los permisos se definen en una configuración versionada y se prueban con casos concedidos y denegados.

El contrato incluye 25 operaciones al incorporar PATCH /api/usuarios/me. Las filas de esta matriz agrupan operaciones con condiciones equivalentes.

Los datos visibles son una proyección explícita por rol, incluida la exclusión de dirección exacta y teléfono para Admin. Registro de técnico incluye especialidades, matrículas y barrios en una operación.

El teléfono es obligatorio en el registro de CLIENT y TECHNICIAN; ADMIN lo mantiene nulo. Solo CLIENT puede editarlo. El nombre y el teléfono del técnico son visibles para el cliente titular únicamente después de que el técnico acepte la solicitud, conforme a RN-015 y RN-032. El teléfono técnico no es editable en el MVP. El login entrega JWT de 1 hora; un email con mayúsculas devuelve 400 y uno duplicado en registro devuelve 409. Justificación y contexto. La titularidad protege las solicitudes del cliente. La asignación protege los datos de coordinación del trabajo. La aprobación manual y la disponibilidad protegen la selección y aceptación. Los permisos administrativos permiten la moderación aprobada y limitan los datos visibles.

**Decisiones funcionales vigentes:**

S6-04 resolvió el acceso a description: ADMIN recibe el texto íntegro. Se excluyen los campos estructurados de dirección y teléfono, pero existe un riesgo residual de datos personales introducidos en el texto libre. No se aplica redacción automática.

S6-04 resolvió la confirmación de D-041/D-052: body opcional con confirmInProgressCancellation booleano estricto. Con IN_PROGRESS, ausencia o false producen 409 sin efectos; true cancela los trabajos afectados y suspende atómicamente. S6-02.A resolvió la conservación histórica mediante la primera aceptación de ServiceRequest y acceptedAt/unassignedAt internos de ServiceOffer. Solo CLIENT y TECHNICIAN pueden ser suspendidos o reactivados; ADMIN no es administrable por estos endpoints.

**Decisión funcional resuelta (D-054):**

D-054. El técnico cuya asignación fue retirada por suspensión queda excluido de esa solicitud incluso después de reactivar su cuenta. La oferta histórica conserva ACCEPTED y unassignedAt no nulo. La búsqueda con requestId lo omite y la reoferta devuelve HTTP 409 /problems/technician-excluded. Puede recibir otras solicitudes; D-050 sigue permitiendo reseleccionar ofertas RELEASED cuando no exista exclusión por RN-008 o D-054.

## Correspondencia con el embudo de adquisición

El embudo utiliza los permisos de registro público de CLIENT y TECHNICIAN, login de cuentas activas y consulta de la identidad y del estado de aprobación propios. Estas acciones ya están reflejadas en la matriz.

Una cuenta técnica activa puede iniciar sesión y consultar su estado de aprobación.

El acceso a ofertas y trabajos requiere perfil APPROVED y las demás condiciones indicadas para cada acción.

R1 — Último login. Identifica explícitamente una fecha y hora. Este dato no introduce permisos nuevos ni modifica las acciones permitidas a cada rol.

R2 — Cuentas de prueba. Identifica las cuentas de prueba para excluirlas de las consultas de métricas. Esta decisión no incorpora permisos nuevos a la matriz RBAC ni amplía la visibilidad de los datos por rol.

La identificación y el tratamiento de las cuentas de prueba se documentan en el modelo de datos y en las consultas de métricas.

La exclusión de cuentas suspendidas de las métricas y el registro histórico de logins quedan fuera del MVP. No se incorpora el período de siete días.
