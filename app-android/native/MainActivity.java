package app.nummus.movil;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/**
 * Botón «atrás»: decide la página (window.nummusAtras). Si hay algo abierto lo cierra, si no vuelve a
 * Inicio, y solo cuando contesta «salir» se cierra la app, tocando dos veces seguidas.
 * El flujo de GitHub copia este archivo encima del que genera Capacitor.
 */
public class MainActivity extends BridgeActivity {

    private static final long ESPERA_MS = 2000;
    private static final String PREGUNTA =
        "(function(){try{return window.nummusAtras?window.nummusAtras():'salir'}catch(e){return 'salir'}})()";

    private long ultimoToque = -ESPERA_MS;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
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
