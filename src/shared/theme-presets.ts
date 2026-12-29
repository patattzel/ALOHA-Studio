import type { ThemePresetId, ThemeTokens } from "./types.js";

export const THEME_PRESETS: Record<ThemePresetId, ThemeTokens> = {
  clean: {
    preset: "clean",
    colorMode: "light",
    accent: "#0f766e",
    accentContrast: "#ffffff",
    background: "#f8fafc",
    surface: "#ffffff",
    text: "#0f172a",
    textMuted: "#475569",
    border: "#e2e8f0",
    radiusPx: 10,
    density: 1.0,
    fontSans: "system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
  },
  "warm-paper": {
    preset: "warm-paper",
    colorMode: "light",
    accent: "#b45309",
    accentContrast: "#ffffff",
    background: "#faf7f2",
    surface: "#ffffff",
    text: "#1c1917",
    textMuted: "#57534e",
    border: "#e7e0d6",
    radiusPx: 8,
    density: 1.05,
    fontSans: "Georgia, \"Iowan Old Style\", \"Palatino Linotype\", serif"
  },
  verein: {
    preset: "verein",
    colorMode: "light",
    accent: "#1d4ed8",
    accentContrast: "#ffffff",
    background: "#f4f7fb",
    surface: "#ffffff",
    text: "#0f172a",
    textMuted: "#475569",
    border: "#dbe3ef",
    radiusPx: 12,
    density: 1.0,
    fontSans: "system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
  },
  "dark-studio": {
    preset: "dark-studio",
    colorMode: "dark",
    accent: "#14b8a6",
    accentContrast: "#042f2e",
    background: "#0f1419",
    surface: "#171f26",
    text: "#f1f5f9",
    textMuted: "#94a3b8",
    border: "#26323d",
    radiusPx: 10,
    density: 0.95,
    fontSans: "system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
  },
  kompakt: {
    preset: "kompakt",
    colorMode: "light",
    accent: "#0369a1",
    accentContrast: "#ffffff",
    background: "#f8fafc",
    surface: "#ffffff",
    text: "#0f172a",
    textMuted: "#475569",
    border: "#cbd5e1",
    radiusPx: 6,
    density: 0.85,
    fontSans: "system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
  }
};

