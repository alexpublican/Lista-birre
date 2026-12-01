import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useI18n } from "@/lib/i18n";

/** Firma "Created by LynerX" nel piè di pagina: toccandola si apre un piccolo avviso. */
export default function CreditLynerX() {
  const { t } = useI18n();
  return (
    <Popover>
      <PopoverTrigger
        data-testid="credit-lynerx"
        className="cursor-pointer text-xs tracking-[0.15em] text-[#786C60] uppercase transition-colors duration-150 hover:text-[#B5A799] data-[popup-open]:text-[#B5A799]"
      >
        Created by LynerX
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-auto max-w-64 rounded-xl border border-[#3D3126] bg-[#1E1915] px-3.5 py-2.5 text-xs leading-relaxed text-[#B5A799] shadow-xl ring-0"
      >
        {t("credit_info")}
      </PopoverContent>
    </Popover>
  );
}
