const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9._\/-]{1,120}$/;
export const PRODUCT_SOURCE_ROOT = '/opt/nyaninja-source';
export const PRODUCT_REPOSITORY = 'Neuralwiz/nyaninja';

function fail(code) { throw new Error(code); }

export function normalizeProductSourceTarget({ repository = PRODUCT_REPOSITORY, ref = 'main' } = {}) {
  if (typeof repository !== 'string' || !REPOSITORY.test(repository) ||
      repository.split('/').some(part => part === '.' || part === '..')) {
    fail('PRODUCT_SOURCE_REPOSITORY_INVALID');
  }
  if (typeof ref !== 'string' || !REF.test(ref) || ref.includes('..')) fail('PRODUCT_SOURCE_REF_INVALID');
  return { repository, ref };
}

/** Fixed checkout script. The model never supplies shell text for this path. */
export function productSourceCheckoutCommand({ repository = PRODUCT_REPOSITORY, ref = 'main' } = {}) {
  const target = normalizeProductSourceTarget({ repository, ref });
  return [
    'set -euo pipefail',
    'ROOT=' + PRODUCT_SOURCE_ROOT,
    'REPO=' + JSON.stringify(target.repository),
    'REF=' + JSON.stringify(target.ref),
    'if [ ! -d "$ROOT/.git" ]; then',
    '  rm -rf "$ROOT"',
    '  git clone --depth 50 "https://github.com/${REPO}.git" "$ROOT"',
    'fi',
    'CURRENT_REMOTE="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"',
    'CURRENT_HEAD="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"',
    'DIRTY="$(git -C "$ROOT" status --porcelain | wc -l | tr -d " ")"',
    'if [ "$CURRENT_HEAD" = "$REF" ] && [ "$DIRTY" = 0 ] && printf "%s" "$CURRENT_REMOTE" | grep -F "$REPO" >/dev/null; then',
    '  printf "reused=true\\n"',
    'else',
    '  if [ "$DIRTY" != 0 ] && [ "$CURRENT_HEAD" != "$REF" ]; then',
    '    printf "status=dirty_checkout\\n"',
    '    printf "commit=%s\\n" "$CURRENT_HEAD"',
    '    printf "dirty=%s\\n" "$DIRTY"',
    '    exit 3',
    '  fi',
    '  git -C "$ROOT" remote set-url origin "https://github.com/${REPO}.git"',
    '  git -C "$ROOT" fetch --depth 50 origin "$REF"',
    '  git -C "$ROOT" checkout --detach FETCH_HEAD',
    '  if [ "$(git -C "$ROOT" rev-parse --is-shallow-repository)" = true ]; then',
    '    git -C "$ROOT" fetch --deepen=50 origin || true',
    '  fi',
    '  printf "reused=false\\n"',
    'fi',
    'printf "commit=%s\\n" "$(git -C "$ROOT" rev-parse HEAD)"',
    'printf "shallow=%s\\n" "$(git -C "$ROOT" rev-parse --is-shallow-repository)"',
    'printf "dirty=%s\\n" "$(git -C "$ROOT" status --porcelain | wc -l)"',
    'printf "root=%s\\n" "$ROOT"'
  ].join('\n');
}

export function productSourcePatchCommand() {
  return [
    'set -euo pipefail',
    'ROOT=' + PRODUCT_SOURCE_ROOT,
    'test -d "$ROOT/.git"',
    'COMMIT="$(git -C "$ROOT" rev-parse HEAD)"',
    'mkdir -p /workspace/self-repair',
    'PATH_OUT="self-repair/nyaninja-${COMMIT:0:12}.patch"',
    'git -C "$ROOT" diff --binary --no-ext-diff > "/workspace/$PATH_OUT"',
    'BYTES="$(wc -c < "/workspace/$PATH_OUT" | tr -d " ")"',
    'if [ "$BYTES" -eq 0 ]; then rm -f "/workspace/$PATH_OUT"; printf "status=clean\\n";',
    'elif [ "$BYTES" -gt 262144 ]; then rm -f "/workspace/$PATH_OUT"; printf "status=too_large\\n"; exit 2;',
    'else printf "status=dirty\\n"; fi',
    'printf "commit=%s\\n" "$COMMIT"',
    'printf "path=%s\\n" "$PATH_OUT"',
    'printf "bytes=%s\\n" "$BYTES"'
  ].join('\n');
}

export function parseProductSourcePatchOutput(stdout = '') {
  const text = String(stdout ?? '');
  const status = /^status=(clean|dirty|too_large)$/m.exec(text)?.[1] ?? null;
  const commitSha = /^commit=([a-f0-9]{40})$/m.exec(text)?.[1] ?? null;
  const path = /^path=(self-repair\/nyaninja-[a-f0-9]{12}\.patch)$/m.exec(text)?.[1] ?? null;
  const bytes = Number(/^bytes=(\d+)$/m.exec(text)?.[1] ?? NaN);
  if (!status || !commitSha || !path || !Number.isSafeInteger(bytes) || bytes < 0) fail('PRODUCT_SOURCE_PATCH_UNVERIFIED');
  return { status, commitSha, path, bytes };
}

export function parseProductSourceCheckoutOutput(stdout = '') {
  const text = String(stdout ?? '');
  if (/^status=dirty_checkout$/m.test(text)) fail('PRODUCT_SOURCE_CHECKOUT_DIRTY');
  const commit = /^commit=([a-f0-9]{40})$/m.exec(text)?.[1] ?? null;
  const shallow = /^shallow=(true|false)$/m.exec(text)?.[1] ?? null;
  const dirty = Number(/^dirty=(\d+)$/m.exec(text)?.[1] ?? NaN);
  const reused = /^reused=(true|false)$/m.exec(text)?.[1] ?? null;
  if (!commit) fail('PRODUCT_SOURCE_CHECKOUT_UNVERIFIED');
  return {
    root: PRODUCT_SOURCE_ROOT,
    commitSha: commit,
    shallow: shallow === 'true',
    dirtyFiles: Number.isSafeInteger(dirty) ? dirty : null,
    reused: reused === 'true'
  };
}
