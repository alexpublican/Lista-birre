import { useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import BrandMark from "@/components/BrandMark";
import LanguageSwitcher from "@/components/LanguageSwitcher";

const HOLD_MS = 3000;

/**
 * `onLongPress`: se presente, tenendo premuto il logo per 3 secondi si esegue al posto del
 * normale tocco (che riporta alla prima pagina). Usato in dashboard per aprire le
 * Statistiche riservate senza nessun pulsante visibile.
 */
export default function HistoricHeader({ right, onLongPress }: { right?: ReactNode; onLongPress?: () => void }) {
  const timer = useRef<number | undefined>(undefined);
  const fired = useRef(false);

  const start = () => {
    if (!onLongPress) return;
    fired.current = false;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      fired.current = true;
      try {
        navigator.vibrate?.(40);
      } catch {
        /* ignora */
      }
      onLongPress();
    }, HOLD_MS);
  };
  const stop = () => window.clearTimeout(timer.current);

  return (
    <header className="sticky top-0 z-30 border-b border-[#3D3126] bg-[#12100E]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link
          to="/"
          className="flex items-center gap-2.5"
          data-testid="header-home-link"
          draggable={false}
          style={onLongPress ? { WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" } : undefined}
          onPointerDown={start}
          onPointerUp={stop}
          onPointerLeave={stop}
          onPointerCancel={stop}
          onContextMenu={onLongPress ? (e) => e.preventDefault() : undefined}
          onClick={(e) => {
            if (fired.current) {
              e.preventDefault();
              fired.current = false;
            }
          }}
        >
          <BrandMark className="size-9" iconClassName="size-4.5" testId="header-brand" />
          <span className="font-heading text-base whitespace-nowrap sm:text-lg font-semibold tracking-tight text-[#FAF5EF]">Birreria Cassina</span>
        </Link>
        <div className="flex items-center gap-2">
          {right}
          <LanguageSwitcher />
        </div>
      </div>
    </header>
  );
}
