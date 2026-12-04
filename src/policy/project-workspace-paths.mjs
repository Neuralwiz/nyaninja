import { authorizeWrite, WRITE_POLICY_SCHEMA } from './write-scope.mjs';
export const PROJECT_WORKSPACE_ROOTS = Object.freeze(["src","public","assets","app","pages","components","lib","scripts","docs","config","tools","types","server","functions","styles","data","content","game","static","fonts","models","audio","worlds","levels","scenes","shaders","materials","prefabs","ui","plugins","examples"]);
export const PROJECT_WORKSPACE_ROOT_FILES = Object.freeze(["index.html","game.json","package.json","README.md","tsconfig.json","jsconfig.json","vite.config.js","vite.config.mjs","vite.config.ts","next.config.js","next.config.mjs","next.config.ts","eslint.config.js","eslint.config.mjs","postcss.config.js","tailwind.config.js","biome.json","astro.config.mjs","svelte.config.js","vitest.config.js","vitest.config.ts","playwright.config.js","package-lock.json","npm-shrinkwrap.json","pnpm-lock.yaml","yarn.lock","bun.lock","bun.lockb"]);

export function isProjectWorkspacePath(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\')) return false;
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) return false;
  const allowedWritePaths = [...PROJECT_WORKSPACE_ROOTS, ...PROJECT_WORKSPACE_ROOT_FILES];
  return authorizeWrite(value, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths }).allowed;
}
