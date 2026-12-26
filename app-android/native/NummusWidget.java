package app.nummus.movil;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

/** Botones «Gasto» e «Ingreso» para la pantalla de inicio. No muestran saldos ni corren de fondo. */
public class NummusWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context ctx, AppWidgetManager manager, int[] ids) {
        for (int id : ids) {
            RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.nummus_widget);
            v.setOnClickPendingIntent(R.id.nummus_gasto, abrir(ctx, MainActivity.ANOTAR_GASTO, 1));
            v.setOnClickPendingIntent(R.id.nummus_ingreso, abrir(ctx, MainActivity.ANOTAR_INGRESO, 2));
            manager.updateAppWidget(id, v);
        }
    }

    private static PendingIntent abrir(Context ctx, String accion, int codigo) {
        Intent i = new Intent(ctx, MainActivity.class).setAction(accion).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(ctx, codigo, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
