/** The colours a theme gives. Every other colour of the page is worked out from these. */
export const PARTS = {
  paper: "Page", side: "List", ink: "Text", water: "Flow", action: "Buttons", sign: "Needs you", land: "Land",
} as const;
export type Part = keyof typeof PARTS;
export type Shades = Record<Part, string>;

export const FONTS = {
  Barlow: { text: '"Barlow"', title: '"Barlow"' },
  Figtree: { text: '"Figtree"', title: '"Gabarito"' },
  System: { text: "ui-sans-serif", title: "ui-sans-serif" },
} as const;
/** What is drawn under the list and beside a flow. */
export const PICTURES = { none: "Nothing", hills: "Quiet hills", valley: "Trees and houses" } as const;

/** A theme is one small file, which people can make and give to others. */
export interface Theme {
  name: string;
  picture: keyof typeof PICTURES;
  font: keyof typeof FONTS;
  /** The size of round corners, from 0 to 18. */
  corner: number;
  light: Shades;
  dark: Shades;
}

export const THEMES: Record<string, Theme> = {
  flow: {
    name: "Flow", picture: "hills", font: "Barlow", corner: 9,
    light: { paper: "#ffffff", side: "#f1f4f1", ink: "#16211c", water: "#1f7fa6", action: "#1d4d3f", sign: "#f7c948", land: "#c9dccb" },
    dark: { paper: "#151b19", side: "#0f1412", ink: "#e6ece8", water: "#56b1d6", action: "#8ccdb0", sign: "#efc04a", land: "#294035" },
  },
  valley: {
    name: "Valley", picture: "valley", font: "Figtree", corner: 14,
    light: { paper: "#ffffff", side: "#e9f2df", ink: "#1c3129", water: "#4aa6d6", action: "#1f5a43", sign: "#ffd34d", land: "#cbe3a8" },
    dark: { paper: "#13211f", side: "#1a2d29", ink: "#e9f1ea", water: "#4f9fd0", action: "#8fd0a4", sign: "#f3c741", land: "#2a5145" },
  },
  harbour: {
    name: "Harbour", picture: "none", font: "Barlow", corner: 6,
    light: { paper: "#ffffff", side: "#17324d", ink: "#14212e", water: "#1c6fc4", action: "#17324d", sign: "#ffb52e", land: "#cddcea" },
    dark: { paper: "#121a24", side: "#0b111a", ink: "#e3eaf2", water: "#5fa8ee", action: "#a9cdf2", sign: "#ffb52e", land: "#21364a" },
  },
  ink: {
    name: "Ink", picture: "none", font: "System", corner: 4,
    light: { paper: "#ffffff", side: "#f5f5f4", ink: "#161616", water: "#161616", action: "#161616", sign: "#ffd83d", land: "#dededb" },
    dark: { paper: "#161616", side: "#0e0e0e", ink: "#ededeb", water: "#ededeb", action: "#ededeb", sign: "#ffd83d", land: "#363634" },
  },
};

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
/** `a` with a share of `b` in it. */
export const mix = (a: string, b: string, share: number) => {
  const other = rgb(b);
  return `#${rgb(a).map((value, at) => Math.round(value + (other[at] - value) * share).toString(16).padStart(2, "0")).join("")}`;
};
const lightness = (hex: string) => {
  const [r, g, b] = rgb(hex).map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [low, high] = [lightness(a), lightness(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};
/** Black or white, whichever is easier to read on it. */
const onto = (ground: string, dark = "#121816") => (contrast("#ffffff", ground) > contrast(dark, ground) ? "#ffffff" : dark);
/** `ink` faded into the ground, but never past what the eye needs `on` it. */
const faded = (ink: string, ground: string, share: number, least: number, on = ground) => {
  let left = share;
  while (left > 0 && contrast(mix(ink, ground, left), on) < least) left -= 0.02;
  return mix(ink, ground, Math.max(0, left));
};
/** A colour as it is where that can be seen, or else with as much of the text's colour in it as it takes. */
const seen = (colour: string, ground: string, ink: string, least: number) => {
  let share = 0;
  while (share < 1 && contrast(mix(colour, ink, share), ground) < least) share += 0.04;
  return mix(colour, ink, Math.min(share, 1));
};
/** The hills stay quiet on any colour. */
const calm = (land: string, ground: string, most: number) => {
  let share = 0;
  while (share < 1 && contrast(mix(land, ground, share), ground) > most) share += 0.03;
  return mix(land, ground, Math.min(share, 1));
};

export const isNight = (shades: Shades) => lightness(shades.paper) < 0.18;

/** The colours of what lies on one ground: the page, or the frame around it that holds the list. */
function surface(ground: string, ink: string, shades: Shades) {
  const night = lightness(ground) < 0.18;
  // What is under the pointer or chosen. Text is hardest to read there.
  const muted = mix(ink, ground, night ? 0.89 : 0.925);
  const primary = seen(shades.action, muted, ink, 4.6);
  const flow = seen(shades.water, ground, ink, 3);
  return {
    background: ground,
    foreground: ink,
    card: night ? mix(ink, ground, 0.95) : ground,
    field: mix(ink, ground, night ? 0.945 : 0.955),
    muted,
    "muted-foreground": faded(ink, ground, 0.34, 4.6, muted),
    border: mix(ink, ground, night ? 0.85 : 0.88),
    "border-strong": faded(ink, ground, 0.6, 3.1),
    primary,
    "primary-foreground": onto(primary),
    accent: mix(flow, ground, 0.86),
    edge: faded(ink, ground, 0.5, 3.1),
    flow,
    "flow-foreground": onto(flow),
    track: mix(ink, ground, night ? 0.74 : 0.82),
    ok: seen(night ? "#8bd39b" : "#1d6b34", muted, ink, 4.6),
    warning: seen(night ? "#efc04a" : "#8a5a00", muted, ink, 4.6),
    destructive: seen(night ? "#f09a8d" : "#b02f22", muted, ink, 4.6),
  };
}

/** Everything the page needs of a theme, as the names and values of its CSS variables. */
export function dress(theme: Theme, dark: boolean) {
  const shades = dark ? theme.dark : theme.light;
  const { paper, side, ink, water, sign, land } = shades;
  const night = isNight(shades);
  const page = surface(paper, ink, shades);
  const frame = surface(side, contrast(ink, side) >= 7 ? ink : onto(side), shades);
  const colours = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).map(([name, value]) => [`--color-${name}`, value]));
  const tick = `%23${page["primary-foreground"].slice(1)}`;
  return {
    page: {
      ...colours(page),
      "--color-frame": side,
      "--color-sign": sign,
      "--color-sign-foreground": onto(sign, "#2a2000"),
      "--color-ask": mix(sign, paper, night ? 0.88 : 0.78),
      "--color-water": water,
      "--color-land": land,
      "--color-hill-far": calm(land, side, 1.13),
      "--color-hill-near": calm(land, side, 1.3),
      "--tick": `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='${tick}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2.5 6.5 2.3 2.3 4.7-5.3'/%3E%3C/svg%3E")`,
      "--radius-sm": `${+(theme.corner * 0.67).toFixed(2)}px`,
      "--radius-md": `${+(theme.corner * 0.95).toFixed(2)}px`,
      "--radius-lg": `${+(theme.corner * 1.25).toFixed(2)}px`,
      "--font-sans": `${FONTS[theme.font].text}, ui-sans-serif, system-ui, sans-serif`,
      "--font-display": `${FONTS[theme.font].title}, ui-sans-serif, system-ui, sans-serif`,
    } as Record<string, string>,
    // The list lies on a ground of its own, which may be dark beside a light page.
    frame: colours(frame),
    // A chosen flow in the list is a piece of the page again, if that can be told from the list.
    lit: colours(contrast(page.card, side) < 1.06 ? { ...page, card: mix(ink, side, 0.86) } : page),
  };
}

