# Control Laser

Aplicación web de RAZAR para recibir archivos DXF y PDF, agruparlos por cliente y dar seguimiento a su estado entre Diseño y Taller.

## Producción

- Diseño: https://control-laser-alpha.vercel.app/diseno.html
- Taller: https://control-laser-alpha.vercel.app/taller.html

La aplicación está preparada para ejecutarse en Vercel. Los metadatos de clientes y pedidos se guardan en Neon PostgreSQL; los archivos se guardan en Vercel Blob privado.

## Configuración de Vercel

El proyecto requiere estas variables en Production (y Preview si se usa):

- `DATABASE_URL`: conexión de Neon.
- `BLOB_READ_WRITE_TOKEN`: token del almacén privado de Blob.
- `ADMIN_TOKEN`: clave de acceso al panel de Taller.

Las tablas se inicializan automáticamente con la primera solicitud a la API. Los archivos PDF y DXF admiten hasta 50 MB.

Para publicar cambios, actualiza la rama `main` del repositorio de GitHub y espera a que el despliegue en Vercel termine en estado **Ready**.