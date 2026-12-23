# UrbanFix Solutions — Backend

API de UrbanFix para conectar clientes y técnicos. Backend en Node.js, Express (CommonJS), Prisma 7 y PostgreSQL.

## Capacidades implementadas

| Método | Ruta                  | Acceso                                                       |
| ------ | --------------------- | ------------------------------------------------------------ |
| GET    | `/`                   | Público; Health Check HTTP básico, sin consulta a PostgreSQL |
| POST   | `/api/auth/register`  | Público; CLIENT y TECHNICIAN                                 |
| POST   | `/api/auth/login`     | Público; cuenta activa                                       |
| GET    | `/api/usuarios/me`    | Cuenta activa de cualquier rol                               |
| PATCH  | `/api/usuarios/me`    | Nombre: todos los roles; teléfono: solo CLIENT               |
| GET    | `/api/especialidades` | Público                                                      |
| GET    | `/api/barrios`        | Público                                                      |

Además de estas operaciones, el Backend implementa búsqueda de técnicos, creación y consulta de solicitudes, ofertas dirigidas, reselección, aceptación y rechazo, inicio y finalización de trabajos, cancelación, moderación administrativa de cuentas y perfiles y los tres indicadores agregados de GET /api/admin/stats. Consultar [OpenAPI](docs/openapi.json) para las rutas implementadas y el [contrato API](docs/api-contract.md) para sus condiciones y las operaciones planificadas. Los demás reportes analíticos y la telemetría pendientes no se consideran implementados.

Swagger: `/docs/`. Especificación: `/openapi.json`. La disponibilidad en QA depende del commit desplegado y del esquema aplicado en ese entorno.

## Desarrollo local

Usar Node.js compatible con las versiones fijadas en `pnpm-lock.yaml` y pnpm (entorno verificado: Node 24 y pnpm 11). Instalar con `pnpm install --frozen-lockfile --ignore-scripts`; no se ejecutan scripts de instalación. Generar Prisma Client con `pnpm build`, que utiliza `prisma7.config.ts`. Este comando genera código local, no aplica migraciones ni carga datos.

Utilizar `.env.example` como referencia para configurar `DATABASE_URL`, `JWT_SECRET`, `NODE_ENV`, `FRONTEND_URL` y `PORT` en el entorno local protegido. No versionar secretos. `FRONTEND_URL` acepta orígenes HTTP/HTTPS exactos separados por comas, sin rutas ni comodines. `PORT` es opcional en local (3000); en Render se utiliza el valor suministrado por la plataforma. Ejecutar `pnpm dev` para el desarrollo local con reinicio automático o `pnpm start` para iniciar el servidor sin reinicio automático, solo después de confirmar el destino de la conexión.

La API utiliza JWT Bearer HS256 con expiración de una hora y no utiliza cookies de autenticación. El registro no devuelve token. Los errores usan `application/problem+json`; los detalles internos se sanitizan.

CLIENT y TECHNICIAN registran teléfono argentino internacional completo, sin normalización: fijo `+541143216543` o móvil `+5491164004700`. Se validan los códigos de área de ENACOM; Frontend incorpora el prefijo correspondiente en su presentación. ADMIN mantiene teléfono nulo. El nombre propio es editable por todos los roles; solo CLIENT edita su teléfono.

## Pruebas

`pnpm test` ejecuta `node --test`. Las integraciones PostgreSQL están deshabilitadas por defecto, pero variables heredadas pueden habilitarlas. Para una suite segura, ejecutar un proceso hijo con entorno mínimo, `URBANFIX_RUN_DB_TESTS=0`, `URBANFIX_RUN_SEED_DB_TESTS=0` y `URBANFIX_RUN_S5_DB_TESTS=0`, sin URLs de conexión ni variables de autorización Neon. No reutilizar una terminal preparada para migraciones o seeds. Ver [deployment y entrega](docs/deployment.md).

No hay scripts de lint ni type checking configurados. No ejecutar integraciones sobre bases pobladas sin revisar sus efectos y obtener autorización.

## Datos y entornos

El seed siempre requiere modo y destino explícitos; nunca se ejecuta en startup, build o migraciones. `pnpm run seed --mode=catalog` y `pnpm exec prisma db seed --config=prisma7.config.ts -- --mode=catalog` utilizan el mismo runner. Estos comandos escriben datos y requieren autorización y destino verificado; no son parte del arranque normal.

