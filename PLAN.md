# Nummus: plan de la página y la app

## Fase 1 · La página (en tu servidor, PC y celular)

**Hecho**
- Interfaz simple: 4 pestañas (Inicio, Movimientos, Ahorro, Más), guía de primeros pasos.
- Anotar con botones: «Anotar gasto» / «Anotar ingreso» en Inicio, categoría y cuenta como botones con icono.
- Iconos de línea dibujados en el código (`app/static/icons.js`); el icono de una categoría sale de su nombre.
- Importar extractos en PDF, Excel o CSV (con contraseña del PDF si la pide).
- PDF de Nequi (texto) y de Daviplata (imagen, con OCR) probados contra extractos reales: los totales cuadran con el resumen del propio extracto.
- `reset.sh` para dejar la app en cero.

- Transferencias entre cuentas propias en un solo paso (dos movimientos emparejados, no cuentan como gasto).
- Icono por categoría, elegible a mano o adivinado por el nombre (base de datos v5).

- Borrar varios movimientos seleccionándolos.
- Lista de extractos importados por mes, con «deshacer».
- Ayuda para cuadrar el saldo inicial con lo que hay hoy en la cuenta.

- Categorizar varios movimientos de una vez, con regla sugerida a partir de lo que tienen en común.
- Atajos de gasto frecuente en Inicio, con deshacer.

**Siguiente (en este orden)**
1. Probar el lector con un extracto real de Bancolombia (falta ese banco).
2. Recordatorio suave si pasan días sin anotar nada.

## Fase 2 · Sin conexión (hecho) y app Android

**Hecho**: la página funciona sin conexión para anotar (service worker + cola en IndexedDB), con envío automático al volver la red e identificador por dispositivo para no duplicar.

Con eso, la app Android deja de necesitar una base de datos aparte: basta con empaquetar esta misma página. Un solo juego de datos, cuentas compartidas incluidas, y sigue sirviendo sin señal.

## Fase 3 · App Android independiente (si algún día hace falta)

Objetivo: instalar un APK y usarla sin servidor ni instalar nada más.

| Decisión | Propuesta |
|---|---|
| Empaquetado | Capacitor: la misma interfaz de la página dentro de una app Android |
| Datos | SQLite local en el celular (cifrado con SQLCipher), funciona sin internet |
| Lógica | Pasar de Python a JavaScript: importador CSV/Excel/PDF, resumen, topes, ahorro. Se reutilizan el esquema SQL y las pruebas |
| PDF | pdf.js dentro de la app (misma heurística que `pdfstatement.py`) |
| Acceso y recuperación | Inicio de sesión con Google; PIN o huella en el día a día |
| Copias | Carpeta privada en el Google Drive de cada usuario, automática (diaria/semanal) y restaurable |
| Compilar | GitHub Actions genera el APK en la nube; tú lo descargas, sin instalar Android Studio |
| Cuentas compartidas | Segunda versión (carpeta compartida de Drive entre dos personas) |

**Cómo se reutiliza lo ya hecho**

La interfaz (`app.js`) habla con el servidor por una sola función, `api('/ruta')`. En Android esa función no sale a la red: responde una capa local en JavaScript que implementa las mismas rutas contra la base SQLite del celular. Así la pantalla, los iconos, el importador visual y el ahorro quedan idénticos y solo se reescribe lo que hoy hace Python.

La app del celular es de **una sola persona por dispositivo**: no lleva invitaciones, personas ni cuentas compartidas (eso necesita servidor y queda para después). Lo demás —cuentas, movimientos, categorías con icono, transferencias, topes, ahorro, importar, exportar— va completo.

**Pasos**
1. Proyecto Capacitor con la interfaz actual y la base local.
2. Portar el importador y los cálculos a JavaScript, con las mismas pruebas.
3. Inicio de sesión con Google y respaldo en Drive (requiere que crees un proyecto gratuito en Google Cloud; te guío).
4. Flujo de GitHub Actions para compilar y firmar el APK.
5. Prueba en un celular real y entrega del APK.

**Qué tienes que hacer tú:** crear el proyecto de Google Cloud (una vez), probar el APK en tu celular y mandarme extractos reales con los datos sensibles tachados.
