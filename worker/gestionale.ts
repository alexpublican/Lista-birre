// Gestionale Cassina (HACCP, /gestionale/): lettura con Gemini della foto di una bolla (DDT) o fattura.
// Il Gestionale usa un progetto Supabase separato: qui si controlla solo che chi chiama sia
// collegato a quel progetto, poi si chiede a Gemini di estrarre fornitore, numero, data e righe.
import type { Env } from "./env";
import { HttpError, json } from "./http";
import { EmailUnavailable, sendEmail } from "./email";

const GEST_URL = "https://cbpnoaxlzlhmbgmwvkcg.supabase.co";
const GEST_KEY = "sb_publishable_1_y2r-vWA9EAgZ3oLpRMCA_zaOe9pS4"; // chiave pubblica, non segreta
const DEFAULT_MODEL = "gemini-3-flash-preview";
const MODELLI_LETTURA = ["gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];
const MAX_BASE64 = 8 * 1024 * 1024;
const MAX_PAGINE = 6;
const MAX_TOTALE = 18 * 1024 * 1024;

const SYSTEM =
  "Leggi la foto di un documento di consegna merce italiano (DDT, bolla di accompagnamento o fattura) " +
  "ricevuto da un ristorante. Estrai solo ciò che è scritto, senza inventare. Rispondi solo con JSON in questa forma: " +
  '{"tipo":"DDT"|"Fattura"|"Altro","fornitore":"ragione sociale del mittente/cedente","partita_iva":"","numero":"","data":"GG/MM/AAAA",' +
  '"righe":[{"prodotto":"descrizione","quantita":"","unita":"","lotto":"","scadenza":"GG/MM/AAAA","categoria":"deperibile"|"pesce"|"surgelato"|"secco","codice":"codice articolo del fornitore","prezzo":0.00}],"leggibile":true|false}. ' +
  "Il fornitore è chi emette il documento, non il destinatario (Birreria Cassina). " +
  "Per ogni riga indica la categoria: surgelato (prodotti surgelati o congelati), pesce (pesce e prodotti ittici freschi), " +
  "deperibile (carne, latticini, salumi, uova, verdura fresca e altri prodotti da frigo), secco (prodotti a temperatura ambiente: " +
  "conserve, pasta, farine, bevande, sottoli, sottaceti). " +
  "prezzo è il prezzo unitario netto in euro (dopo eventuali sconti di riga), come numero con il punto decimale, riferito all'unità della riga; " +
  "se il documento non riporta prezzi (es. DDT senza valori) metti prezzo=null. Non usare l'importo totale della riga come prezzo. " +
  'Per i campi assenti usa "". Se il documento non si legge, metti leggibile=false e righe=[].';

export async function handleGestionale(req: Request, env: Env, url: URL): Promise<Response> {
  try {
    if (req.method !== "POST") throw new HttpError(405, "Method Not Allowed");
    if (url.pathname === "/api/gestionale/invia-rapporto") return await inviaRapporto(req, env);
    if (url.pathname === "/api/gestionale/leggi-etichetta") return await leggiEtichetta(req, env);
    if (url.pathname !== "/api/gestionale/leggi-documento") throw new HttpError(404, "Not Found");

    // Solo chi è entrato nel Gestionale con nome e PIN
    await chiSono(req);

    if (!env.GEMINI_API_KEY) throw new HttpError(503, "Lettura automatica non configurata (manca GEMINI_API_KEY)");
    // Una o più pagine dello stesso documento
    const body = (await req.json().catch(() => null)) as { image?: unknown; mime?: unknown; images?: unknown } | null;
    const okMime = (m: unknown) => (typeof m === "string" && /^image\/(jpeg|png|webp)$/.test(m) ? m : "image/jpeg");
    const pagine: { data: string; mime: string }[] = Array.isArray(body?.images)
      ? (body!.images as { image?: unknown; mime?: unknown }[])
          .filter((x) => x && typeof x.image === "string" && x.image)
          .map((x) => ({ data: x.image as string, mime: okMime(x.mime) }))
      : typeof body?.image === "string" && body.image
        ? [{ data: body.image, mime: okMime(body?.mime) }]
        : [];
    const totale = pagine.reduce((n, p) => n + p.data.length, 0);
    if (!pagine.length || pagine.length > MAX_PAGINE || pagine.some((p) => p.data.length > MAX_BASE64) || totale > MAX_TOTALE)
      throw new HttpError(422, "Foto mancanti o troppo grandi");

    const parts = [
      ...pagine.map((p) => ({ inline_data: { mime_type: p.mime, data: p.data } })),
      { text: pagine.length > 1
          ? `Sono ${pagine.length} pagine dello stesso documento, in ordine: estrai i dati del documento intero, con le righe di tutte le pagine.`
          : "Estrai i dati del documento." },
    ];
    // Modello principale e, se non risponde bene, un modello stabile di riserva
    // le quote gratuite sono per modello: se uno è esaurito si passa al successivo
    const modelli = [...new Set([...MODELLI_LETTURA, env.GEMINI_MODEL || DEFAULT_MODEL])];
    const errori: string[] = [];
    let out: unknown = null;
    for (const model of modelli) {
      try {
        out = await leggiConGemini(env, model, parts, SYSTEM);
        break;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("gestionale gemini", model, msg);
        errori.push(`${model}: ${msg}`);
      }
    }
    if (out === null) throw new HttpError(502, `Lettura non riuscita (${errori.map((x) => x.slice(0, 90)).join(" | ")})`);
    return json(out);
  } catch (e) {
    if (e instanceof HttpError) return json({ detail: e.detail }, e.status);
    console.error("gestionale error", e);
    return json({ detail: "Errore interno del server" }, 500);
  }
}

export type Operatore = { id: string; nome: string; ruolo: string };

// Verifica il gettone di sessione del Gestionale e restituisce l'operatore collegato
export async function chiSono(req: Request): Promise<Operatore> {
  const tok = req.headers.get("x-gc-token") || "";
  if (!/^[0-9a-f]{48}$/.test(tok)) throw new HttpError(401, "Accesso non valido");
  const res = await fetch(`${GEST_URL}/rest/v1/rpc/gc_chi_sono`, {
    method: "POST",
    headers: { apikey: GEST_KEY, "Content-Type": "application/json", "x-gc-token": tok },
    body: "{}",
  });
  const op = res.ok ? ((await res.json().catch(() => null)) as Operatore | null) : null;
  if (!op || !op.id) throw new HttpError(401, "Accesso non valido");
  return op;
}

const SYSTEM_ETICHETTA =
  "Leggi la foto dell'etichetta di un prodotto alimentare (confezione, cartone, sacchetto, vaschetta) usato in una cucina. " +
  "Estrai solo ciò che è scritto, senza inventare. Rispondi solo con JSON in questa forma: " +
  '{"prodotti":[{"prodotto":"denominazione breve del prodotto","produttore":"","lotto":"","scadenza":"GG/MM/AAAA"}],"leggibile":true|false}. ' +
  "lotto è il codice di lotto (spesso preceduto da L, Lotto, LOT o Batch); scadenza è la data di scadenza o il termine minimo di conservazione " +
  "(da consumarsi entro / preferibilmente entro / EXP / TMC), convertita in GG/MM/AAAA (se manca il giorno usa l'ultimo del mese). " +
  "Se nella foto ci sono più etichette di prodotti diversi, metti un elemento per ciascuno. " +
  'Per i campi assenti usa "". Se l\'etichetta non si legge, metti leggibile=false e prodotti=[].';

// Legge lotto e scadenza dalla foto dell'etichetta di una materia prima (la foto non viene salvata)
async function leggiEtichetta(req: Request, env: Env): Promise<Response> {
  await chiSono(req);
  if (!env.GEMINI_API_KEY) throw new HttpError(503, "Lettura automatica non configurata (manca GEMINI_API_KEY)");
  const body = (await req.json().catch(() => null)) as { image?: unknown } | null;
  const img = typeof body?.image === "string" ? body.image : "";
  if (!img || img.length > MAX_BASE64) throw new HttpError(422, "Foto mancante o troppo grande");
  const parts = [{ inline_data: { mime_type: "image/jpeg", data: img } }, { text: "Estrai prodotto, lotto e scadenza dall'etichetta." }];
  const errori: string[] = [];
  for (const model of [...new Set([...MODELLI_LETTURA, env.GEMINI_MODEL || DEFAULT_MODEL])]) {
    try {
      return json(await leggiConGemini(env, model, parts, SYSTEM_ETICHETTA, true));
    } catch (e) {
      errori.push(`${model}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new HttpError(502, `Lettura non riuscita (${errori.map((x) => x.slice(0, 90)).join(" | ")})`);
}

const MAX_HTML = 3 * 1024 * 1024;

// Invia per email il rapporto per il controllo ATS/NAS (solo responsabile e cucina)
async function inviaRapporto(req: Request, env: Env): Promise<Response> {
  const op = await chiSono(req);
  if (op.ruolo === "sala") throw new HttpError(403, "Non autorizzato");
  const body = (await req.json().catch(() => null)) as { to?: unknown; subject?: unknown; html?: unknown } | null;
  const to = typeof body?.to === "string" ? body.to.trim() : "";
  const subject = typeof body?.subject === "string" ? body.subject.slice(0, 200) : "Rapporto HACCP – Birreria Cassina";
  const html = typeof body?.html === "string" ? body.html : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new HttpError(422, "Indirizzo email non valido");
  if (!html || html.length > MAX_HTML) throw new HttpError(422, "Rapporto vuoto o troppo grande: scegli un periodo più corto");
  try {
    await sendEmail(env, to, subject, html);
  } catch (e) {
    if (e instanceof EmailUnavailable) {
      console.error("gestionale email", e.message);
      throw new HttpError(503, "Invio email non disponibile: usa Stampa / PDF e condividi il PDF");
    }
    throw e;
  }
  return json({ ok: true });
}

// Una chiamata a Gemini con le foto del documento; restituisce il JSON letto
// veloce = etichette: ragionamento minimo e attesa più corta, così risponde in pochi secondi
async function leggiConGemini(env: Env, model: string, parts: unknown[], system: string, veloce = false): Promise<unknown> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
      generationConfig: veloce
        ? { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "minimal" } }
        : { responseMimeType: "application/json" },
    }),
    signal: AbortSignal.timeout(veloce ? 25_000 : 60_000),
  }).catch((e) => {
    throw new Error(e instanceof Error && e.name === "TimeoutError" ? "tempo scaduto" : "rete non raggiungibile");
  });
  if (!res.ok) {
    const txt = await res.text();
    let why = "";
    try { why = (JSON.parse(txt) as { error?: { message?: string } }).error?.message || ""; } catch { /* testo non JSON */ }
    throw new Error(`errore ${res.status}${why ? " " + why.slice(0, 100) : ""}`);
  }
  const data = (await res.json()) as {
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
    promptFeedback?: { blockReason?: string };
  };
  if (data.promptFeedback?.blockReason) throw new Error(`bloccato (${data.promptFeedback.blockReason})`);
  const c = data.candidates?.[0];
  const text = (c?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();
  if (!text) throw new Error(`risposta vuota${c?.finishReason ? " (" + c.finishReason + ")" : ""}`);
  // prende il primo oggetto JSON della risposta, anche se ci sono parole o ``` intorno
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  try {
    return JSON.parse(a >= 0 && b > a ? text.slice(a, b + 1) : text);
  } catch {
    throw new Error(`risposta non leggibile${c?.finishReason && c.finishReason !== "STOP" ? " (" + c.finishReason + ")" : ""}`);
  }
}
