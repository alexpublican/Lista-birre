import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { BookOpen, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { bjcpMatch, loadBjcp, srmColor, type BjcpData, type BjcpStyle } from "@/lib/bjcp";
import { cn } from "@/lib/utils";

/**
 * Lo stile della birra nella scheda. Se lo stile corrisponde a uno stile BJCP diventa toccabile
 * e apre la scheda tecnica dello stile (stessi dati dell'artefatto "Stili BJCP").
 * Altrimenti resta una semplice etichetta. Le schede si scaricano solo al primo tocco.
 * Il tasto "indietro" del telefono chiude la scheda (come per le foto).
 */
export default function BjcpStyleChip({ stile, className, children }: { stile: string; className?: string; children: ReactNode }) {
  const { t } = useI18n();
  const id = bjcpMatch(stile);
  const [open, setOpen] = useState(false);
  const pushed = useRef(false);

  useEffect(() => {
    if (!open) return;
    window.history.pushState({ ...(window.history.state ?? {}), bjcpSheet: true }, "");
    pushed.current = true;
    const onPop = () => {
      pushed.current = false;
      setOpen(false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [open]);

  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    }
    setOpen(false);
  }, []);

  if (!id) return <span className={className}>{children}</span>;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        onPointerEnter={() => void loadBjcp().catch(() => {})}
        className={cn("inline-flex items-center gap-1 underline decoration-dotted decoration-1 underline-offset-2 active:scale-95", className)}
        aria-label={`${t("bjcp_open")}: ${stile}`}
        data-testid="bjcp-open"
      >
        {children}
        <BookOpen className="size-3 shrink-0 text-[#FBBF24]" aria-hidden />
      </button>
      <Dialog.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/70 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <Dialog.Popup
            className="fixed inset-x-0 bottom-0 z-[61] mx-auto max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-[#3D3126] bg-[#12100E] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-[#E5D5C5] outline-none transition-[opacity,transform] duration-200 data-ending-style:translate-y-8 data-ending-style:opacity-0 data-starting-style:translate-y-8 data-starting-style:opacity-0 sm:p-7"
            data-testid="bjcp-sheet"
          >
            <button
              type="button"
              onClick={close}
              aria-label={t("bjcp_close")}
              className="absolute top-3 right-3 grid size-11 place-items-center rounded-full border border-[#3D3126] bg-[#1C1713] text-[#E5D5C5] active:scale-95"
              data-testid="bjcp-close"
            >
              <X className="size-5" />
            </button>
            <SheetBody id={id} />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function SheetBody({ id }: { id: string }) {
  const { t } = useI18n();
  const [data, setData] = useState<BjcpData | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    loadBjcp().then(
      (d) => alive && setData(d),
      () => alive && setErr(true),
    );
    return () => {
      alive = false;
    };
  }, []);
  const s = data?.styles[id];
  if (err) return <p className="py-10 text-center text-sm text-[#BFB0A3]">{t("bjcp_error")}</p>;
  if (!data || !s) return <p className="py-10 text-center text-sm text-[#BFB0A3]">{t("bjcp_loading")}</p>;
  return <StyleSheet s={s} data={data} />;
}

const FERM_ORDER = ["L", "A", "I", "S"];
const mid = (r: [number, number]) => (r[0] + r[1]) / 2;

