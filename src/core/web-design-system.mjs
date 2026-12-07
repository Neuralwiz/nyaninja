/**
 * NyaUI: the design foundation NyaNinja puts under every website and web app it builds.
 *
 * Premium products (Sovereign, Frank Studio's floor) do not look good because of a template;
 * they look good because of a system: one set of tokens, a real type pairing, a spacing rhythm,
 * one motion curve, components with variants, mobile-first touch sizes and contrast that holds.
 * This module turns a design *direction* (mode, accent, type pairing, radius, density, motion)
 * into that system and scaffolds a React 19 + Vite + TypeScript + Tailwind 4 project on it.
 * Directions are starting points; every value can be overridden. Pages are the model's work.
 *
 * Pure: no DOM, no network. Colour work is in OKLCH; every text colour is contrast-checked
 * against the surfaces it sits on and nudged until it passes WCAG AA (body) / AAA (ink).
 */

// ---------- colour ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) throw new Error('WEB_DESIGN_COLOR_INVALID');
  const n = parseInt(m[1], 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const toLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
export function rgbToOklch([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map(toLinear);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.sqrt(A * A + B * B);
  let H = (Math.atan2(B, A) * 180) / Math.PI; if (H < 0) H += 360;
  return { l: L, c: C, h: H };
}
export function oklchToRgb({ l, c, h }) {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_, -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_, -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_];
  return rgb.map(v => clamp(fromLinear(clamp(v, 0, 1)), 0, 1));
}
/** Reduce chroma until the colour fits sRGB, so the CSS value and the contrast check agree. */
function inGamut({ l, c, h }) {
  let cc = c;
  for (let i = 0; i < 30; i++) {
    const a = cc * Math.cos((h * Math.PI) / 180), b = cc * Math.sin((h * Math.PI) / 180);
    const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_, -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_, -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_];
    if (rgb.every(v => v >= -0.0005 && v <= 1.0005)) break;
    cc *= 0.9;
  }
  return { l: clamp(l, 0, 1), c: cc, h };
}
export function luminance(rgb) { const [r, g, b] = rgb.map(toLinear); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
export function contrast(a, b) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
const css = ({ l, c, h }) => 'oklch(' + (Math.round(l * 1000) / 10) + '% ' + (Math.round(c * 1000) / 1000) + ' ' + (Math.round(h * 10) / 10) + ')';
const hex = rgb => '#' + rgb.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

/** Move a colour's lightness away from the background until it reaches the target contrast. */
function ensureContrast(color, bgRgb, target, direction) {
  let cur = inGamut(color);
  for (let i = 0; i < 60 && contrast(oklchToRgb(cur), bgRgb) < target; i++) cur = inGamut({ ...cur, l: clamp(cur.l + direction * 0.01, 0, 1) });
  return cur;
}

// ---------- directions ----------
export const FONT_PAIRS = Object.freeze({
  grotesk: { display: 'Space Grotesk Variable', body: 'Inter Variable', packages: ['@fontsource-variable/space-grotesk', '@fontsource-variable/inter'], displayTracking: '-0.02em' },
  geist: { display: 'Geist Variable', body: 'Geist Variable', packages: ['@fontsource-variable/geist'], displayTracking: '-0.035em' },
  editorial: { display: 'Fraunces Variable', body: 'Inter Variable', packages: ['@fontsource-variable/fraunces', '@fontsource-variable/inter'], displayTracking: '-0.02em' },
  luxury: { display: 'Playfair Display Variable', body: 'Manrope Variable', packages: ['@fontsource-variable/playfair-display', '@fontsource-variable/manrope'], displayTracking: '-0.01em' },
  friendly: { display: 'Outfit Variable', body: 'DM Sans Variable', packages: ['@fontsource-variable/outfit', '@fontsource-variable/dm-sans'], displayTracking: '-0.025em' },
  clean: { display: 'Inter Variable', body: 'Inter Variable', packages: ['@fontsource-variable/inter'], displayTracking: '-0.03em' },
  humanist: { display: 'Manrope Variable', body: 'Manrope Variable', packages: ['@fontsource-variable/manrope'], displayTracking: '-0.025em' }
});
const RADII = { sharp: [3, 4, 6, 10], soft: [6, 10, 14, 20], round: [10, 16, 22, 32] };
const DENSITY = { compact: 0.235, comfortable: 0.25, airy: 0.27 };
const MOTION = { calm: { ease: 'cubic-bezier(0.22, 1, 0.36, 1)', fast: '160ms', base: '260ms', slow: '520ms' }, lively: { ease: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fast: '140ms', base: '220ms', slow: '440ms' } };

/** Named starting points. Every field can be overridden by the caller. */
export const DESIGN_DIRECTIONS = Object.freeze({
  'dark-premium': { mode: 'dark', accent: '#ff5500', fonts: 'grotesk', radius: 'sharp', density: 'comfortable', motion: 'calm' },
  'light-editorial': { mode: 'light', accent: '#b4532a', fonts: 'editorial', radius: 'soft', density: 'airy', motion: 'calm' },
  'clean-saas': { mode: 'light', accent: '#4f46e5', fonts: 'geist', radius: 'soft', density: 'comfortable', motion: 'calm' },
  'neon-night': { mode: 'dark', accent: '#22d3ee', fonts: 'geist', radius: 'round', density: 'comfortable', motion: 'lively' },
  luxury: { mode: 'dark', accent: '#c9a24a', fonts: 'luxury', radius: 'sharp', density: 'airy', motion: 'calm' },
  playful: { mode: 'light', accent: '#ff4d8d', fonts: 'friendly', radius: 'round', density: 'comfortable', motion: 'lively' },
  'warm-studio': { mode: 'dark', accent: '#e2a07c', fonts: 'humanist', radius: 'soft', density: 'comfortable', motion: 'calm' }
});

export function resolveDirection(input = {}) {
  const base = DESIGN_DIRECTIONS[input.preset] ?? DESIGN_DIRECTIONS['clean-saas'];
  const d = { ...base, ...Object.fromEntries(Object.entries(input).filter(([k, v]) => v != null && k !== 'preset')) };
  if (!['dark', 'light'].includes(d.mode)) throw new Error('WEB_DESIGN_MODE_INVALID');
  hexToRgb(d.accent);
  if (!FONT_PAIRS[d.fonts]) throw new Error('WEB_DESIGN_FONTS_INVALID');
  if (!RADII[d.radius]) throw new Error('WEB_DESIGN_RADIUS_INVALID');
  if (!DENSITY[d.density]) throw new Error('WEB_DESIGN_DENSITY_INVALID');
  if (!MOTION[d.motion]) throw new Error('WEB_DESIGN_MOTION_INVALID');
  return { preset: DESIGN_DIRECTIONS[input.preset] ? input.preset : null, ...d };
}

/**
 * Tokens for a direction: surfaces tinted with the accent hue, ink colours contrast-checked
 * against every surface they sit on, an accent that works as a button fill with readable text.
 */
export function createDesignTokens(input = {}) {
  const d = resolveDirection(input);
  const accent = inGamut(rgbToOklch(hexToRgb(d.accent)));
  const h = accent.h, tint = Math.min(0.02, accent.c * 0.12);
  const dark = d.mode === 'dark';
  const surf = dark
    ? { canvas: { l: 0.145, c: tint * 0.8, h }, surface: { l: 0.185, c: tint, h }, raised: { l: 0.225, c: tint, h }, sunken: { l: 0.12, c: tint * 0.6, h } }
    : { canvas: { l: 0.985, c: tint * 0.35, h }, surface: { l: 1, c: 0, h }, raised: { l: 0.965, c: tint * 0.6, h }, sunken: { l: 0.945, c: tint * 0.8, h } };
  for (const k of Object.keys(surf)) surf[k] = inGamut(surf[k]);
  const hardest = (dark ? [surf.raised, surf.surface, surf.canvas] : [surf.sunken, surf.raised, surf.canvas]).map(oklchToRgb);
  const towards = dark ? 1 : -1;
  const fit = (color, target) => hardest.reduce((cur, bg) => ensureContrast(cur, bg, target, towards), color);
  const ink = fit({ l: dark ? 0.94 : 0.2, c: tint * 0.6, h }, 7);
  const inkMuted = fit({ l: dark ? 0.76 : 0.42, c: tint, h }, 4.6);
  const inkSubtle = fit({ l: dark ? 0.62 : 0.55, c: tint, h }, 3.1); // for large text, icons and hints only
  // Accent as a fill: keep its character, choose white or near-black text, then nudge the fill until the pair passes AA.
  let fill = accent;
  const darkText = inGamut({ l: 0.18, c: tint, h }), lightText = { l: 1, c: 0, h };
  let onAccent = contrast(oklchToRgb(fill), oklchToRgb(darkText)) >= contrast(oklchToRgb(fill), [1, 1, 1]) ? darkText : lightText;
  fill = ensureContrast(fill, oklchToRgb(onAccent), 4.5, onAccent === lightText ? -1 : 1);
  const accentStrong = inGamut({ ...fill, l: clamp(fill.l + (onAccent === lightText ? -0.06 : 0.06), 0, 1) });
  // Accent used as text (links, eyebrows) must read on the canvas.
  const accentText = fit({ ...accent }, 4.6);
  const line = inGamut({ l: dark ? 0.3 : 0.89, c: tint, h }), lineStrong = inGamut({ l: dark ? 0.38 : 0.82, c: tint, h });
  const fonts = FONT_PAIRS[d.fonts], radii = RADII[d.radius], motion = MOTION[d.motion];
  const colors = {
    canvas: surf.canvas, surface: surf.surface, raised: surf.raised, sunken: surf.sunken,
    line, 'line-strong': lineStrong, ink, 'ink-muted': inkMuted, 'ink-subtle': inkSubtle,
    accent: fill, 'accent-strong': accentStrong, 'on-accent': onAccent, 'accent-text': accentText,
    success: fit({ l: dark ? 0.78 : 0.5, c: 0.15, h: 150 }, 4.5), warning: fit({ l: dark ? 0.82 : 0.55, c: 0.14, h: 75 }, 4.5), danger: fit({ l: dark ? 0.72 : 0.52, c: 0.17, h: 25 }, 4.5)
  };
  const checks = {
    inkOnCanvas: contrast(oklchToRgb(ink), oklchToRgb(surf.canvas)), mutedOnSurface: contrast(oklchToRgb(inkMuted), oklchToRgb(surf.surface)),
    onAccent: contrast(oklchToRgb(onAccent), oklchToRgb(fill)), accentTextOnCanvas: contrast(oklchToRgb(accentText), oklchToRgb(surf.canvas))
  };
  return {
    direction: d, colors: Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, css(v)])),
    hex: Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, hex(oklchToRgb(v))])),
    checks: Object.fromEntries(Object.entries(checks).map(([k, v]) => [k, Math.round(v * 100) / 100])),
    fonts, radii, motion, spacing: DENSITY[d.density], themeColor: hex(oklchToRgb(surf.canvas))
  };
}

