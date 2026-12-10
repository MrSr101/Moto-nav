package pt.rotacurva.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/* Resposta do instalador: pede a confirmação ao utilizador ("Atualizar") ou avisa a página que falhou
   (por exemplo, assinatura diferente: aí é preciso desinstalar e instalar à mão). */
public class InstallReceiver extends BroadcastReceiver {
    static MainActivity page;

    static void tell(Context ctx, String what) {
        MainActivity a = page;
        if (a != null) a.runOnUiThread(() -> a.web.evaluateJavascript("window.RC&&RC.androidApp&&RC.androidApp.updated&&RC.androidApp.updated('" + what + "')", null));
    }

    @Override public void onReceive(Context ctx, Intent i) {
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); ctx.startActivity(confirm); }
        } else if (st != PackageInstaller.STATUS_SUCCESS) {
            tell(ctx, st == PackageInstaller.STATUS_FAILURE_CONFLICT || st == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ? "assinatura" : "erro");
        }
    }
}
