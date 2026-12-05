import { isSensitiveProjectPath, normalizeProjectPath } from './write-scope.mjs';
export const PROJECT_WORKSPACE_ROOTS = Object.freeze(["src","public","assets","app","pages","components","lib","scripts","docs","config","tools","types","server","functions","styles","data","content","game","static","fonts","models","audio","worlds","levels","scenes","shaders","materials","prefabs","ui","plugins","examples","test","tests","__tests__","e2e"]);
export const PROJECT_WORKSPACE_ROOT_FILES = Object.freeze(["index.html","game.json","package.json","README.md","tsconfig.json","jsconfig.json","vite.config.js","vite.config.mjs","vite.config.ts","next.config.js","next.config.mjs","next.config.ts","eslint.config.js","eslint.config.mjs","postcss.config.js","tailwind.config.js","biome.json","astro.config.mjs","svelte.config.js","vitest.config.js","vitest.config.ts","playwright.config.js","style.css","game.js","snake.js"]);

export function isProjectWorkspacePath(value) {
  let normalized;
  try { normalized = normalizeProjectPath(value); } catch { return false; }
  const parts = normalized.split('/');
  if (parts.some(part => part.startsWith('.'))) return false;
  if (isSensitiveProjectPath(normalized)) return false;
  const root = parts[0];
  return parts.length === 1
    ? PROJECT_WORKSPACE_ROOT_FILES.includes(root)
    : PROJECT_WORKSPACE_ROOTS.includes(root);
}
