package app.nummus.movil;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/**
 * Botón «atrás»: decide la página (window.nummusAtras). Si hay algo abierto lo cierra, si no vuelve a
 * Inicio, y solo cuando contesta «salir» se cierra la app, tocando dos veces seguidas.
 *
 * Acceso rápido: el botón de la pantalla de inicio (NummusWidget) y los atajos del icono abren la app
 * con una acción; la página pregunta cuál con NummusNativo.pedido() cuando ya está lista.
 * native/preparar.mjs copia este archivo encima del que genera Capacitor.
 */
public class MainActivity extends BridgeActivity {

    static final String ANOTAR_GASTO = "app.nummus.movil.ANOTAR_GASTO";
    static final String ANOTAR_INGRESO = "app.nummus.movil.ANOTAR_INGRESO";
    private static final String AVISAR = "window.nummusAbrir&&window.nummusAbrir()";

    private static final long ESPERA_MS = 2000;
    private static final String PREGUNTA =
        "(function(){try{return window.nummusAtras?window.nummusAtras():'salir'}catch(e){return 'salir'}})()";

    private long ultimoToque = -ESPERA_MS;
    private volatile String pedido = "";

    /** Lo único que la página puede pedirle al teléfono: qué se quería anotar y poner el botón. */
    private class Puente {

        @JavascriptInterface
        public String pedido() {
            String p = pedido;
            pedido = "";
            return p;
        }

        @JavascriptInterface
        public boolean puedeBoton() {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O;
        }

        /** Android muestra su propia ventana para confirmar. */
        @JavascriptInterface
        public boolean ponerBoton() {
            if (!puedeBoton()) return false;
            AppWidgetManager m = AppWidgetManager.getInstance(MainActivity.this);
            return (
                m.isRequestPinAppWidgetSupported() &&
                m.requestPinAppWidget(new ComponentName(MainActivity.this, NummusWidget.class), null, null)
            );
        }
    }

    private void leerPedido(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        // Al volver desde «recientes» Android repite el último intent: ese ya se atendió.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (ANOTAR_GASTO.equals(intent.getAction())) pedido = "gasto";
        else if (ANOTAR_INGRESO.equals(intent.getAction())) pedido = "ingreso";
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        leerPedido(intent);
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (web != null && !pedido.isEmpty()) web.evaluateJavascript(AVISAR, null);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState == null) leerPedido(getIntent());
        if (getBridge() != null) getBridge().getWebView().addJavascriptInterface(new Puente(), "NummusNativo");
        getOnBackPressedDispatcher()
            .addCallback(
                this,
                new OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        WebView web = getBridge() == null ? null : getBridge().getWebView();
                        if (web == null) {
                            finish();
                            return;
                        }
                        web.evaluateJavascript(
                            PREGUNTA,
                            respuesta -> {
                                if ("\"salir\"".equals(respuesta)) salirConDosToques();
                                else ultimoToque = -ESPERA_MS;
                            }
                        );
                    }
                }
            );
    }

    private void salirConDosToques() {
        long ahora = SystemClock.elapsedRealtime();
        if (ahora - ultimoToque < ESPERA_MS) {
            finish();
            return;
        }
        ultimoToque = ahora;
        Toast.makeText(this, "Toca atrás otra vez para salir", Toast.LENGTH_SHORT).show();
    }
}
