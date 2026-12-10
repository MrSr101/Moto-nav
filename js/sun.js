/* sun.js — nascer e pôr do sol calculados no telemóvel (sem rede), para o sítio e o dia certos.
   Fórmulas do NOAA/SunCalc (erro de ~1 min em Portugal). As horas saem em hora local do telemóvel
   (a mudança de hora de verão/inverno é tratada pelo próprio Date).
   RC.sun.times([lat, lon], data) → { rise, set, dusk } em ms; dusk = fim do crepúsculo (sol 6° abaixo): já é noite. */
"use strict";
(function (RC) {
  var rad = Math.PI / 180, DAY = 864e5, J1970 = 2440588, J2000 = 2451545, E = rad * 23.4397, J0 = 0.0009;

  function toDays(ms) { return ms / DAY - 0.5 + J1970 - J2000; }
  function fromJulian(j) { return (j + 0.5 - J1970) * DAY; }
  function meanAnomaly(d) { return rad * (357.5291 + 0.98560028 * d); }
  function eclipticLong(M) {
    var C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    return M + C + rad * 102.9372 + Math.PI;
  }
  function transitJ(ds, M, L) { return J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L); }

  function times(p, date) {
    var day = new Date(date || Date.now()); day.setHours(12, 0, 0, 0); // meio-dia local desse dia
    var lw = rad * -p[1], phi = rad * p[0], d = toDays(day.getTime());
    var n = Math.round(d - J0 - lw / (2 * Math.PI)), ds = J0 + lw / (2 * Math.PI) + n;
    var M = meanAnomaly(ds), L = eclipticLong(M), dec = Math.asin(Math.sin(E) * Math.sin(L)), noon = transitJ(ds, M, L);
    function setAt(h) {
      var w = Math.acos((Math.sin(h * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
      return transitJ(J0 + (w + lw) / (2 * Math.PI) + n, M, L);
    }
    var set = setAt(-0.833), dusk = setAt(-6);
    return { rise: fromJulian(noon - (set - noon)), set: fromJulian(set), dusk: fromJulian(dusk), noon: fromJulian(noon) };
  }
  function hhmm(ms) { var d = new Date(ms); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }

  RC.sun = { times: times, hhmm: hhmm };
})(window.RC);
