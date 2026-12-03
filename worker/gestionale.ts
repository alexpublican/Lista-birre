// Gestionale Cassina (HACCP, /gestionale/): lettura con Gemini della foto di una bolla (DDT) o fattura.
// Il Gestionale usa un progetto Supabase separato: qui si controlla solo che chi chiama sia
// collegato a quel progetto, poi si chiede a Gemini di estrarre fornitore, numero, data e righe.
import type { Env } from "./env";
import { HttpError, json } from "./http";

const GEST_URL = "https://cbpnoaxlzlhmbgmwvkcg.supabase.co";
const GEST_KEY = "sb_publishable_1_y2r-vWA9EAgZ3oLpRMCA_zaOe9pS4"; // chiave pubblica, non segreta
const DEFAULT_MODEL = "gemini-3-flash-preview";
const MAX_BASE64 = 8 * 1024 * 1024;

const SYSTEM =
  "Leggi la foto di un documento di consegna merce italiano (DDT, bolla di accompagnamento o fattura) " +
  "ricevuto da un ristorante. Estrai solo ciò che è scritto, senza inventare. Rispondi solo con JSON in questa forma: " +
  '{"tipo":"DDT"|"Fattura"|"Altro","fornitore":"ragione sociale del mittente/cedente","partita_iva":"","numero":"","data":"GG/MM/AAAA",' +
  '"righe":[{"prodotto":"descrizione","quantita":"","unita":"","lotto":"","scadenza":"GG/MM/AAAA"}],"leggibile":true|false}. ' +
  "Il fornitore è chi emette il documento, non il destinatario (Birreria Cassina). " +
  'Per i campi assenti usa "". Se il documento non si legge, metti leggibile=false e righe=[].';

export async function handleGestionale(req: Request, env: Env, url: URL): Promise<Response> {
  try {
    if (url.pathname !== "/api/gestionale/leggi-documento") throw new HttpError(404, "Not Found");
    if (req.method !== "POST") throw new HttpError(405, "Method Not Allowed");

    // Solo dispositivi collegati al Gestionale
    const tok = req.headers.get("x-gc-token") || "";
    if (!/^[0-9a-f]{48}$/.test(tok)) throw new HttpError(401, "Accesso non valido");
    const who = await fetch(`${GEST_URL}/rest/v1/rpc/gc_verifica`, {
      method: "POST",
      headers: { apikey: GEST_KEY, "Content-Type": "application/json", "x-gc-token": tok },
      body: "{}",
    });
    if (!who.ok || (await who.json().catch(() => false)) !== true) throw new HttpError(401, "Accesso non valido");

    if (!env.GEMINI_API_KEY) throw new HttpError(503, "Lettura automatica non configurata (manca GEMINI_API_KEY)");
    const body = (await req.json().catch(() => null)) as { image?: unknown; mime?: unknown } | null;
    const image = typeof body?.image === "string" ? body.image : "";
    const mime = typeof body?.mime === "string" && /^image\/(jpeg|png|webp)$/.test(body.mime) ? body.mime : "image/jpeg";
    if (!image || image.length > MAX_BASE64) throw new HttpError(422, "Foto mancante o troppo grande");

    const model = env.GEMINI_MODEL || DEFAULT_MODEL;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: image } }, { text: "Estrai i dati del documento." }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      console.error("gestionale gemini", res.status, (await res.text()).slice(0, 300));
      throw new HttpError(502, "Lettura non riuscita, riprova o compila a mano");
    }
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    const text = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();
    let out: unknown;
    try {
      out = JSON.parse(text.replace(/^```json/, "").replace(/^```/, "").replace(/```$/, "").trim());
    } catch {
      throw new HttpError(502, "Lettura non riuscita, riprova o compila a mano");
    }
    return json(out);
  } catch (e) {
    if (e instanceof HttpError) return json({ detail: e.detail }, e.status);
    console.error("gestionale error", e);
    return json({ detail: "Errore interno del server" }, 500);
  }
}
