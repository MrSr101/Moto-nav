package pt.rotacurva.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/* Rota Curva para Android: abre o site (atualiza-se sozinho a cada versão publicada) dentro de um WebView e
   junta o que o Chrome não deixa fazer a um site:
   - GPS do Android, também com o ecrã desligado (as posições vão para RC.onPosition da app);
   - notificação FIXA durante a viagem (RideService), em nome da Rota Curva, que só sai quando a viagem acaba;
   - voz do Android (TextToSpeech em pt-PT), ecrã sempre ligado, guardar ficheiros e partilhar.
   A ponte com a página chama-se RCAndroid (ver js/android.js). */
public class MainActivity extends Activity {
    static final String HOME = "https://mrsr101.github.io/Moto-nav/index.html";
    static final int REQ_PERM = 1, REQ_FILE = 2;

    WebView web;
    static boolean visible = false;
    TextToSpeech tts;
    boolean ttsReady = false, riding = false;
    LocationManager lm;
    ValueCallback<Uri[]> fileCb;
    final Handler ui = new Handler(Looper.getMainLooper());

    final LocationListener gps = new LocationListener() {
        @Override public void onLocationChanged(Location l) { sendPosition(l); }
        @Override public void onProviderEnabled(String p) {}
        @Override public void onProviderDisabled(String p) {}
        @Override public void onStatusChanged(String p, int s, Bundle b) {}
    };

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // o telemóvel vai no guiador
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " RotaCurvaApp/" + BuildConfigVersion.NAME);
        web.addJavascriptInterface(new Bridge(), "RCAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("mrsr101.github.io".equals(u.getHost()) && u.getPath() != null && u.getPath().startsWith("/Moto-nav")) return false;
                // links de fora (Google Maps, GitHub…) abrem na app certa
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { /* sem app para isto */ }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) { cb.invoke(origin, true, false); }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                try { startActivityForResult(p.createIntent(), REQ_FILE); } catch (Exception e) { fileCb = null; return false; }
                return true;
            }
        });
        tts = new TextToSpeech(this, st -> {
            if (st == TextToSpeech.SUCCESS) { tts.setLanguage(new Locale("pt", "PT")); ttsReady = true; }
        });
        lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        InstallReceiver.page = this;
        askPermissions();
        web.loadUrl(urlFrom(getIntent()));
    }

    /* links abertos ou partilhados para a app */
    String urlFrom(Intent i) {
        if (i == null) return HOME;
        if (Intent.ACTION_VIEW.equals(i.getAction()) && i.getData() != null) return i.getData().toString();
        if (Intent.ACTION_SEND.equals(i.getAction())) {
            String t = i.getStringExtra(Intent.EXTRA_TEXT), title = i.getStringExtra(Intent.EXTRA_SUBJECT);
            return HOME + "?text=" + Uri.encode(t == null ? "" : t) + "&title=" + Uri.encode(title == null ? "" : title);
        }
        return HOME;
    }
    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (Intent.ACTION_VIEW.equals(i.getAction()) || Intent.ACTION_SEND.equals(i.getAction())) web.loadUrl(urlFrom(i));
    }

    void askPermissions() {
        java.util.ArrayList<String> want = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            want.add(Manifest.permission.ACCESS_FINE_LOCATION); want.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            want.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!want.isEmpty()) requestPermissions(want.toArray(new String[0]), REQ_PERM);
        else startGps();
    }
    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        startGps();
    }

    /* ---------- GPS ---------- */
    @SuppressLint("MissingPermission")
    void startGps() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        try {
            lm.removeUpdates(gps);
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, gps, Looper.getMainLooper());
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER))
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000, 0, gps, Looper.getMainLooper());
            Location last = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
            if (last != null && System.currentTimeMillis() - last.getTime() < 60000) sendPosition(last);
        } catch (Exception e) { /* GPS desligado: tenta outra vez ao voltar à app */ }
    }
    long lastGpsFix = 0;
    void sendPosition(Location l) {
        boolean isGps = LocationManager.GPS_PROVIDER.equals(l.getProvider());
        if (isGps) lastGpsFix = System.currentTimeMillis();
        else if (System.currentTimeMillis() - lastGpsFix < 10000) return; // há GPS: ignora a rede (menos precisa)
        String js = String.format(Locale.US,
            "window.RC&&RC.onPosition&&RC.onPosition({coords:{latitude:%.7f,longitude:%.7f,accuracy:%.1f,speed:%s,heading:%s,altitude:%s},timestamp:%d})",
            l.getLatitude(), l.getLongitude(), l.hasAccuracy() ? l.getAccuracy() : 50f,
            l.hasSpeed() ? String.format(Locale.US, "%.2f", l.getSpeed()) : "null",
            l.hasBearing() && l.hasSpeed() && l.getSpeed() > 1 ? String.format(Locale.US, "%.1f", l.getBearing()) : "null",
            l.hasAltitude() ? String.format(Locale.US, "%.1f", l.getAltitude()) : "null", l.getTime());
        web.evaluateJavascript(js, null);
    }

    @Override protected void onStart() { super.onStart(); visible = true; RideService.setAppVisible(true); startGps(); }
    @Override protected void onStop() {
        super.onStop();
        visible = false; RideService.setAppVisible(false); // a viagem continua: aparece o atalho por cima
        if (!riding) lm.removeUpdates(gps); // parado e fora da app: não gasta bateria
    }
    @Override protected void onDestroy() {
        lm.removeUpdates(gps);
        if (tts != null) tts.shutdown();
        stopService(new Intent(this, RideService.class));
        super.onDestroy();
    }

    /* voltar do Android: a página trata (fecha painéis, pede confirmação para cancelar a rota); no fim vai
       para segundo plano em vez de fechar (a viagem continua) */
    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_FILE && fileCb != null) {
            fileCb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            fileCb = null;
        }
    }

    /* ---------- Ponte com a página (js/android.js) ---------- */
    class Bridge {
        @JavascriptInterface public int versionCode() { return BuildConfigVersion.CODE; }
        @JavascriptInterface public void speak(String text, boolean urgent, float rate) {
            if (!ttsReady) return;
            tts.setSpeechRate(rate > 0 ? rate : 1f);
            tts.speak(text, urgent ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, "rc" + System.nanoTime());
        }
        @JavascriptInterface public void stopSpeech() { if (ttsReady) tts.stop(); }
        @JavascriptInterface public boolean canOverlay() { return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(MainActivity.this); }
        @JavascriptInterface public void askOverlay() {
            ui.post(() -> { try { startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))); } catch (Exception e) { /* nada */ } });
        }
        @JavascriptInterface public void ride(String title, String text) {
            ui.post(() -> {
                Intent i = new Intent(MainActivity.this, RideService.class).putExtra("title", title).putExtra("text", text);
                if (!riding) { riding = true; askBattery(); }
                RideService.appVisible = visible;
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
            });
        }
        @JavascriptInterface public void rideStop() {
            ui.post(() -> { riding = false; stopService(new Intent(MainActivity.this, RideService.class)); });
        }
        @JavascriptInterface public void share(String title, String text, String url) {
            String body = (text == null ? "" : text) + (url == null || url.isEmpty() ? "" : (text == null || text.isEmpty() ? "" : "\n") + url);
            Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, body).putExtra(Intent.EXTRA_SUBJECT, title);
            ui.post(() -> startActivity(Intent.createChooser(i, title)));
        }
        /* atualizar a app: descarrega o APK novo e o Android mostra "Atualizar" (um toque). Só funciona se o APK
           novo tiver a mesma assinatura (chave definitiva no GitHub). Devolve false se faltar a autorização
           "instalar apps desta origem" (abre essa definição; depois volta a tocar em Atualizar). */
        @JavascriptInterface public boolean update(String url) {
            if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                ui.post(() -> { try { startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))); } catch (Exception e) { /* nada */ } });
                return false;
            }
            new Thread(() -> Updater.install(MainActivity.this, url)).start();
            return true;
        }
        @JavascriptInterface public void openUrl(String url) {
            ui.post(() -> { try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception e) { /* nada */ } });
        }
        /* guardar um ficheiro (GPX, cópia de segurança) na pasta Transferências */
        @JavascriptInterface public boolean saveFile(String name, String text, String mime) {
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) return false;
                try (OutputStream o = getContentResolver().openOutputStream(u)) { o.write(text.getBytes(StandardCharsets.UTF_8)); }
                return true;
            } catch (Exception e) { return false; }
        }
    }

    /* para o GPS não parar com o ecrã desligado: pede (uma vez) para a app não ser posta a dormir */
    void askBattery() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm.isIgnoringBatteryOptimizations(getPackageName())) return;
            if (getPreferences(MODE_PRIVATE).getBoolean("askedBattery", false)) return;
            getPreferences(MODE_PRIVATE).edit().putBoolean("askedBattery", true).apply();
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) { /* nada */ }
    }
}
