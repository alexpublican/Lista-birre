// Tutte le API del sito sotto /api — stesso comportamento del vecchio backend FastAPI.
import { AiUnavailable, describeBeer, suggestPairing, translateFields, translateMany, type TrSource } from "./ai";
import { Db, enc } from "./db";
import { mergeMenuTranslations, menuTodoCount, translateMenu, trHash } from "./menuTr";
import { arrivalEmail, sendEmail } from "./email";
import type { Ctx, Env } from "./env";
import {
  HttpError,
  clearCookie,
  clientIp,
  cookie,
  getCookie,
  json,
  noContent,
  nowIso,
  randomToken,
  readJson,
  stamp,
} from "./http";
import {
  GRAVITY_TAP,
  TAP_COUNT,
  LANGS,
  TR_BASES,
  TR_FIELDS,
  type TrBase,
  normalizeImportedBeer,
  parseBeerCreate,
  publicBeer,
  parseBeerUpdate,
  parseSettings,
  vintage,
  withDefaults,
  type Row,
} from "./models";

const ADMIN_COOKIE = "cassina_admin";
const DEVICE_COOKIE = "cassina_device";
const SESSION_DAYS = 7;
const MAX_FAILS = 5;
const FAIL_WINDOW_S = 300;
const MAX_IMAGE = 5 * 1024 * 1024;
const EXPORT_FORMAT = "birreria-cassina-backup";

interface C {
  req: Request;
  env: Env;
  db: Db;
  ctx: Ctx;
  params: string[];
  url: URL;
}
type Handler = (c: C) => Promise<Response>;

// ------------------------------------------------------------------ auth
async function isAdmin(c: C): Promise<boolean> {
  const token = getCookie(c.req, ADMIN_COOKIE);
  if (!token) return false;
  const s = await c.db.one("sessions", `select=token&token=eq.${enc(token)}&expires_at=gt.${enc(nowIso())}`);
  return !!s;
}

const admin =
  (h: Handler): Handler =>
  async (c) => {
    if (!(await isAdmin(c))) throw new HttpError(401, "PIN richiesto");
    return h(c);
  };

const PBKDF2_ITERATIONS = 100_000; // massimo consentito da Cloudflare Workers

