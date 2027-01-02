package pt.rotacurva.app;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;

import com.google.android.gms.location.ActivityRecognition;
import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionEvent;
import com.google.android.gms.location.ActivityTransitionRequest;
import com.google.android.gms.location.ActivityTransitionResult;
import com.google.android.gms.location.DetectedActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/* "Andaste sem a app?": o Android avisa quando começas e acabas de andar num veículo (reconhecimento de
   atividade, o mesmo sensor de baixo consumo que o Google usa; sem GPS). Guarda só a hora de início e de fim
   dos troços com 5 min ou mais. Ao abrir a app, ela pergunta se foi de mota (o Android não distingue mota de
   carro) e, se sim, junta ao diário (js/trips.js). A app não precisa de estar aberta. */
public class Andou extends BroadcastReceiver {
  static final String ACAO = "pt.rotacurva.app.ANDOU";

  static SharedPreferences prefs(Context c) { return c.getSharedPreferences("andou", Context.MODE_PRIVATE); }

  @Override public void onReceive(Context c, Intent i) {
    if (!ActivityTransitionResult.hasResult(i)) return;
    ActivityTransitionResult r = ActivityTransitionResult.extractResult(i);
    if (r == null) return;
    SharedPreferences p = prefs(c);
    for (ActivityTransitionEvent e : r.getTransitionEvents()) {
      if (e.getActivityType() != DetectedActivity.IN_VEHICLE) continue;
      long t = System.currentTimeMillis() - (SystemClock.elapsedRealtimeNanos() - e.getElapsedRealTimeNanos()) / 1000000L;
      if (e.getTransitionType() == ActivityTransition.ACTIVITY_TRANSITION_ENTER) {
        p.edit().putLong("start", t).apply();
        if (MainActivity.vivo.get() == null) Gravar.comecar(c, false); // app fechada: grava o GPS num ficheiro
        else MainActivity.acordarGps(); // app aberta em segundo plano: o GPS volta a gravar a volta
      } else {
        long st = p.getLong("start", 0);
        p.edit().remove("start").apply();
        Gravar.saiu();
        if (st <= 0 || t - st < 5 * 60000L) continue;
        try {
          JSONArray a = new JSONArray(p.getString("list", "[]"));
          JSONObject o = new JSONObject(); o.put("s", st); o.put("e", t);
          a.put(o);
          while (a.length() > 20) a.remove(0);
          p.edit().putString("list", a.toString()).apply();
        } catch (Exception x) { /* nada */ }
      }
    }
  }

  // pede ao Android para avisar (outra vez a cada arranque da app: perde-se ao reiniciar o telemóvel)
  static void ligar(Context c) {
    if (Build.VERSION.SDK_INT >= 29 && c.checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED) return;
    try {
      List<ActivityTransition> tr = new ArrayList<>();
      tr.add(new ActivityTransition.Builder().setActivityType(DetectedActivity.IN_VEHICLE).setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER).build());
      tr.add(new ActivityTransition.Builder().setActivityType(DetectedActivity.IN_VEHICLE).setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_EXIT).build());
      int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
      PendingIntent pi = PendingIntent.getBroadcast(c, 7, new Intent(c, Andou.class).setAction(ACAO), fl);
      ActivityRecognition.getClient(c).requestActivityTransitionUpdates(new ActivityTransitionRequest(tr), pi);
    } catch (SecurityException e) { /* sem licença */ }
  }

  static String pendentes(Context c) { return prefs(c).getString("list", "[]"); }

  // a volta foi gravada (Gravar.java): tira da lista o que coincide com ela (o aviso do Android chega uns minutos depois)
  static void tirar(Context c, long s, long e) {
    try {
      JSONArray a = new JSONArray(prefs(c).getString("list", "[]")), b = new JSONArray();
      for (int i = 0; i < a.length(); i++) { JSONObject o = a.getJSONObject(i); if (o.getLong("s") > e || o.getLong("e") < s) b.put(o); }
      prefs(c).edit().putString("list", b.toString()).apply();
    } catch (Exception x) { /* nada */ }
  }

  // já perguntado: tira da lista tudo o que acabou até "ate"
  static void feito(Context c, long ate) {
    try {
      JSONArray a = new JSONArray(prefs(c).getString("list", "[]")), b = new JSONArray();
      for (int i = 0; i < a.length(); i++) if (a.getJSONObject(i).getLong("e") > ate) b.put(a.getJSONObject(i));
      prefs(c).edit().putString("list", b.toString()).apply();
    } catch (Exception e) { /* nada */ }
  }
}
