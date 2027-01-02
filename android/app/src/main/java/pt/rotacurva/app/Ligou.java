package pt.rotacurva.app;

import android.bluetooth.BluetoothDevice;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/* Avisos do sistema com a app fechada:
   - telemóvel reiniciado ou app atualizada: volta a pedir o aviso de "começou a andar" (o Android esquece-o);
   - intercomunicador da mota ligado por Bluetooth (Cardo, Sena…): vais andar de mota → começa logo a gravar, antes de
     saíres de casa (o aviso do Android chega 1 ou 2 min depois de arrancares). Só estes nomes: uns auscultadores não contam. */
public class Ligou extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) { Andou.ligar(c); return; }
        if (!BluetoothDevice.ACTION_ACL_CONNECTED.equals(a)) return;
        try {
            BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            String n = d == null ? null : d.getName();
            if (n == null || !n.toLowerCase(java.util.Locale.ROOT).matches(".*(cardo|packtalk|freecom|spirit|sena|interphone|midland|intercom|cfmoto).*")) return;
        } catch (SecurityException e) { return; } // sem autorização "Dispositivos próximos"
        if (MainActivity.vivo.get() != null) MainActivity.acordarGps(); else Gravar.comecar(c, true);
    }
}
