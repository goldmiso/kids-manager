// 로고 색상 기반 9종 테마

export interface Theme {
  id: string;
  name: string;
  primary: string;
  accent: string;
  soft: string;
}

export const THEMES: Theme[] = [
  { id: "sunshine", name: "햇살 노랑", primary: "#d99a00", accent: "#ffcf3f", soft: "#fff7da" },
  { id: "tangerine", name: "귤빛 주황", primary: "#e0661b", accent: "#ff9a52", soft: "#fff0e4" },
  { id: "strawberry", name: "딸기 빨강", primary: "#d23c4b", accent: "#ff7a86", soft: "#ffe9eb" },
  { id: "blossom", name: "벚꽃 분홍", primary: "#c94f8a", accent: "#ff9cc9", soft: "#ffedf6" },
  { id: "grape", name: "포도 보라", primary: "#7a4fc4", accent: "#b292ff", soft: "#f2ecff" },
  { id: "ocean", name: "바다 파랑", primary: "#2167c6", accent: "#5fa2ff", soft: "#e8f1ff" },
  { id: "sky", name: "하늘 청록", primary: "#0f8fa6", accent: "#4fd0e3", soft: "#e2f7fa" },
  { id: "forest", name: "숲속 초록", primary: "#2f8a4c", accent: "#6cc787", soft: "#e8f6ec" },
  { id: "cocoa", name: "코코아 갈색", primary: "#8a5a3b", accent: "#c79a74", soft: "#f6eee8" },
];

export const DEFAULT_THEME = THEMES[5];

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]: [number, number, number]): string {
  return "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

export function rgbToHsl([r, g, b]: [number, number, number]): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return [h, s, l];
}

/** 추출 색상과 가장 가까운 테마 (채도 낮고 어두운 갈색 계열은 cocoa) */
export function pickThemeForColor(hex: string): Theme {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  if (s < 0.12) return DEFAULT_THEME;
  if (h >= 10 && h <= 45 && l < 0.4) return THEMES.find((t) => t.id === "cocoa")!;
  let best = DEFAULT_THEME;
  let bestDist = Infinity;
  for (const t of THEMES) {
    if (t.id === "cocoa") continue;
    const [th] = rgbToHsl(hexToRgb(t.primary));
    const d = Math.min(Math.abs(th - h), 360 - Math.abs(th - h));
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}

export function getTheme(id: string | undefined | null): Theme {
  return THEMES.find((t) => t.id === id) ?? DEFAULT_THEME;
}
