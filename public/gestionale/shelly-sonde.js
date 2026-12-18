// Birreria Cassina – sonde di temperatura senza fili → Gestionale
// Script per la presa Shelly (Plug M Gen3) che fa da ricevitore Bluetooth.
// Ascolta i sensori Inkbird (IBS-TH1 / IBS-TH2) senza collegarsi a loro (non consuma le loro pile)
// e ogni 5 minuti manda le temperature al gestionale.
let CFG = {
  url: "https://cbpnoaxlzlhmbgmwvkcg.supabase.co/rest/v1/rpc/gc_registra_sonde",
  key: "sb_publishable_1_y2r-vWA9EAgZ3oLpRMCA_zaOe9pS4",
  chiave: "__CHIAVE__",
  nome: "__NOME__",
  ogni: 300
};
let dati = {};

// Inkbird: i 2 byte del "codice produttore" sono in realtà la temperatura x100 (con segno);
// poi 7 byte: umidità (2), sonda esterna 0/1, (2), batteria %, (1)
function inkbird(cid, d) {
  if (d.length !== 7) return null;
  let t = cid > 32767 ? cid - 65536 : cid;
  let est = d.at(2), b = d.at(5), um = d.at(0) | (d.at(1) << 8);
  if (est > 1 || b > 100 || um > 10000) return null;
  t = t / 100;
  if (t < -50 || t > 80) return null;
  return { t: t, b: b, modello: est === 1 ? "Inkbird con sonda" : "Inkbird" };
}

function daAdv(adv) {
  // strutture [lunghezza][tipo][dati]; tipo 0xFF = dati del produttore
  let i = 0;
  while (i < adv.length) {
    let len = adv.at(i);
    if (!len) break;
    if (adv.at(i + 1) === 0xff && len === 10) return inkbird(adv.at(i + 2) | (adv.at(i + 3) << 8), adv.slice(i + 4, i + 11));
    i += len + 1;
  }
  return null;
}

BLE.Scanner.Subscribe(function (ev, res) {
  if (ev !== BLE.Scanner.SCAN_RESULT || !res) return;
  let x = null;
  if (res.manufacturer_data) {
    for (let k in res.manufacturer_data) {
      x = inkbird(parseInt(k, 16), res.manufacturer_data[k]);
      if (x) break;
    }
  }
  if (!x && res.advData) x = daAdv(res.advData);
  if (!x) return;
  dati[res.addr] = { mac: res.addr, t: x.t, b: x.b, rssi: res.rssi, modello: x.modello };
});

function avvia() {
  if (!BLE.Scanner.isRunning()) BLE.Scanner.Start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: false });
}

function invia() {
  let l = [];
  for (let k in dati) l.push(dati[k]);
  if (!l.length) { print("Nessuna sonda sentita"); return; }
  dati = {};
  Shelly.call("HTTP.Request", {
    method: "POST", url: CFG.url, timeout: 20,
    headers: { "apikey": CFG.key, "Content-Type": "application/json" },
    body: JSON.stringify({ p_chiave: CFG.chiave, p_letture: l, p_gateway: CFG.nome })
  }, function (r, ec, em) {
    if (ec !== 0 || !r || r.code !== 200) print("Invio non riuscito:", ec, em, r ? r.code : "", r ? r.body : "");
    else print("Inviate", l.length, "sonde");
  });
}

avvia();
Timer.set(30000, false, invia);          // primo invio dopo 30 secondi, per la prova
Timer.set(CFG.ogni * 1000, true, function () { avvia(); invia(); });
