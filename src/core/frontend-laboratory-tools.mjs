/**
 * Discover compatible frontend tools from the current project and optional
 * runtime probes. The existing stack wins. Nothing here mandates React,
 * Tailwind, Playwright or a component library.
 */
export const FRONTEND_TOOL_SCHEMA = 'nyaninja/frontend-laboratory-tools/v1';

const PACKAGE_HINTS = Object.freeze({
  react: ['react'],
  vite: ['vite'],
  tailwind: ['tailwindcss', '@tailwindcss/vite'],
  radix: ['@radix-ui/react-dialog', '@radix-ui/react-slot', 'radix-ui'],
  shadcn: ['class-variance-authority'],
  lucide: ['lucide-react', 'lucide'],
  playwright: ['playwright', '@playwright/test'],
  axe: ['axe-core', '@axe-core/playwright'],
  lighthouse: ['lighthouse']
});

function packageNames(manifest) {
  if (!manifest || typeof manifest !== 'object') return [];
  return [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})];
}

export function discoverFrontendLaboratoryTools({ packageJson = null, runtime = {} } = {}) {
  let manifest = packageJson;
  if (typeof packageJson === 'string') {
    try { manifest = JSON.parse(packageJson); } catch { manifest = null; }
  }
  const declared = new Set(packageNames(manifest));
  const tools = {};
  for (const [name, packages] of Object.entries(PACKAGE_HINTS)) {
    const present = packages.filter(item => declared.has(item));
    const runtimeAvailable = runtime[name] === true;
    tools[name] = {
      declared: present.length > 0,
      packages: present,
      runtime: runtimeAvailable ? 'available' : runtime[name] === false ? 'unavailable' : 'unknown',
      required: false
    };
  }
  const framework = declared.has('next') ? 'next'
    : declared.has('astro') ? 'astro'
    : declared.has('svelte') ? 'svelte'
    : declared.has('vue') ? 'vue'
    : declared.has('react') ? 'react'
    : declared.size ? 'existing' : 'unknown';
  return Object.freeze({
    schema: FRONTEND_TOOL_SCHEMA,
    framework,
    tools,
    mandate: null,
    note: 'Prefer the existing project architecture. Browser Run remains the verification browser unless a declared project tool is actually available.'
  });
}
