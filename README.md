# Nummus · finanzas personales

App web propia para llevar ingresos y gastos: base de datos SQLite en tu servidor, importación de extractos bancarios (CSV/Excel), categorías automáticas, presupuestos y gráficas. Funciona en PC y celular (se puede "instalar" en la pantalla de inicio).

## ¿Necesito instalar una base de datos (MySQL, PostgreSQL…)?

**No.** La app usa SQLite: la base de datos es un solo archivo (`data/finanzas.db`) que se crea solo la primera vez que arranca, con las categorías y reglas iniciales ya cargadas. No hay nada que configurar ni usuarios de base de datos que crear. Para respaldarla basta copiar ese archivo (o usar `backup.sh`).


## Para quien la usa por primera vez

La app tiene cuatro pestañas: **Inicio** (cuánto entró, cuánto salió y en qué se fue), **Movimientos**, **Ahorro** y **Más** (cuentas, topes de gasto, importar extracto, personas, copias y ajustes). El botón **+** anota un gasto o ingreso en pocos segundos. Quien entra por primera vez ve una guía de tres pasos en Inicio, y «Más → ¿Cómo funciona?» la repite cuando quiera. En el celular se agrega a la pantalla de inicio desde el menú del navegador y funciona como una app; en el PC basta abrir la dirección en el navegador.

## Desde cero en un servidor Linux limpio (Ubuntu / Debian)

Elige **un** camino: A (Docker, el más simple) o B (Python directo).

### 0. Subir el proyecto al servidor

Desde tu PC (cambia usuario e IP por los de tu servidor):

```bash
scp finanzas.zip usuario@IP-DEL-SERVIDOR:~
ssh usuario@IP-DEL-SERVIDOR
sudo apt update && sudo apt install -y unzip
unzip finanzas.zip && cd finanzas
```

### A. Con Docker

```bash
curl -fsSL https://get.docker.com | sudo sh        # instala Docker y docker compose
sudo usermod -aG docker $USER                        # luego cierra sesión y vuelve a entrar
echo "FINANZAS_UID=$(id -u)" > .env && echo "FINANZAS_GID=$(id -g)" >> .env
mkdir -p data
FINANZAS_BIND=0.0.0.0 docker compose up -d --build   # 0.0.0.0 = accesible desde tu red local
docker compose ps                                     # debe decir "healthy" o "running"
```

### B. Sin Docker (Python)

```bash
sudo apt install -y python3 python3-venv
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
mkdir -p data
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000     # prueba rápida (Ctrl+C para parar)
```

Para que quede corriendo siempre y arranque con el servidor, usa el servicio systemd de la sección «Instalación sin Docker».

### Primer acceso

1. Averigua la IP del servidor: `hostname -I`.
2. Desde tu PC o celular (misma red wifi) abre `http://IP-DEL-SERVIDOR:8000`.
3. La primera vez te pide **crear tu usuario** (nombre, usuario y contraseña). Esa primera persona queda como **propietaria**. Listo: ya puedes crear tus cuentas (Efectivo, Nequi, Daviplata…) en Ajustes y empezar a anotar o importar.

Si no abre: revisa que el firewall deje pasar el puerto (`sudo ufw allow 8000/tcp` si usas ufw) y que estés en la misma red. Para usarlo fuera de casa, lee «Acceso desde fuera de casa» más abajo.

## Instalación rápida (Docker)

```bash
cd finanzas
echo "FINANZAS_UID=$(id -u)" >> .env && echo "FINANZAS_GID=$(id -g)" >> .env
mkdir -p data
docker compose up -d --build
```

Abre `http://127.0.0.1:8000` y crea tu contraseña la primera vez.

- Para abrirlo desde el celular en tu red local: `FINANZAS_BIND=0.0.0.0 docker compose up -d` y entra a `http://IP-DEL-SERVIDOR:8000`.
- Tus datos viven en `./data/finanzas.db`.

## Instalación sin Docker (systemd)