function StyleSheet({ s, data }: { s: BjcpStyle; data: BjcpData }) {
  const { t, lang } = useI18n();
  const ax = t("bjcp_ax").split("|");
  const ferm = t("bjcp_ferm").split("|")[FERM_ORDER.indexOf(s.f)] ?? "";
  const nf = (v: number, d: number) => new Intl.NumberFormat(lang, { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
  const range = (r: [number, number], d: number, suf = "") => `${nf(r[0], d)}–${nf(r[1], d)}${suf}`;

  return (
    <div className="grid gap-6">
      {/* Testa: codice, nome, bicchiere col colore dello stile */}
      <header className="flex items-center gap-4 pr-10">
        <Glass srm={mid(s.srm)} />
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-[0.15em] text-[#FBBF24] uppercase">
            BJCP {s.code} · {data.cats[String(s.cat)]}
          </p>
          <h2 className="font-heading mt-1 text-2xl leading-tight font-semibold text-[#FAF4EE] sm:text-3xl" data-testid="bjcp-name">
            {s.name}
          </h2>
          <span className="mt-2 inline-block rounded-full border border-[#57422F] px-2.5 py-0.5 text-xs">{ferm}</span>
        </div>
      </header>

      <p className="text-[15px] leading-relaxed text-[#E5D5C5]">{s.d}</p>

      {/* Numeri: gradazione, amaro, colore */}
      <section>
        <H>{t("bjcp_numbers")}</H>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="ABV" value={range(s.abv, 1, "%")} />
          <Stat label={`${t("bjcp_bitter")} (IBU)`} value={range(s.ibu, 0)} />
          <div className="rounded-lg border border-[#2E241B] bg-[#1C1713] p-2.5">
            <p className="text-[11px] text-[#BFB0A3]">{t("bjcp_color")} (SRM)</p>
            <div className="mt-1 flex items-center gap-1.5">
              <span className="h-5 w-5 rounded-full border border-black/30" style={{ background: srmColor(s.srm[0]) }} />
              <span className="h-5 w-5 -ml-2.5 rounded-full border border-black/30" style={{ background: srmColor(s.srm[1]) }} />
              <span className="font-mono text-sm font-semibold text-[#FAF4EE]">{range(s.srm, 0)}</span>
            </div>
          </div>
        </div>
        <p className="mt-2 font-mono text-xs text-[#BFB0A3]">
          OG {range(s.og, 3)} · FG {range(s.fg, 3)}
        </p>
      </section>

      {/* Profilo di gusto 0–5 */}
      <section>
        <H>{t("bjcp_profile")}</H>
        <ul className="grid gap-1.5">
          {s.p.map((v, i) => (
            <li key={i} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 text-sm">
              <span>{ax[i]}</span>
              <span className="flex gap-1" aria-label={`${ax[i]}: ${v}/5`}>
                {[0, 1, 2, 3, 4].map((k) => (
                  <span key={k} className={cn("h-2.5 flex-1 rounded-full", k < v ? "bg-[#F59E0B]" : "bg-[#2E241B]")} />
                ))}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* Ingredienti */}
      {(s.mi.length > 0 || s.hi.length > 0 || s.xi.length > 0) && (
        <section className="grid gap-5 sm:grid-cols-2">
          {s.mi.length > 0 && (
            <div>
              <H>{t("bjcp_malts")}</H>
              <ul className="grid gap-2.5">
                {s.mi.map((k) => {
                  const m = data.malt[k];
                  return m ? (
                    <li key={k} className="flex gap-2.5 text-sm">
                      <span className="mt-1 size-3.5 shrink-0 rounded-full border border-black/30" style={{ background: srmColor(Math.min(40, m[2])) }} />
                      <span>
                        <b className="font-semibold text-[#FAF4EE]">{m[0]}</b>
                        <span className="block text-[13px] text-[#BFB0A3]">{m[3]}</span>
                      </span>
                    </li>
                  ) : null;
                })}
              </ul>
            </div>
          )}
          {s.hi.length > 0 && (
            <div>
              <H>{t("bjcp_hops")}</H>
              <ul className="grid gap-2.5">
                {s.hi.map((k) => {
                  const h = data.hop[k];
                  return h ? (
                    <li key={k} className="flex gap-2.5 text-sm">
                      <span className="mt-1 size-3.5 shrink-0 rounded-full border border-black/30 bg-[#7FA65A]" />
                      <span>
                        <b className="font-semibold text-[#FAF4EE]">{h[0]}</b> <span className="text-[12px] text-[#9C8B7B]">{h[1]}</span>
                        <span className="block text-[13px] text-[#BFB0A3]">{h[2]}</span>
                      </span>
                    </li>
                  ) : null;
                })}
              </ul>
            </div>
          )}
          {s.xi.length > 0 && (
            <div>
              <H>{t("bjcp_extra")}</H>
              <ul className="grid gap-2.5">
                {s.xi.map((k) => {
                  const x = data.extra[k];
                  return x ? (
                    <li key={k} className="flex gap-2.5 text-sm">
                      <span className="mt-1 size-3.5 shrink-0 rounded-full border border-black/30 bg-[#C9862A]" />
                      <span>
                        <b className="font-semibold text-[#FAF4EE]">{x[0]}</b> <span className="text-[12px] text-[#9C8B7B]">{x[1]}</span>
                        <span className="block text-[13px] text-[#BFB0A3]">{x[2]}</span>
                      </span>
                    </li>
                  ) : null;
                })}
              </ul>
            </div>
          )}
        </section>
      )}

      {s.food.length > 0 && (
        <section>
          <H>{t("bjcp_food")}</H>
          <ul className="grid gap-2 sm:grid-cols-3">
            {s.food.map(([dish, why], i) => (
              <li key={i} className="rounded-lg border border-[#2E241B] bg-[#1C1713] p-2.5 text-sm">
                <b className="block font-semibold text-[#FAF4EE]">{dish}</b>
                <span className="text-[13px] text-[#BFB0A3]">{why}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {s.ex && (
        <section>
          <H>{t("bjcp_examples")}</H>
          <p className="text-sm">{s.ex}</p>
        </section>
      )}

      <p className="border-t border-[#2E241B] pt-3 text-xs leading-relaxed text-[#9C8B7B]">{t("bjcp_note")}</p>
    </div>
  );
}

function H({ children }: { children: ReactNode }) {
  return <h3 className="mb-2.5 text-xs font-semibold tracking-[0.18em] text-[#FBBF24] uppercase">{children}</h3>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[#2E241B] bg-[#1C1713] p-2.5">
      <p className="text-[11px] text-[#BFB0A3]">{label}</p>
      <p className="mt-1 font-mono text-sm font-semibold text-[#FAF4EE]">{value}</p>
    </div>
  );
}

/** Un bicchiere disegnato, riempito col colore medio dello stile. */
function Glass({ srm }: { srm: number }) {
  const c = srmColor(srm);
  return (
    <svg viewBox="0 0 60 90" className="h-24 w-16 shrink-0" aria-hidden>
      <defs>
        <clipPath id="bjcp-glass">
          <path d="M8 6 H52 L46 84 H14 Z" />
        </clipPath>
      </defs>
      <g clipPath="url(#bjcp-glass)">
        <rect x="0" y="0" width="60" height="90" fill={c} />
        <rect x="0" y="0" width="60" height="16" fill="#FFF6E4" />
        <rect x="12" y="18" width="5" height="62" fill="#fff" opacity=".18" />
      </g>
      <path d="M8 6 H52 L46 84 H14 Z" fill="none" stroke="#E5D5C5" strokeOpacity=".5" strokeWidth="2" />
    </svg>
  );
}