/** The Tailwind 4 stylesheet: imports, @theme tokens, base layer, focus, selection, reduced motion. */
export function designStylesheet(tokens) {
  const t = tokens, f = t.fonts;
  const colorLines = Object.entries(t.colors).map(([k, v]) => '  --color-' + k + ': ' + v + ';').join('\n');
  return `@import "tailwindcss";
${f.packages.map(p => '@import "' + p + '";').join('\n')}

/* NyaUI tokens — ${t.direction.preset ?? 'custom'} · ${t.direction.mode} · accent ${t.direction.accent} · ${t.direction.fonts}.
   Change the design here, not in components. Utilities: bg-canvas, bg-surface, bg-raised, text-ink,
   text-ink-muted, border-line, bg-accent, text-on-accent, text-accent-text, rounded-card, shadow-lift … */
@theme {
${colorLines}
  --font-display: "${f.display}", ui-sans-serif, system-ui, sans-serif;
  --font-sans: "${f.body}", ui-sans-serif, system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace;
  --spacing: ${t.spacing}rem;
  --radius-control: ${t.radii[0]}px;
  --radius-field: ${t.radii[1]}px;
  --radius-card: ${t.radii[2]}px;
  --radius-panel: ${t.radii[3]}px;
  --shadow-soft: 0 1px 2px oklch(0% 0 0 / ${t.direction.mode === 'dark' ? 0.4 : 0.06}), 0 8px 24px -12px oklch(0% 0 0 / ${t.direction.mode === 'dark' ? 0.55 : 0.12});
  --shadow-lift: 0 2px 4px oklch(0% 0 0 / ${t.direction.mode === 'dark' ? 0.35 : 0.05}), 0 24px 48px -24px oklch(0% 0 0 / ${t.direction.mode === 'dark' ? 0.7 : 0.22});
  --shadow-accent: 0 10px 28px -12px ${t.colors.accent.replace(')', ' / 0.65)')};
  --ease-out: ${t.motion.ease};
  --duration-fast: ${t.motion.fast};
  --duration-base: ${t.motion.base};
  --duration-slow: ${t.motion.slow};
  --tracking-display: ${f.displayTracking};
  --animate-rise: rise var(--duration-slow) var(--ease-out) both;
  @keyframes rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
  /* Sections only move, never fade: text stays fully readable in screenshots and before scrolling. */
  @keyframes drift { from { transform: translateY(28px) scale(0.985); } to { transform: none; } }
}

@layer base {
  html { color-scheme: ${t.direction.mode}; -webkit-text-size-adjust: 100%; text-rendering: optimizeLegibility; scroll-behavior: smooth; }
  body { @apply bg-canvas text-ink font-sans antialiased; font-size: 1rem; line-height: 1.6; min-height: 100dvh; }
  h1, h2, h3, h4 { @apply font-display text-ink; letter-spacing: var(--tracking-display); line-height: 1.08; text-wrap: balance; }
  p { text-wrap: pretty; }
  a { color: inherit; text-decoration: none; }
  ::selection { background: ${t.colors.accent.replace(')', ' / 0.3)')}; color: var(--color-ink); }
  :focus-visible { outline: 2px solid var(--color-accent-text); outline-offset: 3px; border-radius: 4px; }
  img, video { max-width: 100%; height: auto; }
  button, [role="button"] { cursor: pointer; -webkit-tap-highlight-color: transparent; }
}

@utility container-page { width: 100%; max-width: 76rem; margin-inline: auto; padding-inline: clamp(1.25rem, 4vw, 2.5rem); }
@utility measure { max-width: 66ch; }
/* Scroll reveal as progressive enhancement: content is always visible; browsers with scroll-driven
   animations fade it up as it enters. No JavaScript, nothing hidden from crawlers, screenshots or readers. */
@utility reveal {
  @supports (animation-timeline: view()) {
    animation: drift linear both;
    animation-timeline: view();
    animation-range: entry 0% cover 22%;
  }
}
@utility glass { background: color-mix(in oklch, var(--color-surface) 72%, transparent); backdrop-filter: saturate(1.4) blur(14px); -webkit-backdrop-filter: saturate(1.4) blur(14px); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; transition-duration: 1ms !important; scroll-behavior: auto !important; }
}
`;
}