const hex = (buf: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

async function pbkdf2(pin: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  return hex(bits);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function verifyPin(c: C, pin: string): Promise<boolean> {
  const doc = await c.db.one<{ hash: string; salt: string }>("admin", "select=hash,salt&id=eq.pin");
  if (doc) return safeEqual(await pbkdf2(pin, unhex(doc.salt)), doc.hash);
  return safeEqual(pin, c.env.ADMIN_PIN || "1234");
}

async function recentFails(c: C, ip: string): Promise<number> {
  const since = new Date(Date.now() - FAIL_WINDOW_S * 1000).toISOString();
  const rows = await c.db.select("rate_hits", `select=id&kind=eq.pin&ip=eq.${enc(ip)}&at=gt.${enc(since)}`);
  return rows.length;
}

async function addHit(c: C, kind: string, ip: string) {
  await c.db.insert("rate_hits", { kind, ip });
}

const routes: [string, RegExp, Handler][] = [];
const on = (method: string, path: string, h: Handler) =>
  routes.push([method, new RegExp(`^/api${path.replace(/:[a-z]+/g, "([^/]+)")}/?$`), h]);

on("POST", "/auth/pin", async (c) => {
  const body = await readJson(c.req);
  const pin = body.pin;
  if (typeof pin !== "string" || pin.length < 1 || pin.length > 32) {
    throw new HttpError(422, [{ loc: ["body", "pin"], msg: "PIN non valido", type: "string_type" }]);
  }
  const ip = clientIp(c.req);
  if ((await recentFails(c, ip)) >= MAX_FAILS) throw new HttpError(429, "Troppi tentativi, riprova tra qualche minuto");
  if (!(await verifyPin(c, pin))) {
    await addHit(c, "pin", ip);
    throw new HttpError(401, "PIN non corretto");
  }
  await c.db.delete("rate_hits", `kind=eq.pin&ip=eq.${enc(ip)}`);
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  await c.db.insert("sessions", { token, expires_at: expires });
  return json({ admin: true }, 200, { "Set-Cookie": cookie(ADMIN_COOKIE, token, SESSION_DAYS * 86400) });
});

on("GET", "/auth/me", async (c) => json({ admin: await isAdmin(c) }));

on("POST", "/auth/logout", async (c) => {
  const token = getCookie(c.req, ADMIN_COOKIE);
  if (token) await c.db.delete("sessions", `token=eq.${enc(token)}`);
  return json({ admin: false }, 200, { "Set-Cookie": clearCookie(ADMIN_COOKIE) });
});

on(
  "POST",
  "/auth/change-pin",
  admin(async (c) => {
    const body = await readJson(c.req);
    const cur = body.current_pin;
    const next = body.new_pin;
    const issues = [];
    if (typeof cur !== "string" || cur.length < 1 || cur.length > 32)
      issues.push({ loc: ["body", "current_pin"], msg: "PIN non valido", type: "string_type" });
    if (typeof next !== "string" || !/^\d{4,12}$/.test(next))
      issues.push({ loc: ["body", "new_pin"], msg: "Da 4 a 12 cifre", type: "string_pattern_mismatch" });
    if (issues.length) throw new HttpError(422, issues);
    const ip = clientIp(c.req);
    if ((await recentFails(c, ip)) >= MAX_FAILS) throw new HttpError(429, "Troppi tentativi, riprova tra qualche minuto");
    if (!(await verifyPin(c, cur as string))) {
      await addHit(c, "pin", ip);
      throw new HttpError(400, "PIN attuale non corretto");
    }
    const salt = new Uint8Array(16);
    crypto.getRandomValues(salt);
    await c.db.insert("admin", { id: "pin", hash: await pbkdf2(next as string, salt), salt: hex(salt) }, { onConflict: "id" });
    // Esce da tutti gli altri dispositivi; resta attiva la sessione che ha cambiato il PIN.
    const mine = getCookie(c.req, ADMIN_COOKIE) ?? "";
    await c.db.delete("sessions", `token=neq.${enc(mine)}`);
    return json({ ok: true });
  }),
);

// ------------------------------------------------------------------ beers
async function getBeer(c: C, id: string): Promise<Row> {
  const doc = await c.db.one("beers", `select=*&id=eq.${enc(id)}`);
  if (!doc) throw new HttpError(404, "Birra non trovata");
  return doc;
}

async function updateBeer(c: C, id: string, patch: Row): Promise<Row> {
  const rows = await c.db.update("beers", `id=eq.${enc(id)}`, patch);
  if (!rows[0]) throw new HttpError(404, "Birra non trovata");
  return rows[0];
}

/** Una spina ospita una birra in mescita E, separatamente, una birra "in arrivo" per quella spina. */
async function assertTapFree(c: C, n: number | null | undefined, waiting: boolean, excludeId?: string) {
  if (n === null || n === undefined) return;
  let q = `select=nome&spina_n=eq.${n}&archiviata=is.false&in_arrivo=is.${waiting}`;
  if (excludeId) q += `&id=neq.${enc(excludeId)}`;
  const other = await c.db.one<{ nome: string }>("beers", q);
  if (other) {
    const what = waiting ? "ha già una birra in attesa" : "è già occupata da";
    throw new HttpError(409, `Spina ${n} ${what}: ${other.nome}`);
  }
}

async function firstFreeTap(c: C): Promise<number | null> {
  const rows = await c.db.select<{ spina_n: number }>(
    "beers",
    "select=spina_n&spina_n=not.is.null&archiviata=is.false&in_arrivo=is.false",
  );
  const used = new Set(rows.map((r) => r.spina_n));
  for (let n = 1; n <= TAP_COUNT; n++) if (!used.has(n) && n !== GRAVITY_TAP) return n;
  return null;
}

function publicBase(c: { req?: Request; env: Env }): string | null {
  for (const cand of [c.req?.headers.get("origin"), c.env.APP_URL]) {
    if (!cand) continue;
    try {
      const u = new URL(cand);
      if (u.protocol === "https:" && u.hostname) return `https://${u.host}`;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export async function notifyArrival(env: Env, db: Db, beer: Row, base: string | null): Promise<void> {
  const subs = await db.select<{ token: string; email: string; lang: string }>(
    "subscriptions",
    `select=token,email,lang&beer_id=eq.${enc(String(beer.id))}`,
  );
  let sent = 0;
  for (const s of subs) {
    const unsub = base ? `${base}/disiscriviti?token=${s.token}` : null;
    const { subject, html } = arrivalEmail(s.lang || "it", String(beer.nome), String(beer.birrificio ?? ""), base ? `${base}/birre` : null, unsub);
    try {
      await sendEmail(env, s.email, subject, html);
    } catch (e) {
      console.warn(`arrival email for ${beer.id} not sent:`, String(e));
      continue;
    }
    await db.delete("subscriptions", `token=eq.${enc(s.token)}`);
    sent++;
  }
  console.log(`arrival notifications for ${beer.nome}: ${sent}/${subs.length} sent`);
}

/** Avvisi rimasti in sospeso (es. email non partita): li ritenta il controllo orario. */
export async function sendPendingNotifications(env: Env, db: Db): Promise<void> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return;
  const subs = await db.select<{ beer_id: string }>("subscriptions", "select=beer_id");
  const ids = [...new Set(subs.map((s) => s.beer_id))];
  if (!ids.length) return;
  const beers = await db.select("beers", `select=*&id=in.(${ids.map((i) => `"${i}"`).join(",")})&in_arrivo=is.false&archiviata=is.false`);
  const base = publicBase({ env });
  for (const b of beers) await notifyArrival(env, db, b, base);
}

on("GET", "/beers", async (c) => {
  const rows = await c.db.select<Row>("beers", "select=*&order=posizione.asc,nome.asc&limit=1000");
  return json((await isAdmin(c)) ? rows : rows.map(publicBeer));
});

/** I testi italiani da tradurre di una birra. */
const srcOf = (d: Row): TrSource => Object.fromEntries(TR_BASES.map((b) => [b, String(d[b] ?? "")]));

let filling = false;
/** Riempie solo le traduzioni VUOTE delle birre con testo italiano (non sovrascrive mai quelle scritte a mano). */
export async function fillMissingTranslations(env: Env, db: Db): Promise<number> {
  if (filling) return 0;
  filling = true;
  try {
    const docs = await db.select<Row>("beers", `select=id,${TR_BASES.join(",")},${TR_FIELDS.join(",")}&limit=1000`);
    const missing = (d: Row) =>
      TR_FIELDS.filter((f) => {
        const base = f.slice(0, f.lastIndexOf("_"));
        return String(d[base] ?? "").trim() && !String(d[f] ?? "").trim();
      });
    const todo = docs.filter((d) => missing(d).length);
    if (!todo.length) return 0;
    // Si traducono solo i campi che hanno almeno una lingua mancante.
    const done = await translateMany(
      env,
      todo.map((d) => {
        const bases = new Set(missing(d).map((f) => f.slice(0, f.lastIndexOf("_")) as TrBase));
        const src: TrSource = {};
        for (const b of bases) src[b] = String(d[b] ?? "");
        return { id: String(d.id), src };
      }),
    );
    let n = 0;
    for (const d of todo) {
      const tr = done[String(d.id)];
      if (!tr) continue;
      const upd: Row = {};
      for (const f of missing(d)) if (tr[f]) upd[f] = tr[f];
      if (Object.keys(upd).length) {
        await db.update("beers", `id=eq.${enc(String(d.id))}`, upd);
        n++;
      }
    }
    console.log(`filled missing translations for ${n} beers`);
    return n;
  } finally {
    filling = false;
  }
}

on(
  "POST",
  "/beers/translate-missing",
  admin(async (c) => json({ translated: await fillMissingTranslations(c.env, c.db), failed: 0 })),
);

on(
  "POST",
  "/beers/translate-all",
  admin(async (c) => {
    const docs = await c.db.select<Row>("beers", `select=id,${TR_BASES.join(",")}&limit=1000`);
    const items = docs
      .filter((d) => TR_BASES.some((b) => String(d[b] ?? "").trim()))
      .map((d) => ({ id: String(d.id), src: srcOf(d) }));
    const done = await translateMany(c.env, items);
    const now = nowIso();
    for (const [bid, tr] of Object.entries(done)) await c.db.update("beers", `id=eq.${enc(bid)}`, { ...tr, updated_at: now });
    return json({ translated: Object.keys(done).length, failed: items.length - Object.keys(done).length });
  }),
);

function strField(body: Row, f: string, max: number): string {
  const v = body[f] ?? "";
  if (typeof v !== "string" || v.length > max) {
    throw new HttpError(422, [{ loc: ["body", f], msg: `Testo di massimo ${max} caratteri`, type: "string_type" }]);
  }
  return v;
}

function wordList(body: Row, min: number): string[] {
  const v = body.parole ?? [];
  if (!Array.isArray(v) || v.length < min || v.length > 6 || v.some((x) => typeof x !== "string")) {
    throw new HttpError(422, [{ loc: ["body", "parole"], msg: "Da 1 a 6 parole chiave", type: "list_type" }]);
  }
  return (v as string[]).map((p) => p.trim().slice(0, 40)).filter(Boolean);
}

on(
  "POST",
  "/beers/ai-description",
  admin(async (c) => {
    const body = await readJson(c.req);
    const nome = strField(body, "nome", 120);
    const stile = strField(body, "stile", 80);
    const parole = wordList(body, 1);
    if (!parole.length) throw new HttpError(422, "Scrivi almeno una parola chiave");
    try {
      return json({ descrizione: await describeBeer(c.env, nome.trim(), stile.trim(), parole) });
    } catch (e) {
      if (e instanceof AiUnavailable) {
        console.warn("AI description failed:", e.message);
        throw new HttpError(503, "Servizio AI non disponibile, riprova tra poco");
      }
      throw e;
    }
  }),
);

on(
  "POST",
  "/beers/ai-pairing",
  admin(async (c) => {
    const body = await readJson(c.req);
    const nome = strField(body, "nome", 120);
    const stile = strField(body, "stile", 80);
    const descrizione = strField(body, "descrizione", 1000);
    const parole = wordList(body, 0);
    if (!(stile.trim() || descrizione.trim() || parole.length)) throw new HttpError(422, "Scrivi almeno lo stile della birra");
    try {
      return json({ abbinamento: await suggestPairing(c.env, nome.trim(), stile.trim(), descrizione.trim(), parole) });
    } catch (e) {
      if (e instanceof AiUnavailable) {
        console.warn("AI pairing failed:", e.message);
        throw new HttpError(503, "Servizio AI non disponibile, riprova tra poco");
      }
      throw e;
    }
  }),
);

on(
  "POST",
  "/beers",
  admin(async (c) => {
    const row = parseBeerCreate(await readJson(c.req));
    row.spina_n = row.spina_n || null;
    row.annata = vintage(row.annata);
    if (row.posizione !== "spina") row.spina_n = null;
    if (row.quantita === 0) row.disponibile = false;
    await assertTapFree(c, row.spina_n as number | null, row.in_arrivo as boolean);
    if (TR_BASES.some((b) => String(row[b] ?? "").trim())) {
      const tr = await translateFields(c.env, srcOf(row));
      if (tr) Object.assign(row, tr);
      // se fallisce, il controllo orario riempirà le traduzioni mancanti
    }
    const now = nowIso();
    const [beer] = await c.db.insert("beers", { ...row, id: crypto.randomUUID(), foto_version: null, created_at: now, updated_at: now });
    return json(beer);
  }),
);

on(
  "PATCH",
  "/beers/:id",
  admin(async (c) => {
    const id = c.params[0];
    const old = await getBeer(c, id);
    const changes = parseBeerUpdate(await readJson(c.req));
    if ("annata" in changes) changes.annata = vintage(changes.annata);
    if (changes.spina_n === 0) changes.spina_n = null;
    if ((changes.posizione ?? old.posizione) !== "spina") changes.spina_n = null;
    const waiting = (changes.in_arrivo ?? !!old.in_arrivo) as boolean;
    const tap = ("spina_n" in changes ? changes.spina_n : old.spina_n) as number | null;
    const arriving = !!old.in_arrivo && !waiting;
    if (arriving && tap !== null && tap !== undefined) {
      // La birra in attesa prende la sua spina: quella che stava spillando va nello storico.
      const now = nowIso();
      await c.db.update("beers", `spina_n=eq.${tap}&id=neq.${enc(id)}&archiviata=is.false&in_arrivo=is.false`, {
        archiviata: true,
        archiviata_il: now,
        spina_n: null,
        in_evidenza: false,
        updated_at: now,
      });
    } else if (tap !== null && tap !== undefined && ("spina_n" in changes || "in_arrivo" in changes)) {
      await assertTapFree(c, tap, waiting, id);
    }
    // Testo italiano cambiato → EN/DE/FR/ES di QUEL campo vengono riscritte (sostituiscono quelle manuali).
    const changed: TrSource = {};
    for (const b of TR_BASES) {
      const v = String(changes[b] ?? old[b] ?? "");
      if (v !== String(old[b] ?? "")) changed[b] = v;
    }
    if (Object.keys(changed).length) {
      const tr = await translateFields(c.env, changed);
      if (tr) Object.assign(changes, tr);
      else for (const b of Object.keys(changed)) for (const l of LANGS) changes[`${b}_${l}`] = ""; // il controllo orario le riempirà
    }
    // Bottiglie finite → esaurita; ricaricate → di nuovo disponibile.
    if (typeof changes.quantita === "number" && changes.quantita !== old.quantita) {
      if (changes.quantita === 0) changes.disponibile = false;
      else if (old.quantita === 0) changes.disponibile = true;
    }
    changes.updated_at = nowIso();
    const beer = await updateBeer(c, id, changes);
    if (old.in_arrivo && !beer.in_arrivo) c.ctx.waitUntil(notifyArrival(c.env, c.db, beer, publicBase(c)));
    return json(beer);
  }),
);

on(
  "POST",
  "/beers/:id/archive",
  admin(async (c) => {
    const id = c.params[0];
    await getBeer(c, id);
    const now = nowIso();
    const beer = await updateBeer(c, id, {
      archiviata: true,
      archiviata_il: now,
      spina_n: null,
      in_evidenza: false,
      in_arrivo: false,
      updated_at: now,
    });
    await c.db.delete("subscriptions", `beer_id=eq.${enc(id)}`);
    return json(beer);
  }),
);

on(
  "POST",
  "/beers/:id/restore",
  admin(async (c) => {
    const id = c.params[0];
    const old = await getBeer(c, id);
    const tap = old.posizione === "spina" ? await firstFreeTap(c) : null;
    return json(await updateBeer(c, id, { archiviata: false, disponibile: true, spina_n: tap, updated_at: nowIso() }));
  }),
);

on(
  "POST",
  "/beers/:id/queue",
  admin(async (c) => {
    const id = c.params[0];
    const body = await readJson(c.req);
    const n = body.spina_n ?? null;
    if (n !== null && !(Number.isInteger(n) && (n as number) >= 0 && (n as number) <= TAP_COUNT)) {
      throw new HttpError(422, [{ loc: ["body", "spina_n"], msg: `Tra 0 e ${TAP_COUNT}`, type: "range" }]);
    }
    const old = await getBeer(c, id);
    const tap = old.posizione === "spina" ? (n as number | null) || null : null;
    await assertTapFree(c, tap, true, id);
    return json(
      await updateBeer(c, id, { archiviata: false, in_arrivo: true, disponibile: false, spina_n: tap, updated_at: nowIso() }),
    );
  }),
);

on(
  "DELETE",
  "/beers/:id",
  admin(async (c) => {
    const id = c.params[0];
    const rows = await c.db.delete("beers", `id=eq.${enc(id)}`);
    if (!rows.length) throw new HttpError(404, "Birra non trovata");
    await c.db.delete("subscriptions", `beer_id=eq.${enc(id)}`);
    await c.db.delete("ratings", `beer_id=eq.${enc(id)}`);
    // La foto resta: ripristinando un backup torna; la pulizia notturna elimina quelle orfane.
    return noContent();
  }),
);

// --- "Avvisami quando arriva"
on("POST", "/beers/:id/subscribe", async (c) => {
  const id = c.params[0];
  const body = await readJson(c.req);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) {
    throw new HttpError(422, [{ loc: ["body", "email"], msg: "Email non valida", type: "value_error" }]);
  }
  const lang = body.lang ?? "it";
  if (!["it", "en", "de", "fr", "es"].includes(lang as string)) {
    throw new HttpError(422, [{ loc: ["body", "lang"], msg: "Lingua non valida", type: "literal_error" }]);
  }
  const ip = clientIp(c.req);
  const since = new Date(Date.now() - 3600_000).toISOString();
  const hits = await c.db.select("rate_hits", `select=id&kind=eq.subscribe&ip=eq.${enc(ip)}&at=gt.${enc(since)}`);
  if (hits.length >= 10) throw new HttpError(429, "Troppe richieste, riprova più tardi");
  await addHit(c, "subscribe", ip);

  const beer = await getBeer(c, id);
  if (!beer.in_arrivo || beer.archiviata) throw new HttpError(400, "Questa birra non è in arrivo");
  const existing = await c.db.one("subscriptions", `select=token&beer_id=eq.${enc(id)}&email=eq.${enc(email)}`);
  if (existing) await c.db.update("subscriptions", `token=eq.${enc(String(existing.token))}`, { lang });
  else await c.db.insert("subscriptions", { token: randomToken(24), beer_id: id, email, lang });
  return json({ ok: true });
});

on("POST", "/subscriptions/unsubscribe", async (c) => {
  const body = await readJson(c.req);
  const token = body.token;
  if (typeof token !== "string" || token.length < 10 || token.length > 100) {
    throw new HttpError(422, [{ loc: ["body", "token"], msg: "Token non valido", type: "string_type" }]);
  }
  const rows = await c.db.delete("subscriptions", `token=eq.${enc(token)}`);
  return json({ ok: rows.length > 0 });
});

// --- Voti
on("POST", "/beers/:id/rate", async (c) => {
  const id = c.params[0];
  const body = await readJson(c.req);
  const stars = body.stars;
  if (!Number.isInteger(stars) || (stars as number) < 1 || (stars as number) > 5) {
    throw new HttpError(422, [{ loc: ["body", "stars"], msg: "Da 1 a 5", type: "range" }]);
  }
  const beer = await c.db.one("beers", `select=in_arrivo,archiviata&id=eq.${enc(id)}`);
  if (!beer || beer.archiviata) throw new HttpError(404, "Birra non trovata");
  if (beer.in_arrivo) throw new HttpError(400, "Non ancora disponibile");
  let dev = getCookie(c.req, DEVICE_COOKIE);
  const headers: Record<string, string> = {};
  if (!dev || dev.length > 64) {
    dev = randomToken(18);
    headers["Set-Cookie"] = cookie(DEVICE_COOKIE, dev, 365 * 86400);
  }
  await c.db.insert("ratings", { beer_id: id, device: dev, stars, updated_at: nowIso() }, { onConflict: "beer_id,device" });
  return json({ stars }, 200, headers);
});

// Il cliente cancella il proprio voto (solo il suo: riconosciuto dal cookie del telefono)
on("DELETE", "/beers/:id/rate", async (c) => {
  const id = c.params[0];
  const dev = getCookie(c.req, DEVICE_COOKIE);
  if (dev) await c.db.delete("ratings", `beer_id=eq.${enc(id)}&device=eq.${enc(dev)}`);
  return json({ ok: true });
});

on("GET", "/ratings/mine", async (c) => {
  const dev = getCookie(c.req, DEVICE_COOKIE);
  if (!dev) return json({});
  const rows = await c.db.select<{ beer_id: string; stars: number }>("ratings", `select=beer_id,stars&device=eq.${enc(dev)}`);
  return json(Object.fromEntries(rows.map((r) => [r.beer_id, r.stars])));
});

on(
  "GET",
  "/admin/stats",
  admin(async (c) => {
    const ratings = await c.db.rpc<{ beer_id: string; avg: number; count: number }[]>("rating_stats");
    const subs = await c.db.select<{ beer_id: string }>("subscriptions", "select=beer_id");
    const subscribers: Record<string, number> = {};
    for (const s of subs) subscribers[s.beer_id] = (subscribers[s.beer_id] ?? 0) + 1;
    return json({ ratings: ratings.map((r) => ({ ...r, count: Number(r.count) })), subscribers });
  }),
);

// ------------------------------------------------------------------ info locale
async function loadSettings(db: Db) {
  const doc = await db.one<{ data: Row }>("settings", "select=data&id=eq.main");
  return withDefaults(doc?.data);
}

async function patchSettings(db: Db, patch: Row) {
  const cur = await db.one<{ data: Row }>("settings", "select=data&id=eq.main");
  await db.insert("settings", { id: "main", data: { ...(cur?.data ?? {}), ...patch } }, { onConflict: "id" });
}

on("GET", "/settings", async (c) => json(await loadSettings(c.db)));

on(
  "PUT",
  "/settings",
  admin(async (c) => {
    const clean = parseSettings(await readJson(c.req));
    await patchSettings(c.db, clean);
    const s = await loadSettings(c.db);
    return json({ ...clean, logo_version: s.logo_version });
  }),
);

// ------------------------------------------------------------------ menù cucina, vini, distillati, caffetteria
// Tutto il menù sta in un unico documento JSON nella tabella settings (riga id = "menu").
// A ogni salvataggio la versione precedente viene copiata nella riga "menu_prev" (paracadute).
const MENU_KEYS = ["cibo", "vini", "distillati", "bar"] as const;
const MENU_MAX_BYTES = 900_000; // con le traduzioni in 4 lingue

function parseMenu(body: Row): Row {
  const settori = body.settori as Row | undefined;
  if (!settori || typeof settori !== "object") throw new HttpError(422, "Menù non valido");
  for (const k of MENU_KEYS) {
    const list = settori[k];
    if (!Array.isArray(list)) throw new HttpError(422, `Menù non valido: manca ${k}`);
    for (const s of list as Row[]) {
      if (!s || typeof s !== "object" || typeof s.id !== "string" || typeof s.titolo !== "string")
        throw new HttpError(422, "Sezione non valida");
      if (s.voci !== undefined) {
        if (!Array.isArray(s.voci)) throw new HttpError(422, "Voci non valide");
        for (const v of s.voci as Row[])
          if (!v || typeof v !== "object" || typeof v.id !== "string" || typeof v.nome !== "string")
            throw new HttpError(422, "Voce non valida");
      }
    }
  }
  const note = Array.isArray(body.note_finali) ? (body.note_finali as unknown[]).filter((n) => typeof n === "string") : [];
  // Storico per reparto (voci tolte dal menu): le voci non valide vengono scartate, non bloccano il salvataggio.
  const arch = (body.archivio && typeof body.archivio === "object" ? body.archivio : {}) as Row;
  const archivio = Object.fromEntries(
    MENU_KEYS.map((k) => [
      k,
      (Array.isArray(arch[k]) ? (arch[k] as Row[]) : []).filter(
        (v) => v && typeof v === "object" && typeof v.id === "string" && typeof v.nome === "string",
      ),
    ]),
  );
  const clean: Row = { versione: 1, settori: Object.fromEntries(MENU_KEYS.map((k) => [k, settori[k]])), note_finali: note, archivio };
  if (body.note_tr && typeof body.note_tr === "object" && !Array.isArray(body.note_tr)) clean.note_tr = body.note_tr;
  if (JSON.stringify(clean).length > MENU_MAX_BYTES) throw new HttpError(413, "Menù troppo grande");
  return clean;
}

async function loadMenu(db: Db): Promise<Row | null> {
  const doc = await db.one<{ data: Row }>("settings", "select=data&id=eq.menu");
  return doc?.data ?? null;
}

on("GET", "/menu", async (c) => json(await loadMenu(c.db)));

on(
  "PUT",
  "/menu",
  admin(async (c) => {
    const clean = parseMenu(await readJson(c.req));
    const prev = await loadMenu(c.db);
    mergeMenuTranslations(prev, clean);
    if (prev) await c.db.insert("settings", { id: "menu_prev", data: prev }, { onConflict: "id" });
    await c.db.insert("settings", { id: "menu", data: clean }, { onConflict: "id" });
    if (JSON.stringify(clean).includes('"foto_src"'))
      c.ctx.waitUntil(importMenuPhotos(c.db).catch((e) => console.error("menu photos failed", e)));
    // Testi nuovi o cambiati: un primo giro di traduzioni subito, il resto lo completa il controllo orario.
    if (menuTodoCount(clean) > 0)
      c.ctx.waitUntil(translateMenu(c.env, c.db, loadMenu, 1).catch((e) => console.error("menu translation failed", e)));
    return json(clean);
  }),
);

/** Quante voci del menù aspettano ancora la traduzione. */
on(
  "GET",
  "/menu/translate",
  admin(async (c) => json({ remaining: menuTodoCount(await loadMenu(c.db)) })),
);

/** "Traduci adesso" dalla gestione: un giro breve (il browser richiama finché non resta nulla). */
on(
  "POST",
  "/menu/translate",
  admin(async (c) => json(await translateMenu(c.env, c.db, loadMenu, 2))),
);

/** Controllo orario: completa le traduzioni mancanti del menù. */
export const fillMenuTranslations = (env: Env, db: Db) => translateMenu(env, db, loadMenu, 20);

// ------------------------------------------------------------------ immagini
function imageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  )
    return "image/webp";
  return null;
}

async function readImage(file: unknown): Promise<{ data: Uint8Array<ArrayBuffer>; type: string }> {
  if (!file || typeof file === "string") throw new HttpError(422, [{ loc: ["body", "file"], msg: "File mancante", type: "missing" }]);
  const blob = file as Blob;
  if (blob.size > MAX_IMAGE) throw new HttpError(413, "Immagine troppo grande (max 5 MB)");
  const data = new Uint8Array(await blob.arrayBuffer());
  const type = imageType(data);
  if (!type) throw new HttpError(415, "Formato non supportato: usa PNG, JPG o WEBP");
  return { data, type };
}

async function formData(req: Request) {
  try {
    return await req.formData();
  } catch {
    throw new HttpError(422, [{ loc: ["body"], msg: "Dati del modulo non validi", type: "value_error" }]);
  }
}

/** Serve un file dello storage, con cache di Cloudflare. */
async function serveFile(c: C, path: string, maxAge: number, fallback?: string): Promise<Response> {
  const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
  const key = new Request(c.url.toString());
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const res = await c.db.getFile(path);
  if (!res) {
    if (fallback) return c.env.ASSETS.fetch(new URL(fallback, c.url).toString());
    throw new HttpError(404, path === "logo" ? "Nessun logo" : "Nessuna foto");
  }
  const out = new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") || "image/png",
      "Cache-Control": maxAge >= 31536000 ? `public, max-age=${maxAge}, immutable` : `public, max-age=${maxAge}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
  if (cache && c.url.searchParams.has("v")) c.ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

on("GET", "/logo", async (c) => serveFile(c, "logo", 31536000));

on(
  "POST",
  "/logo",
  admin(async (c) => {
    const fd = await formData(c.req);
    const { data, type } = await readImage(fd.get("file"));
    await c.db.putFile("logo", data, type);
    // Icone dell'app (generate dal browser insieme al logo)
    for (const size of [180, 192, 512]) {
      const icon = fd.get(`icon${size}`);
      if (icon && typeof icon !== "string") {
        const img = await readImage(icon);
        await c.db.putFile(`icons/${size}`, img.data, img.type);
      }
    }
    await patchSettings(c.db, { logo_version: stamp() });
    return json({ ok: true });
  }),
);

on(
  "DELETE",
  "/logo",
  admin(async (c) => {
    await c.db.removeFiles(["logo", "icons/180", "icons/192", "icons/512"]);
    await patchSettings(c.db, { logo_version: null });
    return json({ ok: true });
  }),
);

on("GET", "/icon/:size", async (c) => {
  const m = /^(180|192|512)\.png$/.exec(c.params[0]);
  if (!m) throw new HttpError(404, "size not available");
  return serveFile(c, `icons/${m[1]}`, 3600, `/icons/default-${m[1]}.png`);
});

on("GET", "/beers/:id/photo", async (c) => serveFile(c, `beers/${c.params[0]}`, 31536000));

on(
  "POST",
  "/beers/:id/photo",
  admin(async (c) => {
    const id = c.params[0];
    await getBeer(c, id);
    const fd = await formData(c.req);
    const { data, type } = await readImage(fd.get("file"));
    await c.db.putFile(`beers/${id}`, data, type);
    return json(await updateBeer(c, id, { foto_version: stamp(true) }));
  }),
);

on(
  "DELETE",
  "/beers/:id/photo",
  admin(async (c) => {
    const id = c.params[0];
    await c.db.removeFiles([`beers/${id}`]);
    return json(await updateBeer(c, id, { foto_version: null }));
  }),
);

// Logo / foto delle voci del menù (vini, distillati, caffetteria…): file "menu/<id>" nello storage.
// Il numero di versione restituito va salvato nella voce (campo "foto") dal browser.
const MENU_PHOTO_ID = /^[a-z0-9-]{1,60}$/;
const menuPhotoId = (id: string) => {
  if (!MENU_PHOTO_ID.test(id)) throw new HttpError(404, "Voce non valida");
  return id;
};

on("GET", "/menu/photo/:id", async (c) => serveFile(c, `menu/${menuPhotoId(c.params[0])}`, 31536000));

on(
  "POST",
  "/menu/photo/:id",
  admin(async (c) => {
    const id = menuPhotoId(c.params[0]);
    const fd = await formData(c.req);
    const { data, type } = await readImage(fd.get("file"));
    await c.db.putFile(`menu/${id}`, data, type);
    return json({ foto: stamp(true) });
  }),
);

/**
 * "Alleggerisci foto": sostituisce il file con la versione compressa e aggiorna il numero di
 * versione nella voce del menù (anche nello storico), così clienti e cache scaricano quella nuova.
 */
on(
  "POST",
  "/menu/photo/:id/replace",
  admin(async (c) => {
    const id = menuPhotoId(c.params[0]);
    const doc = await loadMenu(c.db);
    const voci: Row[] = [];
    for (const k of MENU_KEYS) {
      for (const s of ((doc?.settori as Row | undefined)?.[k] as Row[] | undefined) ?? [])
        voci.push(...((s.voci as Row[] | undefined) ?? []));
      voci.push(...(((doc?.archivio as Row | undefined)?.[k] as Row[] | undefined) ?? []));
    }
    const mine = voci.filter((v) => v.id === id && v.foto);
    if (!doc || !mine.length) throw new HttpError(404, "Voce non trovata");
    const fd = await formData(c.req);
    const { data, type } = await readImage(fd.get("file"));
    await c.db.putFile(`menu/${id}`, data, type);
    const foto = stamp(true);
    for (const v of mine) v.foto = foto;
    await c.db.insert("settings", { id: "menu", data: doc }, { onConflict: "id" });
    return json({ foto });
  }),
);

on(
  "DELETE",
  "/menu/photo/:id",
  admin(async (c) => {
    await c.db.removeFiles([`menu/${menuPhotoId(c.params[0])}`]);
    return json({ ok: true });
  }),
);

/**
 * Loghi indicati con un link (campo "foto_src" della voce): il server scarica l'immagine,
 * la conserva nello storage e la collega alla voce. Parte dopo ogni salvataggio del menù
 * e ogni ora; dopo 3 tentativi falliti il link viene lasciato perdere.
 */
export async function importMenuPhotos(db: Db): Promise<number> {
  const doc = await loadMenu(db);
  if (!doc) return 0;
  let changed = 0;
  for (const k of MENU_KEYS)
    for (const s of ((doc.settori as Row | undefined)?.[k] as Row[] | undefined) ?? [])
      for (const v of (s.voci as Row[] | undefined) ?? []) {
        const src = v.foto_src;
        if (typeof src !== "string" || typeof v.id !== "string" || !MENU_PHOTO_ID.test(v.id)) continue;
        if (Number(v.foto_err ?? 0) >= 3) continue;
        try {
          if (!/^https:\/\//i.test(src)) throw new Error("link non valido");
          const res = await fetch(src, {
            headers: { "User-Agent": "BirreriaCassinaMenu/1.0 (menu digitale; contatto: gestore)", Accept: "image/*" },
            redirect: "follow",
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = new Uint8Array(await res.arrayBuffer());
          if (data.length > MAX_IMAGE) throw new Error("troppo grande");
          const type = imageType(data);
          if (!type) throw new Error("formato non supportato");
          await db.putFile(`menu/${v.id}`, data, type);
          v.foto = stamp(true);
          delete v.foto_src;
          delete v.foto_err;
        } catch (e) {
          console.error(`menu photo ${v.id}: ${(e as Error).message}`);
          v.foto_err = Number(v.foto_err ?? 0) + 1;
        }
        changed++;
      }
  if (changed) await db.insert("settings", { id: "menu", data: doc }, { onConflict: "id" });
  return changed;
}

// ------------------------------------------------------------------ il locale (galleria foto)
// Le foto della pagina «Il locale» scorrono nell'ordine salvato qui: riga "locale" della tabella settings,
// { foto: [{ id, v, didascalia?, tr?, trh? }] }. I file stanno nello storage come "locale/<id>".
// La didascalia (facoltativa) si scrive in italiano: la traduce Gemini, come i testi del menù.
const LOCALE_PHOTO_ID = /^[a-z0-9]{6,40}$/;
const LOCALE_MAX = 40;
const CAPTION_MAX = 140;

function cleanLocaleFoto(list: unknown): Row[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const f of list as Row[]) {
    if (!f || typeof f !== "object" || typeof f.id !== "string" || !LOCALE_PHOTO_ID.test(f.id) || seen.has(f.id)) continue;
    if (typeof f.v !== "string" || !f.v) continue;
    seen.add(f.id);
    const row: Row = { id: f.id, v: f.v };
    const cap = typeof f.didascalia === "string" ? f.didascalia.trim().slice(0, CAPTION_MAX) : "";
    if (cap) {
      row.didascalia = cap;
      if (f.tr && typeof f.tr === "object" && !Array.isArray(f.tr) && typeof f.trh === "string") {
        row.tr = f.tr;
        row.trh = f.trh;
      }
    }
    out.push(row);
    if (out.length >= LOCALE_MAX) break;
  }
  return out;
}

async function loadLocale(db: Db): Promise<{ foto: Row[] }> {
  const doc = await db.one<{ data: Row }>("settings", "select=data&id=eq.locale");
  return { foto: cleanLocaleFoto(doc?.data?.foto) };
}

async function saveLocale(db: Db, doc: { foto: Row[] }) {
  await db.insert("settings", { id: "locale", data: { foto: cleanLocaleFoto(doc.foto) } }, { onConflict: "id" });
}

const localeTodo = (doc: { foto: Row[] }) =>
  doc.foto.filter((f) => typeof f.didascalia === "string" && f.didascalia && f.trh !== trHash(f.didascalia as string));

/** Traduce le didascalie nuove o cambiate. Restituisce quante ne restano da tradurre. */
async function translateLocale(env: Env, db: Db): Promise<number> {
  const todo = localeTodo(await loadLocale(db));
  if (!todo.length) return 0;
  const res = await translateMany(
    env,
    todo.map((f) => ({ id: f.id as string, src: { descrizione: f.didascalia as string } })),
  );
  // Rilegge prima di salvare: nel frattempo il gestore potrebbe aver cambiato qualcosa.
  const doc = await loadLocale(db);
  for (const f of doc.foto) {
    const r = res[f.id as string];
    if (!r || typeof f.didascalia !== "string" || !f.didascalia) continue;
    const src = todo.find((t) => t.id === f.id);
    if (!src || src.didascalia !== f.didascalia) continue;
    f.tr = Object.fromEntries(LANGS.map((l) => [l, String(r[`descrizione_${l}`] ?? "")]));
    f.trh = trHash(f.didascalia);
  }
  await saveLocale(db, doc);
  return localeTodo(doc).length;
}

/** Controllo orario: didascalie rimaste senza traduzione. */
export const fillLocaleTranslations = (env: Env, db: Db) => translateLocale(env, db);

const publicLocale = (doc: { foto: Row[] }) => ({
  foto: doc.foto.map(({ id, v, didascalia, tr }) => ({ id, v, ...(didascalia ? { didascalia, tr: tr ?? {} } : {}) })),
});

on("GET", "/locale", async (c) => json(publicLocale(await loadLocale(c.db))));

// ------------------------------------------------------------------ contatore visite
// Un giorno = data italiana (Europe/Rome). POST conta una visita e restituisce i numeri,
// GET li restituisce soltanto. Il browser conta una sola volta per sessione (VisitCounter.tsx).
const oggiRoma = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
type Visite = { oggi: number; mese: number; anno: number; totale: number };
const numVisite = (v: Visite): Visite => ({ oggi: +v.oggi, mese: +v.mese, anno: +v.anno, totale: +v.totale });
on("GET", "/visite", async (c) => json(numVisite(await c.db.rpc<Visite>("visite_stats", { p_giorno: oggiRoma() }))));
on("POST", "/visite", async (c) => {
  const giorno = oggiRoma();
  c.ctx.waitUntil(salvaDettaglio(c, giorno).catch((e) => console.error("visite dettaglio", e)));
  return json(numVisite(await c.db.rpc<Visite>("conta_visita", { p_giorno: giorno })));
});

// Dettaglio anonimo della visita per la pagina Statistiche riservata (/admin/statistiche).
// Niente IP né identificativi: ora, giorno della settimana, lingua, dispositivo, Paese e città
// approssimativi (li fornisce Cloudflare) e se il browser era già passato.
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse/i;
async function salvaDettaglio(c: C, giorno: string) {
  const ua = c.req.headers.get("user-agent") ?? "";
  if (BOT.test(ua)) return;
  let body: Record<string, unknown> = {};
  try {
    body = ((await c.req.json()) as Record<string, unknown>) ?? {};
  } catch {
    /* corpo vuoto */
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", hour: "2-digit", hourCycle: "h23", weekday: "short" })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  const dow = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday) + 1;
  const dispositivo = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobi/i.test(ua))
    ? "tablet"
    : /Mobi|iPhone|Android/i.test(ua)
      ? "telefono"
      : "computer";
  const cf = (c.req as Request & { cf?: { country?: string; city?: string } }).cf;
  const lingua = typeof body.lingua === "string" ? body.lingua.toLowerCase().slice(0, 2).replace(/[^a-z]/g, "") : "";
  await c.db.insert("visite_dettaglio", {
    giorno,
    ora: Number(parts.hour) % 24,
    dow: dow || null,
    lingua: lingua || null,
    dispositivo,
    paese: cf?.country?.slice(0, 2) || null,
    citta: cf?.city?.slice(0, 60) || null,
    ritorno: typeof body.ritorno === "boolean" ? body.ritorno : null,
  });
}

on("GET", "/admin/statistiche", admin(async (c) => json(await c.db.rpc("visite_report", { p_giorno: oggiRoma() }))));

/** Ordine e didascalie (le foto si aggiungono e tolgono con /locale/photo). */
on(
  "PUT",
  "/locale",
  admin(async (c) => {
    const body = await readJson(c.req);
    if (!Array.isArray(body.foto)) throw new HttpError(422, "Elenco foto non valido");
    const cur = await loadLocale(c.db);
    const byId = new Map(cur.foto.map((f) => [f.id as string, f]));
    const next: Row[] = [];
    for (const f of body.foto as Row[]) {
      const old = f && typeof f.id === "string" ? byId.get(f.id) : undefined;
      if (!old) continue;
      byId.delete(f.id as string);
      const cap = typeof f.didascalia === "string" ? f.didascalia.trim().slice(0, CAPTION_MAX) : "";
      next.push({ ...old, didascalia: cap });
    }
    next.push(...byId.values()); // foto non nominate (es. aggiunte da un altro dispositivo) restano in fondo
    const doc = { foto: next };
    await saveLocale(c.db, doc);
    const saved = await loadLocale(c.db);
    if (localeTodo(saved).length)
      c.ctx.waitUntil(translateLocale(c.env, c.db).catch((e) => console.error("locale translation failed", e)));
    return json(publicLocale(saved));
  }),
);

on("GET", "/locale/photo/:id", async (c) => {
  const id = c.params[0];
  if (!LOCALE_PHOTO_ID.test(id)) throw new HttpError(404, "Nessuna foto");
  return serveFile(c, `locale/${id}`, 31536000);
});

on(
  "POST",
  "/locale/photo",
  admin(async (c) => {
    const cur = await loadLocale(c.db);
    if (cur.foto.length >= LOCALE_MAX) throw new HttpError(422, `Massimo ${LOCALE_MAX} foto`);
    const fd = await formData(c.req);
    const { data, type } = await readImage(fd.get("file"));
    const id = hex(crypto.getRandomValues(new Uint8Array(8)));
    await c.db.putFile(`locale/${id}`, data, type);
    const doc = await loadLocale(c.db); // riletto: più foto caricate una dopo l'altra
    doc.foto.push({ id, v: stamp(true) });
    await saveLocale(c.db, doc);
    return json(publicLocale(await loadLocale(c.db)));
  }),
);

/** "Alleggerisci foto": stessa foto, file più leggero, nuova versione. */
on(
  "POST",
  "/locale/photo/:id/replace",
  admin(async (c) => {
    const id = c.params[0];
    if (!LOCALE_PHOTO_ID.test(id)) throw new HttpError(404, "Nessuna foto");
    if (!(await loadLocale(c.db)).foto.some((f) => f.id === id)) throw new HttpError(404, "Nessuna foto");
    const fd = await formData(c.req);
    const { data, type } = await readImage(fd.get("file"));
    await c.db.putFile(`locale/${id}`, data, type);
    const doc = await loadLocale(c.db); // riletto subito prima di salvare
    for (const f of doc.foto) if (f.id === id) f.v = stamp(true);
    await saveLocale(c.db, doc);
    return json(publicLocale(await loadLocale(c.db)));
  }),
);

on(
  "DELETE",
  "/locale/photo/:id",
  admin(async (c) => {
    const id = c.params[0];
    if (!LOCALE_PHOTO_ID.test(id)) throw new HttpError(404, "Nessuna foto");
    const doc = await loadLocale(c.db);
    doc.foto = doc.foto.filter((f) => f.id !== id);
    await saveLocale(c.db, doc);
    await c.db.removeFiles([`locale/${id}`]);
    return json(publicLocale(await loadLocale(c.db)));
  }),
);

// ------------------------------------------------------------------ backup
type BackupInfo = { id: string; created_at: string; kind: string; beer_count: number };

on(
  "GET",
  "/backups",
  admin(async (c) =>
    json(await c.db.select("backups", "select=id,created_at,kind,beer_count&order=created_at.desc&limit=500")),
  ),
);

on(
  "POST",
  "/backups",
  admin(async (c) => {
    const [info] = await c.db.rpc<BackupInfo[]>("create_backup", { p_kind: "manual" });
    return json(info);
  }),
);

on(
  "GET",
  "/backups/export",
  admin(async (c) => {
    // Le immagini le scarica e unisce il browser (vedi BackupsDialog): qui solo dati e indirizzi.
    const beers = await c.db.select<Row>("beers", "select=*&limit=5000");
    const settings = await loadSettings(c.db);
    const ratings = await c.db.select("ratings", "select=*&limit=100000");
    const asset_urls: { id: string; url: string }[] = [];
    if (settings.logo_version) asset_urls.push({ id: "logo", url: `/api/logo?v=${settings.logo_version}` });
    for (const b of beers)
      if (b.foto_version) asset_urls.push({ id: `beer:${b.id}`, url: `/api/beers/${b.id}/photo?v=${b.foto_version}` });
    const menuDoc = await loadMenu(c.db);
    for (const k of MENU_KEYS) {
      const inMenu = (((menuDoc?.settori as Row | undefined)?.[k] as Row[] | undefined) ?? []).flatMap((s) => (s.voci as Row[] | undefined) ?? []);
      const inArchivio = ((menuDoc?.archivio as Row | undefined)?.[k] as Row[] | undefined) ?? [];
      for (const v of [...inMenu, ...inArchivio])
        if (v.foto && typeof v.id === "string" && MENU_PHOTO_ID.test(v.id))
          asset_urls.push({ id: `menu:${v.id}`, url: `/api/menu/photo/${v.id}?v=${v.foto}` });
    }
    const localeDoc = await loadLocale(c.db);
    for (const f of localeDoc.foto) asset_urls.push({ id: `locale:${f.id}`, url: `/api/locale/photo/${f.id}?v=${f.v}` });
    return json({
      format: EXPORT_FORMAT,
      version: 1,
      exported_at: nowIso(),
      beers,
      settings: { id: "main", ...settings },
      ratings,
      menu: menuDoc,
      locale: localeDoc,
      assets: [],
      asset_urls,
    });
  }),
);

/** Carica un'immagine da un file di backup (il browser la decodifica e la invia così com'è). */
on(
  "PUT",
  "/backups/import-asset",
  admin(async (c) => {
    const id = c.url.searchParams.get("id") ?? "";
    let path: string | null = null;
    if (id === "logo") path = "logo";
    else if (/^beer:[A-Za-z0-9-]{1,80}$/.test(id)) path = `beers/${id.slice(5)}`;
    else if (/^icon:(180|192|512)$/.test(id)) path = `icons/${id.slice(5)}`;
    else if (/^menu:[a-z0-9-]{1,60}$/.test(id)) path = `menu/${id.slice(5)}`;
    else if (/^locale:[a-z0-9]{6,40}$/.test(id)) path = `locale/${id.slice(7)}`;
    if (!path) throw new HttpError(400, "File di backup non valido");
    const data = new Uint8Array(await c.req.arrayBuffer());
    if (data.length > MAX_IMAGE) throw new HttpError(413, "Immagine troppo grande (max 5 MB)");
    const type = imageType(data);
    if (!type) throw new HttpError(400, "File di backup non valido");
    await c.db.putFile(path, data, type);
    return json({ ok: true });
  }),
);

on(
  "POST",
  "/backups/import",
  admin(async (c) => {
    const data = await readJson(c.req).catch(() => {
      throw new HttpError(400, "File di backup non valido");
    });
    if (data.format !== EXPORT_FORMAT) throw new HttpError(400, "File di backup non valido");
    let beers: Row[];
    let settings: Row | null = null;
    const ratings: Row[] = [];
    try {
      beers = ((data.beers as Row[]) ?? []).map(normalizeImportedBeer);
      if (data.settings && typeof data.settings === "object") {
        const s = data.settings as Row;
        settings = { ...parseSettings(s), logo_version: typeof s.logo_version === "string" ? s.logo_version : null };
        if (data.has_logo) settings.logo_version = stamp();
      }
      for (const r of (data.ratings as Row[]) ?? []) {
        if (r.beer_id === undefined || r.device === undefined || r.stars === undefined) throw new Error("rating");
        const stars = Math.max(1, Math.min(5, Math.trunc(Number(r.stars))));
        if (!Number.isFinite(stars)) throw new Error("rating");
        ratings.push({
          beer_id: String(r.beer_id),
          device: String(r.device),
          stars,
          updated_at: typeof r.updated_at === "string" ? r.updated_at : nowIso(),
        });
      }
    } catch {
      throw new HttpError(400, "File di backup non valido");
    }
    let menu: Row | null = null;
    if (data.menu && typeof data.menu === "object") {
      try {
        menu = parseMenu(data.menu as Row);
        mergeMenuTranslations(null, menu);
      } catch {
        menu = null; // un menù rovinato nel file non blocca il ripristino delle birre
      }
    }
    const safety = await c.db.rpc<string>("apply_snapshot", { p_snap: { beers, settings, ratings } });
    if (menu) {
      const prev = await loadMenu(c.db);
      if (prev) await c.db.insert("settings", { id: "menu_prev", data: prev }, { onConflict: "id" });
      await c.db.insert("settings", { id: "menu", data: menu }, { onConflict: "id" });
    }
    if (data.locale && typeof data.locale === "object") await saveLocale(c.db, { foto: cleanLocaleFoto((data.locale as Row).foto) });
    const info: BackupInfo = { id: "import", created_at: nowIso(), kind: "manual", beer_count: beers.length };
    return json({ restored: info, safety_backup_id: safety });
  }),
);

on(
  "POST",
  "/backups/:id/restore",
  admin(async (c) => {
    const id = c.params[0];
    const snap = await c.db.one<BackupInfo>("backups", `select=id,created_at,kind,beer_count&id=eq.${enc(id)}`);
    if (!snap) throw new HttpError(404, "Backup non trovato");
    const safety = await c.db.rpc<string>("restore_backup", { p_id: id });
    return json({ restored: snap, safety_backup_id: safety });
  }),
);

/** Lavoro notturno: backup, pulizia backup > 30 giorni e foto orfane, sessioni scadute. */
export async function dailyJob(db: Db): Promise<void> {
  const [info] = await db.rpc<BackupInfo[]>("create_backup", { p_kind: "daily" });
  const orphans = await db.rpc<{ beer_id: string }[]>("prune_backups");
  await db.removeFiles(orphans.map((o) => `beers/${o.beer_id}`));
  await db.delete("sessions", `expires_at=lt.${enc(nowIso())}`);
  await db.delete("rate_hits", `at=lt.${enc(new Date(Date.now() - 86400_000).toISOString())}`);
  console.log(`daily backup ${info?.id} (${info?.beer_count} beers), ${orphans.length} orphan photos removed`);
}

// ------------------------------------------------------------------ dispatcher
export async function handleApi(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  const url = new URL(req.url);
  try {
    const db = new Db(env);
    let pathMatched = false;
    for (const [method, re, h] of routes) {
      const m = re.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (method !== req.method && !(method === "GET" && req.method === "HEAD")) continue;
      return await h({ req, env, db, ctx, url, params: m.slice(1).map(decodeURIComponent) });
    }
    return json({ detail: pathMatched ? "Method Not Allowed" : "Not Found" }, pathMatched ? 405 : 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ detail: e.detail }, e.status);
    console.error("API error", url.pathname, e);
    return json({ detail: "Errore interno del server" }, 500);
  }
}
