package pt.rotacurva.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import java.util.Arrays;
import java.util.Locale;

/* Gravar com a app FECHADA: quando o Android avisa que começaste a andar num veículo (Andou.java) ou o intercomunicador
   da mota se liga (Ligou.java), este serviço grava o GPS (1 por segundo) num ficheiro e para sozinho quando deixas de
   andar. Ao abrir a app, a página vai buscar os ficheiros (Bridge.tracks), guarda a volta e calcula os tempos dos
   percursos ⏱ (js/trips.js, js/segments.js). Precisa da Localização em "Permitir sempre" (regra do Android para usar o
   GPS com a app fechada) e de estar ligado nas Definições (prefs "gravar" › "on").
   Ficheiro: files/gravadas/<início em ms>_<m|c>.csv (m = veio do intercomunicador, é de mota; c = não se sabe);
   cada linha: ms,lat,lon,km/h,precisão. */
public class Gravar extends Service {
    static final String CH = "gravar";
    static final int ID = 8;
    static volatile Gravar me;
    static final Object TRINCO = new Object();

    static boolean autorizado(Context c) {
        return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            && (Build.VERSION.SDK_INT < 29 || c.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED);
    }
    static boolean ligado(Context c) { return c.getSharedPreferences("gravar", MODE_PRIVATE).getBoolean("on", false); }
    static File pasta(Context c) { File d = new File(c.getFilesDir(), "gravadas"); d.mkdirs(); return d; }

    /* começa a gravar (se já estiver, só renova). mota: veio do intercomunicador */
    static void comecar(Context c, boolean mota) {
        if (!ligado(c) || !autorizado(c)) return;
        try { c.startForegroundService(new Intent(c, Gravar.class).putExtra("mota", mota)); } catch (Exception e) { /* o Android não deixou agora */ }
    }
    static void saiu() { Gravar g = me; if (g != null) g.ui.post(() -> g.fora = true); } // saíste do veículo: para mais cedo

    final Handler ui = new Handler(Looper.getMainLooper());
    LocationManager lm;
    PowerManager.WakeLock lock;
    BufferedWriter out;
    File file;
    boolean mota, fora, andou;
    long start, lastMove, lastWrite, lastFlush; // lastMove em elapsedRealtime

    final LocationListener gps = new LocationListener() {
        @Override public void onLocationChanged(Location l) { ponto(l); }
        @Override public void onProviderEnabled(String p) {}
        @Override public void onProviderDisabled(String p) {}
        @Override public void onStatusChanged(String p, int s, Bundle b) {}
    };
    void ponto(Location l) {
        float acc = l.hasAccuracy() ? l.getAccuracy() : 50f, kmh = l.hasSpeed() ? l.getSpeed() * 3.6f : 0f;
        if (acc > 60) return;
        long now = SystemClock.elapsedRealtime();
        if (kmh >= 6) { lastMove = now; andou = true; fora = false; }
        else if (now - lastWrite < 10000) return; // parado: um ponto de 10 em 10 s chega
        synchronized (TRINCO) {
            if (out == null) return;
            try {
                out.write(String.format(Locale.US, "%d,%.6f,%.6f,%.1f,%.0f\n", l.getTime(), l.getLatitude(), l.getLongitude(), kmh, acc));
                lastWrite = now;
                if (now - lastFlush > 15000) { out.flush(); lastFlush = now; }
            } catch (Exception e) { /* sem espaço */ }
        }
    }
    final Runnable vigia = new Runnable() {
        @Override public void run() {
            long parado = SystemClock.elapsedRealtime() - lastMove;
            // ainda não arrancaste: espera 4 min (15 com o intercomunicador: vestir, aquecer o motor); depois, 10 min parado = fim
            long max = !andou ? (mota ? 15 : 4) * 60000L : (fora ? 4 : 10) * 60000L;
            if (parado > max || SystemClock.elapsedRealtime() - start > 12 * 3600000L) { stopSelf(); return; }
            ui.postDelayed(this, 20000);
        }
    };

    Notification aviso() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH) == null) {
            NotificationChannel c = new NotificationChannel(CH, "Gravar com a app fechada", NotificationManager.IMPORTANCE_LOW);
            c.setShowBadge(false); nm.createNotificationChannel(c);
        }
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CH).setSmallIcon(R.drawable.ic_seta).setColor(RideService.ACCENT)
            .setContentTitle("A gravar a volta").setContentText("Os percursos ⏱ ficam cronometrados. Toca para abrir o mapa.")
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).build();
    }

    @SuppressLint("MissingPermission")
    @Override public int onStartCommand(Intent i, int flags, int id) {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, aviso(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(ID, aviso());
        } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
        fora = false;
        if (me == this) return START_NOT_STICKY; // já estava a gravar
        mota = i != null && i.getBooleanExtra("mota", false);
        start = lastMove = SystemClock.elapsedRealtime();
        try {
            synchronized (TRINCO) {
                file = new File(pasta(this), System.currentTimeMillis() + (mota ? "_m" : "_c") + ".csv");
                out = new BufferedWriter(new FileWriter(file));
            }
            lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, gps, Looper.getMainLooper());
        } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
        lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rotacurva:gravar");
        lock.acquire(12 * 3600000L);
        me = this;
        ui.postDelayed(vigia, 20000);
        return START_NOT_STICKY;
    }
    /* fecha o ficheiro; sem andar não fica nada */
    void fechar() {
        synchronized (TRINCO) {
            if (out == null) return;
            try { out.close(); } catch (Exception e) { /* nada */ }
            out = null;
            if (!andou && file != null) file.delete();
        }
    }
    @Override public void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        if (lm != null) lm.removeUpdates(gps);
        fechar();
        if (lock != null && lock.isHeld()) lock.release();
        if (me == this) me = null;
        stopForeground(true);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent i) { return null; }

    /* ---------- para a página ---------- */
    /* voltas gravadas: [{ id, moto, pts: "ms,lat,lon,kmh,acc\n…" }]. Abriste a app: daqui para a frente grava a página */
    static String todas(Context c) {
        Gravar g = me;
        if (g != null) { g.fechar(); g.ui.post(g::stopSelf); }
        JSONArray a = new JSONArray();
        File[] fs = pasta(c).listFiles();
        if (fs == null) return "[]";
        Arrays.sort(fs);
        for (File f : fs) {
            String n = f.getName();
            if (!n.endsWith(".csv")) continue;
            if (System.currentTimeMillis() - f.lastModified() > 30L * 24 * 3600000) { f.delete(); continue; }
            try (BufferedReader r = new BufferedReader(new FileReader(f))) {
                StringBuilder b = new StringBuilder(); String s;
                while ((s = r.readLine()) != null) b.append(s).append('\n');
                JSONObject o = new JSONObject();
                o.put("id", n.substring(0, n.length() - 4)); o.put("moto", n.contains("_m")); o.put("pts", b.toString());
                a.put(o);
            } catch (Exception e) { /* ficheiro estragado: fica para a próxima */ }
        }
        return a.toString();
    }
    /* tratada pela página: apaga o ficheiro e tira essas horas da pergunta "andaste sem a app?" */
    static void feita(Context c, String id, long s, long e) {
        if (!id.matches("\\d+_[mc]")) return;
        new File(pasta(c), id + ".csv").delete();
        Andou.tirar(c, s, e);
    }
}
