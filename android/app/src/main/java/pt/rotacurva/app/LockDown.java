package pt.rotacurva.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;

import org.json.JSONArray;
import org.json.JSONObject;

/* Ligação ao LOCK Down (a outra app do David): cada viagem de mota dá pontos lá (o LOCK Down decide quantos:
   300 por hora em andamento, até 6 h por dia). Formato: docs/LIGACOES.md do repositório LOCK-DOWN.
   As viagens ficam numa fila até o LOCK Down responder. Se não estiver instalado, ficam até 7 dias (depois ele
   já não as aceita). Mandar a mesma viagem duas vezes não faz mal: o LOCK Down ignora repetidas. */
public final class LockDown {
    private static final Uri URI = Uri.parse("content://pt.lockdown.app.ligacoes");
    private static final long SETE_DIAS = 7L * 24 * 3600 * 1000;
    private LockDown() {}

    private static SharedPreferences sp(Context c) { return c.getSharedPreferences("lockdown", Context.MODE_PRIVATE); }

    /** json: {"id":"t123","inicio":ms,"fim":ms,"minutos":n,"km":x} (km opcional). */
    static synchronized void enviar(Context ctx, String json) {
        try {
            JSONObject v = new JSONObject(json);
            JSONArray fila = fila(ctx);
            for (int i = 0; i < fila.length(); i++) {
                JSONObject o = fila.optJSONObject(i);
                if (o != null && o.optString("id").equals(v.optString("id"))) return;
            }
            fila.put(v);
            sp(ctx).edit().putString("fila", fila.toString()).apply();
        } catch (Exception e) { return; }
        tentar(ctx);
    }

    /** Manda o que está na fila, numa thread à parte. Chamado também ao abrir a app. */
    static void tentar(Context ctx) {
        final Context app = ctx.getApplicationContext();
        new Thread(() -> enviarFila(app)).start();
    }

    private static synchronized void enviarFila(Context ctx) {
        JSONArray fila = fila(ctx), resta = new JSONArray();
        if (fila.length() == 0) return;
        long agora = System.currentTimeMillis();
        for (int i = 0; i < fila.length(); i++) {
            JSONObject v = fila.optJSONObject(i);
            if (v == null || agora - v.optLong("fim") > SETE_DIAS) continue;
            Bundle b = new Bundle();
            b.putString("tipo", "mota");
            b.putString("id", v.optString("id"));
            b.putLong("inicio", v.optLong("inicio"));
            b.putLong("fim", v.optLong("fim"));
            b.putInt("minutos", v.optInt("minutos"));
            if (v.has("km")) b.putDouble("km", v.optDouble("km"));
            Bundle r = null;
            try { r = ctx.getContentResolver().call(URI, "atividade", null, b); } catch (Exception e) { /* LOCK Down não instalado */ }
            if (r == null) resta.put(v); // qualquer resposta (aceite, pendente, repetida, inválida…) tira da fila
        }
        sp(ctx).edit().putString("fila", resta.toString()).apply();
    }

    /** "ligada", "pendente", "desligada", "nova" (ainda não mandou nada) ou "sem" (LOCK Down não instalado). */
    static String estado(Context ctx) {
        try {
            Bundle r = ctx.getContentResolver().call(URI, "estado", null, null);
            return r == null ? "sem" : r.getString("estado", "nova");
        } catch (Exception e) { return "sem"; }
    }

    /** Sono da última noite, se o LOCK Down o souber: {"horas":6.5,"acordou":ms} ou "" (não instalado, versão
        antiga sem "sono", ou sem dados). Método "sono" do mesmo content provider (docs/LIGACOES.md do LOCK-DOWN). */
    static String sono(Context ctx) {
        try {
            Bundle r = ctx.getContentResolver().call(URI, "sono", null, null);
            if (r == null || !r.containsKey("horas")) return "";
            JSONObject o = new JSONObject();
            o.put("horas", r.getDouble("horas"));
            o.put("acordou", r.getLong("acordou", 0));
            return o.toString();
        } catch (Exception e) { return ""; }
    }

    private static JSONArray fila(Context ctx) {
        try { return new JSONArray(sp(ctx).getString("fila", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
}
