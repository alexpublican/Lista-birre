// Stampante etichette Zebra collegata con Cloud Connect (Weblink).
// La stampante apre lei stessa una connessione WebSocket sicura verso il sito e la tiene aperta:
// il Gestionale le manda le etichette (ZPL) passando dal server, da qualsiasi telefono e rete.
//
// Protocollo (nota applicativa Zebra "Weblink / WebSocket Endpoint Configuration"):
// - la stampante si collega col sottoprotocollo v1.weblink.zebra.com (canale principale) e manda il
//   pacchetto di "discovery" in JSON;
// - il server chiede {"open":"v1.raw.zebra.com"} e la stampante apre una seconda connessione
//   (canale raw, come la porta 9100) dove si scrive lo ZPL da stampare;
// - la risposta 101 deve avere Content-Length: 0 e si usano solo frame binari.
//
// Un solo Durable Object ("stampante") tiene le connessioni; il resto del worker gli inoltra le richieste.
import type { Env } from "./env";
import { HttpError, json, randomToken } from "./http";
import { chiSono } from "./gestionale";
import { CA_RADICE } from "./zebraCa";

// Tipi minimi del runtime Cloudflare (il progetto non include @cloudflare/workers-types)
interface WS {
  send(d: ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
}
type Att = { tipo: string; da: number };
interface DOStorage {
  get<T>(k: string): Promise<T | undefined>;
  put(k: string, v: unknown): Promise<void>;
  delete(k: string): Promise<boolean>;
}
interface DOState {
  storage: DOStorage;
  acceptWebSocket(ws: WS, tags?: string[]): void;
  getWebSockets(tag?: string): WS[];
  getTags(ws: WS): string[];
}
declare const WebSocketPair: { new (): { 0: WS; 1: WS } };
export interface DONamespace {
  idFromName(n: string): unknown;
  get(id: unknown): { fetch(req: Request | string, init?: RequestInit): Promise<Response> };
}

const PROTO: Record<string, string> = {
  "v1.weblink.zebra.com": "main",
  "v1.raw.zebra.com": "raw",
  "v1.config.zebra.com": "config",
};
const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_ZPL = 512 * 1024;

const stub = (env: Env) => {
  const ns = env.ZEBRA;
  if (!ns) throw new HttpError(503, "Stampante non configurata sul server");
  return ns.get(ns.idFromName("stampante"));
};

// Richieste del Gestionale e della stampante (/api/gestionale/zebra/...)
export async function handleZebra(req: Request, env: Env, url: URL): Promise<Response> {
  try {
    const parti = url.pathname.replace(/^\/api\/gestionale\/zebra\/?/, "").split("/");
    // La stampante: /api/gestionale/zebra/ws/<chiave>
    if (parti[0] === "ws") {
      if ((req.headers.get("upgrade") || "").toLowerCase() !== "websocket") throw new HttpError(426, "Serve WebSocket");
      return stub(env).fetch(new Request(`https://zebra/ws?k=${encodeURIComponent(parti[1] || "")}`, req));
    }
    const op = await chiSono(req);
    if (parti[0] === "stato" && req.method === "GET") return stub(env).fetch("https://zebra/stato");
    if (parti[0] === "stampa" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as { zpl?: unknown } | null;
      const zpl = typeof body?.zpl === "string" ? body.zpl : "";
      if (!zpl.includes("^XA") || zpl.length > MAX_ZPL) throw new HttpError(422, "Etichetta non valida");
      return stub(env).fetch("https://zebra/stampa", { method: "POST", body: zpl });
    }
    // File di configurazione da mandare alla stampante con l'app Zebra (solo responsabile)
    if (parti[0] === "configurazione" && req.method === "GET") {
      if (op.ruolo !== "responsabile") throw new HttpError(403, "Solo il responsabile");
      const r = await stub(env).fetch("https://zebra/chiave");
      const { chiave } = (await r.json()) as { chiave: string };
      const indirizzo = `${url.origin}/api/gestionale/zebra/ws/${chiave}`;
      return new Response(fileConfigurazione(indirizzo), {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": 'attachment; filename="cassina-stampante.zpl"',
          "Cache-Control": "no-store",
        },
      });
    }
    throw new HttpError(404, "Not Found");
  } catch (e) {
    if (e instanceof HttpError) return json({ detail: e.detail }, e.status);
    console.error("zebra error", e);
    return json({ detail: "Errore interno del server" }, 500);
  }
}

