# Guía: subir Nummus a GitHub y compilar el APK

Dos cosas a la vez: aprendes git y GitHub con tu propio proyecto, y de paso GitHub te compila la app de Android sin que instales nada pesado en el servidor.

Todos los comandos van en tu servidor, dentro de `~/apps/finanzas`.

---

## Antes de empezar: qué es cada cosa

- **git** es un programa que guarda la historia de tus archivos: cada cambio queda registrado y puedes volver atrás. Vive en tu máquina.
- **GitHub** es una página donde puedes guardar una copia de esa historia, para tenerla respaldada y para que otras máquinas la usen.
- **Un repositorio** (o «repo») es tu proyecto con su historia.
- **Un commit** es una foto de tus archivos en un momento, con un mensaje que dice qué cambiaste.
- **Push** es mandar tus commits a GitHub. **Pull** es traerse lo que haya allá.
- **GitHub Actions** son tareas que GitHub ejecuta en sus propias máquinas cuando tú le digas. Eso es lo que va a compilar el APK.

Una advertencia que importa: lo que subas a GitHub queda guardado ahí. Por eso el archivo `.gitignore` de este proyecto deja fuera `data/` (tu base de datos), `backups/` y `.env`. **Tus movimientos y tus contraseñas no se suben.** Solo sube el código.

---

## Paso 1. Crear la cuenta

Entra a <https://github.com> y crea una cuenta si no tienes. Te pedirá un correo y verificarlo.

## Paso 2. Instalar git y la herramienta de GitHub

```bash
sudo apt update
sudo apt install -y git gh
```

`gh` es el programa oficial de GitHub para la terminal. Evita tener que pelear con contraseñas y llaves.

## Paso 3. Decirle a git quién eres

Cada commit lleva tu nombre. Pon el tuyo y el correo de GitHub:

```bash
git config --global user.name "Tu Nombre"
git config --global user.email "tu-correo@ejemplo.com"
git config --global init.defaultBranch main
```

## Paso 4. Conectar la terminal con tu cuenta

```bash
gh auth login
```

Te hace unas preguntas. Responde así:

- *What account do you want to log into?* → **GitHub.com**
- *What is your preferred protocol?* → **HTTPS**
- *Authenticate Git with your GitHub credentials?* → **Yes**
- *How would you like to authenticate?* → **Login with a web browser**

Te muestra un código de ocho caracteres (algo como `ABCD-1234`). Cópialo, abre <https://github.com/login/device> en tu PC, pega el código y autoriza. Cuando la terminal diga `Logged in as ...`, listo.

## Paso 5. Empezar la historia del proyecto

```bash
cd ~/apps/finanzas
git init
git add .
git status
```

- `git init` crea la historia (una carpeta oculta `.git`).
- `git add .` marca todos los archivos para la primera foto.
- `git status` te muestra qué va a entrar. **Revísalo**: no debe aparecer nada dentro de `data/`, ni `.env`, ni `backups/`. Si aparecen, avísame antes de seguir.

Ahora la primera foto:

```bash
git commit -m "Primera versión de Nummus"
```

## Paso 6. Subirlo a GitHub

```bash
gh repo create nummus --private --source=. --remote=origin --push
```

Eso crea el repositorio **privado** (solo tú lo ves), lo conecta con tu carpeta y sube todo. Al terminar te da la dirección, algo como `https://github.com/tu-usuario/nummus`. Ábrela y vas a ver tus archivos.

Si prefieres que cualquiera pueda verlo, cambia `--private` por `--public`. Para esto yo lo dejaría privado.

## Paso 7. Guardar la dirección de tu servidor como secreto

El APK no lleva la app adentro: abre tu servidor. Hay que decirle dónde está, pero **sin escribirlo en el código**, para que la dirección de tu red no quede publicada si algún día haces público el repositorio. Para eso GitHub tiene los «secretos»: valores que solo ve la máquina que compila.

