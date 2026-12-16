import java.io.File;
import pt.rotacurva.app.semrede.Rota;

/* uso: Teste <pasta perfis> <pasta segmentos> → calcula algumas rotas reais e mostra o essencial */
public class Teste {
  public static void main(String[] a) {
    File perfis = new File(a[0]), seg = new File(a[1]);
    double[][][] rotas = {
      { { 38.7139, -9.1394 }, { 38.8029, -9.3817 } },                       // Lisboa (Baixa) → Sintra
      { { 38.7139, -9.1394 }, { 40.2033, -8.4103 } },                       // Lisboa → Coimbra
      { { 38.9369, -9.3317 }, { 38.9640, -9.4170 } },                       // Mafra → Ericeira
      { { 38.7139, -9.1394 }, { 38.7800, -9.2500 }, { 38.8029, -9.3817 } }  // com uma paragem
    };
    int falhas = 0;
    for (double[][] r : rotas) {
      for (int sem = 0; sem < 2; sem++) {
        long t0 = System.currentTimeMillis();
        try {
          String g = Rota.calcular(perfis, seg, r, sem == 1, true, false, 60000);
          String len = g.replaceAll("(?s).*\"track-length\": \"(\\d+)\".*", "$1");
          String tm = g.replaceAll("(?s).*\"total-time\": \"(\\d+)\".*", "$1");
          int hints = g.split("\\],").length;
          System.out.println("OK " + r.length + " pontos, semPortagens=" + (sem == 1) + ": " + Integer.parseInt(len) / 1000.0 + " km, "
            + Integer.parseInt(tm) / 60 + " min, ~" + hints + " linhas, " + (System.currentTimeMillis() - t0) + " ms");
          int vh = g.indexOf("\"voicehints\"");
          System.out.println("   indicações: " + (vh < 0 ? "NENHUMA" : g.substring(vh, Math.min(g.length(), vh + 400)).replaceAll("\\s+", " ")));
          if (vh < 0) falhas++;
        } catch (Exception e) {
          falhas++;
          System.out.println("FALHOU " + r.length + " pontos: " + e);
        }
      }
    }
    if (falhas > 0) System.exit(1);
  }
}
