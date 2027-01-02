package pt.rotacurva.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/* Notificação FIXA da Rota Curva e "serviço em primeiro plano" de localização.
   - Está sempre lá enquanto a app estiver aberta (com ou sem rota). Desde o Android 14 o telemóvel deixa
     afastar estas notificações com o dedo: se a afastares, volta sozinha 5 s depois. Sai quando fechas a app.
   - Na barra de cima: a seta do ícone da app (res/drawable/ic_seta.xml).
   - A andar (a navegar, a gravar uma volta ou em movimento; a página diz quando, ver js/android.js) mantém o
     telemóvel acordado (GPS e voz com o ecrã desligado) e, com a app em segundo plano, mostra por cima das outras
     apps o atalho (como o Waze): seta da próxima viragem, distância, estrada, próxima curva (número 1–6 com a cor
     e o desenho), velocidade e chegada. Arrasta-se para o lado que der jeito; um toque volta ao mapa.
     Precisa da autorização "Mostrar sobre outras apps" (pedida uma vez pela página).
   Os dados chegam da página (MainActivity.Bridge.rideInfo) em JSON + desenhos em PNG. */
public class RideService extends Service {
    static final String CH = "viagem";
    static final int ID = 7;
    static final int ACCENT = 0xFFA994FF, BG = 0xF2171A1D, MUTED = 0xFF98A0A6;
    static RideService me;
    static boolean appVisible = true;
    // o que a página mandou por último
    static volatile JSONObject info = new JSONObject();
    static volatile Bitmap arrow, curve, icon;
    static volatile boolean riding = false;
    static String lastText = ""; // apps antigas (ride(title, text))

    PowerManager.WakeLock lock;
    boolean fg = false; // já está em primeiro plano (com a notificação)
    final Handler ui = new Handler(Looper.getMainLooper());
    View bubble;
    WindowManager.LayoutParams bp;
    ImageView bArrow, bCurve, bLogo;
    TextView bDist, bRoad, bGrade, bCurveDist, bSpeed, bSpeedU, bFoot;
    View bCurveBox, bNavBox, bDivider;

    static void setAppVisible(boolean v) { appVisible = v; if (me != null) me.updateBubble(); }

    /* a página mandou dados novos: atualiza a notificação e o atalho */
    static void refresh() { if (me != null) me.ui.post(() -> { if (me != null) me.apply(); }); }

    String str(String k, String def) { String v = info.optString(k, ""); return v.isEmpty() ? def : v; }
    float dp(float v) { return v * getResources().getDisplayMetrics().density; }

