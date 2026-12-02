import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Confronto "alla buona" per trovare nello storico un prodotto che si sta riscrivendo:
// niente maiuscole, accenti e punteggiatura; ogni parola scritta deve comparire.
const simple = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

export function matchesTyped(typed: string, ...texts: unknown[]): boolean {
  const q = simple(typed)
  if (q.replace(/ /g, "").length < 3) return false
  const hay = " " + simple(texts.join(" ")) + " "
  const compact = hay.replace(/ /g, "")
  // Articoli e parole cortissime ("la", "di", "'t") non contano, i numeri sì.
  const words = q.split(" ").filter((w) => w.length > 2 || /^\d+$/.test(w))
  return words.length > 0 && words.every((w) => hay.includes(" " + w) || (w.length >= 4 && compact.includes(w)))
}
