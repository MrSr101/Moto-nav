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
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.TextView;

/* Notificação fixa durante a viagem (não sai com o dedo) e "serviço em primeiro plano" de localização: com ele o
   Android deixa o GPS e a voz a funcionar com o ecrã desligado ou com outra app à frente. Termina quando a
   viagem acaba (rideStop na página). Tocar na notificação volta ao mapa.
   Atalho por cima das outras apps (como o Waze): com a app em segundo plano (uma chamada, outra app) aparece
   em cima uma barra "🏍️ Rota Curva · …" que se arrasta e, com um toque, volta ao mapa. Precisa da
   autorização "Mostrar sobre outras apps" (pedida uma vez pela página). */
public class RideService extends Service {
    static volatile android.graphics.Bitmap icon; // ícone pequeno da notificação (MainActivity.rideIcon)
    static final String CH = "viagem";
    static final int ID = 7;
    PowerManager.WakeLock lock;
    static RideService me;
    static boolean appVisible = true;
    static String lastText = "";
    TextView bubble;
    WindowManager.LayoutParams bp;

    static void setAppVisible(boolean v) { appVisible = v; if (me != null) me.updateBubble(); }

    void updateBubble() {
        boolean want = !appVisible && Build.VERSION.SDK_INT >= 26 && Settings.canDrawOverlays(this);
        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (!want) {
            if (bubble != null) { try { wm.removeView(bubble); } catch (Exception e) { /* já saiu */ } bubble = null; }
            return;
        }
        if (bubble == null) {
            bubble = new TextView(this);
            bubble.setTextColor(0xFFFFFFFF);
            bubble.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18); // grande: com luvas
            bubble.setMaxLines(2);
            int pad = (int) (14 * getResources().getDisplayMetrics().density);
            bubble.setPadding(pad * 3 / 2, pad, pad * 3 / 2, pad);
            bubble.setMinWidth((int) (220 * getResources().getDisplayMetrics().density));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xF0171A1D); bg.setCornerRadius(pad * 2); bg.setStroke(3, 0xFFA994FF);
            bubble.setBackground(bg);
            bp = new WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
            bp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            bp.y = (int) (40 * getResources().getDisplayMetrics().density);
            // arrastar para o lado que der jeito; um toque (sem arrastar) volta ao mapa
            bubble.setOnTouchListener(new android.view.View.OnTouchListener() {
                float sx, sy; int ox, oy; boolean moved;
                @Override public boolean onTouch(android.view.View v, MotionEvent e) {
                    switch (e.getAction()) {
                        case MotionEvent.ACTION_DOWN: sx = e.getRawX(); sy = e.getRawY(); ox = bp.x; oy = bp.y; moved = false; return true;
                        case MotionEvent.ACTION_MOVE:
                            if (Math.abs(e.getRawX() - sx) + Math.abs(e.getRawY() - sy) > 20) moved = true;
                            if (moved) { bp.x = ox + (int) (e.getRawX() - sx); bp.y = oy + (int) (e.getRawY() - sy); wm.updateViewLayout(bubble, bp); }
                            return true;
                        case MotionEvent.ACTION_UP:
                            if (!moved) startActivity(new Intent(RideService.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
                            return true;
                        default: return false;
                    }
                }
            });
            try { wm.addView(bubble, bp); } catch (Exception e) { bubble = null; return; }
        }
        bubble.setText("🏍️ Rota Curva" + (lastText.isEmpty() ? " · voltar ao mapa" : "\n" + lastText));
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        String title = i != null && i.getStringExtra("title") != null ? i.getStringExtra("title") : "Rota Curva";
        String text = i != null && i.getStringExtra("text") != null ? i.getStringExtra("text") : "";
        me = this; lastText = text;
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
        // ícone vivo (seta da próxima viragem ou velocidade), desenhado pela página (android.js)
        android.graphics.Bitmap ic = icon;
        if (ic != null) b.setSmallIcon(android.graphics.drawable.Icon.createWithBitmap(ic));
        else b.setSmallIcon(android.R.drawable.ic_menu_mylocation);
        Notification n = b.setContentTitle(title).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setCategory(Notification.CATEGORY_NAVIGATION).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(ID, n);
        if (lock == null) {
            lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rotacurva:viagem");
            lock.acquire(12 * 3600 * 1000L); // no máximo 12 h, por segurança
        }
        updateBubble();
        return START_NOT_STICKY;
    }
    @Override public void onDestroy() {
        appVisible = true; updateBubble(); appVisible = MainActivity.visible; me = null;
        if (lock != null && lock.isHeld()) lock.release();
        stopForeground(true);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent i) { return null; }
}