// ---------- scaffold ----------
const VERSIONS = Object.freeze({
  react: '^19.3.1', 'react-dom': '^19.3.1', clsx: '^2.1.1', 'tailwind-merge': '^3.7.3',
  vite: '^8.4.1', '@vitejs/plugin-react': '^6.3.1', tailwindcss: '^4.3.5', '@tailwindcss/vite': '^4.3.5',
  typescript: '~5.9.3', '@types/react': '^19.3.3', '@types/react-dom': '^19.3.0', fontsource: '^5.3.1'
});
const slug = s => String(s || 'app').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'app';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const jsx = s => JSON.stringify(String(s));

/**
 * scaffoldWebApp({ name, tagline, description, lang, direction }) → { files: [{ path, content }], tokens }.
 * A runnable React 19 + Vite + TS + Tailwind 4 app on NyaUI: tokens, components, a first page
 * built from the real name and tagline, and DESIGN.md describing the system for later edits.
 */
export function scaffoldWebApp({ name, tagline = '', description = '', lang = 'sv', direction = {} } = {}) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('WEB_SCAFFOLD_NAME_REQUIRED');
  const tokens = createDesignTokens(direction);
  const f = tokens.fonts;
  const deps = { react: VERSIONS.react, 'react-dom': VERSIONS['react-dom'], clsx: VERSIONS.clsx, 'tailwind-merge': VERSIONS['tailwind-merge'], ...Object.fromEntries(f.packages.map(p => [p, VERSIONS.fontsource])) };
  const files = [];
  const add = (path, content) => files.push({ path, content });
  add('package.json', JSON.stringify({
    name: slug(name), private: true, version: '0.1.0', type: 'module',
    scripts: { dev: 'vite', build: 'vite build', typecheck: 'tsc --noEmit', preview: 'vite preview' },
    dependencies: deps,
    devDependencies: { vite: VERSIONS.vite, '@vitejs/plugin-react': VERSIONS['@vitejs/plugin-react'], tailwindcss: VERSIONS.tailwindcss, '@tailwindcss/vite': VERSIONS['@tailwindcss/vite'], typescript: VERSIONS.typescript, '@types/react': VERSIONS['@types/react'], '@types/react-dom': VERSIONS['@types/react-dom'] }
  }, null, 2) + '\n');
  add('vite.config.ts', `import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { target: 'es2022', cssMinify: true, assetsInlineLimit: 4096 }
})
`);
  add('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', lib: ['ES2022', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'bundler', jsx: 'react-jsx', strict: true, noUnusedLocals: true, noUnusedParameters: true, noFallthroughCasesInSwitch: true, skipLibCheck: true, isolatedModules: true, noEmit: true, types: ['vite/client'], baseUrl: '.', paths: { '@/*': ['src/*'] } },
    include: ['src']
  }, null, 2) + '\n');
  add('index.html', `<!doctype html>
<html lang="${esc(lang)}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="${tokens.themeColor}" />
    <meta name="description" content="${esc(description || tagline || name)}" />
    <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
    <title>${esc(name)}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`);
  add('public/favicon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="${Math.min(10, tokens.radii[1])}" fill="${tokens.hex.accent}"/><text x="16" y="21.5" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="15" fill="${tokens.hex['on-accent']}">${esc(name.trim()[0].toUpperCase())}</text></svg>
`);
  add('src/styles/index.css', designStylesheet(tokens));
  add('src/main.tsx', `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/styles/index.css'
import App from '@/App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
`);
  add('src/lib/cn.ts', `import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Merge class names; later Tailwind utilities win over earlier ones. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
`);
  add('src/components/ui/Button.tsx', `import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'

type Variant = 'primary' | 'secondary' | 'ghost' | 'link'
type Size = 'sm' | 'md' | 'lg'
const base = 'inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-control font-semibold transition-[background-color,border-color,color,box-shadow,transform] duration-(--duration-fast) ease-(--ease-out) active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50'
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent shadow-accent hover:bg-accent-strong',
  secondary: 'border border-line-strong bg-raised text-ink hover:border-accent-text/50 hover:bg-surface',
  ghost: 'text-ink-muted hover:bg-raised hover:text-ink',
  link: 'text-accent-text underline-offset-4 hover:underline',
}
const sizes: Record<Size, string> = { sm: 'min-h-11 px-4 text-sm', md: 'min-h-12 px-5 text-[0.95rem]', lg: 'min-h-14 px-7 text-base' }