```bash
sudo useradd -r -m -d /opt/finanzas finanzas
sudo cp -r . /opt/finanzas && cd /opt/finanzas
sudo -u finanzas python3 -m venv .venv
sudo -u finanzas .venv/bin/pip install -r requirements.txt
sudo -u finanzas mkdir -p data
sudo cp finanzas.service /etc/systemd/system/
sudo systemctl enable --now finanzas
```

## Acceso desde fuera de casa (importante)

No expongas el puerto 8000 directamente a internet. Opciones seguras:

1. **Tailscale / WireGuard** (lo más simple): instalas Tailscale en el servidor y en el celular, y entras por la IP privada. Nada queda público.
2. **Proxy inverso con HTTPS** (Caddy, Nginx) con tu dominio. Con Caddy basta:
   ```
   finanzas.tudominio.com {
       reverse_proxy 127.0.0.1:8000
   }
   ```
   Y arranca la app con `FINANZAS_COOKIE_SECURE=1`.

Seguridad incluida: contraseña con PBKDF2, cookie de sesión firmada (`HttpOnly`, `SameSite=Lax`, 30 días; `Secure` solo con HTTPS), bloqueo de 15 min tras 5 intentos fallidos por IP, cabeceras de seguridad (CSP, anti-iframe, nosniff), **rechazo (403) de cualquier petición que modifique datos y venga de otro origen** (anti-CSRF), y validación en el servidor de nombres y textos (sin caracteres de control ni `<` `>` en nombres) y de colores. Si usas un dominio o proxy con otro nombre de host, añádelo con `FINANZAS_ALLOWED_ORIGINS=https://finanzas.midominio.com`. Cada persona entra con su propio usuario y contraseña, y solo ve sus propias finanzas (más las cuentas que le compartan).

## Cómo usarla

- **Pagado con (efectivo, Nequi, Daviplata, tarjeta…)**: cada movimiento se asigna a una *cuenta*. En Ajustes → Cuentas crea las tuyas con un toque (atajos para Efectivo, Nequi, Daviplata, tarjeta). Luego puedes filtrar movimientos por cuenta y ver el saldo de cada una en el Resumen.
- **Anotar**: botón `+` (celular) o «+ Movimiento». Si categorizas algo, te ofrece crear una regla para que la próxima vez se categorice solo.
- **Importar extracto**: sección *Importar*. Elige la cuenta y sube el CSV/XLSX del banco. Detecta solo la fila de encabezados, el separador, las fechas `dd/mm/aaaa` y los montos `1.234.567,89`. Ves una vista previa, corriges categorías, desmarcas filas y guardas. Si lo subes dos veces, no duplica.
  - Tarjetas de crédito: si las compras salen positivas, usa «Invertir signo» en *Ajustar columnas*.
  - Si tu banco solo da PDF, busca en su portal la descarga en Excel/CSV.
- **Transferencias entre tus cuentas** (pago de tarjeta, mover a ahorros): ponles la categoría «Transferencias propias» para que no cuenten como ingreso ni gasto.
- **Presupuestos**: tope mensual por categoría; el resumen te avisa cuánto te queda o cuánto te pasaste.
- **Ahorro**: sección *Ahorro*. Crea una meta (nombre, valor y fecha opcional) y registra abonos o retiros. Un cerdito va creciendo con tu avance y, al llegar a la meta, lanza billetes (puedes repetirlo con «Lanzar billetes»). Las metas son personales: nadie más las ve. Si tu sistema tiene activado «reducir movimiento», no se muestran las animaciones.
  - Cada meta dice dónde está guardada la plata: en efectivo, en un bolsillo de una de tus cuentas (Nequi, Daviplata…) o en otro lugar que escribas.
  - Al abonar eliges de qué cuenta sale la plata y al retirar a cuál entra. El saldo de la cuenta cambia, pero no cuenta como gasto ni ingreso. Con «No mover cuentas» solo cambia la meta.
  - En Inicio, «Apartado en ahorro» muestra lo que ya descontaste de tus cuentas. Si borras el abono, en Ahorro o en Movimientos, todo vuelve a como estaba.
  - Los registros viejos salen en el Historial como «Sin cuenta · elegir»: puedes ponerles cuenta si quieres que descuenten del saldo.
