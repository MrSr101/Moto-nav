package pt.rotacurva.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/* Notificação fixa durante a viagem (não sai com o dedo) e "serviço em primeiro plano" de localização: com ele o
   Android deixa o GPS e a voz a funcionar com o ecrã desligado ou com outra app à frente. Termina quando a
   viagem acaba (rideStop na página). Tocar na notificação volta ao mapa. */
public class RideService extends Service {
    static final String CH = "viagem";
    static final int ID = 7;
    PowerManager.WakeLock lock;

    @Override public int onStartCommand(Intent i, int flags, int id) {
        String title = i != null && i.getStringExtra("title") != null ? i.getStringExtra("title") : "Rota Curva";
        String text = i != null && i.getStringExtra("text") != null ? i.getStringExtra("text") : "";
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null) {
            NotificationChannel c = new NotificationChannel(CH, "Viagem em curso", NotificationManager.IMPORTANCE_LOW);
            c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0,
            new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CH) : new Notification.Builder(this);
        Notification n = b.setContentTitle(title).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text))
            .setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentIntent(open)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setCategory(Notification.CATEGORY_NAVIGATION).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(ID, n);
        if (lock == null) {
            lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rotacurva:viagem");
            lock.acquire(12 * 3600 * 1000L); // no máximo 12 h, por segurança
        }
        return START_NOT_STICKY;
    }
    @Override public void onDestroy() {
        if (lock != null && lock.isHeld()) lock.release();
        stopForeground(true);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent i) { return null; }
}
