// Test-only: lets Node load modules that import Cloudflare's built-in `cloudflare:*` modules.
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
const STUB = 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\\n' +
  'export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\\n' +
  'export class WorkflowEntrypoint {}\\nexport class WorkflowEvent {}\\nexport class EmailMessage {}\\nexport const exports = {};\\nexport class RpcTarget {}\\nexport class RpcStub {}\\nexport const env = {};\\nexport const waitUntil = () => {};\\nexport default {};';
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('cloudflare:')) return { url: 'nyaninja-stub:' + specifier, shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith('nyaninja-stub:')) return { format: 'module', source: STUB, shortCircuit: true };
  return next(url, context);
}`));