// Carica i certificati radice (WEBLINK1_CA.NRD), imposta l'indirizzo del server e riavvia la stampante
function fileConfigurazione(indirizzo: string): string {
  const ca = CA_RADICE.replace(/\r/g, "");
  const n = enc.encode(ca).length;
  return (
    `~DYE:WEBLINK1_CA.NRD,B,NRD,${n},,${ca}\r\n` +
    `! U1 setvar "weblink.ip.conn1.location" "${indirizzo}"\r\n` +
    `! U1 setvar "weblink.ip.conn1.retry_interval" "10"\r\n` +
    `! U1 do "device.reset" ""\r\n`
  );
}

export class StampanteZebra {
  constructor(private state: DOState, private env: Env) {}

  // Registro degli ultimi eventi, per capire perché la stampante non si collega
  private async log(canale: string, ev: string) {
    const r = (await this.state.storage.get<{ t: number; c: string; e: string }[]>("log")) || [];
    r.push({ t: Date.now(), c: canale, e: ev.slice(0, 200) });
    await this.state.storage.put("log", r.slice(-40));
  }

  // Il tipo di canale lo dice il primo messaggio (alcune versioni del firmware aprono anche il canale
  // di stampa col sottoprotocollo v1.weblink.zebra.com): lo salvo come "allegato" della connessione.
  private tipo(ws: WS): string { return ((ws.deserializeAttachment() as Att | null)?.tipo) || "?"; }
  private canali(tipo: string) {
    return this.state.getWebSockets()
      .filter((w) => this.tipo(w) === tipo)
      .sort((a, b) => ((b.deserializeAttachment() as Att).da || 0) - ((a.deserializeAttachment() as Att).da || 0));
  }
  private raw() {
    const r = this.canali("raw")[0];
    if (r) return r;
    // canale aperto dopo la nostra richiesta ma che non si è ancora presentato
    const m = this.canali("main")[0];
    const da = m ? (m.deserializeAttachment() as Att).da : 0;
    return this.canali("nuovo").find((w) => m && (w.deserializeAttachment() as Att).da > da);
  }
  private main() { return this.canali("main")[0]; }
  // tengo solo la connessione più recente di quel tipo
  private chiudiVecchi(tipo: string, tranne: WS) {
    for (const w of this.canali(tipo)) if (w !== tranne) { try { w.close(1000, "sostituita"); } catch { /* già chiusa */ } }
  }
  private apriRaw() {
    const m = this.main();
    if (m && !this.raw()) m.send(enc.encode(JSON.stringify({ open: "v1.raw.zebra.com" })));
  }
  private async svuotaCoda() {
    const ws = this.raw();
    const coda = (await this.state.storage.get<string[]>("coda")) || [];
    if (!ws || !coda.length) return;
    for (const z of coda) ws.send(enc.encode(z));
    await this.state.storage.delete("coda");
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const chiave = await this.state.storage.get<string>("chiave");
      if (!chiave || url.searchParams.get("k") !== chiave) {
        await this.log("-", "chiave non valida");
        return new Response("Chiave non valida", { status: 403 });
      }
      const richiesti = (req.headers.get("sec-websocket-protocol") || "").split(",").map((s) => s.trim());
      const proto = richiesti.find((p) => PROTO[p]);
      await this.log("-", `richiesta: protocollo "${richiesti.join(",")}" auth ${req.headers.has("authorization") ? "sì" : "no"}`);
      if (!proto) return new Response("Protocollo non supportato", { status: 400 });
      const canale = PROTO[proto];
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1], [canale]);
      // provvisorio: il tipo vero arriva col primo messaggio (discovery = principale, channel_name = raw/config)
      pair[1].serializeAttachment({ tipo: canale === "main" ? "nuovo" : canale, da: Date.now() } satisfies Att);
      await this.state.storage.put("visto", Date.now());
      await this.log(canale, "aperta");
      return new Response(null, {
        status: 101,
        headers: { "Sec-WebSocket-Protocol": proto, "Content-Length": "0" },
        webSocket: pair[0],
      } as ResponseInit);
    }
    if (url.pathname === "/chiave") {
      let chiave = await this.state.storage.get<string>("chiave");
      if (!chiave) { chiave = randomToken(24); await this.state.storage.put("chiave", chiave); }
      return json({ chiave });
    }
    if (url.pathname === "/stato") {
      return json({
        collegata: !!this.main(),
        pronta: !!this.raw(),
        visto: (await this.state.storage.get<number>("visto")) || null,
        info: (await this.state.storage.get<unknown>("info")) || null,
        registro: (await this.state.storage.get<unknown>("log")) || [],
      });
    }
    if (url.pathname === "/stampa" && req.method === "POST") {
      const zpl = await req.text();
      const ws = this.raw();
      if (ws) {
        try { ws.send(enc.encode(zpl)); return json({ ok: true }); } catch { /* canale caduto: metto in coda */ }
      }
      if (!this.main()) return json({ detail: "La stampante non è collegata" }, 503);
      const coda = (await this.state.storage.get<string[]>("coda")) || [];
      coda.push(zpl);
      await this.state.storage.put("coda", coda.slice(-20));
      this.apriRaw();
      return json({ ok: true, in_coda: true });
    }
    return new Response("Not Found", { status: 404 });
  }

  async webSocketMessage(ws: WS, msg: ArrayBuffer | string) {
    let canale = this.tipo(ws);
    const testo = typeof msg === "string" ? msg : dec.decode(msg);
    await this.state.storage.put("visto", Date.now());
    await this.log(canale, `messaggio ${typeof msg === "string" ? "testo" : "binario"}: ${testo.replace(/"discovery_b64"\s*:\s*"[^"]*"/, '"discovery_b64":"…"').slice(0, 150)}`);
    let j: Record<string, unknown> | null = null;
    try { j = JSON.parse(testo) as Record<string, unknown>; } catch { /* non JSON: risposta della stampante */ }
    if (canale === "nuovo" || canale === "?") {
      const nome = String(j?.channel_name || "");
      canale = j?.discovery_b64 ? "main" : /raw/.test(nome) ? "raw" : /config/.test(nome) ? "config" : canale;
      if (canale !== "nuovo" && canale !== "?") {
        ws.serializeAttachment({ tipo: canale, da: Date.now() } satisfies Att);
        this.chiudiVecchi(canale, ws);
        await this.log(canale, "riconosciuto canale " + canale);
      }
    }
    if (canale === "main" && j?.discovery_b64) {
      await this.state.storage.put("info", { unique_id: j.unique_id || null, collegata_il: Date.now() });
      this.apriRaw(); // tengo aperto il canale di stampa: così le etichette escono subito
    } else if (canale === "raw") {
      await this.svuotaCoda();
    }
  }

  async webSocketClose(ws: WS, code?: number, reason?: string, pulita?: boolean) {
    await this.log(this.tipo(ws), `chiusa codice ${code ?? "?"} ${reason || ""} ${pulita ? "" : "(interrotta)"}`);
    try { ws.close(1000, "chiusa"); } catch { /* già chiusa */ }
  }

  async webSocketError(ws: WS, err?: unknown) {
    await this.log(this.tipo(ws), `errore ${String(err)}`);
    try { ws.close(1011, "errore"); } catch { /* già chiusa */ }
  }
}