type Common = { variant?: Variant; size?: Size; className?: string; children: ReactNode }
type AsButton = Common & ButtonHTMLAttributes<HTMLButtonElement> & { href?: undefined }
type AsLink = Common & AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }

/** One button for actions and links. Every size is at least 44 px tall for touch. */
export function Button(props: AsButton | AsLink) {
  const { variant = 'primary', size = 'md', className, children, ...rest } = props
  const classes = cn(base, variants[variant], variant !== 'link' && sizes[size], className)
  if (typeof (rest as AsLink).href === 'string') return <a className={classes} {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)}>{children}</a>
  const { type = 'button', ...buttonRest } = rest as ButtonHTMLAttributes<HTMLButtonElement>
  return <button type={type} className={classes} {...buttonRest}>{children}</button>
}
`);
  add('src/components/ui/Card.tsx', `import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export function Card({ className, interactive = false, ...rest }: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-card border border-line bg-surface p-6 shadow-soft sm:p-7',
        interactive && 'transition-[transform,border-color,box-shadow] duration-(--duration-base) ease-(--ease-out) hover:-translate-y-0.5 hover:border-line-strong hover:shadow-lift',
        className,
      )}
      {...rest}
    />
  )
}
`);
  add('src/components/ui/Badge.tsx', `import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export function Badge({ className, tone = 'neutral', ...rest }: HTMLAttributes<HTMLSpanElement> & { tone?: 'neutral' | 'accent' | 'success' }) {
  const tones = { neutral: 'border-line-strong text-ink-muted', accent: 'border-accent-text/40 text-accent-text bg-accent/10', success: 'border-success/40 text-success bg-success/10' }
  return <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tracking-wide', tones[tone], className)} {...rest} />
}
`);
  add('src/components/ui/Section.tsx', `import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'