Neon `golden` (Golden) y `preproduction` (Volume original) están reservados para DA. Las pruebas funcionales utilizan una copia independiente de Volume en la rama `qa`, mediante la API `https://urbanfix-api-test.onrender.com`. Render utiliza la rama de código `develop`; `production` queda excluida. Consultar [deployment y acceso a QA](docs/deployment.md) para Swagger, OpenAPI, Postman, las siete cuentas de prueba, el baseline inicial y los límites de recuperación. Las guardas de seeds conservan sus destinos originales y no habilitan cargas en QA.

Los fixtures utilizan teléfonos sintéticos estructuralmente válidos. Las bases locales de referencia conservadas contienen una versión anterior de esos teléfonos: no reejecutar los fixtures vigentes sobre ellas ni actualizarlas o recrearlas automáticamente. Consultar [compatibilidad y preservación de fixtures](docs/seed.md#compatibilidad-y-preservacion-de-fixtures).

## Documentación

- [Contrato de API y operaciones planificadas](docs/api-contract.md)
- [OpenAPI de operaciones implementadas](docs/openapi.json)
- [Modelo de datos](docs/data-model.md)
- [Matriz RBAC](docs/rbac-matrix.md)
- [Catálogos y datasets de prueba](docs/seed.md)
- [Deployment, Postman y entrega](docs/deployment.md)
- [Guía de contribución](docs/CONTRIBUTING.md)

La Matriz de Reglas de Negocio vigente del equipo prevalece sobre el antiguo catálogo y sobre casos QA contradictorios. Su publicación o enlace compartido actualizado queda pendiente de coordinación; no se sustituye por un enlace obsoleto.

### Portal local con MkDocs

La [página de inicio documental](docs/README.md) orienta la consulta del equipo. El sitio utiliza directamente `docs/`, el tema oficial `mkdocs` en español y el buscador integrado. No requiere iniciar el Backend ni conectarse a una base de datos.

Desde la raíz del repositorio, en PowerShell, crear el entorno aislado e instalar las versiones fijadas. Entorno verificado: Python 3.13.16, MkDocs 1.6.1 y Babel 2.19.0. Babel habilita la localización nativa de los controles del tema mediante `locale: es`; no agrega plugins ni traduce el contenido de los documentos. Los paquetes se instalan exclusivamente en `.venv-docs`; no requiere activarlo ni cambiar las políticas de ejecución.

```powershell
python -m venv .venv-docs
.\.venv-docs\Scripts\python.exe -m pip install -r requirements-docs.txt
.\.venv-docs\Scripts\python.exe -m pip check
```

Para consultar el sitio en `http://127.0.0.1:8000/`, ejecutar el servidor local y detenerlo con `Ctrl+C` al terminar. La vista previa recompila la documentación al editarla.

```powershell
.\.venv-docs\Scripts\python.exe -m mkdocs serve --dev-addr 127.0.0.1:8000
```

Para generar el sitio y comprobar enlaces internos, anchors y navegación:

```powershell
.\.venv-docs\Scripts\python.exe -m mkdocs build --strict
```

El build escribe en `site/` y falla ante advertencias. `site/` y `.venv-docs/` están ignorados por Git. No editar el HTML generado. Mantener `nav` en `mkdocs.yml` cuando se autorice añadir o cambiar páginas; MkDocs debe adaptarse a los documentos técnicos originales, conservando su contenido, enlaces y anchors. OpenAPI y Postman mantienen sus archivos como fuentes únicas. La portada y el modelo de datos enlazan el mismo esquema Prisma en `develop`; revisar su correspondencia con la versión documental al actualizar la base de trabajo. Las actualizaciones de dependencias requieren revisión y una nueva verificación con las versiones fijadas.

La validación mantiene `strict: true`: los problemas de navegación, destinos internos no encontrados, anchors inexistentes, enlaces absolutos y enlaces no reconocidos se registran como advertencias y bloquean el build. Revisar los enlaces y anchors cuando se actualice la documentación y repetir el build antes de entregar cambios. Esta configuración no comprueba la disponibilidad ni los permisos de acceso de destinos externos, como GitHub o Swagger, ni sustituye la revisión visual en el navegador. En el tema oficial de MkDocs 1.6.1, el selector de color conserva las etiquetas «Light», «Dark», «Auto» y «Toggle theme» en inglés, aunque los controles de búsqueda y navegación estén localizados en español.

Antes de compartir o publicar, revisar el contenido completo de `site/`: MkDocs también copia los JSON y otros recursos de `docs/` aunque no estén en el menú. Evaluar la audiencia de la información operativa, las cuentas sintéticas y las evidencias históricas; no incorporar credenciales, tokens ni exportaciones con valores privados. Este procedimiento solo prepara y verifica el sitio local: no publica ni certifica el estado remoto de QA.