Averigua tu dirección:

```bash
tailscale ip -4
```

Entra a tu repositorio en GitHub → **Settings** → **Secrets and variables** → **Actions** → botón **New repository secret**:

- *Name*: `SERVER_URL`
- *Secret*: `http://100.x.y.z:8000` (con tu dirección), o `http://nombre-de-tu-servidor:8000` si tienes MagicDNS activo en Tailscale. Esta segunda es mejor, porque si la dirección cambia el nombre sigue sirviendo.

Dale **Add secret**. Queda guardado y ni tú lo puedes volver a leer: solo reemplazarlo.

Al compilar, GitHub mete ese valor en la configuración. Si falta el secreto, la compilación se detiene de una con un mensaje claro en vez de generarte un APK que no conecta.

## Paso 8. Compilar el APK

El `git push` anterior ya lanzó la compilación. Para verla:

1. Abre tu repositorio en GitHub.
2. Pestaña **Actions**.
3. Entra a la tarea «Compilar el APK de Nummus» que está corriendo.

Tarda entre cinco y diez minutos la primera vez. Cuando termine con un chulo verde, baja hasta **Artifacts** y descarga **nummus-apk**. Viene en un `.zip`; adentro está `app-debug.apk`.

Si sale una equis roja, entra al paso que falló, copia el error y pásamelo.

Para volver a compilar cuando quieras, sin cambiar nada: en Actions, elige el flujo a la izquierda y usa el botón **Run workflow**.

## Compartir el APK con otras personas

Los archivos de la pestaña Actions solo los puede bajar alguien con cuenta de GitHub. Por eso la receta, además, publica el APK como **release**, que sí deja un enlace de descarga directa:

```
https://github.com/TU-USUARIO/nummus/releases/latest/download/nummus.apk
```

Ese enlace es fijo: siempre apunta al último APK compilado, así que lo puedes mandar una vez por WhatsApp y sirve para siempre. Funciona sin cuenta de GitHub, siempre que el repositorio sea público.

Ten presente que el APK lleva adentro la dirección de tu servidor. Es un nombre de Tailscale, que no existe fuera de tu red: quien lo instale sin estar en tu red solo verá la pantalla de «no pude conectarme». Si aun así prefieres que esa dirección no quede al alcance de cualquiera, deja el repositorio privado y pasa el archivo a mano.

## Paso 9. Instalarlo en el celular

1. Pasa el `app-debug.apk` al teléfono (por cable, por Drive, o abriendo GitHub desde el celular).
2. Ábrelo. Android te dirá que esa fuente no está permitida: dale **Configuración** y activa el permiso para instalar desde ahí.
3. Instala y abre. Tiene que estar Tailscale conectado.

Es una app sin firmar de las llamadas «debug». Para uso personal sirve perfecto. No se puede subir a la Play Store así, pero no lo necesitas.

---

## Qué pasa de aquí en adelante

- **Si cambio la app** (pantallas, iconos, lo que sea): actualizas el servidor como siempre y la app del celular ya lo tiene. **No hay que recompilar el APK.**
- **Solo hay que recompilar** si cambias el nombre de la app, su icono, o la dirección del servidor.
- Para guardar en GitHub cada versión nueva que te mande:

  ```bash
  cd ~/apps/finanzas
  git add .
  git commit -m "lo que cambió"
  git push
  ```

  Así tienes la historia completa del proyecto y un respaldo del código fuera del servidor.

## Comandos de git que vas a usar siempre

| Comando | Para qué |
|---|---|
| `git status` | Qué cambió desde la última foto |
| `git diff` | Ver exactamente qué líneas cambiaron |
| `git add .` | Marcar todo lo cambiado para la próxima foto |
| `git commit -m "mensaje"` | Tomar la foto |
| `git push` | Mandarla a GitHub |
| `git log --oneline` | Ver la lista de fotos anteriores |