- **Exportar**: Ajustes → Exportar (Excel en español o CSV estándar; las cuentas compartidas se exportan aparte).

## Varias personas y cuentas compartidas

- **Propietario y usuarios:** el primer usuario es el propietario. Desde *Ajustes → Personas → «+ Invitar persona»* genera un **link o código** (sirve una sola vez y vence en 7 días). La persona lo abre, elige su nombre, usuario y contraseña, y entra. Solo el propietario puede invitar usuarios nuevos, desactivarlos o restablecerles la contraseña si la olvidan. El propietario **no ve** las finanzas de los demás.
- **Todo es privado por defecto:** cada usuario tiene sus propias cuentas, movimientos, presupuestos y reglas.
- **Compartir una cuenta (por ejemplo una cuenta conjunta):** quien creó la cuenta abre *Ajustes → Cuentas → (la cuenta) → «Invitar con link o código»*. La otra persona (que ya tiene su usuario) abre el link, o usa *Ajustes → Cuentas → «Unirme con código»*, y la cuenta aparece en su lista. Los dos ven el saldo y los movimientos, cualquiera puede anotar y editar movimientos, y cada uno dice «por quién» fue anotado. Solo quien creó la cuenta puede cambiarle el nombre o el saldo inicial, invitar, quitar personas o borrarla. Quien se unió puede **salir** cuando quiera.
- **Lo privado y lo compartido nunca se mezclan:** el Resumen, los Movimientos y la exportación muestran por defecto solo tus cuentas privadas. Cuando tienes alguna cuenta compartida (con al menos otra persona dentro) aparece el selector **«Mis cuentas / Compartidas»** para ver esas aparte, con sus propios totales, gráficas y saldos. Una cuenta con invitación pendiente sigue siendo privada hasta que alguien se une.
- **Presupuestos y reglas** son personales y cuentan solo tus cuentas privadas.
- **Categorías:** son las mismas para todos. Cualquiera puede crear nuevas; editarlas o borrarlas es solo del propietario.
- **Códigos:** solo se muestran al crearlos (en la base de datos queda únicamente su huella). Si se pierde, se revoca la invitación y se crea otra. Tras varios códigos erróneos seguidos, el acceso se bloquea unos minutos.
- **Olvidó la contraseña:** el propietario entra a *Personas → «Nueva contraseña»*, le escribe una temporal y se la pasa por un medio privado. Si quien la olvida es el propietario, ver «Recuperar el acceso» más abajo.

## Actualizar desde la versión de un solo usuario

Tus datos se conservan: al arrancar, la app convierte la base de datos sola (también añade las tablas de ahorro si vienes de la versión multiusuario anterior). Tu usuario de siempre pasa a ser el propietario, con usuario **`admin`** y la **misma contraseña** de antes (después puedes cambiar usuario y nombre en *Ajustes → Mi usuario*).

```bash
cd ~/apps/finanzas
./backup.sh                                   # copia de seguridad ANTES de actualizar
cd ~/apps && unzip -o finanzas.zip && cd finanzas
docker compose up -d --build
```

Si algo saliera mal, restaura la copia de `backups/` en `data/finanzas.db` y vuelve a la versión anterior.

## Recuperar el acceso del propietario

Si el propietario olvida su contraseña (no hay recuperación por correo), se restablece desde el servidor:

```bash
cd ~/apps/finanzas
docker compose exec finanzas python -c "
import getpass
from app import auth
from app.db import db
with db() as con:
    con.execute(\"UPDATE users SET pw_hash=? WHERE role='owner'\", (auth.hash_password(getpass.getpass('Nueva contraseña: ')),))
print('Listo')"
```

## Copias de seguridad

**Automáticas (recomendado).** El propietario las activa en *Ajustes → Copia de seguridad automática*: elige cada cuánto (día, semana o mes) y cuántas conservar. El propio servidor guarda una copia completa y consistente en `data/backups/` (permisos 600), borra las más antiguas y deja el aviso en Ajustes si alguna falla. Desde ahí también puedes hacer una copia ahora, descargarla o eliminarla. Cambia la carpeta con `FINANZAS_BACKUP_DIR`.

