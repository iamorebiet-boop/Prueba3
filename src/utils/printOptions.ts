export type PrintFontId = 'sans' | 'display' | 'mono' | 'serif' | 'arial';

export interface PrintFontOption {
  id: PrintFontId;
  label: string;
  description: string;
  cssFamily: string;
  previewClass: string;
}

export const PRINT_FONT_OPTIONS: readonly PrintFontOption[] = [
  {
    id: 'sans',
    label: 'Public Sans',
    description: 'Limpia y técnica para tablas',
    cssFamily: '"Public Sans", ui-sans-serif, system-ui, sans-serif',
    previewClass: 'print-font-sans',
  },
  {
    id: 'display',
    label: 'Plus Jakarta Sans',
    description: 'Moderna y geométrica',
    cssFamily: '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
    previewClass: 'print-font-display',
  },
  {
    id: 'mono',
    label: 'JetBrains Mono',
    description: 'Monoespaciada (códigos exactos)',
    cssFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
    previewClass: 'print-font-mono',
  },
  {
    id: 'arial',
    label: 'Arial / Helvética',
    description: 'Estándar clásico de oficina',
    cssFamily: 'Arial, Helvetica, sans-serif',
    previewClass: 'print-font-arial',
  },
  {
    id: 'serif',
    label: 'Georgia / Serif',
    description: 'Editorial clásica con remates',
    cssFamily: 'Georgia, "Times New Roman", Times, serif',
    previewClass: 'print-font-serif',
  },
] as const;

export interface PrintStyleOptions {
  fontId: PrintFontId;
  fontSizePt: number;
  cellHeightPx: number;
  roomColWidthPx: number;
}

export const DEFAULT_PRINT_STYLE_OPTIONS: PrintStyleOptions = {
  fontId: 'sans',
  fontSizePt: 9.5,
  cellHeightPx: 22,
  roomColWidthPx: 140,
};

const STORAGE_KEY = 'ing306_edifp_print_style_v1';

export function getFontOption(fontId: PrintFontId): PrintFontOption {
  return (
    PRINT_FONT_OPTIONS.find((f) => f.id === fontId) ?? PRINT_FONT_OPTIONS[0]
  );
}

export function loadPrintStyleOptions(): PrintStyleOptions {
  if (typeof window === 'undefined') return DEFAULT_PRINT_STYLE_OPTIONS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PRINT_STYLE_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<PrintStyleOptions>;
    const validFont = PRINT_FONT_OPTIONS.some((f) => f.id === parsed.fontId)
      ? (parsed.fontId as PrintFontId)
      : DEFAULT_PRINT_STYLE_OPTIONS.fontId;
    const fontSizePt =
      typeof parsed.fontSizePt === 'number' &&
      parsed.fontSizePt >= 7 &&
      parsed.fontSizePt <= 14
        ? parsed.fontSizePt
        : DEFAULT_PRINT_STYLE_OPTIONS.fontSizePt;
    const cellHeightPx =
      typeof parsed.cellHeightPx === 'number' &&
      parsed.cellHeightPx >= 14 &&
      parsed.cellHeightPx <= 44
        ? parsed.cellHeightPx
        : DEFAULT_PRINT_STYLE_OPTIONS.cellHeightPx;
    const roomColWidthPx =
      typeof parsed.roomColWidthPx === 'number' &&
      parsed.roomColWidthPx >= 90 &&
      parsed.roomColWidthPx <= 220
        ? parsed.roomColWidthPx
        : DEFAULT_PRINT_STYLE_OPTIONS.roomColWidthPx;
    return {
      fontId: validFont,
      fontSizePt,
      cellHeightPx,
      roomColWidthPx,
    };
  } catch {
    return DEFAULT_PRINT_STYLE_OPTIONS;
  }
}

export function savePrintStyleOptions(options: PrintStyleOptions): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function applyPrintCssVariables(options: PrintStyleOptions): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const fontOpt = getFontOption(options.fontId);

  const timeSizePt = Math.max(
    6.5,
    Number((options.fontSizePt - 1).toFixed(1))
  );
  const titleSizePt = Number((options.fontSizePt + 3).toFixed(1));
  const subtitleSizePt = Math.max(
    7.5,
    Number((options.fontSizePt - 0.5).toFixed(1))
  );
  const detailSizePt = Math.max(
    7.5,
    Number((options.fontSizePt - 0.5).toFixed(1))
  );
  const wideColWidthPx = Math.min(
    260,
    Math.max(165, options.roomColWidthPx + 45)
  );

  root.style.setProperty('--print-font-family', fontOpt.cssFamily);
  root.style.setProperty('--print-font-size', `${options.fontSizePt}pt`);
  root.style.setProperty('--print-time-size', `${timeSizePt}pt`);
  root.style.setProperty('--print-title-size', `${titleSizePt}pt`);
  root.style.setProperty('--print-subtitle-size', `${subtitleSizePt}pt`);
  root.style.setProperty('--print-detail-size', `${detailSizePt}pt`);
  root.style.setProperty('--print-cell-height', `${options.cellHeightPx}px`);
  root.style.setProperty(
    '--print-room-col-width',
    `${options.roomColWidthPx}px`
  );
  root.style.setProperty(
    '--print-room-col-wide-width',
    `${wideColWidthPx}px`
  );
}
