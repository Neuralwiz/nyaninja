/**
 * Web studio tools: put the NyaUI foundation under a website or web app, or re-theme one.
 * Writes go through the project's hashed write path; existing different files are never
 * overwritten unless the caller asks for it.
 */
import { createHash } from 'node:crypto';
import { scaffoldWebApp, DESIGN_DIRECTIONS, FONT_PAIRS } from '../core/web-design-system.mjs';

const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');

export function createWebScaffoldTool({ projectCoordinator, emit = () => {} }) {
  return {
    name: 'web_scaffold_app',
    description: 'Start a website or web app on NyaUI: a React 19 + Vite + TypeScript + Tailwind 4 project with a complete design system generated from a direction (mode dark|light, accent hex, fonts ' + Object.keys(FONT_PAIRS).join('|') + ', radius sharp|soft|round, density compact|comfortable|airy, motion calm|lively; presets ' + Object.keys(DESIGN_DIRECTIONS).join(', ') + ' as starting points, every field overridable). Every text colour is contrast-checked. Includes cn(), Button (link or button, ≥44 px), Card, Badge, Section (CSS scroll reveal), Field, Sheet (bottom sheet on phones), Nav (sticky glass, mobile sheet), a first page from the real name/tagline, and DESIGN.md. retheme: true rewrites only the tokens (src/styles/index.css, DESIGN.md) of an existing NyaUI app. Then write the real pages and build with project_build; its browser inspection runs the design audit.',
    risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        tagline: { type: 'string', maxLength: 160 },
        description: { type: 'string', maxLength: 300 },
        lang: { type: 'string', pattern: '^[a-z]{2}(?:-[A-Z]{2})?$' },
        direction: {
          type: 'object',
          properties: {
            preset: { type: 'string', enum: Object.keys(DESIGN_DIRECTIONS) }, mode: { type: 'string', enum: ['dark', 'light'] },
            accent: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, fonts: { type: 'string', enum: Object.keys(FONT_PAIRS) },
            radius: { type: 'string', enum: ['sharp', 'soft', 'round'] }, density: { type: 'string', enum: ['compact', 'comfortable', 'airy'] }, motion: { type: 'string', enum: ['calm', 'lively'] }
          },
          additionalProperties: false
        },
        directory: { type: 'string', pattern: '^(?:[A-Za-z0-9_-]+/){0,3}$', maxLength: 80 },
        retheme: { type: 'boolean' },
        overwrite: { type: 'boolean' }
      },
      required: ['name'], additionalProperties: false
    },
    execute: async ({ name, tagline = '', description = '', lang = 'sv', direction = {}, directory = '', retheme = false, overwrite = false } = {}) => {
      let scaffold;
      try { scaffold = scaffoldWebApp({ name, tagline, description, lang, direction }); }
      catch (error) { return { ok: false, error: String(error.message).slice(0, 80), hint: 'Fix the direction and call web_scaffold_app again; nothing was written.' }; }
      const wanted = scaffold.files.filter(file => !retheme || ['src/styles/index.css', 'DESIGN.md'].includes(file.path));
      // Never clobber someone's project: different existing files block the scaffold unless overwrite (or retheme) is asked for.
      const plans = [];
      for (const file of wanted) {
        const path = directory + file.path;
        let current = null;
        try { current = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 100 }); } catch { current = null; }
        plans.push({ path, content: file.content, current: current?.sha256 ?? null });
      }
      const conflicts = plans.filter(plan => plan.current && plan.current !== sha(plan.content) && !retheme && !overwrite).map(plan => plan.path);
      if (conflicts.length) return { ok: false, error: 'WEB_SCAFFOLD_WOULD_OVERWRITE', conflicts: conflicts.slice(0, 20), hint: 'The project already has these files. Use retheme: true to change only the design tokens, or overwrite: true only if replacing them is intended.' };
      const written = [];
      for (const plan of plans) {
        if (plan.current === sha(plan.content)) continue;
        emit({ type: 'workspace.write_started', path: plan.path, mode: plan.current ? 'replace' : 'create' });
        const result = await projectCoordinator.writeWorkspaceFile({ path: plan.path, content: plan.content, mode: plan.current ? 'replace' : 'create', expectedSha256: plan.current });
        emit({ type: 'workspace.write_completed', path: plan.path, sha256: result.sha256, version: result.version });
        written.push(plan.path);
      }
      const t = scaffold.tokens;
      return {
        ok: true, written, unchanged: plans.length - written.length,
        direction: t.direction, fonts: { display: t.fonts.display, body: t.fonts.body },
        colors: t.hex, contrast: t.checks,
        next: retheme ? 'Rebuild with project_build to see the new direction.'
          : 'Write the real pages in src/App.tsx (split into src/sections/* as it grows) with the ui components and tokens — real copy, no placeholders — then call project_build. Read its browserEvidence.designAudit and productReality flow evidence and fix every issue before calling the work done.'
      };
    }
  };
}
