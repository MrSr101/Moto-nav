package pt.rotacurva.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/* Descarrega o APK novo (segue os redirecionamentos do GitHub) e entrega-o ao instalador do Android numa sessão.
   O Android pede a confirmação ("Atualizar"); InstallReceiver mostra-a e avisa a página do resultado. */
final class Updater {
    private Updater() {}

    static void install(Context ctx, String url) {
        try {
            HttpURLConnection c = null;
            for (int hop = 0; hop < 5; hop++) {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(15000); c.setReadTimeout(30000);
                int code = c.getResponseCode();
                if (code / 100 == 3) { url = c.getHeaderField("Location"); c.disconnect(); continue; }
                break;
            }
            if (c == null || c.getResponseCode() != 200) { InstallReceiver.tell(ctx, "erro"); return; }
            PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            p.setAppPackageName(ctx.getPackageName());
            int id = pi.createSession(p);
            try (PackageInstaller.Session s = pi.openSession(id);
                 InputStream in = c.getInputStream();
                 OutputStream out = s.openWrite("RotaCurva.apk", 0, -1)) {
                byte[] buf = new byte[65536]; int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                s.fsync(out);
                out.close();
                Intent done = new Intent(ctx, InstallReceiver.class);
                PendingIntent pend = PendingIntent.getBroadcast(ctx, id, done, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
                s.commit(pend.getIntentSender());
            }
        } catch (Exception e) { InstallReceiver.tell(ctx, "erro"); }
    }
}