Una copia en el mismo disco no te protege si el disco falla: descarga alguna de vez en cuando o sincroniza `data/backups/` a otro equipo.

**Restaurar:** detén la app, reemplaza `data/finanzas.db` por la copia elegida (renómbrala `finanzas.db`; borra `finanzas.db-wal` y `finanzas.db-shm` si existen) y vuelve a iniciarla.

**Manual / cron:**

```bash
./backup.sh                 # copia a ./backups (conserva 30 días)
# cron diario:  0 3 * * * /opt/finanzas/backup.sh /ruta/de/respaldos
```

## Apariencia y correo

* **Más → Apariencia:** cada persona elige su tema, el modo (automático, claro u oscuro), la letra, la forma y el menú, viendo una muestra en teléfono y en computador. Se guarda en su usuario y la acompaña en cualquier dispositivo. Sin conexión el cambio se aplica en el dispositivo y se manda al servidor al volver.
* **Temas:** 6 con versión clara y oscura, 22 más, y hasta 12 propios con nombre. En un tema propio se eligen cinco colores (principal, fondo, ingresos, gastos y avisos); los demás tonos se calculan solos y los textos se corrigen para que se lean.
* **Letra y forma:** 7 letras incluidas en `app/static/fonts/` (libres, licencia OFL) además de la del teléfono; tamaño, esquinas, botones, espacio, resplandor del fondo, color y transparencia de las tarjetas, y menú con o sin nombres.
* **Animación del ahorro:** cerdito, pixel o medalla. Son Lottie (`app/static/anim/`); la librería va incluida (`app/static/vendor/lottie_light.min.js`), no se descarga nada de internet.
* **Anotar desde la pantalla de inicio (APK):** en **Más → Anotar desde la pantalla de inicio** se pone un botón «Gasto / Ingreso» que abre directo el formulario. También sale al dejar el dedo sobre el icono de Nummus. Si hay PIN, lo pide antes. Necesita el APK nuevo; el código está en `app-android/native/`. En la versión web instalada funcionan los atajos del icono.
* **Correo electrónico:** opcional al crear el usuario y editable en *Ajustes → Mi usuario* (único por persona). Por ahora **solo se guarda**: la app no envía correos. Sirve para que el propietario identifique a quien pide recuperar su acceso y use *Nueva contraseña* en Personas.

## Pruebas

```bash
pip install -r requirements-dev.txt
python tests/test_app.py
```

## Estructura

```
app/main.py      API (FastAPI)          app/importer.py  lector de extractos
app/db.py        esquema SQLite         app/auth.py      contraseña y sesión
app/backup.py    copias automáticas     app/static/anim/ animaciones Lottie
app/static/      interfaz (HTML/CSS/JS, Chart.js y Lottie incluidos, sin CDN)
```


## Extractos en PDF

En Movimientos → Importar extracto puedes subir el PDF que te da tu banco o billetera. Hay dos clases de PDF y la app maneja las dos:

- **PDF con texto** (Nequi, Bancolombia y la mayoría): se leen al instante.
- **PDF que por dentro son una imagen** (Daviplata): se leen con reconocimiento de texto (OCR). Tarda unos segundos por página y necesita `tesseract` en el servidor; la imagen de Docker ya lo trae. Si corres la app con Python directo, instálalo con `sudo apt install -y tesseract-ocr tesseract-ocr-spa`.

La app detecta la fecha, la descripción y el valor, y decide si es gasto o ingreso en este orden: el signo que traiga el valor (`$-8.000,00` o `$9.000,00-`), cómo cambia la columna de saldo entre una fila y la siguiente, y por último palabras como «pago» o «recibiste». Descarta los números de autorización y de destino para que la descripción quede limpia.

**Comprobación automática:** si el extracto trae su propio resumen («Total abonos / Total cargos» en Nequi, «Más créditos / Menos débitos» en Daviplata), la app suma lo que leyó y lo compara. En la vista previa te dice si cuadra o si falta algo. Probado con extractos reales de Nequi y Daviplata: en los dos cuadra al peso.

