/**
 * Laboratory receipt binds tool versions, installed packages and an environment hash.
 * Missing probes stay not_run. A receipt is not runtime conformance.
 */
import { LABORATORY_RECEIPT_SCHEMA, canonicalJson, digestRecord, sha256Hex } from './creative-compute-contract.mjs';

const SHA256 = /^[a-f0-9]{64}$/;

function text(value, max = 200) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

function toolRow(input) {
  const name = text(input?.name, 64);
  if (!name) return null;
  const present = input?.present === true;
  return Object.freeze({
    name,
    present,
    version: present ? text(input?.version, 120) || null : null,
    path: present ? text(input?.path, 180) || null : null,
    status: present ? 'observed' : 'missing'
  });
}

export function createLaboratoryReceipt({
  projectId,
  missionId = null,
  imageIdentity = null,
  snapshotId = null,
  snapshotKind = null,
  tools = [],
  packages = [],
  probeStdout = '',
  probeExitCode = null,
  executionIdentity = null
} = {}) {
  const observedTools = (Array.isArray(tools) ? tools : []).map(toolRow).filter(Boolean);
  const observedPackages = (Array.isArray(packages) ? packages : [])
    .filter(item => item && typeof item.name === 'string')
    .map(item => Object.freeze({
      name: text(item.name, 80),
      version: text(item.version, 80) || null,
      present: item.present === true
    }));
  const environment = {
    imageIdentity: typeof imageIdentity === 'string' ? imageIdentity : null,
    snapshotId: typeof snapshotId === 'string' ? snapshotId : null,
    snapshotKind: snapshotKind === 'baseline' || snapshotKind === 'mission' ? snapshotKind : null,
    tools: observedTools,
    packages: observedPackages,
    executionIdentityDigest: typeof executionIdentity?.digest === 'string' ? executionIdentity.digest : null
  };
  const environmentHash = digestRecord(environment);
  const receipt = {
    schema: LABORATORY_RECEIPT_SCHEMA,
    projectId: typeof projectId === 'string' ? projectId : null,
    missionId: typeof missionId === 'string' ? missionId : null,
    createdAt: new Date().toISOString(),
    probeExitCode: Number.isInteger(probeExitCode) ? probeExitCode : null,
    probeObserved: probeExitCode === 0,
    cuda: false,
    gui: false,
    tools: observedTools,
    packages: observedPackages,
    missing: observedTools.filter(tool => tool.present !== true).map(tool => tool.name),
    environmentHash,
    imageIdentity: environment.imageIdentity,
    snapshotId: environment.snapshotId,
    snapshotKind: environment.snapshotKind,
    stdoutSha256: sha256Hex(String(probeStdout || '')),
    conformance: 'not_run'
  };
  receipt.receiptSha256 = digestRecord(receipt);
  return Object.freeze(receipt);
}

export function verifyLaboratoryReceipt(receipt) {
  if (receipt?.schema !== LABORATORY_RECEIPT_SCHEMA || !SHA256.test(receipt.receiptSha256 || '')) return false;
  const { receiptSha256, ...payload } = receipt;
  return digestRecord(payload) === receiptSha256;
}

export function parseLaboratoryProbe(stdout) {
  const textOut = String(stdout || '');
  const start = textOut.indexOf('{');
  const end = textOut.lastIndexOf('}');
  if (start < 0 || end <= start) return { tools: [], packages: [], parse: 'failed' };
  try {
    const parsed = JSON.parse(textOut.slice(start, end + 1));
    return {
      tools: Array.isArray(parsed.tools) ? parsed.tools : [],
      packages: Array.isArray(parsed.packages) ? parsed.packages : [],
      parse: 'ok',
      imageHint: typeof parsed.imageHint === 'string' ? parsed.imageHint : null
    };
  } catch {
    return { tools: [], packages: [], parse: 'failed' };
  }
}

export function laboratoryReceiptDigest(receipt) {
  return SHA256.test(receipt?.receiptSha256 || '') ? receipt.receiptSha256 : digestRecord(canonicalJson(receipt || {}));
}
