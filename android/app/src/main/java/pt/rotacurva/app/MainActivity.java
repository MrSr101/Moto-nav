package pt.rotacurva.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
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
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothHeadset;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.media.AudioManager;
import android.media.ToneGenerator;
import org.json.JSONArray;
import android.telephony.PhoneStateListener;
import android.telephony.TelephonyCallback;
import android.telephony.TelephonyManager;
import android.graphics.Color;
import android.view.Display;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.PermissionRequest;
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
    static final int REQ_PERM = 1, REQ_FILE = 2, REQ_MIC = 3, REQ_CAM = 4, REQ_BG = 5, REQ_BT = 6;

    WebView web;
    static boolean visible = false;
    TextToSpeech tts;
    boolean ttsReady = false, riding = false;
    LocationManager lm;
    ValueCallback<Uri[]> fileCb;
    PermissionRequest camReq; // câmara pedida pela página (QR do LOCK Down) à espera da resposta do Android
    final Handler ui = new Handler(Looper.getMainLooper());

    /* Sensores para o inclinómetro (js/lean.js): o WebView não entrega o giroscópio à página, por isso a app lê
       o acelerómetro e o giroscópio do Android e manda-os 20 vezes por segundo (só com o inclinómetro ligado
       e a app à vista). Mesmas unidades e eixos do "devicemotion" do Chrome: m/s² e graus/s. */
    SensorManager sm;
    boolean motionOn = false;
    final float[] acc = new float[3], gyr = new float[3];
    boolean gotAcc = false, gotGyr = false;
    final SensorEventListener sensors = new SensorEventListener() {
        @Override public void onSensorChanged(SensorEvent e) {
            if (e.sensor.getType() == Sensor.TYPE_ACCELEROMETER) { System.arraycopy(e.values, 0, acc, 0, 3); gotAcc = true; }
            else { System.arraycopy(e.values, 0, gyr, 0, 3); gotGyr = true; }
        }
        @Override public void onAccuracyChanged(Sensor s, int a) {}
    };
    final Runnable motionTick = new Runnable() {
        @Override public void run() {
            if (!motionOn) return;
            if (gotAcc && gotGyr) {
                double k = 180 / Math.PI;
                web.evaluateJavascript(String.format(Locale.US, "window.RC&&RC.lean&&RC.lean.native(%.3f,%.3f,%.3f,%.2f,%.2f,%.2f)",
                    acc[0], acc[1], acc[2], gyr[2] * k, gyr[0] * k, gyr[1] * k), null);
            }
            ui.postDelayed(this, System.currentTimeMillis() - lastMoving < 15000 ? 50 : 500);
        }
    };
    void motion(boolean on) {
        if (sm == null) sm = (SensorManager) getSystemService(SENSOR_SERVICE);
        sm.unregisterListener(sensors);
        ui.removeCallbacks(motionTick);
        motionOn = on;
        if (!on) return;
        Sensor a = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER), g = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
        if (a != null) sm.registerListener(sensors, a, SensorManager.SENSOR_DELAY_GAME);
        if (g != null) sm.registerListener(sensors, g, SensorManager.SENSOR_DELAY_GAME);
        ui.postDelayed(motionTick, 50);
    }
    boolean motionWanted = false;

    /* Chamadas durante a viagem: ao atender (2 s depois) e ao desligar, a app volta sozinha para a frente —
       com luvas não é preciso tocar em nada. Precisa de "Telefone" (estado das chamadas) e de "Mostrar sobre
       outras apps" (é o que deixa uma app voltar à frente sozinha). */
    TelephonyManager tm;
    Object phoneCb;
    void bringBack(long delay) {
        ui.postDelayed(() -> {
            if (visible || !riding) return;
            try { startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)); } catch (Exception e) { /* nada */ }
        }, delay);
    }
    void onCallState(int state) {
        if (state == TelephonyManager.CALL_STATE_OFFHOOK) bringBack(2000);
        else if (state == TelephonyManager.CALL_STATE_IDLE) bringBack(800);
    }
    @SuppressWarnings("deprecation")
    void watchCalls() {
        if (phoneCb != null || checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return;
        tm = (TelephonyManager) getSystemService(TELEPHONY_SERVICE);
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                class Cb extends TelephonyCallback implements TelephonyCallback.CallStateListener {
                    @Override public void onCallStateChanged(int st) { onCallState(st); }
                }
                Cb cb = new Cb();
                tm.registerTelephonyCallback(getMainExecutor(), cb);
                phoneCb = cb;
            } else {
                PhoneStateListener l = new PhoneStateListener() {
                    @Override public void onCallStateChanged(int st, String n) { onCallState(st); }
                };
                tm.listen(l, PhoneStateListener.LISTEN_CALL_STATE);
                phoneCb = l;
            }
        } catch (Exception e) { phoneCb = null; }
    }

    /* Bateria: GPS de segundo a segundo a andar; parado há 3 min (café, almoço, semáforo comprido não chega lá)
       passa a 1 ponto a cada 5 s (ou 10 m), e volta ao normal mal andes. Sensores do inclinómetro: 20 vezes por
       segundo a andar, 2 parado. */
    long stillSince = 0, lastMoving = 0;
    boolean gpsSlow = false;
    float lastSpeed = 0;
    /* Bateria: só nesta app o ecrã trabalha a 60 Hz (o mapa está sempre a mexer-se e a 120 Hz gasta mais);
       o resto do telemóvel continua como estiver nas Definições. Escolhe o modo de 60 Hz com a mesma resolução. */
    void sixtyHz() {
        try {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            if (Build.VERSION.SDK_INT >= 23) {
                Display d = Build.VERSION.SDK_INT >= 30 ? getDisplay() : getWindowManager().getDefaultDisplay();
                if (d != null) {
                    Display.Mode cur = d.getMode(), best = null;
                    for (Display.Mode m : d.getSupportedModes()) {
                        if (m.getPhysicalWidth() == cur.getPhysicalWidth() && m.getPhysicalHeight() == cur.getPhysicalHeight()
                            && Math.abs(m.getRefreshRate() - 60f) < 1.5f) best = m;
                    }
                    if (best != null) lp.preferredDisplayModeId = best.getModeId();
                }
            }
            lp.preferredRefreshRate = 60f;
            getWindow().setAttributes(lp);
        } catch (Exception e) { /* telemóvel sem modos: fica como está */ }
    }

    final LocationListener gps = new LocationListener() {
        @Override public void onLocationChanged(Location l) {
            sendPosition(l);
            if (!LocationManager.GPS_PROVIDER.equals(l.getProvider())) return;
            long now = System.currentTimeMillis();
            lastSpeed = l.hasSpeed() ? l.getSpeed() : 0;
            if (lastSpeed > 1.5f) { lastMoving = now; stillSince = 0; if (gpsSlow) { gpsSlow = false; startGps(); } }
            else { if (stillSince == 0) stillSince = now; if (!gpsSlow && now - stillSince > 180000) { gpsSlow = true; startGps(); } }
        }
        @Override public void onProviderEnabled(String p) {}
        @Override public void onProviderDisabled(String p) {}
        @Override public void onStatusChanged(String p, int s, Bundle b) {}
    };

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        vivo = new java.lang.ref.WeakReference<>(this);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // o telemóvel vai no guiador
        ui.postDelayed(netWatch, 5000);
        getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(0xFF171A1D));
        makeWeb();
        sixtyHz();
        tts = new TextToSpeech(this, st -> {
            if (st == TextToSpeech.SUCCESS) { tts.setLanguage(new Locale("pt", "PT")); ttsReady = true; }
        });
        lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        InstallReceiver.page = this;
        askPermissions();
        watchCalls();
        // aberta pelos recentes (ou recriada pelo Android): o pedido com que a app abriu da última vez (botão do Cardo,
        // rota partilhada) NÃO se repete. Era isto que a punha a ouvir sozinha ao abrir.
        Intent first = getIntent();
        boolean fresh = state == null && first != null && (first.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0;
        web.loadUrl(urlFrom(fresh ? first : null));
        openedByVoice = fresh && isVoice(first);
        voiceInit();
        if (fresh && isVoice(first)) { vlog("pedido do Cardo (app fechada)"); ui.postDelayed(this::listen, 300); } // a app abriu pelo botão: o Android só espera uns segundos pelo microfone
        setIntent(new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN)); // já foi tratado
    }

    /* A página (WebView). A parte que corre a página é um processo à parte que o Android, sem esta app à vista,
       matava para arranjar memória — e a app inteira ia atrás (era isto que "morria" ao sair a meio da viagem).
       Agora: a página tem a mesma importância da app mesmo escondida e, se o Android a matar na mesma, a app
       não fecha: abre uma página nova e a viagem continua onde estava (nav.js, viagem guardada). */
    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    void makeWeb() {
        if (web != null) {
            try { ((android.view.ViewGroup) web.getParent()).removeView(web); } catch (Exception e) { /* nada */ }
            try { web.destroy(); } catch (Exception e) { /* nada */ }
        }
        web = new WebView(this);
        web.setBackgroundColor(0xFF171A1D); // sem clarão branco ao abrir (a cor das barras da app)
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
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
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
                if (v != web) return true;
                ui.post(() -> { makeWeb(); web.loadUrl(HOME); if (!visible) js("window.RC&&(RC.appHidden=true)"); });
                return true; // a app não fecha
            }
            @Override public void onPageFinished(WebView v, String url) { ui.postDelayed(MainActivity.this::sendLast, 800); }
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
            // câmara só para ler o QR do LOCK Down (Definições › Ligações): pede a permissão do Android na altura
            @Override public void onPermissionRequest(PermissionRequest req) {
                ui.post(() -> {
                    boolean cam = false;
                    for (String r : req.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) cam = true;
                    if (!cam) { req.deny(); return; }
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}); return; }
                    if (camReq != null) camReq.deny();
                    camReq = req;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAM);
                });
            }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                try { startActivityForResult(p.createIntent(), REQ_FILE); } catch (Exception e) { fileCb = null; return false; }
                return true;
            }
        });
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
        setIntent(new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN)); // tratado aqui, não se repete
        if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (isVoice(i)) { vlog("pedido do Cardo"); listen(); return; }
        if (Intent.ACTION_VIEW.equals(i.getAction()) || Intent.ACTION_SEND.equals(i.getAction())) web.loadUrl(urlFrom(i));
    }

    void askPermissions() {
        java.util.ArrayList<String> want = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            want.add(Manifest.permission.ACCESS_FINE_LOCATION); want.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            want.add(Manifest.permission.POST_NOTIFICATIONS);
        // "andaste sem a app?": pede uma vez
        android.content.SharedPreferences ap = getSharedPreferences("andou", MODE_PRIVATE);
        if (Build.VERSION.SDK_INT >= 29 && checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED && !ap.getBoolean("pedido", false)) {
            want.add(Manifest.permission.ACTIVITY_RECOGNITION); ap.edit().putBoolean("pedido", true).apply();
        }
        Andou.ligar(this);
        if (!want.isEmpty()) requestPermissions(want.toArray(new String[0]), REQ_PERM);
        else startGps();
    }
    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        if (code == REQ_CAM) {
            PermissionRequest r = camReq; camReq = null;
            if (r != null) { if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) r.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}); else r.deny(); }
            return;
        }
        if (code == REQ_BG) {
            // recusado duas vezes o Android já não mostra nada: abre a página da app nas Definições do telemóvel
            if (!Gravar.autorizado(this) && System.currentTimeMillis() - bgAt < 700)
                try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); } catch (Exception e) { /* nada */ }
            java.util.ArrayList<String> w = new java.util.ArrayList<>();
            if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) w.add(Manifest.permission.BLUETOOTH_CONNECT);
            if (Build.VERSION.SDK_INT >= 29 && checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED) w.add(Manifest.permission.ACTIVITY_RECOGNITION);
            if (Gravar.autorizado(this) && !w.isEmpty()) requestPermissions(w.toArray(new String[0]), REQ_BT);
            js("window.RC&&RC.androidApp&&RC.androidApp.recPaint&&RC.androidApp.recPaint()");
            return;
        }
        if (code == REQ_BT) { Andou.ligar(this); return; }
        if (code == REQ_MIC) { if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) listen(); return; }
        startGps();
        watchCalls();
        Andou.ligar(this);
    }

    long bgAt = 0;

    /* ---------- GPS ---------- */
    @SuppressLint("MissingPermission")
    void startGps() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        try {
            lm.removeUpdates(gps);
            if (gpsSlow) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 5000, 10, gps, Looper.getMainLooper());
            else lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, gps, Looper.getMainLooper());
            gpsOn = true;
            netOn(System.currentTimeMillis() - lastGpsFix > 4000);
            sendLast();
        } catch (Exception e) { /* GPS desligado: tenta outra vez ao voltar à app */ }
        ensureService();
    }
    /* Ao abrir (ou voltar) a app: a última posição que o telemóvel conhece (GPS, Google ou rede, a mais recente,
       até 10 min) aparece logo no mapa, sem esperar pelo GPS. Repetida quando a página acaba de abrir (antes disso
       a página ainda não a podia receber — era por isso que ao entrar demorava tanto). */
    Location lastLoc;
    @SuppressLint("MissingPermission")
    void sendLast() {
        if (lm == null || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        Location best = lastLoc;
        try {
            for (String pr : lm.getProviders(true)) {
                Location l = lm.getLastKnownLocation(pr);
                if (l != null && (best == null || l.getTime() > best.getTime() + 2000 || (l.getTime() >= best.getTime() - 2000 && l.getAccuracy() < best.getAccuracy()))) best = l;
            }
        } catch (Exception e) { /* nada */ }
        if (best == null || System.currentTimeMillis() - best.getTime() > 600000) return;
        if (System.currentTimeMillis() - lastGpsFix < 3000) return; // o GPS já está a dar posições
        sendPosition(best, true);
    }
    /* a notificação fixa (RideService) está sempre lá com a app aberta; precisa da autorização de localização */
    void ensureService() {
        if (RideService.me != null) return;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        try { RideService.appVisible = visible; startForegroundService(new Intent(this, RideService.class)); } catch (Exception e) { /* tenta outra vez ao voltar */ }
    }
    long lastGpsFix = 0;
    /* Localização pela rede (Wi-Fi/antenas) só enquanto o GPS não dá posição (ao arrancar, túneis, dentro de casa):
       com GPS bom deixa de ser pedida (as procuras de Wi-Fi também gastam bateria). Vigia de 15 em 15 s. */
    boolean netActive = false;
    final LocationListener net = new LocationListener() {
        @Override public void onLocationChanged(Location l) { sendPosition(l); }
        @Override public void onProviderEnabled(String p) {}
        @Override public void onProviderDisabled(String p) {}
        @Override public void onStatusChanged(String p, int s, Bundle b) {}
    };
    @SuppressLint("MissingPermission")
    void netOn(boolean on) {
        try {
            if (on && !netActive) {
                String pr = Build.VERSION.SDK_INT >= 31 && lm.hasProvider(LocationManager.FUSED_PROVIDER) ? LocationManager.FUSED_PROVIDER
                    : lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER : null;
                if (pr == null) return;
                lm.requestLocationUpdates(pr, 1000, 0, net, Looper.getMainLooper()); netActive = true;
            } else if (!on && netActive) { lm.removeUpdates(net); netActive = false; }
        } catch (Exception e) { /* sem permissão ou sem rede: fica só o GPS */ }
    }
    final Runnable netWatch = new Runnable() {
        @Override public void run() {
            if (visible || riding) netOn(System.currentTimeMillis() - lastGpsFix > 6000);
            ui.postDelayed(this, 5000);
        }
    };
    void sendPosition(Location l) { sendPosition(l, false); }
    void sendPosition(Location l, boolean old) {
        boolean isGps = LocationManager.GPS_PROVIDER.equals(l.getProvider());
        if (!old) {
            if (isGps) { lastGpsFix = System.currentTimeMillis(); if (netActive) netOn(false); }
            else if (System.currentTimeMillis() - lastGpsFix < 10000) return; // há GPS: ignora a rede (menos precisa)
            lastLoc = l;
        }
        if (web == null) return;
        String js = String.format(Locale.US,
            "window.RC&&RC.onPosition&&RC.onPosition({coords:{latitude:%.7f,longitude:%.7f,accuracy:%.1f,speed:%s,heading:%s,altitude:%s},timestamp:%d})",
            l.getLatitude(), l.getLongitude(), l.hasAccuracy() ? l.getAccuracy() : 50f,
            !old && l.hasSpeed() ? String.format(Locale.US, "%.2f", l.getSpeed()) : "null",
            !old && l.hasBearing() && l.hasSpeed() && l.getSpeed() > 1 ? String.format(Locale.US, "%.1f", l.getBearing()) : "null",
            l.hasAltitude() ? String.format(Locale.US, "%.1f", l.getAltitude()) : "null", old ? System.currentTimeMillis() : l.getTime());
        web.evaluateJavascript(js, null);
    }

    @Override protected void onStart() {
        super.onStart(); visible = true; RideService.setAppVisible(true); ui.removeCallbacks(gpsOff); ui.removeCallbacks(hiddenTick);
        startGps(); if (motionWanted) motion(true);
        if (web != null) web.evaluateJavascript("window.RC&&(RC.appHidden=false)", null);
        LockDown.tentar(this); // manda o que ficou na fila (LOCK Down instalado entretanto)
    }
    @Override protected void onStop() {
        super.onStop();
        visible = false; RideService.setAppVisible(false); // a viagem continua: aparece o atalho por cima
        // ecrã apagado ou outra app à frente: a página continua a gravar, mas não mexe no mapa (poupa bateria)
        if (web != null) web.evaluateJavascript("window.RC&&(RC.appHidden=true)", null);
        if (motionOn) motion(false); // sem ecrã não há inclinómetro para desenhar
        // parado e fora da app: o GPS desliga-se 3 min depois (saídas curtas: ao voltar a posição já lá está)
        if (!riding) ui.postDelayed(gpsOff, 180000);
        ui.postDelayed(hiddenTick, 2000);
    }
    final Runnable gpsOff = () -> { if (!visible && !riding) { lm.removeUpdates(gps); netOn(false); gpsOn = false; } };
    boolean gpsOn = false;
    /* "Andaste sem a app?" (Andou.java) avisa que começaste a andar num veículo: com a app escondida e o GPS
       desligado (parado há mais de 3 min), liga-o outra vez para a volta ficar gravada sozinha (antes só ficava
       a pergunta "andaste sem a app?" e a volta perdia-se). Se não andares, desliga-se outra vez daqui a 10 min. */
    static java.lang.ref.WeakReference<MainActivity> vivo = new java.lang.ref.WeakReference<>(null);
    static void acordarGps() {
        MainActivity a = vivo.get();
        if (a == null) return;
        a.ui.post(() -> {
            if (a.visible || a.gpsOn || a.isFinishing()) return;
            a.startGps();
            a.ui.removeCallbacks(a.gpsOff);
            a.ui.postDelayed(a.gpsOff, 600000);
        });
    }
    /* com a app escondida o navegador quase para os relógios da página: é a app que lhe pede, de 2 em 2 s, para
       atualizar a notificação e o atalho por cima (js/android.js) */
    final Runnable hiddenTick = new Runnable() {
        @Override public void run() {
            if (visible) return;
            js("window.RC&&RC.androidApp&&RC.androidApp._tick&&RC.androidApp._tick()");
            ui.postDelayed(this, 2000);
        }
    };
    @Override protected void onDestroy() {
        if (vivo.get() == this) vivo.clear();
        lm.removeUpdates(gps); netOn(false); ui.removeCallbacks(netWatch); ui.removeCallbacks(hiddenTick); ui.removeCallbacks(gpsOff);
        if (tts != null) tts.shutdown();
        if (listening) voiceDone(); // não deixa o Cardo preso
        if (sr != null) sr.destroy();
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

    /* ---------- Comandos de voz (js/voicecmd.js) ----------
       O botão do assistente do intercomunicador (Cardo: carregar e manter a roda) pede ao Android um "comando de
       voz" (ACTION_VOICE_COMMAND); com a Rota Curva escolhida para isso, chega aqui. Também se pode pedir da
       página (manter o dedo no painel dos números). Abre o microfone do capacete (reconhecimento de voz por
       Bluetooth), dá um bip, ouve uma frase em pt-PT (sem rede se o pacote de língua estiver no telemóvel),
       fecha o microfone e manda as frases ouvidas para RC.voiceCmd.run. A música não é tocada por nós. */
    SpeechRecognizer sr;
    BluetoothHeadset headset;
    BluetoothDevice btDev;
    boolean listening = false, btVoice = false, voiceAsked = false;
    final Runnable listenTimeout = () -> { if (listening) { voiceDone(); vjs("RC.voiceCmd.fail(6)"); } };

    int installedCode() {
        try { return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode(); }
        catch (Exception e) { return BuildConfigVersion.CODE; }
    }
    static boolean isVoice(Intent i) {
        return i != null && (Intent.ACTION_VOICE_COMMAND.equals(i.getAction()) || "android.speech.action.VOICE_SEARCH_HANDS_FREE".equals(i.getAction()));
    }
    void js(String code) { if (web != null) web.evaluateJavascript(code, null); }
    void voiceInit() {
        try {
            BluetoothManager bm = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
            BluetoothAdapter a = bm == null ? null : bm.getAdapter();
            if (a != null) a.getProfileProxy(this, new BluetoothProfile.ServiceListener() {
                @Override public void onServiceConnected(int p, BluetoothProfile prox) {
                    headset = (BluetoothHeadset) prox;
                    // a app pode ter sido fechada (ex.: ao atualizar) com o pedido de voz ao Cardo aberto: o telemóvel
                    // fica a julgar que ainda está a ouvir e o botão do Cardo deixa de fazer efeito. Fecha-o ao abrir
                    // (só se a app não abriu precisamente pelo botão).
                    if (!openedByVoice && !listening) try {
                        for (BluetoothDevice d : headset.getConnectedDevices()) { boolean was = headset.stopVoiceRecognition(d); if (was) vlog("pedido de voz preso no Cardo: fechado"); }
                    } catch (Exception e) { /* sem licença */ }
                }
                @Override public void onServiceDisconnected(int p) { headset = null; }
            }, BluetoothProfile.HEADSET);
        } catch (Exception e) { /* sem Bluetooth */ }
    }
    /* Porque falhava muitas vezes (dez. 2026): reaproveitava o mesmo reconhecedor depois de um erro (a Google
       fica "ocupada" e não responde), só tentava outra vez quando não te ouvia, com rede fraca não tentava sem
       rede, e se o capacete não abria o microfone ouvia pelo do telemóvel. Agora: reconhecedor novo em cada
       tentativa, até 3 tentativas, sem rede à segunda se a rede falhou, outro reconhecedor se a Google não
       arrancar em 4 s, e se o microfone do capacete não abrir em 1 s pede-o à maneira das chamadas. */
    long recStart = 0; boolean heardSpeech = false, srReady = false, useDefault = false, preferOffline = false, scoForced = false;
    int tries = 0, session = 0;
    long listenAt = 0;
    boolean openedByVoice = false;
    // registo da voz (Definições → relatório): para se perceber, depois de uma volta, porque é que não ouviu
    void vlog(String what) { vjs("RC.diag && RC.diag.voz(" + org.json.JSONObject.quote(what) + ")"); }
    // fala com a página só quando ela já carregou (a app pode ter aberto agora pelo botão do Cardo)
    void vjs(String call, int n) {
        if (web == null) return;
        web.evaluateJavascript("(function(){if(window.RC&&RC.voiceCmd&&RC.nav){" + call + ";return 1}return 0})()", v -> {
            if (!"1".equals(v) && n < 40) ui.postDelayed(() -> vjs(call, n + 1), 500);
        });
    }
    void vjs(String call) { vjs(call, 0); }
    boolean btHeadsetOn() {
        try {
            BluetoothManager bm = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
            BluetoothAdapter a = bm == null ? null : bm.getAdapter();
            return a != null && a.getProfileConnectionState(BluetoothProfile.HEADSET) == BluetoothProfile.STATE_CONNECTED;
        } catch (Exception e) { return false; }
    }
    void listen() { listen(0); }
    void listen(int n) {
        if (listening) {
            // um pedido novo com a app presa a ouvir há mais de 4 s: recomeça (antes era ignorado e "não acontecia nada")
            if (System.currentTimeMillis() - listenAt < 4000) { vlog("ignorado: já estava a ouvir"); return; }
            vlog("estava presa a ouvir: recomeça"); voiceDone();
        }
        java.util.ArrayList<String> want = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.BLUETOOTH_CONNECT);
        if (!want.isEmpty() && !voiceAsked) { voiceAsked = true; requestPermissions(want.toArray(new String[0]), REQ_MIC); return; } // pede uma vez
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { vjs("RC.voiceCmd.fail(9)"); return; }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { vjs("RC.voiceCmd.fail(-1)"); return; }
        // a app acabou de abrir: a ligação ao capacete ainda não chegou → espera por ela até 2 s
        if (headset == null && n < 20 && btHeadsetOn()) { ui.postDelayed(() -> listen(n + 1), 100); return; }
        listening = true; listenAt = System.currentTimeMillis(); tries = 0; useDefault = false; preferOffline = !online(); scoForced = false;
        if (ttsReady) tts.stop();
        btDev = null; btVoice = false;
        try {
            if (headset != null) for (BluetoothDevice d : headset.getConnectedDevices()) {
                btDev = d;
                // se foi o intercomunicador a pedir (roda do Cardo), o Android já está à espera desta chamada
                btVoice = headset.startVoiceRecognition(d) || headset.isAudioConnected(d);
                break;
            }
        } catch (SecurityException e) { btVoice = false; }
        vjs("RC.voiceCmd.listening(true)");
        vlog("a ouvir · capacete " + (btDev == null ? "não ligado" : btVoice ? "pronto" : "sem microfone") + (preferOffline ? " · sem rede" : ""));
        waitMic(0);
    }
    // o microfone do capacete (ligação de voz por Bluetooth) demora a abrir: espera até 3 s por ela
    void waitMic(int n) {
        if (!listening) return;
        boolean ok = btDev == null;
        try { if (!ok && headset != null) ok = headset.isAudioConnected(btDev); } catch (SecurityException e) { ok = true; }
        if (!ok && n == 10) forceSco(true);
        if (btDev != null && (ok || n >= 30)) vlog(ok ? "microfone do capacete aberto (" + n * 100 + " ms)" : "microfone do capacete não abriu: telemóvel");
        if (ok || n >= 30) { ui.postDelayed(this::recognize, btDev != null ? 300 : 0); return; }
        ui.postDelayed(() -> waitMic(n + 1), 100);
    }
    // pede o microfone do capacete como numa chamada (quando o pedido de "assistente" não o abriu)
    void forceSco(boolean on) {
        try {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            if (on) {
                scoForced = true;
                if (Build.VERSION.SDK_INT >= 31) {
                    for (android.media.AudioDeviceInfo d : am.getAvailableCommunicationDevices())
                        if (d.getType() == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO) { am.setCommunicationDevice(d); break; }
                } else { am.startBluetoothSco(); am.setBluetoothScoOn(true); }
            } else if (scoForced) {
                scoForced = false;
                if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice(); else { am.setBluetoothScoOn(false); am.stopBluetoothSco(); }
            }
        } catch (Exception e) { /* fica com o que houver */ }
    }
    void beep() {
        try { new ToneGenerator(btDev != null ? AudioManager.STREAM_VOICE_CALL : AudioManager.STREAM_MUSIC, 90).startTone(ToneGenerator.TONE_PROP_BEEP, 160); } catch (Exception e) { /* sem som */ }
    }
    // o reconhecimento da Google (fala português de Portugal); se não houver, o que o telemóvel tiver
    SpeechRecognizer makeRecognizer() {
        android.content.ComponentName g = new android.content.ComponentName("com.google.android.googlequicksearchbox", "com.google.android.voicesearch.serviceapi.GoogleRecognitionService");
        if (!useDefault) try {
            getPackageManager().getServiceInfo(g, 0);
            return SpeechRecognizer.createSpeechRecognizer(this, g);
        } catch (Exception e) { /* não há: o do telemóvel */ }
        return SpeechRecognizer.createSpeechRecognizer(this);
    }
    boolean online() {
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            android.net.NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
            return nc != null && nc.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET) && nc.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        } catch (Exception e) { return true; }
    }
    void recognize() {
        if (!listening) return;
        final int my = ++session;
        ui.removeCallbacks(listenTimeout);
        ui.postDelayed(listenTimeout, 12000);
        if (sr != null) { try { sr.destroy(); } catch (Exception e) { /* já estava fechado */ } }
        sr = makeRecognizer(); // sempre um novo: o anterior pode ter ficado preso no erro
        heardSpeech = false; srReady = false;
        sr.setRecognitionListener(new RecognitionListener() {
            @Override public void onResults(Bundle b) {
                if (my != session) return;
                java.util.ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if ((r == null || r.isEmpty()) && retry()) return;
                voiceDone();
                String list = new JSONArray(r == null ? new java.util.ArrayList<String>() : r).toString();
                vlog("ouvi: " + list);
                ui.postDelayed(() -> vjs("RC.voiceCmd.run(" + list + ")"), 400); // a resposta já sai pela música
            }
            @Override public void onError(int e) {
                if (my != session) return;
                if (e == SpeechRecognizer.ERROR_NETWORK || e == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) preferOffline = true; // rede fraca: à próxima, sem rede
                else if (e == SpeechRecognizer.ERROR_CLIENT || e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || e == 11 || e == SpeechRecognizer.ERROR_SERVER) useDefault = tries >= 1; // à 2.ª falha, outro reconhecedor
                boolean silence = (e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) && !heardSpeech;
                boolean broken = e != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS && e != SpeechRecognizer.ERROR_NO_MATCH && e != SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                if ((silence || broken) && retry()) return;
                vlog("erro " + e + " (desisti, tentativa " + (tries + 1) + ")");
                voiceDone(); vjs("RC.voiceCmd.fail(" + e + ")");
            }
            @Override public void onReadyForSpeech(Bundle b) { if (my == session) { srReady = true; beep(); vlog("bip (" + (useDefault ? "reconhecedor do telemóvel" : "Google") + ")"); } } // o bip só quando já está a ouvir
            @Override public void onBeginningOfSpeech() { if (my == session) heardSpeech = true; }
            @Override public void onRmsChanged(float v) {}
            @Override public void onBufferReceived(byte[] b) {}
            @Override public void onEndOfSpeech() {}
            @Override public void onPartialResults(Bundle b) {}
            @Override public void onEvent(int t, Bundle b) {}
        });
        Intent it = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        it.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        it.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-PT");
        it.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
        it.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
        it.putExtra("android.speech.extra.SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS", 1500);
        it.putExtra("android.speech.extra.SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS", 1500);
        if (preferOffline) it.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true); // sem rede: o pacote de língua do telemóvel
        recStart = System.currentTimeMillis();
        try { sr.startListening(it); } catch (Exception e) { if (!retry()) { voiceDone(); vjs("RC.voiceCmd.fail(5)"); } return; }
        // a Google às vezes não arranca nem dá erro: ao fim de 4 s sem bip, tenta com outro reconhecedor
        ui.postDelayed(() -> {
            if (my != session || !listening || srReady) return;
            try { sr.cancel(); } catch (Exception e) { /* nada */ }
            useDefault = !useDefault;
            if (!retry()) { voiceDone(); vjs("RC.voiceCmd.fail(3)"); }
        }, 4000);
    }
    boolean retry() {
        if (tries >= 2 || !listening) return false;
        vlog("nova tentativa " + (tries + 2));
        tries++; session++; // as respostas atrasadas da tentativa anterior deixam de contar
        ui.postDelayed(this::recognize, 350);
        return true;
    }
    void voiceDone() {
        listening = false; session++;
        ui.removeCallbacks(listenTimeout);
        // larga tudo: o reconhecedor (enquanto existe, a Google não volta a ouvir o "OK Google") e o pedido de voz ao
        // capacete, mesmo que o Android tenha dito que não o abriu (senão o Cardo fica preso e não chama mais ninguém)
        try { if (sr != null) { sr.cancel(); sr.destroy(); } } catch (Exception e) { /* nada */ }
        sr = null;
        try { if (headset != null && btDev != null) headset.stopVoiceRecognition(btDev); } catch (Exception e) { /* sem licença */ }
        btVoice = false;
        forceSco(false);
        vjs("RC.voiceCmd.listening(false)");
    }

    /* segue os redirecionamentos de um link curto (até 8) sem abrir as páginas; na página de consentimento da
       Google o link verdadeiro vem em "continue"; se acabar numa página, procura nela o link do Maps */
    static String expandUrl(String u) {
        try {
            for (int i = 0; i < 8; i++) {
                java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(u).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(7000); c.setReadTimeout(7000);
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36");
                c.setRequestProperty("Accept-Language", "pt-PT,pt;q=0.9");
                int code = c.getResponseCode();
                String loc = c.getHeaderField("Location");
                if (code >= 300 && code < 400 && loc != null) {
                    c.disconnect();
                    u = new java.net.URL(new java.net.URL(u), loc).toString();
                    Uri q = Uri.parse(u);
                    if (q.getHost() != null && q.getHost().startsWith("consent.") && q.getQueryParameter("continue") != null) u = q.getQueryParameter("continue");
                    if (u.contains("/maps/dir/") || u.contains("/maps/place/") || u.contains("destination=")) return u;
                    continue;
                }
                if (code == 200 && !(u.contains("/maps/dir/") || u.contains("/maps/place/"))) {
                    java.io.InputStream in = c.getInputStream();
                    byte[] buf = new byte[300000]; int n = 0, k;
                    while (n < buf.length && (k = in.read(buf, n, buf.length - n)) > 0) n += k;
                    in.close();
                    String html = new String(buf, 0, n, StandardCharsets.UTF_8).replace("\\u003d", "=").replace("\\u0026", "&").replace("&amp;", "&");
                    java.util.regex.Matcher m = java.util.regex.Pattern.compile("https://www\\.google\\.[a-z.]+/maps/(?:dir|place)/[^\"'\\s<>]+").matcher(html);
                    if (m.find()) return m.group();
                }
                c.disconnect();
                return u;
            }
        } catch (Exception e) { /* sem rede */ }
        return u;
    }

    /* ---------- Ponte com a página (js/android.js) ---------- */
    class Bridge {
        // a versão vem do próprio pacote instalado (o número escrito à mão ficou atrasado na 2.4/2.5 e a app pedia
        // sempre para atualizar)
        @JavascriptInterface public int versionCode() { return installedCode(); }
        @JavascriptInterface public String versionName() { return BuildConfigVersion.NAME; }
        @JavascriptInterface public boolean hasGyro() {
            SensorManager s = (SensorManager) getSystemService(SENSOR_SERVICE);
            return s != null && s.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null;
        }
        /* ecrã sempre ligado só quando faz falta (a andar ou em viagem): parado muito tempo, o Android apaga-o
           como de costume (poupa a bateria); a página decide (js/power.js) */
        // toque com resposta (como nas apps): vibração curtinha do próprio sistema, sem licença extra
        @JavascriptInterface public void haptic() {
            ui.post(() -> { if (web != null) web.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY); });
        }
        // barras do telemóvel (hora/bateria em cima, botões em baixo) com a cor do tema da app
        @JavascriptInterface public void bars(String hex, boolean light) {
            ui.post(() -> {
                try {
                    int c = Color.parseColor(hex);
                    getWindow().setStatusBarColor(c);
                    getWindow().setNavigationBarColor(c);
                    View d = getWindow().getDecorView();
                    int f = d.getSystemUiVisibility();
                    if (Build.VERSION.SDK_INT >= 23) f = light ? (f | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR) : (f & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                    if (Build.VERSION.SDK_INT >= 26) f = light ? (f | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR) : (f & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                    d.setSystemUiVisibility(f);
                } catch (Exception e) { /* cor estranha: fica como está */ }
            });
        }
        @JavascriptInterface public void keepScreen(boolean on) {
            ui.post(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
        @JavascriptInterface public void motion(boolean on) { ui.post(() -> { motionWanted = on; MainActivity.this.motion(on); }); }
        /* testar o atalho por cima sem estar em viagem: liga 25 s; sai da app para o ver */
        @JavascriptInterface public void overlayTest() {
            ui.post(() -> {
                if (riding) return;
                Intent i = new Intent(MainActivity.this, RideService.class).putExtra("title", "Rota Curva").putExtra("text", "Teste do atalho · toca para voltar ao mapa").putExtra("teste", true);
                RideService.appVisible = visible;
                try { startForegroundService(i); } catch (Exception e) { return; }
                ui.postDelayed(() -> { if (!riding) { RideService.info = new org.json.JSONObject(); RideService.refresh(); } }, 25000);
            });
        }
        @JavascriptInterface public void speak(String text, boolean urgent, float rate) {
            if (!ttsReady) return;
            tts.setSpeechRate(rate > 0 ? rate : 1f);
            tts.speak(text, urgent ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, "rc" + System.nanoTime());
        }
        @JavascriptInterface public void stopSpeech() { if (ttsReady) tts.stop(); }
        @JavascriptInterface public void listen() { ui.post(() -> { vlog("pedido do ecrã"); listen(); }); }
        // passa ao assistente da Google (o botão e o "OK Google" do Cardo chegam os dois à Rota Curva)
        @JavascriptInterface public void assistant() {
            ui.post(() -> {
                if (listening) voiceDone();
                ui.postDelayed(() -> {
                    String[] acts = { Intent.ACTION_VOICE_COMMAND, "android.intent.action.VOICE_ASSIST", Intent.ACTION_ASSIST };
                    for (String a : acts) {
                        try { startActivity(new Intent(a).setPackage("com.google.android.googlequicksearchbox").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return; }
                        catch (Exception e) { /* tenta a seguinte */ }
                    }
                    vjs("RC.voiceCmd.fail(-2)");
                }, 700); // o microfone do capacete fica livre para a Google
            });
        }
        // rotas sem rede (SemRede.java / semrede/Rota.java)
        @JavascriptInterface public String offStatus() { return SemRede.estado(MainActivity.this); }
        // "andaste sem a app?" (Andou.java)
        @JavascriptInterface public String rides() { return Andou.pendentes(MainActivity.this); }
        @JavascriptInterface public void ridesDone(double ate) { Andou.feito(MainActivity.this, (long) ate); }
        // LOCK Down: viagens de mota dão pontos lá (LockDown.java)
        // gravar com a app fechada (Gravar.java): "on", "off" ou "perm" (ligado mas falta "Permitir sempre")
        @JavascriptInterface public String recState() { return !Gravar.ligado(MainActivity.this) ? "off" : Gravar.autorizado(MainActivity.this) ? "on" : "perm"; }
        @JavascriptInterface public void recOn(boolean on) {
            getSharedPreferences("gravar", MODE_PRIVATE).edit().putBoolean("on", on).apply();
            if (on) ui.post(() -> {
                bgAt = System.currentTimeMillis();
                // abre "Localização › Permitir sempre"; depois pede os dispositivos próximos (nome do intercomunicador)
                if (Build.VERSION.SDK_INT >= 29) requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BG);
            });
        }
        @JavascriptInterface public String tracks() { return Gravar.todas(MainActivity.this); }
        @JavascriptInterface public void trackDone(String id, double s, double e) { Gravar.feita(MainActivity.this, id, (long) s, (long) e); }
        @JavascriptInterface public void lockdown(String json) { LockDown.enviar(MainActivity.this, json); }
        @JavascriptInterface public String lockdownState() { return LockDown.estado(MainActivity.this); }
        @JavascriptInterface public String lockdownSleep() { return LockDown.sono(MainActivity.this); }
        @JavascriptInterface public void offDownload(boolean mobile) {
            SemRede.descarregar(MainActivity.this, mobile, () -> ui.post(() -> js("window.RC&&RC.offRoute&&RC.offRoute._status(" + org.json.JSONObject.quote(SemRede.estado(MainActivity.this)) + ")")));
        }
        @JavascriptInterface public void offRoute(String req, String id) {
            new Thread(() -> {
                String r = SemRede.calcular(MainActivity.this, req);
                ui.post(() -> js("window.RC&&RC.offRoute&&RC.offRoute._result(" + org.json.JSONObject.quote(id) + "," + org.json.JSONObject.quote(r) + ")"));
            }).start();
        }
        // link curto do Google Maps → link completo (fora da página, sem as regras do navegador); resposta em RC.gmaps._expanded
        @JavascriptInterface public void expand(String url, String id) {
            new Thread(() -> {
                String r = expandUrl(url);
                ui.post(() -> js("window.RC&&RC.gmaps&&RC.gmaps._expanded(" + org.json.JSONObject.quote(id) + "," + org.json.JSONObject.quote(r == null ? "" : r) + ")"));
            }).start();
        }
        /* publicar no ntfy.sh (LOCK Down, ao vivo, grupo, alerta de queda): o ntfy.sh recusa publicações que venham
           de uma página (cabeçalho Origin), por isso é a app que as manda. Só para https://ntfy.sh/. Resposta em
           RC._posted(id, código HTTP; 0 = sem rede). */
        @JavascriptInterface public void post(String url, String body, String id) {
            new Thread(() -> {
                int code = 0;
                if (url != null && url.startsWith("https://ntfy.sh/")) {
                    try {
                        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                        try {
                            c.setConnectTimeout(15000); c.setReadTimeout(20000);
                            c.setRequestMethod("POST"); c.setDoOutput(true);
                            c.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
                            byte[] b = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                            c.setFixedLengthStreamingMode(b.length);
                            try (java.io.OutputStream o = c.getOutputStream()) { o.write(b); }
                            code = c.getResponseCode();
                        } finally { c.disconnect(); }
                    } catch (Exception e) { code = 0; }
                }
                final int r = code;
                ui.post(() -> js("window.RC&&RC._posted&&RC._posted(" + org.json.JSONObject.quote(id) + "," + r + ")"));
            }).start();
        }
        @JavascriptInterface public boolean canPhone() { return checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED; }
        @JavascriptInterface public void askPhone() { ui.post(() -> requestPermissions(new String[]{Manifest.permission.READ_PHONE_STATE}, REQ_PERM)); }
        @JavascriptInterface public boolean canOverlay() { return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(MainActivity.this); }
        @JavascriptInterface public void askOverlay() {
            ui.post(() -> { try { startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))); } catch (Exception e) { /* nada */ } });
        }
        /* o estado da notificação fixa e do atalho por cima (js/android.js, de 2 em 2 s quando muda): JSON + desenhos
           em PNG (base64, vazios = os mesmos de antes) da seta da próxima viragem e da próxima curva */
        @JavascriptInterface public void rideInfo(String json, String arrowPng, String curvePng) {
            try {
                org.json.JSONObject o = new org.json.JSONObject(json);
                if (arrowPng != null && !arrowPng.isEmpty()) RideService.arrow = png(arrowPng);
                if (curvePng != null && !curvePng.isEmpty()) RideService.curve = png(curvePng);
                boolean r = o.optBoolean("riding", false);
                RideService.info = o; RideService.riding = r;
                ui.post(() -> {
                    if (r && !riding) askBattery();
                    riding = r;
                    if (RideService.me == null) ensureService(); else RideService.refresh();
                });
            } catch (Exception e) { /* nada */ }
        }
        // a página abriu: manda já a última posição conhecida
        @JavascriptInterface public void ready() { ui.post(MainActivity.this::sendLast); }
        @JavascriptInterface public void ride(String title, String text) {
            ui.post(() -> {
                Intent i = new Intent(MainActivity.this, RideService.class).putExtra("title", title).putExtra("text", text);
                if (!riding) { riding = true; askBattery(); }
                RideService.appVisible = visible;
                RideService.riding = true;
                try { startForegroundService(i); } catch (Exception e) { /* sem autorização de localização */ }
            });
        }
        // ícone pequeno da notificação fixa, em PNG (base64) desenhado pela página
        @JavascriptInterface public void rideIcon(String png) {
            try { byte[] d = android.util.Base64.decode(png, android.util.Base64.DEFAULT); RideService.icon = android.graphics.BitmapFactory.decodeByteArray(d, 0, d.length); } catch (Exception e) { /* fica o anterior */ }
        }
        @JavascriptInterface public void rideStop() {
            // a notificação fica (está sempre lá com a app aberta); só deixa de manter o telemóvel acordado
            ui.post(() -> { riding = false; RideService.riding = false; RideService.info = new org.json.JSONObject(); RideService.lastText = ""; RideService.refresh(); });
        }
        android.graphics.Bitmap png(String b64) {
            byte[] d = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
            return android.graphics.BitmapFactory.decodeByteArray(d, 0, d.length);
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