    Notification build() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH) == null) {
            NotificationChannel c = new NotificationChannel(CH, "Rota Curva aberta", NotificationManager.IMPORTANCE_LOW);
            c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0,
            new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        // afastada com o dedo (Android 14+): volta 5 s depois
        PendingIntent back = PendingIntent.getService(this, 1, new Intent(this, RideService.class).setAction("repor"),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        boolean nav = info.optBoolean("nav", false);
        String title = str("title", "Rota Curva"), text = info.has("text") ? info.optString("text", "") : lastText;
        Notification.Builder b = new Notification.Builder(this, CH)
            .setSmallIcon(R.drawable.ic_seta).setColor(ACCENT)
            .setContentTitle(title).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text))
            .setContentIntent(open).setDeleteIntent(back)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setCategory(Notification.CATEGORY_NAVIGATION);
        if (nav && arrow != null) b.setLargeIcon(arrow); // a seta da próxima viragem, ao lado do texto
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    void apply() {
        boolean was = lock != null && lock.isHeld();
        if (riding && !was) {
            if (lock == null) lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rotacurva:viagem");
            lock.acquire(12 * 3600 * 1000L); // no máximo 12 h, por segurança
        } else if (!riding && was) lock.release();
        try { getSystemService(NotificationManager.class).notify(ID, build()); } catch (Exception e) { /* nada */ }
        updateBubble();
    }

    /* ---------- atalho por cima das outras apps ---------- */
    TextView text(float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setTypeface(Typeface.create("sans-serif-condensed", bold ? Typeface.BOLD : Typeface.NORMAL));
        t.setIncludeFontPadding(false);
        t.setSingleLine(true);
        t.setEllipsize(TextUtils.TruncateAt.END);
        return t;
    }
    View makeBubble() {
        int p = (int) dp(10);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(p, p, (int) dp(14), p);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(BG); bg.setCornerRadius(dp(22)); bg.setStroke((int) dp(2), ACCENT);
        root.setBackground(bg);
        root.setElevation(dp(8));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(row);

        // próxima viragem: seta + distância + estrada
        LinearLayout nav = new LinearLayout(this);
        nav.setOrientation(LinearLayout.HORIZONTAL); nav.setGravity(Gravity.CENTER_VERTICAL);
        bArrow = new ImageView(this);
        nav.addView(bArrow, new LinearLayout.LayoutParams((int) dp(68), (int) dp(68)));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding((int) dp(8), 0, (int) dp(6), 0);
        bDist = text(40, Color.WHITE, true);
        bRoad = text(17, MUTED, true);
        bRoad.setMaxWidth((int) dp(150));
        col.addView(bDist); col.addView(bRoad);
        nav.addView(col);
        bNavBox = nav;
        row.addView(nav);
        // sem rota: a seta do ícone da app
        bLogo = new ImageView(this);
        bLogo.setImageResource(R.drawable.ic_seta);
        bLogo.setColorFilter(ACCENT);
        row.addView(bLogo, new LinearLayout.LayoutParams((int) dp(44), (int) dp(44)));

        // próxima curva: desenho com o número 1–6 por cima (cor da gravidade) e a distância por baixo
        LinearLayout cb = new LinearLayout(this);
        cb.setOrientation(LinearLayout.VERTICAL); cb.setGravity(Gravity.CENTER_HORIZONTAL);
        cb.setPadding((int) dp(6), 0, (int) dp(6), 0);
        FrameLayout fr = new FrameLayout(this);
        bCurve = new ImageView(this);
        fr.addView(bCurve, new FrameLayout.LayoutParams((int) dp(60), (int) dp(60)));
        bGrade = text(34, Color.WHITE, true);
        bGrade.setShadowLayer(dp(3), 0, 0, Color.BLACK);
        fr.addView(bGrade, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.START));
        cb.addView(fr);
        bCurveDist = text(16, Color.WHITE, true);
        cb.addView(bCurveDist);
        bCurveBox = cb;
        row.addView(cb);

        // velocidade
        bDivider = new View(this);
        bDivider.setBackgroundColor(0xFF343A40);
        LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams((int) dp(2), (int) dp(52));
        dl.setMargins((int) dp(6), 0, (int) dp(10), 0);
        row.addView(bDivider, dl);
        LinearLayout sp = new LinearLayout(this);
        sp.setOrientation(LinearLayout.VERTICAL); sp.setGravity(Gravity.CENTER_HORIZONTAL);
        bSpeed = text(38, Color.WHITE, true);
        bSpeedU = text(12, MUTED, true); bSpeedU.setText("km/h");
        sp.addView(bSpeed); sp.addView(bSpeedU);
        row.addView(sp);

        // em baixo: chegada e o que falta (ou "toca para voltar ao mapa")
        bFoot = text(16, MUTED, true);
        bFoot.setPadding((int) dp(4), (int) dp(6), 0, 0);
        root.addView(bFoot);
        return root;
    }
    void fillBubble() {
        boolean nav = info.optBoolean("nav", false);
        bNavBox.setVisibility(nav ? View.VISIBLE : View.GONE);
        bLogo.setVisibility(nav ? View.GONE : View.VISIBLE);
        if (nav) {
            if (arrow != null) bArrow.setImageBitmap(arrow);
            bDist.setText(str("dist", ""));
            bRoad.setText(str("road", ""));
            bRoad.setVisibility(str("road", "").isEmpty() ? View.GONE : View.VISIBLE);
            bFoot.setText("Chegada " + str("eta", "--:--") + " · " + str("left", "") + " · " + str("dur", ""));
        } else bFoot.setText(str("text", lastText.isEmpty() ? "Toca para voltar ao mapa" : lastText));
        JSONObject c = info.optJSONObject("curve");
        if (nav && c != null && curve != null) {
            bCurveBox.setVisibility(View.VISIBLE);
            bCurve.setImageBitmap(curve);
            bGrade.setText(c.optString("grade", ""));
            int col = Color.WHITE;
            try { col = parseColor(c.optString("color", "")); } catch (Exception e) { /* fica branco */ }
            bGrade.setTextColor(col);
            bCurveDist.setText(c.optString("dist", ""));
        } else bCurveBox.setVisibility(View.GONE);
        String v = str("speed", "");
        bSpeed.setText(v.isEmpty() ? "--" : v);
    }
    // "rgb(255, 136, 0)" (o que a página dá) ou "#ff8800"
    static int parseColor(String s) {
        s = s.trim();
        if (s.startsWith("rgb")) {
            String[] p = s.substring(s.indexOf('(') + 1, s.indexOf(')')).split(",");
            return Color.rgb(Integer.parseInt(p[0].trim()), Integer.parseInt(p[1].trim()), Integer.parseInt(p[2].trim()));
        }
        return Color.parseColor(s);
    }

    void updateBubble() {
        boolean want = !appVisible && (riding || "teste".equals(info.optString("mode"))) && Settings.canDrawOverlays(this);
        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (!want) {
            if (bubble != null) { try { wm.removeView(bubble); } catch (Exception e) { /* já saiu */ } bubble = null; }
            return;
        }
        if (bubble == null) {
            bubble = makeBubble();
            bp = new WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
            bp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            bp.y = (int) dp(40);
            // arrastar para o lado que der jeito; um toque (sem arrastar) volta ao mapa
            bubble.setOnTouchListener(new View.OnTouchListener() {
                float sx, sy; int ox, oy; boolean moved;
                @Override public boolean onTouch(View v, MotionEvent e) {
                    switch (e.getAction()) {
                        case MotionEvent.ACTION_DOWN: sx = e.getRawX(); sy = e.getRawY(); ox = bp.x; oy = bp.y; moved = false; return true;
                        case MotionEvent.ACTION_MOVE:
                            if (Math.abs(e.getRawX() - sx) + Math.abs(e.getRawY() - sy) > 20) moved = true;
                            if (moved) { bp.x = ox + (int) (e.getRawX() - sx); bp.y = oy + (int) (e.getRawY() - sy); try { wm.updateViewLayout(bubble, bp); } catch (Exception x) { /* nada */ } }
                            return true;
                        case MotionEvent.ACTION_UP:
                            if (!moved) startActivity(new Intent(RideService.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
                            return true;
                        default: return false;
                    }
                }
            });
            fillBubble();
            try { wm.addView(bubble, bp); } catch (Exception e) { bubble = null; return; }
        } else fillBubble();
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (i != null && "repor".equals(i.getAction())) {
            if (!fg) { stopSelf(); return START_NOT_STICKY; } // a app já fechou
            // afastaste a notificação: volta 5 s depois (com a app aberta não sai)
            ui.postDelayed(() -> { if (me != null) apply(); }, 5000);
            return START_NOT_STICKY;
        }
        // apps antigas / teste do atalho: título e texto diretos
        if (i != null && i.getStringExtra("text") != null) {
            lastText = i.getStringExtra("text");
            try { JSONObject o = new JSONObject(); o.put("title", i.getStringExtra("title")); o.put("text", lastText); if (i.getBooleanExtra("teste", false)) o.put("mode", "teste"); info = o; } catch (Exception e) { /* nada */ }
        }
        me = this;
        Notification n = build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(ID, n);
            fg = true;
        } catch (Exception e) { stopSelf(); return START_NOT_STICKY; } // sem autorização de localização: tenta outra vez mais tarde
        apply();
        return START_NOT_STICKY;
    }
    // tiraste a app dos recentes: fecha tudo
    @Override public void onTaskRemoved(Intent root) {
        if (riding) Gravar.comecar(this, false); // a meio de uma volta: continua a gravar sem a app
        stopSelf(); super.onTaskRemoved(root);
    }
    @Override public void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        appVisible = true; updateBubble(); appVisible = MainActivity.visible; me = null;
        if (lock != null && lock.isHeld()) lock.release();
        stopForeground(true);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent i) { return null; }
}