Siempre ves una vista previa antes de guardar y puedes corregir categorías, desmarcar filas o invertir el signo. Si el PDF tiene contraseña (en Nequi y Daviplata suele ser la cédula), la app la pide y puedes marcar «Recordarla para esta cuenta». Queda guardada **solo en el navegador de ese dispositivo** (una por cuenta, porque cada banco usa la suya), nunca en el servidor ni en la base de datos, así que no aparece en las copias de seguridad. Si abres la app desde otro equipo te la vuelve a pedir. Para borrarla, en Importar extracto aparece «Olvidarla» cuando hay una guardada; si la contraseña deja de servir, la app la olvida sola y te la pregunta de nuevo. La contraseña sí viaja al servidor en cada importación, porque es allá donde se abre el PDF: por Tailscale ese tráfico va cifrado, pero si abres la app por HTTP dentro de tu red local, no.

## Dejar la app en cero

`./reset.sh` borra todos los usuarios y datos de esta instalación (pide escribir BORRAR). Por defecto guarda antes lo viejo en `../finanzas-datos-viejos-FECHA`; con `./reset.sh --borrar-todo` no guarda nada. Después, el primer usuario que se registra queda como propietario.

## Transferencias entre tus cuentas

Para mover plata de una cuenta tuya a otra (del banco a Nequi, pagar la tarjeta) usa **Transferir**: está en Inicio y como tercera pestaña al tocar **+**. Escribes el monto, de qué cuenta sale y a cuál entra. Se guardan dos movimientos emparejados con la categoría «Transferencias propias», así que los saldos cuadran y no cuenta como gasto ni como ingreso. Si borras una transferencia se van las dos mitades; para cambiarla, tócala en Movimientos y se abre su propio formulario.

## Iconos de las categorías

Cada categoría tiene un icono. Las que trae la app ya vienen con el suyo y las que crees lo escogen solo según el nombre («Viaje a Cartagena» → avión). Puedes cambiarlo a mano en Más → Categorías, junto con el color. Los iconos están dibujados dentro de la app (`app/static/icons.js`), así que no se descarga nada de internet.

## Saldo inicial: qué significa

El saldo de una cuenta es **saldo inicial + todos los movimientos registrados**. Por eso el saldo inicial no es lo que tienes hoy, sino lo que había en la cuenta **antes del movimiento más viejo que vayas a registrar**. Si creas la cuenta con lo que tienes hoy y después importas el extracto del mes pasado, esos movimientos se restan de ahí y el saldo queda mal.

Dos formas de hacerlo bien:

- **Antes de importar**: pon como saldo inicial el «saldo anterior» del extracto más viejo que vayas a subir (Nequi lo llama «Saldo anterior», Daviplata también).
- **Después, si ya quedó torcido**: abre la cuenta en Más → Mis cuentas. Ahí dice cuánto tendrías según lo registrado y hay una casilla para escribir cuánto tienes hoy de verdad: la app calcula el saldo inicial que hace que cuadre.

Ojo con Daviplata: el extracto muestra aparte el saldo de los bolsillos, que no entra en el «Nuevo saldo».

## Préstamos y deudas

Cuando alguien te presta plata, esa plata no es tuya: la debes. Por eso hay un tipo de cuenta aparte.

**Crear la deuda** (una vez por persona): Más → Mis cuentas → **+ Nueva cuenta**, atajo **«Préstamo que me hicieron»**, y le pones el nombre de quien te prestó. Saldo inicial 0.

**Cuando te prestan**: toca **+** → **Transferir**. Sale de la cuenta del préstamo, entra a donde haya caído la plata (Efectivo, Nequi, el banco…).

**Cuando pagas**: en Inicio, en el apartado **«Lo que debes»**, el botón **Pagar** abre la transferencia ya apuntando a esa deuda; solo eliges con qué cuenta pagas y cuánto. La deuda se va achicando hasta cero.

