# Control Laser

Recepción sencilla de pedidos de corte: los clientes envían archivos DXF/PDF y el panel privado los ordena por prioridad.

## Iniciar en Windows

1. Instala Node.js si todavía no está instalado.
2. Haz doble clic en `INICIAR.bat`.
3. Comparte `http://localhost:3000/diseno` con Diseño para que suba los trabajos. Taller debe abrir `http://localhost:3000/taller`.
4. Comparte la clave privada del panel solo con quien administra los pedidos. La clave aparece en la ventana del servidor.

Diseño solo tiene acceso al formulario de carga, con selección o arrastre de archivos, una lista de clientes guardados y una sección **Mis envíos** que muestra el estado de los pedidos enviados desde ese navegador. Los nombres de cliente se guardan en `data/clientes.json` para volverlos a seleccionar en próximos envíos. Taller agrupa bajo un mismo cliente los archivos que se envíen usando ese mismo nombre. Diseño puede cancelar sus propios envíos activos desde **Mis envíos**; tras confirmar, se borra el archivo y el pedido desaparece de la cola de Taller. Al descargar un pedido nuevo, cambia automáticamente a **En proceso**. Al marcarlo como terminado, el panel pide confirmación y borra el archivo y el pedido activo; Diseño conserva un recibo de seguimiento marcado **Terminado**. Los pedidos activos y sus archivos se guardan en `data/`.

## Acceso desde otros equipos

En la misma red Wi-Fi/LAN, abre en el otro equipo `http://IP-DE-TU-EQUIPO:3000`. Para obtener la IP local, ejecuta `ipconfig` en Windows y busca la dirección IPv4. Puede ser necesario permitir Node.js en el Firewall de Windows.

Para recibir archivos desde fuera de tu red, hay que publicar el servicio en un servidor con dominio y HTTPS. No expongas directamente este equipo a internet sin configurar ese alojamiento.

El límite por archivo es 50 MB. Tipos permitidos: `.dxf` y `.pdf`.
