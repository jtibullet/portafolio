# Publicar la app sin pagar Render

La app tiene dos necesidades distintas:

1. **Usarla desde el computador y el celular** (análisis, backtests, señales).
2. **Alertas por correo**, que solo funcionan si el servidor está encendido todo el día.

Por eso conviene elegir según si quieres alertas 24/7 o no.

## Comparación (revisada en diciembre de 2026)

| Opción | Costo | ¿24/7? | Datos que no se borran | Dificultad | Veredicto |
|---|---|---|---|---|---|
| **Tu PC + Tailscale** | US$0 | Solo con el PC encendido | Sí | Baja | **Empieza aquí** |
| **Google Cloud e2-micro + Tailscale** | US$0 dentro del uso gratuito (pide tarjeta) | Sí | Sí | Media | **Para alertas 24/7 gratis** |
| Fly.io | ≈ US$2–5/mes | Sí | Sí (volumen US$0,15/GB) | Media (Docker) | Plan B barato |
| Render gratis | US$0 | No: se duerme a los 15 min | **No**: el disco se borra | Baja | Descartado |
| Render Starter | ≈ US$7/mes | Sí | Sí | Baja | La opción de pago simple |
| Oracle Cloud gratis | US$0 | Sí | Sí | Alta | Incierto: reportan recortes y retiro de máquinas inactivas |

Por qué se descartaron:

- **Render gratis:** según su [documentación](https://render.com/docs/free), el servicio se duerme tras 15 minutos sin visitas y su sistema de archivos es efímero, así que se perderían los portafolios y la lista de vigilancia, y las alertas no correrían dormido.
- **Oracle:** las fuentes se contradicen sobre el recorte de la máquina gratuita (a 2 CPU y 12 GB) y Oracle puede retirar las máquinas inactivas. Revisa [la página oficial](https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm) antes de apostar por ella.
- **Fly.io:** el [precio oficial](https://fly.io/pricing) de una máquina pequeña es ≈ US$2,19 al mes más US$0,15 por GB de volumen; la cuota gratuita ya no parece aplicar a cuentas nuevas.
- **Google Cloud:** incluye una máquina e2-micro gratuita de forma permanente en ciertas regiones de EE. UU. (revisa los límites vigentes en [la página oficial](https://docs.cloud.google.com/free)). Es la única opción realmente gratuita y encendida todo el día que verifiqué.

Un detalle común a cualquier servidor en la nube: Yahoo Finance puede limitar las consultas desde direcciones de centros de datos. No lo he podido comprobar. Tu PC, con una conexión residencial, es la opción más segura para los datos de Yahoo.

## Cómo llegar desde el celular: Tailscale

[Tailscale](https://tailscale.com) crea una red privada entre tus aparatos. Su plan personal es gratuito. Así la app **no queda abierta en internet**: solo la ven tu PC y tu celular. Además da una dirección `https://` propia, que permite instalar la app en la pantalla de inicio.

Una sola vez:
1. Crea una cuenta en tailscale.com (entra con Google o GitHub).
2. En el panel de administración, ve a *DNS* y activa *MagicDNS* y *HTTPS Certificates*.
3. Instala la aplicación de Tailscale en el celular y entra con la misma cuenta.

## Ruta A: tu PC con Windows (gratis, sin tarjeta)

1. Instala Node 22 (nodejs.org) y [Tailscale para Windows](https://tailscale.com/download/windows). Entra con tu cuenta.
2. En la carpeta del proyecto, en PowerShell:
   ```
   npm install
   npm run build
   $env:APP_PASSWORD="tu-clave"
   $env:HOST="127.0.0.1"
   npm start
   ```
3. En **otra** terminal (como administrador si lo pide): `tailscale serve --bg 3000`
4. El comando `tailscale serve status` muestra la dirección, algo como `https://tu-pc.tu-red.ts.net`. Ábrela en el celular (con Tailscale activado) y usa *Agregar a pantalla de inicio*.

Límites: la app solo responde con el PC encendido y sin suspender (Configuración → Sistema → Energía → Suspender: nunca, al estar enchufado). Las alertas por correo solo salen en ese tiempo. Los datos quedan en `portfolios.db` dentro de la carpeta; haz una copia de ese archivo de vez en cuando.

## Ruta B: Google Cloud e2-micro (gratis, 24/7)

Necesitas una cuenta de Google Cloud, que pide una tarjeta para verificar identidad. Si te mantienes dentro del uso gratuito no se cobra, pero revisa tu facturación el primer mes.

1. En console.cloud.google.com crea un proyecto y ve a *Compute Engine → Instancias de VM → Crear instancia*:
   - Región: `us-central1`, `us-east1` o `us-west1`.
   - Tipo de máquina: **e2-micro**.
   - Disco de arranque: Ubuntu 24.04 LTS, tipo **Disco persistente estándar**, **30 GB o menos**. Otro tipo de disco puede cobrarse.
   - Deja desactivadas las opciones de tráfico HTTP/HTTPS: no necesitas abrir puertos.
2. Cuando la máquina esté lista, pulsa **SSH** en la lista (abre una terminal en el navegador).
3. Pega esto:
   ```
   curl -fsSLO https://raw.githubusercontent.com/jtibullet/portafolio/main/deploy/vm-setup.sh
   bash vm-setup.sh
   ```
   El script instala todo, te pide la clave de la app y, si quieres alertas, tu correo y la clave de Resend. Los secretos quedan en `/etc/quant-portfolio.env`, fuera del repositorio. Tarda unos 10 minutos.
4. Conecta Tailscale (el script te recuerda los comandos):
   ```
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   sudo tailscale serve --bg 3000
   ```
   `tailscale up` imprime un enlace: ábrelo e inicia sesión. Después `tailscale serve status` muestra la dirección `https://...ts.net` para usar en el PC y el celular.

Para actualizar a una versión nueva: `bash ~/portafolio/deploy/update.sh`.
Si algo falla: `sudo journalctl -u quant-portfolio -n 50` muestra el registro de la app.

Aviso: no pude probar el script en una máquina real de Google Cloud desde el entorno donde trabajo. Es probable que necesite algún ajuste en el primer uso; si falla, pega el mensaje completo y lo corrijo.

## Alertas por correo

Con la Ruta B quedan funcionando todo el día. Con la Ruta A, solo mientras el PC esté encendido. El correo se envía con [Resend](https://resend.com): crea una cuenta gratuita, genera una clave de API y pásala al script (o define `RESEND_API_KEY` y `ALERT_EMAIL_TO` como variables de entorno). La clave nunca va en el código. Con el remitente de prueba de Resend, `ALERT_EMAIL_TO` debe ser el correo con el que te registraste en Resend.

## Render (opción de pago)

El archivo `render.yaml` sigue disponible si algún día prefieres no administrar nada: es un servicio de ≈ US$7 al mes con disco persistente. Los pasos están en el README.