/** A page section on the shared rhythm: generous vertical space, page container, optional heading block. */
export function Section({ id, eyebrow, title, lead, children, className, ...rest }: HTMLAttributes<HTMLElement> & { eyebrow?: string; title?: ReactNode; lead?: ReactNode }) {
  return (
    <section id={id} className={cn('py-20 sm:py-28', className)} {...rest}>
      <div className="container-page reveal">
        {(eyebrow || title || lead) && (
          <header className="mb-12 max-w-2xl sm:mb-16">
            {eyebrow && <p className="mb-4 text-xs font-semibold uppercase tracking-[0.18em] text-accent-text">{eyebrow}</p>}
            {title && <h2 className="text-3xl font-semibold sm:text-5xl">{title}</h2>}
            {lead && <p className="measure mt-5 text-lg text-ink-muted">{lead}</p>}
          </header>
        )}
        {children}
      </div>
    </section>
  )
}
`);
  add('src/components/ui/Field.tsx', `import type { InputHTMLAttributes } from 'react'
import { useId } from 'react'
import { cn } from '@/lib/cn'

export function Field({ label, hint, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const id = useId()
  return (
    <label htmlFor={id} className="grid gap-2 text-sm font-medium text-ink">
      {label}
      <input id={id} className={cn('min-h-12 rounded-field border border-line-strong bg-sunken px-4 text-base text-ink placeholder:text-ink-subtle transition-colors duration-(--duration-fast) focus:border-accent-text focus:outline-none', className)} {...rest} />
      {hint && <span className="text-xs font-normal text-ink-muted">{hint}</span>}
    </label>
  )
}
`);
  add('src/components/ui/Sheet.tsx', `import { useEffect, useRef, type ReactNode } from 'react'

/** Native dialog: a bottom sheet on phones, a centred panel on larger screens. Escape and backdrop close it. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={e => { if (e.target === ref.current) onClose() }}
      aria-label={title}
      className="m-0 mt-auto w-full max-w-none rounded-t-panel border border-line bg-surface p-0 text-ink shadow-lift backdrop:bg-black/50 backdrop:backdrop-blur-sm sm:m-auto sm:max-w-lg sm:rounded-panel"
    >
      <div className="max-h-[85dvh] overflow-y-auto p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto mb-5 h-1 w-10 rounded-full bg-line-strong sm:hidden" />
        {children}
      </div>
    </dialog>
  )
}
`);
  add('src/components/ui/Nav.tsx', `import { useState } from 'react'
import { Button } from './Button'
import { Sheet } from './Sheet'

export type NavLink = { label: string; href: string }

/** Sticky glass navigation; on phones the links move into a bottom sheet. */
export function Nav({ brand, links, cta }: { brand: string; links: NavLink[]; cta?: NavLink }) {
  const [open, setOpen] = useState(false)
  return (
    <header className="glass sticky top-0 z-40 border-b border-line">
      <nav className="container-page flex h-16 items-center justify-between gap-6" aria-label="Huvudmeny">
        <a href="#top" className="inline-flex min-h-11 items-center font-display text-lg font-semibold tracking-tight text-ink">{brand}</a>
        <div className="hidden items-center gap-1 md:flex">
          {links.map(l => <a key={l.href} href={l.href} className="inline-flex min-h-11 items-center rounded-control px-3 text-sm font-medium text-ink-muted transition-colors hover:text-ink">{l.label}</a>)}
          {cta && <Button href={cta.href} size="sm" className="ml-3">{cta.label}</Button>}
        </div>
        <Button variant="ghost" size="sm" className="md:hidden" aria-expanded={open} onClick={() => setOpen(true)}>Meny</Button>
      </nav>
      <Sheet open={open} onClose={() => setOpen(false)} title="Meny">
        <div className="grid gap-1">
          {links.map(l => <a key={l.href} href={l.href} onClick={() => setOpen(false)} className="flex min-h-12 items-center rounded-field px-4 text-lg font-medium text-ink hover:bg-raised">{l.label}</a>)}
          {cta && <Button href={cta.href} size="lg" className="mt-4 w-full" onClick={() => setOpen(false)}>{cta.label}</Button>}
        </div>
      </Sheet>
    </header>
  )
}
`);
  add('src/components/ui/index.ts', `export { Button } from './Button'
export { Card } from './Card'
export { Badge } from './Badge'
export { Section } from './Section'
export { Field } from './Field'
export { Sheet } from './Sheet'
export { Nav, type NavLink } from './Nav'
`);
  add('src/App.tsx', `import { Badge, Button, Card, Nav, Section } from '@/components/ui'

// First page on the NyaUI system. Replace the section content with the real product: every
// heading, sentence and number here should be true for ${name.replace(/\*\//g, '')}.
export default function App() {
  return (
    <div id="top" className="min-h-dvh">
      <Nav brand={${jsx(name)}} links={[{ label: 'Översikt', href: '#overview' }, { label: 'Kontakt', href: '#contact' }]} cta={{ label: 'Kom igång', href: '#contact' }} />
      <main>
        <section className="relative overflow-hidden">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-[-20%] h-[70vh] bg-[radial-gradient(60%_50%_at_50%_0%,var(--color-accent)_0%,transparent_70%)] opacity-25" />
          <div className="container-page relative grid min-h-[78dvh] content-center gap-8 py-24 animate-rise">
            <Badge tone="accent" className="w-fit">{${jsx(name)}}</Badge>
            <h1 className="max-w-4xl text-5xl font-semibold sm:text-7xl">{${jsx(tagline || name)}}</h1>
            ${description ? `<p className="measure text-lg text-ink-muted sm:text-xl">{${jsx(description)}}</p>` : ''}
            <div className="flex flex-wrap gap-3">
              <Button href="#contact" size="lg">Kom igång</Button>
              <Button href="#overview" size="lg" variant="secondary">Läs mer</Button>
            </div>
          </div>
        </section>
        <Section id="overview" eyebrow="Översikt" title={${jsx(name)}}>
          <div className="grid gap-5 md:grid-cols-3">
            <Card interactive><h3 className="text-xl font-semibold">Första delen</h3><p className="mt-3 text-ink-muted">Skriv vad den här delen gör för besökaren.</p></Card>
            <Card interactive><h3 className="text-xl font-semibold">Andra delen</h3><p className="mt-3 text-ink-muted">Konkreta fördelar, inga utfyllnadsord.</p></Card>
            <Card interactive><h3 className="text-xl font-semibold">Tredje delen</h3><p className="mt-3 text-ink-muted">Visa med siffror eller exempel.</p></Card>
          </div>
        </Section>
      </main>
      <footer id="contact" className="border-t border-line py-12">
        <div className="container-page flex flex-col justify-between gap-4 text-sm text-ink-muted sm:flex-row">
          <span>© {new Date().getFullYear()} {${jsx(name)}}</span>
          <a href="#top" className="inline-flex min-h-11 items-center hover:text-ink">Till toppen ↑</a>
        </div>
      </footer>
    </div>
  )
}
`);
  add('DESIGN.md', `# ${name} — design system (NyaUI)

Direction: **${tokens.direction.preset ?? 'custom'}** · ${tokens.direction.mode} · accent \`${tokens.direction.accent}\` · type **${f.display} / ${f.body}** · radius ${tokens.direction.radius} · density ${tokens.direction.density} · motion ${tokens.direction.motion}.

All design lives in \`src/styles/index.css\` (\`@theme\`). Components never hard-code colours, fonts, radii or durations.

| Token | Use |
|---|---|
| \`canvas\` / \`surface\` / \`raised\` / \`sunken\` | page, cards, hover/raised, inputs |
| \`ink\` / \`ink-muted\` / \`ink-subtle\` | text: primary (≥7:1), secondary (≥4.5:1), hints/icons/large text only (≥3:1) |
| \`accent\` + \`on-accent\` | primary fills and their text (≥4.5:1) |
| \`accent-text\` | accent as text on the canvas: links, eyebrows (≥4.5:1) |
| \`line\` / \`line-strong\` | borders and dividers |
| \`rounded-control/field/card/panel\` | buttons, inputs, cards, sheets |
| \`shadow-soft/lift/accent\` | resting cards, hovered/lifted, primary buttons |
| \`ease-(--ease-out)\`, \`duration-(--duration-*)\` | the one motion curve and three speeds |

Measured contrast: ink on canvas ${tokens.checks.inkOnCanvas}:1 · muted on surface ${tokens.checks.mutedOnSurface}:1 · on-accent ${tokens.checks.onAccent}:1 · accent text ${tokens.checks.accentTextOnCanvas}:1.

Rules that keep it premium:
- One accent. Everything else is ink on surfaces.
- Type: display font for headings only; body 16–18 px; lines ≤ 66ch (\`measure\`); two font families at most.
- Rhythm: sections \`py-20 sm:py-28\`, cards \`p-6 sm:p-7\`, gaps on the 4-step scale.
- Touch: every control ≥ 44 px (\`Button\` sizes already are). Phones get bottom sheets, not dropdowns.
- Motion: \`animate-rise\` for first paint, \`reveal\` for sections (CSS scroll-driven, content never hidden), the shared curve; nothing loops forever; reduced motion is honoured.
- Real content: no lorem ipsum, no "your text here", no fake logos or testimonials.
`);
  return { files, tokens };
}
