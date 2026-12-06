export type ThemeName = "light" | "dark";
export type NormalizedLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal" | "unknown";

export interface ThemeTokens {
  name: ThemeName;
  color: {
    background: string;
    surface: string;
    text: string;
    textMuted: string;
    border: string;
    grid: string;
    axis: string;
    tooltipBg: string;
    tooltipText: string;
    accent: string;
    error: string;
    warning: string;
    ok: string;
    criticalPath: string;
  };
  /** Categorical, exactly 10. */
  palette: string[];
  /** Heatmap ramp, exactly 9. */
  sequential: string[];
  /** Flame diff (negative = improved). */
  diverging: { negative: string; neutral: string; positive: string };
  /** Flame palette, exactly 8. */
  flame: string[];
  levels: Record<NormalizedLevel, string>;
  font: { sans: string; mono: string; sizeBase: number; sizeSmall: number; sizeTitle: number };
  space: { gap: number; panelPadding: number };
  size: {
    pageWidth: number;
    panelHeight: number;
    statHeight: number;
    tableRowHeight: number;
    flameRowHeight: number;
    waterfallRowHeight: number;
  };
  radius: number;
}
