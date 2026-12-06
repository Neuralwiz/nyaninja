const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/i;
const ASSET_EXT = /\.(?:png|jpe?g|webp|avif|svg|gif|wav|mp3|ogg|mp4|webm)$/i;
const SKIP = /(^|\/)(?:node_modules|\.git|dist|build|coverage|\.next|\.turbo)(\/|$)/i;
const SAFE_PATH = value => typeof value === 'string' && value.length <= 240 &&
  !value.startsWith('/') && !value.split('/').includes('..');
const MAX_FILES = 64;
const MAX_CHARS = 100000;
const MAX_FILE_CHARS = 3600;

const SIGNALS = Object.freeze([
  ['reel_grid', /\b(?:reels?|reelCount|ROWS|COLS|grid|ways|paylines?)\b/i],
  ['symbols_and_wins', /\b(?:symbols?|SymbolId|wild|scatter|paytable|PAYS|payFor|evaluate)\b/i],
  ['payout_math', /\b(?:RTP|targetRtp|volatility|payout|stake|MAX_WIN|buyCost)\b/i],
  ['round_lifecycle', /\b(?:playPaidSpin|paidSpin|spinFromRng|freeSpins?|tumble|cascade|bonusBuy|resolveRound)\b/i],
  ['randomness', /\b(?:mulberry32|seedFromString|RNG|rng|randomInt|Math\.random)\b/i]
]);

const SLOT_PATH = /(?:^|\/)(?:slots?|reels?)(?:\/|$)|(?:slot|reel|paytable|rtp|payout|scatter|wild)/i;
const SIMULATION_PATH = /(?:^|\/)(?:scripts?\/)?[^/]*(?:print[-_.]?rtp|simulat|monte[-_.]?carlo|math[-_.]?audit|payout[-_.]?audit|verify[-_.]?math)[^/]*\.(?:[cm]?[jt]sx?|py)$/i;

function safeReadPath(file) {
  return SAFE_PATH(file?.path) && !SKIP.test(file.path);
}

function scorePath(path) {
  if (/(^|\/)package\.json$/i.test(path)) return 0;
  if (SIMULATION_PATH.test(path)) return 1;
  if (/(?:^|\/)(?:engine|round|rng|math)(?:\.|\/)/i.test(path)) return 2;
  if (/(?:slot|reel|paytable|payout|symbol|client-settle)/i.test(path)) return 3;
  if (/(^|\/)README\.md$/i.test(path)) return 4;
  if (SOURCE_EXT.test(path)) return 5;
  return 9;
}

function projectGroup(path) {
  const parts = path.split('/');
  return parts.length > 1 ? parts[0] : '__root__';
}

function selectBalancedCandidates(files) {
  const groups = new Map();
  for (const file of files) {
    const group = projectGroup(file.path);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(file);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => scorePath(a.path) - scorePath(b.path) || a.path.localeCompare(b.path));
  }
  const orderedGroups = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  const selected = [];
  let depth = 0;
  while (selected.length < MAX_FILES) {
    let added = false;
    for (const [, group] of orderedGroups) {
      if (group[depth]) {
        selected.push(group[depth]);
        added = true;
        if (selected.length >= MAX_FILES) break;
      }
    }
    if (!added) break;
    depth++;
  }
  return selected;
}

function declaredNumber(source, names) {
  for (const name of names) {
    const pattern = new RegExp('(?:\\b' + name + '\\b)\\s*[:=]\\s*(-?\\d+(?:\\.\\d+)?)', 'i');
    const match = pattern.exec(source);
    if (match) return Number(match[1]);
  }
  return null;
}

function profileFromSource(file) {
  if (!/MATH_PROFILE|targetRtp|rtpBandLow/i.test(file.content)) return null;
  const targetRtp = declaredNumber(file.content, ['targetRtp']);
  const rtpBandLow = declaredNumber(file.content, ['rtpBandLow']);
  const rtpBandHigh = declaredNumber(file.content, ['rtpBandHigh']);
  const maxWinX = declaredNumber(file.content, ['maxWinX', 'MAX_WIN_MULT']);
  const reels = declaredNumber(file.content, ['reels', 'REELS']);
  const rows = declaredNumber(file.content, ['rows', 'ROWS']);
  const fsSpins = declaredNumber(file.content, ['fsSpins', 'FS_SPINS']);
  return {
    sourcePath: file.path,
    sourceSha256: file.sha256,
    declarations: Object.fromEntries(Object.entries({
      targetRtp, rtpBandLow, rtpBandHigh, maxWinX, reels, rows, fsSpins
    }).filter(([, value]) => value !== null)),
    status: 'source_declared_unverified'
  };
}