Las deudas van en su propio apartado, con su color, y **no se suman a «Te queda hoy» ni al total de tus cuentas**: ahí solo aparece la plata de la que dispones. En «Lo que debes» ves el total pendiente y cuánto falta en cada una.

Como son transferencias, ni el préstamo cuenta como ingreso ni el pago como gasto, que es lo correcto: lo que gastes con esa plata ya se registra por su lado.

Al revés funciona igual: si tú prestas, creas la cuenta de esa persona y transfieres hacia ella. Queda en positivo, que es lo que te deben, y aparece entre tus cuentas normales.

## El total de tus cuentas

En Inicio, el tercer recuadro, «Te queda hoy», muestra **el saldo real de tus cuentas ahora**, no la diferencia del mes; esa diferencia va debajo, en letra pequeña. El número no cambia al moverte de mes, porque es lo que tienes hoy.

La tarjeta de cuentas termina con una fila de **Total**: la suma de lo que tienes. Solo cuenta las cuentas del ámbito que estés viendo, así que lo personal y lo compartido nunca se mezclan; si tienes cuentas compartidas, el selector de arriba te deja ver su total aparte. Cuando alguna cuenta está en negativo (una tarjeta de crédito, por ejemplo), debajo del total aparece el desglose: cuánto tienes a favor y cuánto debes.

## Borrar varios movimientos

En Movimientos, el botón «Seleccionar» (junto a los totales) pone una casilla en cada fila. Marcas las que quieras, o «Marcar las que ves», y las borras de una. Si alguna es una transferencia, se borra con su pareja.

## Categorizar varios de una vez

Después de importar un extracto quedan muchos movimientos sin categoría. En Movimientos, toca «Seleccionar», marca los que correspondan a lo mismo y usa **«Categorizar»**: se le pone la misma categoría a todos. Si las descripciones de los marcados comparten una palabra, la app la detecta y te ofrece crear la regla para que la próxima vez se categorice solo.

## Atajos rápidos

Para los gastos que repites (el almuerzo, el bus, el café). Se crean en Más → Atajos rápidos, o marcando «Guardar como atajo rápido» al anotar un gasto. Aparecen en Inicio y con un toque quedan anotados con la fecha de hoy; el aviso que sale deja deshacerlo si te equivocaste. Hasta 12.

## Extractos que ya subiste

En Más → «Extractos que ya subiste» (o desde la pantalla de Importar) está la lista de cada archivo que importaste, agrupada por el mes al que pertenecen sus movimientos. De cada uno ves la cuenta, el período, cuántos movimientos trajo y cuántos quedan, y cuánto entró y salió. «Ver movimientos» te lleva a esos movimientos filtrados y «Deshacer» borra los que entraron con ese extracto, sin tocar lo que anotaste a mano. Los extractos que subiste antes de esta versión también aparecen: se agrupan por cuenta y por el minuto en que los subiste.

## Total de tus cuentas

En Inicio, debajo de «Lo que tienes en cada cuenta», aparece el **Total**: la suma de todos los saldos. Si alguna cuenta está en negativo (una tarjeta con deuda), debajo se desglosa en «A favor» y «Deudas», y el total es la resta de los dos. Solo suma las cuentas del ámbito que estés viendo: tus cuentas privadas, o las compartidas.

## Sin conexión

La app se puede abrir y usar sin señal. Funciona así:

- La primera vez que entras con conexión, el navegador guarda la app (un *service worker*) y la última información que viste.
- **Sin conexión puedes anotar gastos e ingresos**, también desde los atajos. Quedan en una cola, se ven en la lista marcados como «por enviar» y ya cuentan en los totales de Inicio.
- Abajo aparece un aviso: «Sin conexión · N por enviar».
- Cuando vuelve la conexión se envían solos (también al volver a abrir la app). Cada movimiento lleva un identificador propio del dispositivo, así que si se reenvía no se duplica.
- Lo que **no** funciona sin conexión: importar extractos, editar o borrar movimientos, transferencias, presupuestos, ahorro y los ajustes. Para eso hace falta el servidor.
- Con el servidor apagado la app no espera: si en unos segundos no contesta, abre con lo último guardado y el aviso dice de cuándo son los datos. En el APK entra directo, sin preguntar. Cada tanto comprueba si el servidor volvió, y «Reintentar» lo comprueba en el momento.
- Al entrar con conexión se guardan solas las pantallas principales del mes (Inicio, Movimientos, Ahorro y topes), aunque no las abras.
- Si el servidor rechaza alguno al enviarlo (por ejemplo, porque borraste la cuenta), el aviso lo marca como «con error» y puedes verlo y quitarlo de la cola.