const rule = (where: string, all: Record<string, string>) => `${where}{${Object.entries(all).map(([name, value]) => `${name}:${value}`).join(";")}}`;
export function css(theme: Theme, dark: boolean): string {
  const { page, frame, lit } = dress(theme, dark);
  return [rule(":root", page), rule(".on-frame", { ...frame, color: "var(--color-foreground)" }), rule(".on-page", { ...lit, color: "var(--color-foreground)" })].join("\n");
}

/** What would make a theme hard to use, for the person who makes it. */
export function problems({ paper, ink, water, sign }: Shades): string[] {
  return [
    contrast(ink, paper) < 7 ? "The text is hard to read on the page. Make one of them darker or lighter." : "",
    contrast(water, paper) < 2 ? "The flow is hard to see on the page." : "",
    contrast(sign, paper) < 1.2 ? "“Needs you” looks the same as the page." : "",
  ].filter(Boolean);
}

const COLOUR = /^#[0-9a-f]{6}$/i;
export const isColour = (text: unknown): text is string => typeof text === "string" && COLOUR.test(text);

/** Read a theme file. Gives the theme, or says why it cannot be used. */
export function readTheme(text: string): Theme | string {
  let given: Partial<Theme> | null;
  try { given = JSON.parse(text); } catch { return "This is not a theme file."; }
  if (!given || typeof given !== "object") return "This is not a theme file.";
  const { name, picture, font, corner } = given;
  if (typeof name !== "string" || !name.trim()) return "The theme has no name.";
  if (!picture || !Object.hasOwn(PICTURES, picture)) return `Its “picture” must be ${Object.keys(PICTURES).join(", ")}.`;
  if (!font || !Object.hasOwn(FONTS, font)) return `Its “font” must be ${Object.keys(FONTS).join(", ")}.`;
  if (typeof corner !== "number" || !(corner >= 0 && corner <= 18)) return "Its “corner” must be a number from 0 to 18.";
  const parts = Object.keys(PARTS) as Part[];
  for (const tone of ["light", "dark"] as const) {
    const wrong = parts.find((part) => !isColour(given[tone]?.[part]));
    if (wrong) return `Its “${wrong}” in “${tone}” must be a colour like #1f7fa6.`;
  }
  // Only what a theme has, whatever else the file holds.
  const shades = (tone: "light" | "dark") => Object.fromEntries(parts.map((part) => [part, given[tone]![part].toLowerCase()])) as Shades;
  return { name: name.trim().slice(0, 30), picture, font, corner, light: shades("light"), dark: shades("dark") };
}
