// Statistiche riservate delle visite (/admin/statistiche). Nessun pulsante la apre:
// nella dashboard si tiene premuto il logo in alto per 3 secondi. Protetta dal PIN
// (anche i dati: GET /api/admin/statistiche risponde solo a chi è entrato).
// Tutto anonimo: nessun nome, IP o identificativo dei clienti.
import { useState, type ReactNode } from "react";
import { Link, Navigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, RefreshCw } from "lucide-react";
import HistoricHeader from "@/components/HistoricHeader";
import { apiGet } from "@/lib/api";
import type { AdminMe } from "@/lib/beers";
import "@/menu.css";

type KN = { k: string | number; n: number };
type Report = {
  oggi: number;
  mese: number;
  anno: number;
  totale: number;
  dal: string | null;
  record: { g: string; n: number } | null;
  giorni: { g: string; n: number }[];
  mesi: { m: string; n: number }[];
  anni: { a: number; n: number }[];
  det_dal: string | null;
  det_n: number;
  ore: KN[];
  dow: KN[];
  lingue: KN[];
  disp: KN[];
  paesi: KN[];
  citta: KN[];
  ritorni: { nuovi: number; ritorni: number };
};

const fmt = new Intl.NumberFormat("it-IT");
const giornoLungo = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
const giornoBreve = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("it-IT", { day: "numeric", month: "short" });
const MESI = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
const DOW = ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"];
const LINGUE: Record<string, string> = {
  it: "Italiano", en: "Inglese", de: "Tedesco", fr: "Francese", es: "Spagnolo", nl: "Olandese",
  pt: "Portoghese", pl: "Polacco", ro: "Rumeno", ru: "Russo", zh: "Cinese", ja: "Giapponese",
  ar: "Arabo", sv: "Svedese", da: "Danese", cs: "Ceco", hu: "Ungherese", uk: "Ucraino", "?": "Non nota",
};
const DISP: Record<string, string> = { telefono: "📱 Telefono", tablet: "📲 Tablet", computer: "💻 Computer", "?": "Non noto" };
const paeseNome = (code: string) => {
  if (!code || code === "?" || code === "XX" || code === "T1") return "Non noto";
  try {
    return new Intl.DisplayNames(["it"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** Colonne verticali (una serie): tocca una colonna per vederne il numero. */
function Colonne({ data, label, tick }: { data: { n: number }[]; label: (i: number) => string; tick: (i: number) => boolean }) {
  const [sel, setSel] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.n));
  const best = data.findIndex((d) => d.n === max && d.n > 0);
  const show = sel ?? best;
  return (
    <div className="st-cols-wrap">
      <p className="st-pick">{show >= 0 ? `${label(show)}: ${fmt.format(data[show].n)}` : "Ancora nessun dato"}</p>
      <div className="st-cols" role="img" aria-label="Grafico a colonne">
        {data.map((d, i) => (
          <button
            key={i}
            type="button"
            className={`st-col${i === show ? " on" : ""}`}
            onClick={() => setSel(i)}
            onMouseEnter={() => setSel(i)}
            aria-label={`${label(i)}: ${d.n}`}
          >
            <span className="st-bar" style={{ height: `${d.n ? Math.max(3, (d.n / max) * 100) : 0}%` }} />
            <span className="st-tick">{tick(i) ? label(i) : ""}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Barre orizzontali con nome e numero sempre scritti (si leggono come una tabella). */
function Barre({ data, nome }: { data: KN[]; nome: (k: string) => string }) {
  const tot = data.reduce((s, d) => s + d.n, 0);
  const max = Math.max(1, ...data.map((d) => d.n));
  if (!tot) return <p className="st-empty">Ancora nessun dato</p>;
  return (
    <ul className="st-rows">
      {data.map((d) => (
        <li key={String(d.k)}>
          <span className="st-rn">{nome(String(d.k))}</span>
          <span className="st-rt">
            <span className="st-rb" style={{ width: `${(d.n / max) * 100}%` }} />
          </span>
          <span className="st-rv">
            {fmt.format(d.n)} <small>{Math.round((d.n / tot) * 100)}%</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Box({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="st-box">
      <h2>{title}</h2>
      {sub && <p className="st-sub">{sub}</p>}
      {children}
    </section>
  );
}

export default function AdminStats() {
  const me = useQuery({ queryKey: ["me"], queryFn: () => apiGet<AdminMe>("/auth/me"), retry: false });
  const rep = useQuery({
    queryKey: ["statistiche"],
    queryFn: () => apiGet<Report>("/admin/statistiche"),
    enabled: !!me.data?.admin,
    refetchInterval: 60_000,
  });

  if (me.isLoading) return <div className="min-h-screen" />;
  if (!me.data?.admin) return <Navigate to="/admin" replace />;

  const r = rep.data;
  const detSub = r?.det_dal
    ? `Dal ${giornoBreve(r.det_dal)} · ${fmt.format(r.det_n)} visite`
    : "Si raccoglie da oggi: i primi numeri arrivano con le prossime visite";
  const ritTot = r ? r.ritorni.nuovi + r.ritorni.ritorni : 0;

  return (
    <div className="min-h-screen">
      <HistoricHeader />
      <div className="mx">
        <main className="adm st">
          <div className="adm-h">
            <div>
              <h1>Statistiche</h1>
              <div className="brass-rule" style={{ width: 96, marginTop: 12 }} />
              <p className="status">
                <span className={`dot${rep.isFetching ? " warn" : rep.isError ? " err" : ""}`} />
                {rep.isError ? "Impossibile caricare i dati" : "Solo per te · visite anonime, nessun dato personale"}
              </p>
            </div>
            <div className="acts">
              <Link className="btn" to="/admin/dashboard">
                <ArrowLeft className="i" /> Dashboard
              </Link>
              <button type="button" className="btn" onClick={() => rep.refetch()}>
                <RefreshCw className="i" /> Aggiorna
              </button>
            </div>
          </div>

          {r && (
            <>
              <div className="st-kpi">
                {([
                  ["Oggi", r.oggi],
                  ["Questo mese", r.mese],
                  ["Quest'anno", r.anno],
                  ["Totali", r.totale],
                ] as const).map(([l, n]) => (
                  <div key={l}>
                    <span className="st-kn">{fmt.format(n)}</span>
                    <span className="st-kl">{l}</span>
                  </div>
                ))}
              </div>
              {r.record && (
                <p className="st-rec">
                  🏆 Giorno record: <b>{giornoLungo(r.record.g)}</b> con <b>{fmt.format(r.record.n)}</b> visite
                  {r.dal && <> · conteggio partito il {giornoBreve(r.dal)}</>}
                </p>
              )}

              <Box title="Ultimi 30 giorni" sub="Tocca una colonna per vedere il numero">
                <Colonne
                  data={r.giorni}
                  label={(i) => giornoBreve(r.giorni[i].g)}
                  tick={(i) => i === 0 || i === r.giorni.length - 1 || i % 7 === 0}
                />
              </Box>

              <div className="st-two">
                <Box title="Mesi">
                  <Barre
                    data={r.mesi.map((m) => ({ k: m.m, n: m.n }))}
                    nome={(k) => `${MESI[+k.slice(5) - 1]} ${k.slice(0, 4)}`}
                  />
                </Box>
                <Box title="Anni">
                  <Barre data={r.anni.map((a) => ({ k: a.a, n: a.n }))} nome={(k) => k} />
                </Box>
              </div>

              <p className="st-sec">Chi passa e quando</p>
              <p className="st-sub">{detSub}</p>

              <Box title="Ore della giornata">
                <Colonne data={r.ore} label={(i) => `${i}:00`} tick={(i) => i % 3 === 0} />
              </Box>
              <Box title="Giorni della settimana">
                <Colonne data={r.dow} label={(i) => DOW[i]} tick={() => true} />
              </Box>

              <div className="st-two">
                <Box title="Clienti nuovi o di ritorno" sub="Stesso telefono già passato prima">
                  <Barre
                    data={[
                      { k: "Nuovi", n: r.ritorni.nuovi },
                      { k: "Tornati", n: r.ritorni.ritorni },
                    ].filter(() => ritTot > 0)}
                    nome={(k) => k}
                  />
                </Box>
                <Box title="Dispositivo">
                  <Barre data={r.disp} nome={(k) => DISP[k] ?? k} />
                </Box>
                <Box title="Lingua del telefono">
                  <Barre data={r.lingue} nome={(k) => LINGUE[k] ?? k.toUpperCase()} />
                </Box>
                <Box title="Paese">
                  <Barre data={r.paesi} nome={paeseNome} />
                </Box>
                <Box title="Città (approssimativa)" sub="Dalla rete del telefono: spesso è la città del gestore, non quella esatta">
                  <Barre data={r.citta} nome={(k) => k} />
                </Box>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