Esto sirve igual en el navegador del celular y dentro de la app de Android, porque es la misma página.

## Quién puede crear un usuario

Por defecto solo entra quien reciba una invitación tuya. El propietario puede cambiarlo en Más → **Personas** → **«Cualquiera puede crear su usuario»**.

Con eso activado, cualquiera que alcance el servidor se registra solo, sin invitación: en la pantalla de entrar le aparece **«Crear una cuenta nueva»**. Como al servidor solo se llega por tu red de Tailscale, en la práctica pueden hacerlo las personas que tú agregues a esa red, y tu único trabajo es agregarlas ahí.

Piénsalo antes de activarlo si algún día publicas la app fuera de Tailscale (con Funnel o abriendo un puerto): ahí sí podría registrarse cualquiera de internet. Siempre puedes desactivarlo, y desactivar usuarios desde la misma pantalla.

Las **cuentas compartidas** siguen pidiendo código en cualquier caso: nadie ve tus cuentas sin que tú lo invites.

## Invitar a alguien

En Más → Personas → «+ Invitar persona» sale un enlace y un código. Hay dos caminos y conviene saber cuál dar:

- **El enlace** sirve si la persona lo abre en el navegador del celular o del PC, con Tailscale conectado. Ahí se crea su usuario.
- **El código** es para quien ya tiene la app de Android instalada: el enlace no entra dentro del APK, porque la app siempre arranca en su propia pantalla. En la pantalla de entrar hay un botón **«Me invitaron · tengo un código»** donde lo escribe (también acepta que peguen el enlace completo).

Lo mismo vale para unirse a una cuenta compartida.

## La sesión dentro de la app de Android

La ventana web que usan las apps de Android guarda las cookies en disco cada cierto rato, no al instante, así que si cierras la app poco después de entrar puede perder la sesión y volver a pedirte la contraseña.

Por eso, **solo dentro del APK**, la sesión se guarda además en el almacenamiento de la app. El servidor acepta la sesión por cookie (lo normal) o por la cabecera `X-Nummus-Session` (el respaldo de la app). En un navegador no cambia nada: la cookie sigue siendo `HttpOnly` y no se guarda ningún testigo.

La app sabe que está dentro del APK porque la pantalla de configuración la abre con `?app=1`.

## HTTPS con Tailscale (recomendado)

Los navegadores solo activan ciertas funciones en sitios con `https`. La más importante aquí es la que permite **abrir la app sin conexión**: sobre `http` sin cifrar no funciona. Tailscale resuelve el certificado sin que compres ni configures nada. Hay dos maneras.

### La rápida: servir desde la propia máquina

```bash
sudo tailscale set --operator=$USER     # una sola vez
tailscale serve --bg 8000
tailscale serve status
```

Te da `https://<máquina>.<tu-red>.ts.net`. Sirve, pero la dirección lleva el nombre del servidor, no el del servicio.

### La ordenada: que Nummus sea su propio dispositivo

Un contenedor de Tailscale aparte, que se une a tu red con el nombre `nummus` y publica la app por HTTPS. El servidor conserva su nombre y puedes montar otros servicios después, cada uno con el suyo.

1. Si tenías puesto el método rápido, quítalo para que no se pisen: `tailscale serve reset`.
2. En `login.tailscale.com` → **Settings** → **Keys** → **Generate auth key**. Con una de un solo uso basta: el estado queda guardado y no se vuelve a pedir.
3. Ponla en tu `.env`, junto con la línea que activa el archivo extra:

   ```
   TS_AUTHKEY=tskey-auth-...
   COMPOSE_FILE=docker-compose.yml:docker-compose.tailscale.yml
   ```

