interface WatermarkFields {
  userId?: string;
  name?: string;
  userName?: string;
  assetId?: string;
  assetName?: string;
  assetAddress?: string;
  currentTime?: string;
}

export function interpolateWatermark(template: string, fields: WatermarkFields) {
  if (!template) return "";

  return template.replace(/\$\{([^}]+)\}/g, (_, rawKey: string) => {
    const key = rawKey.trim() as keyof WatermarkFields;
    const value = fields[key];
    return value == null || value === "" ? "N/A" : String(value);
  });
}

type Rgb = [number, number, number];

const LIGHT_SURFACE: Rgb = [255, 255, 255];
// Matches the dark console panel so dark themes share one reference surface.
const DARK_SURFACE: Rgb = [29, 30, 31];
// Floor for light mode: faint configured colours are raised to this contrast so
// the watermark stays visible across monitors and colour profiles.
const LIGHT_MIN_CONTRAST = 1.5;

interface ParsedWatermarkColor {
  rgb: Rgb;
  alpha: number;
}

function hexByte(part: string) {
  return Number.parseInt(part.length === 1 ? `${part}${part}` : part, 16);
}

function parseWatermarkColor(color: string): ParsedWatermarkColor | null {
  const value = color.trim();
  if (!value) return null;

  const rgba = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgba) {
    const channels = [rgba[1], rgba[2], rgba[3]].map(Number) as Rgb;
    const alpha = rgba[4] == null || rgba[4] === "" ? 1 : Number(rgba[4]);
    if (channels.some((channel) => !Number.isFinite(channel)) || !Number.isFinite(alpha)) return null;
    return { rgb: channels, alpha: Math.min(1, Math.max(0, alpha)) };
  }

  const hex = value.match(/^#([0-9a-f]{3,8})$/i)?.[1];
  if (hex && (hex.length === 3 || hex.length === 4 || hex.length === 6 || hex.length === 8)) {
    const parts =
      hex.length <= 4
        ? [hex[0] || "0", hex[1] || "0", hex[2] || "0", hex[3]]
        : [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6), hex.length === 8 ? hex.slice(6, 8) : undefined];
    const rgb = [parts[0] || "0", parts[1] || "0", parts[2] || "0"].map(hexByte) as Rgb;
    const alpha = parts[3] ? hexByte(parts[3]) / 255 : 1;
    return { rgb, alpha };
  }

  return null;
}

function luminance(rgb: Rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrastRatio(first: Rgb, second: Rgb) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function composite(rgb: Rgb, alpha: number, surface: Rgb): Rgb {
  return rgb.map((channel, index) => channel * alpha + (surface[index] ?? 0) * (1 - alpha)) as Rgb;
}

function contrastOn(rgb: Rgb, alpha: number, surface: Rgb) {
  return contrastRatio(composite(rgb, alpha, surface), surface);
}

// Smallest painted alpha that reaches `target` contrast, or null if even a
// fully opaque glyph cannot.
function alphaForContrast(rgb: Rgb, surface: Rgb, target: number) {
  if (contrastOn(rgb, 1, surface) < target) return null;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (contrastOn(rgb, mid, surface) >= target) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return high;
}

function toRgba(rgb: Rgb | number[], alpha: number) {
  return `rgba(${rgb.map((channel) => Math.round(channel)).join(", ")}, ${Number(alpha.toFixed(3))})`;
}

// Nearest darker version of `rgb` that reaches `target` contrast against
// `surface`. Needed when even a fully opaque glyph is too close to the surface,
// e.g. white on a white page, where alpha alone can never help.
function darkenForContrast(rgb: Rgb, surface: Rgb, target: number): Rgb {
  if (contrastRatio(rgb, surface) >= target) return rgb;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    const candidate = rgb.map((channel) => channel * mid) as Rgb;
    if (contrastRatio(candidate, surface) >= target) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return rgb.map((channel) => channel * low) as Rgb;
}

/**
 * Keeps the configured alpha as the only transparency, raises faint colours to
 * a light-mode visibility floor, and rescales the alpha on dark surfaces so the
 * watermark stays as subtle as the light one instead of disappearing. Colours
 * too close to white to ever reach the floor (white or near-white) are darkened
 * instead, otherwise they stay invisible no matter how opaque they are. Dark
 * configured colours are inverted on dark surfaces rather than lost.
 */
export function adaptWatermarkColor(color: string, mode: "light" | "dark" = "light") {
  const parsed = parseWatermarkColor(color);
  if (!parsed) return color;

  const { rgb, alpha } = parsed;
  const floorAlpha = alphaForContrast(rgb, LIGHT_SURFACE, LIGHT_MIN_CONTRAST);
  const visibleRgb = floorAlpha == null ? darkenForContrast(rgb, LIGHT_SURFACE, LIGHT_MIN_CONTRAST) : rgb;
  const lightAlpha = Math.max(alpha, floorAlpha ?? alphaForContrast(visibleRgb, LIGHT_SURFACE, LIGHT_MIN_CONTRAST) ?? 1);
  if (mode !== "dark") {
    if (visibleRgb === rgb && lightAlpha <= alpha) return color;
    return toRgba(visibleRgb, lightAlpha);
  }

  const target = contrastOn(visibleRgb, lightAlpha, LIGHT_SURFACE);
  const darkerThanSurface = contrastRatio(visibleRgb, [0, 0, 0]) <= contrastRatio(DARK_SURFACE, [0, 0, 0]);
  const channels = darkerThanSurface ? (visibleRgb.map((channel) => 255 - channel) as Rgb) : visibleRgb;
  const painted = alphaForContrast(channels, DARK_SURFACE, target) ?? 1;
  return toRgba(channels, painted);
}
