# Lista Birre — menu della Birreria Cassina

Copia del sito "lista-emergent" senza la parte Emergent. Aspetto e funzioni sono gli stessi:
menu pubblico (porte Spina / Frigo / Cantina, `/classico`), area gestione con PIN (`/admin`),
poster QR (`/poster`), schermo TV (`/tv`), avvisi email, voti, foto, logo, backup, traduzioni AI.

## Schede degli stili BJCP (dal 12 dic 2026)

- Nella scheda di una birra, **lo stile è toccabile** (sottolineato a puntini, con l'icona del libro) quando corrisponde a uno stile delle linee guida BJCP 2021. Si apre dal basso una scheda con: bicchiere del colore dello stile, codice e categoria, descrizione, ABV / IBU / colore SRM / OG / FG, profilo di gusto (7 barre da 0 a 5), malti, luppoli e ingredienti extra (cereali crudi, zuccheri, lattosio, spezie, frutta) con i loro sentori, 3 abbinamenti col cibo, esempi classici. Si chiude con la X, toccando fuori o col tasto "indietro".
- Stessi dati dell'artefatto «Stili BJCP» (100 stili, categorie 1–27). Le etichette sono nelle 5 lingue; descrizioni, sentori e abbinamenti sono in italiano.
- **Collegamento automatico**: lo stile scritto nella birra (testo libero) viene riconosciuto con regole di parole chiave in `src/lib/bjcp.ts` (`RULES`, vince la prima). Es. "Imperial stout in botte" → 20C, "Kriek" / "Lambic al lampone" → 23F, "Quadrupel trappista" → 26D. Stili non BJCP o miscele (Birra di Natale, Wild ale, Sidro, Mead, analcoliche, Session IPA, "Stout con lambic"…) restano testo normale. Per collegarne uno nuovo: aggiungere una riga alle regole.
- **Peso**: le schede (`src/lib/bjcpData.json`, ~60 KB, ~18 KB compresso) si scaricano solo al primo tocco; finiscono anche nella copia offline. Nessun cambiamento al database.
- Codice: `src/components/BjcpStyle.tsx` (chip + scheda), usato in `src/components/BeerCard.tsx`; testi `bjcp_*` in `src/lib/i18n.ts`.

## Menù completo (cucina, vini, distillati, caffetteria)

La pagina iniziale `/` divide **Cosa bere** e **Cosa mangiare**:
- `/birre` — la lista birre di sempre (Spina / Frigo / Cantina)
- `/bere` — scelta tra Birre, Vini, Distillati, Caffetteria e bibite
- `/menu/cibo`, `/menu/vini`, `/menu/distillati`, `/menu/bar` — i menù, con la lavagna degli speciali del giorno in cima al cibo
- `/menu/<settore>/<voce>` — scheda del singolo articolo
- `/admin/menu` — gestione (stesso PIN delle birre; pulsante "Cucina e bar" nella dashboard)

Ogni voce di vini, distillati e caffetteria può avere un **logo/foto**: si carica dalla scheda della voce
in `/admin/menu` (file dal telefono) oppure incollando il link di un'immagine, che il server scarica da solo
(subito dopo il salvataggio e poi ogni ora; file `menu/<id>` nello Storage, inclusi nei backup).

I dati stanno in Supabase nella tabella `settings`, riga `menu` (un documento JSON);
a ogni salvataggio la versione precedente resta nella riga `menu_prev`. Il menù è incluso in "Esporta file" dei backup.

## Prenotazioni tavoli (staff)

`/prenotazioni/` è il gestionale prenotazioni per lo staff: mappa delle sale, elenco, ordine d'arrivo,
settimana, banchetti, chiusure e rubrica clienti (solo amministratore). È una pagina unica
(`public/prenotazioni/index.html`) che parla direttamente con Supabase; si accede con nome e PIN.
Al primo avvio la pagina chiede di creare l'account amministratore; poi i colleghi si aggiungono da
menu ⋯ → Staff. Dettagli del database in `supabase/prenotazioni.md`.

## Gestionale Cassina (HACCP cucina)

`/gestionale/` è il gestionale HACCP della cucina: etichette e registro produzioni (cucina e panini),
ricevimento merci, temperature frigo, pulizie, segnalazioni, non conformità, scadenziario, rintracciabilità,
tabella allergeni, e un pannello operativo per il responsabile. È una pagina unica
(`public/gestionale/index.html`) che usa un progetto Supabase separato (**Gestionale Cassina**,
`cbpnoaxlzlhmbgmwvkcg`). Non ci sono account sui dispositivi: ognuno tocca il proprio nome e mette il PIN
(funzioni `gc_accedi`/`gc_esci` nel database). Il database dà un gettone di sessione (60 giorni) che l'app manda
nell'intestazione `x-gc-token`; le regole di accesso delle tabelle lo controllano. Dopo 5 PIN sbagliati in 10 minuti
quel nome resta bloccato per 10 minuti. Il service worker del menù non tocca questa cartella.

Nel ricevimento merci si può fotografare la bolla o la fattura: la foto viene salvata nella tabella `documenti` del Gestionale e il server la fa leggere a Gemini (`/api/gestionale/leggi-documento`, `worker/gestionale.ts`,
usa la stessa `GEMINI_API_KEY` del menù e accetta solo chi è entrato con nome e PIN).

## Com'è fatto

| Parte | Dove | Cosa fa |
|---|---|---|
| Sito (React) | `src/`, `public/`, `index.html` | Le pagine che vedono clienti e gestore |
| Server | `worker/` | Le API `/api/...` su Cloudflare Workers |
| Database | Supabase (`supabase/schema.sql`) | Birre, info locale, voti, backup; foto e logo nello Storage |

Il server non usa librerie esterne: parla con Supabase, Gemini (traduzioni) e Resend (email)
via internet. Le foto vengono ridimensionate dal browser prima dell'invio.

Lavori automatici (in `wrangler.jsonc`):
- **ogni notte alle 04:00** (ora italiana d'inverno): backup completo; i backup più vecchi di 30 giorni vengono cancellati
- **ogni ora**: completa le traduzioni mancanti e ritenta le email "è arrivata" non partite

## Pubblicazione su Cloudflare (una volta sola)

1. Cloudflare → **Workers & Pages** → **Create** → **Import a repository** → scegli `lista-birre`.
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
2. Worker → **Settings → Variables and Secrets**, aggiungi come *Secret*:
   - `SUPABASE_SECRET_KEY`: Supabase → Project Settings → API Keys → chiave **secret** (`sb_secret_…`)
   - `ADMIN_PIN`: il PIN iniziale dell'area gestione (poi lo puoi cambiare dalla dashboard)
   - `GEMINI_API_KEY`: la tua chiave Google AI Studio (traduzioni e testi AI)
   - `RESEND_API_KEY` ed `EMAIL_FROM` (es. `Birreria Cassina <menu@tuodominio.it>`): per le email "avvisami"
   - `APP_URL`: l'indirizzo del sito (es. `https://lista-birre.tuonome.workers.dev`)
3. Rilancia il deploy. Fatto.

Senza Gemini il sito funziona lo stesso: mancano solo traduzioni automatiche e testi AI.
Senza Resend le iscrizioni "avvisami" restano salvate e partono quando lo configuri.

## Portare i dati dal vecchio sito

Vecchio sito → Dashboard → **Backup** → **Esporta file**. Nuovo sito → Dashboard → **Backup** →
**Importa file**. Arrivano birre, info locale, voti, logo e foto.

## Lavorare sul computer (facoltativo)

```bash
npm install
cp .dev.vars.example .dev.vars   # inserisci le chiavi
npm run dev:api                  # server su :8787
npm run dev                      # sito su http://localhost:3000
```

## Suggerimento dallo storico quando aggiungi (dal 2 dic 2026)

- **Aggiungi birra**: mentre scrivi il nome (bastano 3 lettere; conta anche il birrificio), se nello storico c'è una birra simile compare un riquadro color ottone «Già passata da noi» con al massimo 4 proposte (prima quelle del reparto aperto). **Rimetti nel menu** la riporta com'era (foto, testi, prezzi, voti) e chiude la finestra; per la Spina prende la prima spina libera.
- **Cucina e bar → nuova voce**: stessa cosa, cercando nello storico di tutti i reparti; **Rimetti** la riporta nella sua sezione.
- Il confronto ignora maiuscole, accenti, punteggiatura e parole di 1–2 lettere ("la", "di").
- Codice: `matchesTyped` in `src/lib/utils.ts`; riquadro in `src/components/BeerDialog.tsx` e in `ItemDialog` di `src/pages/MenuAdmin.tsx` (stili `.histsug` in `src/menu.css`).

