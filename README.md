# Control Laser

Sistema para recibir trabajos DXF/PDF, agrupar archivos por cliente y dar seguimiento entre Dise?o y Taller.

## Ejecutar localmente en Windows

1. Instala Node.js.
2. Haz doble clic en `INICIAR.bat`.
3. Dise?o abre `http://localhost:3000/diseno`; Taller abre `http://localhost:3000/taller`.
4. La clave del panel local aparece en la ventana del servidor.

En modo local, pedidos y archivos se guardan en `data/`. El l?mite por archivo es 50 MB.

## Publicar en Vercel con Neon

El proyecto sirve la interfaz desde `public/`, ejecuta la API como una Vercel Function y usa PostgreSQL de Neon. Los archivos se suben directamente a Vercel Blob con URLs firmadas de corta duraci?n; deben guardarse en un Blob Store **Private**. Vercel Functions tienen un l?mite de carga por solicitud, as? que la transferencia directa a Blob permite conservar el l?mite de 50 MB.

1. En Vercel, importa `https://github.com/ocelotlvalencia/Control-Laser` como proyecto. Conserva el directorio ra?z y la configuraci?n de `vercel.json`.
2. En el proyecto de Vercel, instala la integraci?n Neon desde Marketplace. La integraci?n agrega `DATABASE_URL` al entorno.
3. En **Storage**, crea y conecta un Blob Store con acceso **Private**. Aseg?rate de que el proyecto tenga la variable `BLOB_READ_WRITE_TOKEN`.
4. En **Settings ? Environment Variables**, agrega `ADMIN_TOKEN` con una clave larga y aleatoria. Puedes generarla con `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Config?rala en Production y Preview.
5. Vuelve a desplegar el proyecto para aplicar las variables.

La primera llamada a la API crea las tablas de clientes, pedidos y trabajos terminados. Luego comparte `https://TU-PROYECTO.vercel.app/diseno` con Dise?o y `https://TU-PROYECTO.vercel.app/taller` con Taller. Para entrar a Taller se usa el valor de `ADMIN_TOKEN`.

Vercel guarda los archivos en Blob privado y los metadatos en Neon. Los clientes y pedidos de la instalaci?n local no se migran autom?ticamente; esta instalaci?n se dej? limpia antes de preparar la publicaci?n. Las claves no se guardan en Git.
