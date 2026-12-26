/**
 * Genome Vault projection over Project Memory, capability packages and skill references.
 * This is not a second memory store.
 */
import { SHA256, digestValue, fail } from './capability-identity.mjs';

export const ALGORITHM_VERSION_MEMORY_SCHEMA = 'nyaninja/algorithm-version-memory/v1';

export function createAlgorithmGenomeVault({
  projectMemoryStore = null,
  packageStore = null,
  projectId,
  missionId = null,
  runId = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) fail('ALGORITHM_GENOME_PROJECT_REQUIRED');
  const versions = new Map();

  const keyFor = (algorithmId, contractDigest) => algorithmId + ':' + contractDigest;

  async function hydrate() {
    versions.clear();
    if (projectMemoryStore?.list) {
      const records = await projectMemoryStore.list({ projectId });
      for (const record of records) {
        const metadata = record?.metadata;
        if (record?.status !== 'active' || metadata?.schema !== ALGORITHM_VERSION_MEMORY_SCHEMA) continue;
        if (metadata.projectId !== projectId || !SHA256.test(metadata.contractDigest ?? '')) continue;
        versions.set(keyFor(metadata.algorithmId, metadata.contractDigest), Object.freeze({ ...metadata }));
      }
    }
    if (packageStore?.listAdmitted) {
      const admitted = await packageStore.listAdmitted({ projectId });
      for (const record of admitted) {
        const digest = record.descriptor?.algorithmContractDigest;
        if (!digest) continue;
        const existing = [...versions.values()].find(item => item.contractDigest === digest);
        if (existing && record.lifecycle === 'revoked') {
          versions.set(keyFor(existing.algorithmId, digest), Object.freeze({
            ...existing, status: 'revoked', productionPromoted: false
          }));
        }
      }
    }
    return list();
  }

  function list() {
    return [...versions.values()].sort((left, right) => left.algorithmId.localeCompare(right.algorithmId));
  }

  async function record(entry, receipt) {
    if (!receipt?.receiptId || !SHA256.test(receipt.receiptHash ?? '')) fail('ALGORITHM_GENOME_RECEIPT_REQUIRED');
    const metadata = {
      schema: ALGORITHM_VERSION_MEMORY_SCHEMA,
      projectId,
      algorithmId: entry.algorithmId,
      version: entry.version,
      contractDigest: entry.contractDigest,
      sourceDigest: entry.sourceDigest,
      parentDigests: entry.parentDigests ?? [],
      status: entry.status,
      packageIdentity: entry.packageIdentity ?? null,
      skillReference: entry.skillReference ?? null,
      evidenceDigest: entry.evidenceDigest ?? null,
      grantsPermission: false,
      productionPromoted: false,
      sourceReceipt: {
        runId: receipt.runId ?? runId,
        receiptId: receipt.receiptId,
        receiptHash: receipt.receiptHash
      }
    };
    versions.set(keyFor(metadata.algorithmId, metadata.contractDigest), Object.freeze(metadata));
    if (projectMemoryStore?.remember) {
      await projectMemoryStore.remember({
        projectId,
        kind: 'lesson',
        by: 'agent',
        text: ('Algorithm ' + metadata.algorithmId + ' ' + metadata.status).slice(0, 400),
        source: { missionId, runId },
        metadata
      });
    }
    return metadata;
  }

  function discover({ requirement = null } = {}) {
    const admitted = list().filter(item => item.status === 'admitted');
    const domain = requirement?.domain;
    const matched = domain
      ? admitted.filter(item => !item.domain || item.domain === domain || item.domain === 'engineering')
      : admitted;
    return Object.freeze({
      schema: 'nyaninja/algorithm-discovery/v1',
      evidenceBound: true,
      candidates: matched,
      selected: matched[0] ?? null,
      grantsPermission: false
    });
  }

  return {
    hydrate,
    list,
    record,
    discover,
    lineage() {
      return list().map(item => ({
        algorithmId: item.algorithmId,
        contractDigest: item.contractDigest,
        parentDigests: item.parentDigests ?? [],
        status: item.status
      }));
    },
    digest() {
      return digestValue(list().map(item => ({
        algorithmId: item.algorithmId,
        contractDigest: item.contractDigest,
        status: item.status
      })));
    }
  };
}