function sanitizeHexColor(value: string, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim().toLowerCase() : fallback;
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = sanitizeHexColor(hex, "#0f766e").slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function computeReadableContrast(hex: string): string {
  const clean = sanitizeHexColor(hex, "#0f766e").slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const lin = [r, g, b].map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return lum > 0.42 ? "#0f172a" : "#ffffff";
}

export function normalizeThemeTokens(input: Partial<ThemeTokens> | undefined): ThemeTokens {
  const presetId: ThemePresetId =
    typeof input?.preset === "string" && Object.hasOwn(THEME_PRESETS, input.preset) ? input.preset : "clean";
  const base = THEME_PRESETS[presetId];
  const colorMode = input?.colorMode === "dark" || input?.colorMode === "light" ? input.colorMode : base.colorMode;
  const modeBase = colorMode === "dark" && base.colorMode !== "dark" ? THEME_PRESETS["dark-studio"] : base;
  const accent = sanitizeHexColor(input?.accent ?? base.accent, base.accent);
  const radius = input?.radiusPx;
  const radiusPx = typeof radius === "number" && Number.isFinite(radius)
    ? Math.min(20, Math.max(0, Math.round(radius))) : base.radiusPx;
  const densityRaw = typeof input?.density === "number" ? input.density : base.density;
  const density = Number.isFinite(densityRaw) ? Math.min(1.3, Math.max(0.75, Math.round(densityRaw * 100) / 100)) : base.density;
  const fontList = typeof input?.fontSans === "string" ? input.fontSans.trim() : "";
  const fontSans = fontList.length <= 140 && fontList.split(",").every(name =>
    /^(?:[a-zA-Z_-][a-zA-Z0-9_ -]*|"[a-zA-Z0-9_ -]+"|'[a-zA-Z0-9_ -]+')$/.test(name.trim())
  ) ? fontList : base.fontSans;

  return {
    preset: presetId,
    colorMode,
    accent,
    accentContrast: computeReadableContrast(accent),
    background: sanitizeHexColor(input?.background ?? modeBase.background, modeBase.background),
    surface: sanitizeHexColor(input?.surface ?? modeBase.surface, modeBase.surface),
    text: sanitizeHexColor(input?.text ?? modeBase.text, modeBase.text),
    textMuted: sanitizeHexColor(input?.textMuted ?? modeBase.textMuted, modeBase.textMuted),
    border: sanitizeHexColor(input?.border ?? modeBase.border, modeBase.border),
    radiusPx,
    density,
    fontSans
  };
}

export function renderThemeCss(rawTokens: ThemeTokens): string {
  const tokens = normalizeThemeTokens(rawTokens);
  const isDark = tokens.colorMode === "dark";
  const surfaceAlt = isDark ? "#1e2936" : "#f1f5f9";
  const success = isDark ? "#34d399" : "#15803d";
  const warning = isDark ? "#fbbf24" : "#b45309";
  const danger = isDark ? "#f87171" : "#b91c1c";
  const shadow = isDark
    ? "0 1px 2px rgba(0, 0, 0, 0.35), 0 8px 24px rgba(0, 0, 0, 0.28)"
    : "0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 24px rgba(15, 23, 42, 0.06)";

  return `/* ALOHA UI Kit Tokens (auto-managed by Studio Appearance or editable manually) */
/* aloha-preset: ${tokens.preset}; aloha-mode: ${tokens.colorMode}; */
:root {
  color-scheme: ${tokens.colorMode};
  --aloha-bg: ${tokens.background};
  --aloha-surface: ${tokens.surface};
  --aloha-surface-alt: ${surfaceAlt};
  --aloha-text: ${tokens.text};
  --aloha-text-muted: ${tokens.textMuted};
  --aloha-border: ${tokens.border};
  --aloha-accent: ${tokens.accent};
  --aloha-accent-contrast: ${tokens.accentContrast};
  --aloha-accent-soft: ${hexToRgba(tokens.accent, isDark ? 0.18 : 0.11)};
  --aloha-success: ${success};
  --aloha-warning: ${warning};
  --aloha-danger: ${danger};
  --aloha-radius: ${tokens.radiusPx}px;
  --aloha-density: ${tokens.density};
  --aloha-space-unit: calc(0.25rem * var(--aloha-density));
  --aloha-font-sans: ${tokens.fontSans};
  --aloha-font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --aloha-shadow: ${shadow};
}
`;
}

export function parseThemeCss(css: string): ThemeTokens {
  const pick = (name: string): string | undefined => {
    const match = css.match(new RegExp(`--aloha-${name}:\\s*([^;\\n]+);`));
    return match ? match[1].trim() : undefined;
  };
  const presetMatch = css.match(/aloha-preset:\s*([a-z0-9-]+);/i);
  const modeMatch = css.match(/aloha-mode:\s*(light|dark);/i);
  const radiusStr = pick("radius");
  const densityStr = pick("density");

  return normalizeThemeTokens({
    preset: (presetMatch?.[1] as ThemePresetId | undefined) ?? "clean",
    colorMode: (modeMatch?.[1] as "light" | "dark" | undefined) ?? "light",
    accent: pick("accent"),
    background: pick("bg"),
    surface: pick("surface"),
    text: pick("text"),
    textMuted: pick("text-muted"),
    border: pick("border"),
    radiusPx: radiusStr ? Number.parseFloat(radiusStr) : undefined,
    density: densityStr ? Number.parseFloat(densityStr) : undefined,
    fontSans: pick("font-sans")
  });
}
