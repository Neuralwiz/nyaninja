import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
for (const name of readdirSync('public')) copyFileSync('public/' + name, 'dist/' + name);
