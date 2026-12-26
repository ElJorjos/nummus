// Pone lo propio de Nummus en el proyecto que genera «npx cap add android»:
// el botón atrás, los atajos del icono y el botón de la pantalla de inicio.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));
const main = join(process.argv[2] || join(aqui, '..', 'android'), 'app', 'src', 'main');

for (const f of ['MainActivity.java', 'NummusWidget.java']) cpSync(join(aqui, f), join(main, 'java', 'app', 'nummus', 'movil', f));
cpSync(join(aqui, 'res'), join(main, 'res'), { recursive: true });

const ruta = join(main, 'AndroidManifest.xml');
let xml = readFileSync(ruta, 'utf8');
const antesDe = (marca, texto) => {
  const i = xml.indexOf(marca);
  if (i < 0) throw new Error(`No encontré ${marca} en AndroidManifest.xml`);
  xml = xml.slice(0, i) + texto + xml.slice(i);
};
if (!xml.includes('.NummusWidget')) {
  antesDe('</activity>', '    <meta-data android:name="android.app.shortcuts" android:resource="@xml/nummus_atajos" />\n        ');
  antesDe('</application>', `    <receiver android:name=".NummusWidget" android:exported="false" android:label="@string/nummus_widget">
            <intent-filter><action android:name="android.appwidget.action.APPWIDGET_UPDATE" /></intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/nummus_widget_info" />
        </receiver>
    `);
  writeFileSync(ruta, xml);
}
console.log('Listo: botón atrás y acceso rápido.');
