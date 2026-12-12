// Collega lo stile scritto a mano nella scheda birra (in italiano, testo libero)
// a una scheda delle linee guida BJCP 2021. Le schede vere stanno in bjcpData.json,
// che si scarica solo quando un cliente tocca lo stile.
//
// Le regole sono in ordine: vince la prima che corrisponde. Se nessuna corrisponde
// (es. "Birra di Natale", "Sidro", "Wild ale") lo stile resta testo normale, non toccabile.
// Per aggiungere uno stile: una riga [parole cercate, id della scheda] (id = chiave in bjcpData.json → styles).

type Rule = [RegExp, string | null];

const RULES: Rule[] = [
  // Non sono birre BJCP 1–27, oppure sono miscele di stili: nessuna scheda
  [/analcolic|kombucha|sidro|cider|mead|idromele|acqua al luppolo|con lambic|con rossa delle fiandre|weizen ipa|session ipa|grape ale|stout al cioccolato/, null],

  // Acide belghe e tedesche
  [/rossa delle fiandre|flanders red/, "s-23b-flanders-red-ale"],
  [/oud bruin/, "s-23c-oud-bruin"],
  [/gueuze|geuze/, "s-23e-gueuze"],
  [/kriek|framboise|lambic.*(uva|mirabell|lampon|ribes|albicocc|rabarbar|mirtill|bacche|ciliegi|frutt|pesca)/, "s-23f-fruit-lambic"],
  [/lambic/, "s-23d-lambic"],
  [/gose/, "s-23g-gose"],
  [/berliner/, "s-23a-berliner-weisse"],

  // Stout e porter
  [/imperial stout|russian imperial/, "s-20c-imperial-stout"],
  [/american stout/, "s-20b-american-stout"],
  [/milk stout|sweet stout|stout al latte/, "s-16a-sweet-stout"],
  [/oatmeal|stout all.avena/, "s-16b-oatmeal-stout"],
  [/foreign extra/, "s-16d-foreign-extra-stout"],
  [/irish extra stout/, "s-15c-irish-extra-stout"],
  [/stout/, "s-15b-irish-stout"],
  [/baltic porter/, "s-9c-baltic-porter"],
  [/american porter/, "s-20a-american-porter"],
  [/porter/, "s-13c-english-porter"],

  // Inglesi forti
  [/american barley ?wine/, "s-22c-american-barleywine"],
  [/barley ?wine/, "s-17d-english-barley-wine"],
  [/wheat ?wine/, "s-22d-wheatwine"],
  [/old ale/, "s-17b-old-ale"],
  [/wee heavy|scotch ale/, "s-17c-wee-heavy"],
  [/american strong ale/, "s-22b-american-strong-ale"],
  [/belgian dark strong/, "s-26d-belgian-dark-strong-ale"],
  [/strong ale/, "s-17a-british-strong-ale"],

  // IPA
  [/double ipa|doppia ipa|imperial ipa|\bdipa\b/, "s-22a-double-ipa"],
  [/black ipa/, "s-21b-black-ipa"],
  [/belgian ipa/, "s-21b-belgian-ipa"],
  [/red ipa/, "s-21b-red-ipa"],
  [/rye ipa/, "s-21b-rye-ipa"],
  [/white ipa/, "s-21b-white-ipa"],
  [/brown ipa/, "s-21b-brown-ipa"],
  [/brut ipa/, "s-21b-brut-ipa"],
  [/hazy|neipa|new england/, "s-21c-hazy-ipa"],
  [/english ipa|ipa inglese/, "s-12c-english-ipa"],
  [/\bipa\b/, "s-21a-american-ipa"],

  // Pale ale, bitter e ale chiare
  [/american pale ale|\bapa\b/, "s-18b-american-pale-ale"],
  [/american amber/, "s-19a-american-amber-ale"],
  [/american brown/, "s-19c-american-brown-ale"],
  [/strong bitter|\besb\b/, "s-11c-strong-bitter"],
  [/ordinary bitter/, "s-11a-ordinary-bitter"],
  [/bitter|pale ale inglese|english pale ale/, "s-11b-best-bitter"],
  [/golden ale/, "s-12a-british-golden-ale"],
  [/dark mild|\bmild\b/, "s-13a-dark-mild"],
  [/brown ale/, "s-13b-british-brown-ale"],
  [/irish red/, "s-15a-irish-red-ale"],
  [/cream ale/, "s-1c-cream-ale"],
  [/blonde ale/, "s-18a-blonde-ale"],

  // Belghe e trappiste
  [/quadrupel|belgian dark strong|trappista scura/, "s-26d-belgian-dark-strong-ale"],
  [/tripel/, "s-26c-belgian-tripel"],
  [/dubbel/, "s-26b-belgian-dubbel"],
  [/belgian golden strong|strong golden/, "s-25c-belgian-golden-strong-ale"],
  [/saison/, "s-25b-saison"],
  [/witbier|blanche|bianca belga/, "s-24a-witbier"],
  [/biere de garde|bière de garde/, "s-24c-bie-re-de-garde"],
  [/belgian pale ale/, "s-24b-belgian-pale-ale"],
  [/belgian blond|blonde belga|bionda belga/, "s-25a-belgian-blond-ale"],

  // Frumento tedesco
  [/weizen ?bock|weizen.*doppelbock/, "s-10c-weizenbock"],
  [/dunkel ?weiz|weizen dunkel|dunkles weiss|weiss.*scura|weizen scura/, "s-10b-dunkles-weissbier"],
  [/weizen|weiss|hefe/, "s-10a-weissbier"],

  // Lager tedesche e ceche
  [/eisbock/, "s-9b-eisbock"],
  [/doppelbock/, "s-9a-doppelbock"],
  [/helles bock|maibock|bock chiara/, "s-4c-helles-bock"],
  [/bock/, "s-6c-dunkles-bock"],
  [/rauchbier/, "s-6b-rauchbier"],
  [/schwarzbier/, "s-8b-schwarzbier"],
  [/festbier/, "s-4b-festbier"],
  [/marzen|märzen|oktoberfest/, "s-6a-ma-rzen"],
  [/export/, "s-5c-german-helles-exportbier"],
  [/helles/, "s-4a-munich-helles"],
  [/munich dunkel|\bdunkel\b/, "s-8a-munich-dunkel"],
  [/vienna|viennese/, "s-7a-vienna-lager"],
  [/kolsch|kölsch/, "s-5b-ko-lsch"],
  [/altbier/, "s-7b-altbier"],
  [/czech|ceca|boema/, "s-3b-czech-premium-pale-lager"],
  [/pils/, "s-5d-german-pils"],
  [/lager ambrata|amber lager/, "s-2b-international-amber-lager"],
];

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Id della scheda BJCP per lo stile scritto nella birra, oppure null se non c'è. */
export function bjcpMatch(stile: string | null | undefined): string | null {
  if (!stile) return null;
  const s = norm(stile);
  for (const [re, id] of RULES) if (re.test(s)) return id;
  return null;
}

