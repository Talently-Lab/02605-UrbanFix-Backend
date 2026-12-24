# Documentación técnica de UrbanFix Solutions

Este portal reúne la documentación del Backend para Backend, Frontend, QA, Data Analytics, PM y demás integrantes del equipo. El contenido corresponde a los archivos de la rama con la que se genera el sitio; no acredita por sí solo qué versión está desplegada en QA.

## Por dónde empezar

| Necesidad | Documento |
| --- | --- |
| Integrar la API o revisar peticiones, respuestas y errores | [Contrato de API](api-contract.md) |
| Comprender entidades, relaciones e integridad de datos | [Modelo de datos](data-model.md) |
| Consultar permisos y restricciones de acceso | [Matriz RBAC](rbac-matrix.md) |
| Preparar pruebas y consultar entornos, accesos y entrega | [Despliegue y QA](deployment.md) |
| Comprender catálogos, datasets y condiciones de carga | [Seeds](seed.md) |
| Contribuir y coordinar revisiones | [Guía de contribución](CONTRIBUTING.md) |

El contrato incluye operaciones planificadas. Consultar sus indicaciones de alcance y los documentos de entrega antes de asumir que una operación está implementada o desplegada. Las evidencias históricas conservan el contexto y las limitaciones registrados en cada documento.

## API y archivos para descargar

- [Swagger del entorno QA](https://urbanfix-api-test.onrender.com/docs/): URL documentada en [Despliegue](deployment.md#render). Su disponibilidad y versión desplegada deben verificarse por separado; este portal no las certifica.
- [Descargar la especificación OpenAPI de esta rama](openapi.json).
- [Descargar la colección Postman](postman/UrbanFix.postman_collection.json).
- [Descargar la plantilla de entorno Postman](postman/UrbanFix.postman_environment.json).

Los archivos JSON se ofrecen directamente desde sus fuentes existentes. El navegador puede mostrarlos en lugar de descargarlos; en ese caso, utilizar «Guardar como» o «Guardar enlace como». Para Postman, seguir las [condiciones de uso y guardas de QA](deployment.md#configuracion-y-uso-de-postman). Consultar documentación no autoriza ejecutar escrituras ni modificar entornos.

## Navegación y búsqueda

Accesos de referencia:

- [Esquema Prisma en el repositorio, rama develop](https://github.com/Talently-Lab/02605-UrbanFix-Backend/blob/develop/prisma/schema.prisma).
- [Repositorio Backend de UrbanFix](https://github.com/Talently-Lab/02605-UrbanFix-Backend).

Utilizar el menú para recorrer las áreas y «Buscar» para localizar términos del contenido. El selector de color permite elegir claro, oscuro o automático; la primera visita utiliza el modo oscuro y el navegador conserva la preferencia elegida.

La Matriz de Reglas de Negocio vigente del equipo prevalece sobre el antiguo catálogo y sobre casos QA contradictorios. Su enlace compartido actualizado está pendiente de coordinación; este portal no sustituye esa fuente ni completa decisiones pendientes.
