import { ANY_USER_PROJECT_PATH, authorizeProjectWorkspaceWrite, authorizeWrite, normalizeProjectPath, WRITE_POLICY_SCHEMA } from './write-scope.mjs';
export const PROJECT_WORKSPACE_ROOTS = Object.freeze(["src","public","assets","app","pages","components","lib","scripts","docs","config","tools","types","server","functions","styles","data","content","game","static","fonts","models","audio","worlds","levels","scenes","shaders","materials","prefabs","ui","plugins","examples","test","tests","__tests__","e2e"]);
export const PROJECT_WORKSPACE_ROOT_FILES = Object.freeze(["index.html","game.json","package.json","README.md","tsconfig.json","jsconfig.json","vite.config.js","vite.config.mjs","vite.config.ts","next.config.js","next.config.mjs","next.config.ts","eslint.config.js","eslint.config.mjs","postcss.config.js","tailwind.config.js","biome.json","astro.config.mjs","svelte.config.js","vitest.config.js","vitest.config.ts","playwright.config.js"]);
const allowedWritePaths = [...PROJECT_WORKSPACE_ROOTS, ...PROJECT_WORKSPACE_ROOT_FILES];

// Strict repository/self-repair path filter. Keep test files protected here.
export function isProjectWorkspacePath(value) {
  let normalized;
  try { normalized = normalizeProjectPath(value); } catch { return false; }
  return authorizeWrite(normalized, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths }).allowed;
}

// User projects: any ordinary file (style.css, main.js, tests/…) at any depth.
export const USER_PROJECT_WRITE_PATHS = Object.freeze([ANY_USER_PROJECT_PATH]);

// User projects have a separate, still bounded policy: ordinary game files and
// user-owned tests are writable, while hidden, sensitive and privileged paths stay denied.
export function isUserProjectWorkspacePath(value) {
  let normalized;
  try { normalized = normalizeProjectPath(value); } catch { return false; }
  return authorizeProjectWorkspaceWrite(normalized, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: USER_PROJECT_WRITE_PATHS }).allowed;
}