4. Levanta todo con el comando de siempre:

   ```bash
   docker compose up -d
   docker compose logs tailscale --tail 20
   ```

   En los registros debe aparecer que se autenticó. En el panel de Tailscale verás un dispositivo nuevo llamado **nummus**.
5. Abre `https://nummus.<tu-red>.ts.net`. La primera vez tarda unos segundos mientras emite el certificado.
6. Cuando funcione, borra `TS_AUTHKEY` del `.env`: ya no hace falta y es una credencial menos guardada por ahí.

El puerto 8000 sigue publicado para tu red local, así que `http://máquina:8000` continúa sirviendo. Si quieres que solo se entre por HTTPS, quita `FINANZAS_BIND=0.0.0.0` del `.env` (vuelve a escuchar solo en el propio servidor) y pon `FINANZAS_COOKIE_SECURE=1`, que hace que la sesión solo viaje cifrada.

## Cambiar de servidor desde la app

En la app de Android, Más → Mi usuario → Servidor → **Cambiar** te devuelve a la pantalla que pide la dirección. Útil si pasas de `http` a `https` o si cambias de servidor. En el navegador esa opción no aparece, porque ahí la dirección es la de la propia página.

## PIN al abrir la app

En Más → Mi usuario puedes poner un **PIN de 4 dígitos**. A partir de ahí, cada vez que abras la app te lo pide, sin cerrar tu sesión: moverte por la app no lo vuelve a preguntar. Si lo fallas cinco veces, o si tocas «Olvidé mi PIN», se cierra la sesión y hay que entrar con usuario y contraseña. Cerrar sesión también borra el PIN de ese dispositivo.

Es un candado de conveniencia: sirve para que nadie entre si coge tu teléfono desbloqueado. No cifra los datos, y cuatro dígitos son pocos, así que no sustituye a tu contraseña ni al bloqueo del propio teléfono. El PIN se guarda solo en ese dispositivo (nunca llega al servidor) y no se comparte entre el celular y el PC.

## El nombre

La app se llama **Nummus** («moneda» en latín). El nombre solo aparece de cara al usuario: la pestaña del navegador, el encabezado, el icono y el nombre con que queda al añadirla a la pantalla de inicio.

Por dentro no cambió nada: la carpeta sigue siendo `~/apps/finanzas`, el servicio de Docker se llama `finanzas` y las variables de entorno siguen con el prefijo `FINANZAS_`. Así los comandos y las copias de seguridad siguen funcionando igual. Si algún día quieres renombrar también la carpeta, hazlo con el contenedor apagado: `docker compose down`, `mv ~/apps/finanzas ~/apps/nummus`, y vuelve a levantarlo desde la carpeta nueva.

Si ya tenías la app añadida a la pantalla de inicio del celular, quítala y vuelve a añadirla para que tome el nombre y el icono nuevos.

## App para Android

El APK no lleva la app adentro: abre tu servidor por Tailscale. Así hay una sola base de datos, con cuentas compartidas, y gracias al modo sin conexión también sirve sin señal. Por eso solo hay que compilarlo una vez: los cambios de la app llegan al actualizar el servidor.

El proyecto está en `app-android/` y lo compila GitHub en sus propias máquinas (`.github/workflows/android.yml`), así que no necesitas instalar el SDK de Android. El paso a paso, desde crear la cuenta de GitHub hasta instalar el APK en el celular, está en `GUIA-GITHUB.md`. Cada compilación publica además el APK como «release», con un enlace fijo de descarga que sirve sin cuenta de GitHub.

El botón «atrás» del celular lo maneja `app-android/native/MainActivity.java`: cierra lo que esté abierto, si no vuelve a Inicio, y en Inicio hay que tocarlo dos veces para salir.

La dirección del servidor **no va dentro del APK**: la app la pregunta la primera vez que se abre y la guarda en el teléfono. Por eso el APK es genérico (sirve para cualquiera con su propio servidor), publicarlo no revela nada de tu red, y si tu dirección cambia basta corregirla en la app.
