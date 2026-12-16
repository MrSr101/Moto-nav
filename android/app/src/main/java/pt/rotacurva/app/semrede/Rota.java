package pt.rotacurva.app.semrede;

import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import btools.router.FormatJson;
import btools.router.OsmNodeNamed;
import btools.router.OsmTrack;
import btools.router.RoutingContext;
import btools.router.RoutingEngine;

/* Rotas sem rede, com o BRouter (motor de rotas livre, feito para correr no telemóvel).
   - perfis: lookups.dat + car-vario.brf (do BRouter), copiados dos assets da app;
   - segmentos: os ficheiros .rd5 de Portugal (5×5 graus: W10_N35 e W10_N40), descarregados uma vez;
   - respeita sentidos proibidos e viragens proibidas (é o que vem no OpenStreetMap);
   - semPortagens / soAlcatrao: as mesmas regras da app ("Sem portagens" é sempre sem portagens).
   Devolve o GeoJSON do BRouter (coordenadas + "voicehints" com as viragens); js/routing.js converte-o.
   Sem nada de Android aqui: o mesmo código é testado no GitHub (tools/offroute) com os dados reais. */
public final class Rota {
  private Rota() {}

  public static String calcular(File perfis, File segmentos, double[][] pts, boolean semPortagens, boolean soAlcatrao, boolean terra, long maxMs) {
    RoutingContext rc = new RoutingContext();
    rc.localFunction = new File(perfis, "car-vario.brf").getAbsolutePath();
    Map<String, String> kv = new HashMap<>();
    kv.put("avoid_toll", semPortagens ? "1" : "0");
    kv.put("avoid_unpaved", soAlcatrao ? "1" : "0");
    kv.put("use_offroad", terra ? "1" : "0"); // voltas de terra: deixa entrar nos caminhos (tracks)
    kv.put("turnInstructionMode", "3"); // 1 = "automático" não gera indicações aqui; 3 = como o OsmAnd (viragens e rotundas)
    kv.put("vmax", "100");
    rc.keyValues = kv;
    List<OsmNodeNamed> wp = new ArrayList<>();
    for (int i = 0; i < pts.length; i++) {
      OsmNodeNamed n = new OsmNodeNamed();
      n.name = i == 0 ? "from" : i == pts.length - 1 ? "to" : "via" + i;
      n.ilon = (int) ((pts[i][1] + 180.) * 1e6 + .5);
      n.ilat = (int) ((pts[i][0] + 90.) * 1e6 + .5);
      wp.add(n);
    }
    RoutingEngine re = new RoutingEngine(null, null, segmentos, wp, rc);
    re.quite = true;
    re.doRun(maxMs);
    if (re.getErrorMessage() != null) throw new RuntimeException(re.getErrorMessage());
    OsmTrack t = re.getFoundTrack();
    if (t == null) throw new RuntimeException("sem caminho");
    return new FormatJson(rc).format(t);
  }
}
