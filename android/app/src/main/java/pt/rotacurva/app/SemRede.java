package pt.rotacurva.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

import pt.rotacurva.app.semrede.Rota;

/* Rotas sem rede na app Android (o cálculo está em semrede/Rota.java, com o BRouter).
   Dados: Releases → "rotas" (workflow rotas-offline.yml): rotas.json + W10_N35.rd5 + W10_N40.rd5 (Portugal
   continental). Descarregam-se sozinhos no Wi-Fi (nos dados móveis só se pedires), e outra vez quando o
   GitHub publica dados novos (todos os meses). Perfis do BRouter: assets/brouter → pasta da app. */
final class SemRede {
  static final String BASE = "https://github.com/MrSr101/Moto-nav/releases/download/rotas/";
  static final String[] PERFIS = { "lookups.dat", "car-vario.brf", "dummy.brf" };
  static volatile boolean busy = false;
  static volatile long done = 0, total = 0;
  static volatile String erro = "";

  private SemRede() {}

  static File dir(Context c) { return new File(c.getFilesDir(), "brouter"); }
  static File seg(Context c) { return new File(dir(c), "segments4"); }
  static File perfis(Context c) { return new File(dir(c), "profiles2"); }
  static SharedPreferences prefs(Context c) { return c.getSharedPreferences("semrede", Context.MODE_PRIVATE); }

  static boolean pronto(Context c) {
    return prefs(c).getString("date", "").length() > 0 && new File(seg(c), "W10_N35.rd5").exists() && new File(seg(c), "W10_N40.rd5").exists();
  }

  static String estado(Context c) {
    try {
      JSONObject o = new JSONObject();
      o.put("ready", pronto(c)); o.put("date", prefs(c).getString("date", "")); o.put("mb", prefs(c).getLong("bytes", 0) / 1048576);
      o.put("busy", busy); o.put("done", done); o.put("total", total); o.put("err", erro);
      return o.toString();
    } catch (Exception e) { return "{}"; }
  }

  // perfis dos assets para a pasta da app (outra vez quando a app muda de versão)
  static void perfisProntos(Context c) throws Exception {
    File d = perfis(c);
    if (!d.exists()) d.mkdirs();
    int v = prefs(c).getInt("perfisV", 0);
    if (v == BuildConfigVersion.CODE && new File(d, "car-vario.brf").exists()) return;
    for (String n : PERFIS) {
      try (InputStream in = c.getAssets().open("brouter/" + n); OutputStream out = new FileOutputStream(new File(d, n))) {
        byte[] b = new byte[65536]; int k;
        while ((k = in.read(b)) > 0) out.write(b, 0, k);
      }
    }
    prefs(c).edit().putInt("perfisV", BuildConfigVersion.CODE).apply();
  }

  static boolean wifi(Context c) {
    try {
      ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
      NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
      return nc != null && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    } catch (Exception e) { return false; }
  }

  static HttpURLConnection abrir(String url) throws Exception {
    HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
    h.setInstanceFollowRedirects(true);
    h.setConnectTimeout(15000); h.setReadTimeout(30000);
    return h;
  }

  /* descarrega (ou atualiza) os dados; mobile=false → só no Wi-Fi. Corre numa linha à parte. */
  static void descarregar(Context c, boolean mobile, Runnable avisar) {
    if (busy) return;
    if (!mobile && !wifi(c)) return;
    busy = true; erro = ""; done = 0; total = 0;
    new Thread(() -> {
      try {
        JSONObject info;
        HttpURLConnection h = abrir(BASE + "rotas.json");
        try (InputStream in = h.getInputStream()) {
          java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(); byte[] b = new byte[8192]; int k;
          while ((k = in.read(b)) > 0) bo.write(b, 0, k);
          info = new JSONObject(bo.toString("UTF-8"));
        }
        String date = info.getString("date");
        if (pronto(c) && date.equals(prefs(c).getString("date", ""))) { busy = false; avisar.run(); return; } // já está em dia
        JSONArray fs = info.getJSONArray("files");
        for (int i = 0; i < fs.length(); i++) total += fs.getJSONObject(i).getLong("b");
        File d = seg(c); if (!d.exists()) d.mkdirs();
        long last = 0;
        for (int i = 0; i < fs.length(); i++) {
          String n = fs.getJSONObject(i).getString("n");
          File part = new File(d, n + ".part");
          HttpURLConnection g = abrir(BASE + n);
          try (InputStream in = g.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] b = new byte[131072]; int k;
            while ((k = in.read(b)) > 0) {
              out.write(b, 0, k); done += k;
              if (System.currentTimeMillis() - last > 1500) { last = System.currentTimeMillis(); avisar.run(); }
            }
          }
          File fim = new File(d, n);
          if (fim.exists()) fim.delete();
          if (!part.renameTo(fim)) throw new Exception("não deu para guardar " + n);
        }
        prefs(c).edit().putString("date", date).putLong("bytes", total).apply();
      } catch (Exception e) {
        erro = String.valueOf(e.getMessage());
      }
      busy = false;
      avisar.run();
    }).start();
  }

  /* pedido: {"pts":[[lat,lon],...], "free":bool, "paved":bool} → {"ok":true,"geo":"<GeoJSON>"} ou {"ok":false,"err":"…"} */
  static String calcular(Context c, String pedido) {
    JSONObject r = new JSONObject();
    try {
      if (!pronto(c)) throw new Exception("sem dados");
      perfisProntos(c);
      JSONObject o = new JSONObject(pedido);
      JSONArray p = o.getJSONArray("pts");
      double[][] pts = new double[p.length()][2];
      for (int i = 0; i < p.length(); i++) { pts[i][0] = p.getJSONArray(i).getDouble(0); pts[i][1] = p.getJSONArray(i).getDouble(1); }
      String geo = Rota.calcular(perfis(c), seg(c), pts, o.optBoolean("free"), o.optBoolean("paved"), o.optBoolean("offroad"), 45000);
      r.put("ok", true); r.put("geo", geo);
    } catch (Throwable e) {
      try { r.put("ok", false); r.put("err", String.valueOf(e.getMessage())); } catch (Exception x) { /* nada */ }
    }
    return r.toString();
  }
}
