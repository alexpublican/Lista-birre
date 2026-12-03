import { Mail } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useI18n } from "@/lib/i18n";

const EMAIL = "info@vetrinabirre.com";

/**
 * Firma "Created by LynerX" nel piè di pagina.
 * È un tasto "vivo" (riflesso di luce + bagliore ambra) che invita a toccarlo:
 * apre un piccolo riquadro con il contatto per informazioni e collaborazioni.
 */
export default function CreditLynerX() {
  const { t } = useI18n();
  return (
    <Popover>
      <PopoverTrigger data-testid="credit-lynerx" className="credit-cta group">
        <span className="credit-cta-dot" aria-hidden="true" />
        <span className="flex flex-col items-start text-left leading-tight">
          <span className="text-[11px] font-semibold tracking-[0.15em] text-[#E8C9A0] uppercase">
            Created by LynerX
          </span>
          <span className="mt-0.5 text-[10px] tracking-wide text-[#B5A799] transition-colors duration-150 group-hover:text-[#F5EBE1]">
            {t("credit_cta")}
          </span>
        </span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={10}
        className="w-auto max-w-72 rounded-xl border border-[#3D3126] bg-[#1E1915] px-4 py-3 text-xs leading-relaxed text-[#B5A799] shadow-xl ring-0"
      >
        <p>{t("credit_info")}</p>
        <a
          href={`mailto:${EMAIL}`}
          className="mt-2.5 inline-flex items-center gap-2 rounded-lg bg-[#D97706] px-3 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#B45309]"
        >
          <Mail className="size-3.5" />
          {EMAIL}
        </a>
      </PopoverContent>
    </Popover>
  );
}