export type BjcpStyle = {
  code: string;
  name: string;
  f: "L" | "A" | "I" | "S";
  cat: number;
  og: [number, number];
  fg: [number, number];
  ibu: [number, number];
  srm: [number, number];
  abv: [number, number];
  p: number[]; // profilo sensoriale 0–5, stesso ordine di ax
  d: string;
  ex: string;
  food: [string, string][];
  mi: string[];
  hi: string[];
  xi: string[]; // ingredienti extra: cereali crudi, zuccheri, lattosio, spezie, frutta
};

export type BjcpData = {
  cats: Record<string, string>;
  ferm: Record<string, string>;
  ax: string[];
  malt: Record<string, [string, string, number, string, string]>;
  hop: Record<string, [string, string, string, string]>;
  extra: Record<string, [string, string, string, string]>; // nome, tipo, sentori, cosa dà alla birra
  styles: Record<string, BjcpStyle>;
};

let cache: Promise<BjcpData> | null = null;
/** Scarica le schede (una volta sola) solo quando servono. */
export function loadBjcp(): Promise<BjcpData> {
  cache ??= import("./bjcpData.json").then((m) => (m.default ?? m) as unknown as BjcpData);
  cache.catch(() => (cache = null));
  return cache;
}

// Colore della birra per SRM (0–40), da paglierino a nero.
const SRMC = ["#FFE699", "#FFE699", "#FFD878", "#FFCA5A", "#FFBF42", "#FBB123", "#F8A600", "#F39C00", "#EA8F00", "#E58500", "#DE7C00", "#D77200", "#CF6900", "#CB6200", "#C35900", "#BB5100", "#B54C00", "#B04500", "#A63E00", "#A13700", "#9B3200", "#952D00", "#8E2900", "#882300", "#821E00", "#7B1A00", "#771900", "#701400", "#6A0E00", "#660D00", "#5E0B00", "#5A0A02", "#600903", "#520907", "#4C0505", "#470606", "#440607", "#3F0708", "#3B0607", "#3A070B", "#36080A"];
export const srmColor = (v: number) => SRMC[Math.max(0, Math.min(40, Math.round(v)))];
