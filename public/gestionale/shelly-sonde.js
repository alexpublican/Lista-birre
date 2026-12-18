// Birreria Cassina – sonde di temperatura senza fili → Gestionale (v2)
// Script per la presa Shelly (Plug M Gen3) che fa da ricevitore Bluetooth.
// Ascolta i sensori Inkbird (IBS-TH1 / IBS-TH2) senza collegarsi a loro (non consuma le loro pile)
// e ogni 5 minuti manda al gestionale le temperature e un rapporto su cosa sente (per la diagnosi).
let CFG = {
  url: "https://cbpnoaxlzlhmbgmwvkcg.supabase.co/rest/v1/rpc/gc_registra_sonde",
  key: "sb_publishable_1_y2r-vWA9EAgZ3oLpRMCA_zaOe9pS4",
  chiave: "__CHIAVE__",
  nome: "__NOME__",
  ogni: 300
};
let dati = {};
let diag = { pacchetti: 0, errori: 0, ultimoErrore: "", candidati: {}, nc: 0 };

function hex(s) {
  let h = "";
  for (let i = 0; i < s.length; i++) { let b = s.at(i); h += (b < 16 ? "0" : "") + b.toString(16); }
  return h;
}

// Inkbird: i 2 byte del "codice produttore" sono la temperatura x100 (con segno);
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

// strutture [lunghezza][tipo][dati]; tipo 0xFF = dati del produttore
function mnfDaAdv(adv) {
  let i = 0;
  while (i + 1 < adv.length) {
    let len = adv.at(i);
    if (!len) break;
    if (adv.at(i + 1) === 0xff && len >= 3) return { cid: adv.at(i + 2) | (adv.at(i + 3) << 8), d: adv.slice(i + 4, i + 1 + len) };
    i += len + 1;
  }
  return null;
}

function scan(ev, res) {
  if (ev !== BLE.Scanner.SCAN_RESULT || !res) return;
  diag.pacchetti++;
  try {
    let m = null;
    if (res.advData) m = mnfDaAdv(res.advData);
    if (!m && res.manufacturer_data) {
      for (let k in res.manufacturer_data) { m = { cid: parseInt(k, 16), d: res.manufacturer_data[k] }; break; }
    }
    let nome = res.local_name || "";
    // per la diagnosi: ricordo i dispositivi che potrebbero essere Inkbird (nome "sps" o dati produttore di 7 byte)
    if ((nome === "sps" || (m && m.d.length === 7)) && (diag.candidati[res.addr] || diag.nc < 6)) {
      if (!diag.candidati[res.addr]) diag.nc++;
      diag.candidati[res.addr] = { nome: nome, rssi: res.rssi, cid: m ? m.cid : null, d: m ? hex(m.d) : "" };
    }
    if (!m) return;
    let x = inkbird(m.cid, m.d);
    if (!x) return;
    dati[res.addr] = { mac: res.addr, t: x.t, b: x.b, rssi: res.rssi, modello: x.modello };
  } catch (e) {
    diag.errori++;
    diag.ultimoErrore = String(e);
  }
}

function avvia() {
  if (BLE.Scanner.isRunning()) return true;
  let r = BLE.Scanner.Start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: true });
  return !!r || BLE.Scanner.isRunning();
}

function invia() {
  let l = [];
  for (let k in dati) l.push(dati[k]);
  let d = { pacchetti: diag.pacchetti, errori: diag.errori, ultimoErrore: diag.ultimoErrore, candidati: diag.candidati, scansione: BLE.Scanner.isRunning(), sonde: l.length };
  dati = {};
  diag = { pacchetti: 0, errori: 0, ultimoErrore: "", candidati: {}, nc: 0 };
  Shelly.call("HTTP.Request", {
    method: "POST", url: CFG.url, timeout: 20,
    headers: { "apikey": CFG.key, "Content-Type": "application/json" },
    body: JSON.stringify({ p_chiave: CFG.chiave, p_letture: l, p_gateway: CFG.nome, p_diag: d })
  }, function (r, ec, em) {
    if (ec !== 0 || !r || r.code !== 200) print("Invio non riuscito:", ec, em, r ? r.code : "", r ? r.body : "");
    else print("Inviato: sonde", l.length, "- pacchetti Bluetooth", d.pacchetti);
  });
}

BLE.Scanner.Subscribe(scan);
print("Scansione Bluetooth:", avvia() ? "attiva" : "NON attiva (accendi il Bluetooth della presa)");
Timer.set(30000, false, invia);          // primo invio dopo 30 secondi, per la prova
Timer.set(CFG.ogni * 1000, true, function () { avvia(); invia(); });