function assetInventory(files) {
  const counts = { symbols: 0, special: 0, screens: 0, ui: 0, audio: 0, other: 0 };
  for (const file of files) {
    if (!ASSET_EXT.test(file.path)) continue;
    const path = file.path.toLowerCase();
    if (/(^|\/)symbols?(\/|$)/.test(path)) counts.symbols++;
    else if (/(^|\/)special(\/|$)/.test(path)) counts.special++;
    else if (/(^|\/)screens?(\/|$)/.test(path)) counts.screens++;
    else if (/(^|\/)ui(\/|$)/.test(path)) counts.ui++;
    else if (/(^|\/)audio(\/|$)/.test(path) || /\.(?:wav|mp3|ogg)$/.test(path)) counts.audio++;
    else counts.other++;
  }
  return counts;
}

/** Read-only, bounded slot-domain adapter; never executes project code or certifies math. */
export async function inspectSlotProject({ files = [], readFile } = {}) {
  if (!Array.isArray(files) || typeof readFile !== 'function') {
    throw new Error('SLOT_PROJECT_INSPECTOR_INPUT_INVALID');
  }
  const inventory = files.filter(safeReadPath);
  const candidates = selectBalancedCandidates(inventory.filter(file =>
    SOURCE_EXT.test(file.path) || /(^|\/)package\.json$/i.test(file.path) || /\.md$/i.test(file.path)
  ));
  const inspected = [];
  let inspectedChars = 0;
  for (const file of candidates) {
    if (inspectedChars >= MAX_CHARS) break;
    let result;
    try {
      result = await readFile({ path: file.path, offset: 0, maxChars: Math.min(MAX_FILE_CHARS, MAX_CHARS - inspectedChars) });
    } catch {
      continue;
    }
    if (typeof result?.content !== 'string') continue;
    const content = result.content.slice(0, MAX_CHARS - inspectedChars);
    inspectedChars += content.length;
    inspected.push({
      path: file.path,
      content,
      sha256: result.sha256 ?? file.sha256 ?? null,
      version: result.version ?? file.version ?? null,
      truncated: result.nextOffset != null
    });
  }

  const joined = inspected.map(file => file.content).join('\n');
  const signalResults = SIGNALS.map(([id, pattern]) => ({
    id,
    status: pattern.test(joined) ? 'source_signal_found' : 'not_observed'
  }));
  const found = new Set(signalResults.filter(signal => signal.status === 'source_signal_found').map(signal => signal.id));
  const hasSlotPath = inventory.some(file => SLOT_PATH.test(file.path));
  const structural = found.has('reel_grid') && (found.has('symbols_and_wins') || found.has('payout_math')) &&
    (found.has('round_lifecycle') || found.has('randomness'));
  const detected = structural && (hasSlotPath || found.size >= 4);
  const simulationFiles = inventory.filter(file => SIMULATION_PATH.test(file.path)).map(file => file.path).sort();
  const mathFiles = inspected.filter(file =>
    /(?:math|engine|round|rng|paytable|payout|slot)/i.test(file.path) ||
    /MATH_PROFILE|playPaidSpin|payFor\s*\(/i.test(file.content)
  );
  const runtimeFiles = inspected.filter(file =>
    /(?:main|app|game|render|client|component|engine)/i.test(file.path) &&
    !/(?:math|round|rng|print[-_.]?rtp)/i.test(file.path)
  );
  const profiles = inspected.map(profileFromSource).filter(Boolean);
  const assetCounts = assetInventory(inventory);
  const assetTotal = Object.values(assetCounts).reduce((sum, value) => sum + value, 0);
  const confidence = !detected ? 'none' :
    (found.size >= 4 && simulationFiles.length > 0 && mathFiles.length > 0 ? 'high' : 'medium');

  return {
    schema: 'nyaninja/slot-project-inspection/v1',
    evidenceScope: 'bounded-source-inspection-not-executed-not-mathematical-certification',
    detection: {
      status: detected ? 'slot_domain_detected' : 'not_detected',
      confidence,
      matchedSignals: [...found].sort(),
      slotSpecificPathsObserved: hasSlotPath
    },
    architecture: {
      mathSources: mathFiles.map(file => ({ path: file.path, sha256: file.sha256, version: file.version })),
      runtimeSources: runtimeFiles.map(file => ({ path: file.path, sha256: file.sha256, version: file.version })),
      simulationSources: simulationFiles.slice(0, 40),
      declaredProfiles: profiles
    },
    assets: { inventoryCount: assetTotal, byRole: assetCounts },
    signals: signalResults,
    inspectedFiles: inspected.map(file => ({
      path: file.path, sha256: file.sha256, version: file.version,
      chars: file.content.length, truncated: file.truncated
    })),
    limits: [
      'Source matches and declared math profiles are not proof that the implementation is correct.',
      'RTP, hit frequency, volatility and max-win claims require executing the canonical round function with a reproducible simulation and an independently checked evaluator.',
      'This adapter does not execute build scripts, browser sessions, RNG tests or payout simulations.',
      'Only inspected files can support the reported source signals; uninspected files remain unknown.'
    ],
    inventory: { fileCount: inventory.length, inspectedFileCount: inspected.length, inspectedChars }
  };
}
