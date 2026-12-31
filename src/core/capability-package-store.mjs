/**
 * Durable package admission over existing journal and project-memory paths.
 * Executable bytes stay content-addressed and separate from descriptive memory.
 */
import { createDurableObjectProjectMemoryStore } from './project-memory.mjs';
import {
  SHA256, digestValue, fail, isRecord
} from './capability-identity.mjs';
import { packageDescriptor, verifyExecutableCapabilityPackage } from './capability-package.mjs';

export const CAPABILITY_PACKAGE_MEMORY_SCHEMA = 'nyaninja/executable-capability-memory/v1';
export const CAPABILITY_PACKAGE_CONTENT_SCHEMA = 'nyaninja/executable-capability-content/v1';

export function createMemoryCapabilityPackageStore() {
  const packages = new Map();
  const content = new Map();
  const admissions = new Map();
  return {
    async putContent({ digest, files }) {
      if (!SHA256.test(digest ?? '')) fail('CAPABILITY_CONTENT_DIGEST_INVALID');
      content.set(digest, structuredClone(files));
      return { digest, stored: true };
    },
    async getContent(digest) {
      return content.has(digest) ? structuredClone(content.get(digest)) : null;
    },
    async admit({ projectId, pkg, receipt }) {
      const key = projectId + ':' + pkg.name;
      const prior = admissions.get(key);
      if (prior && prior.identity === pkg.identity && prior.lifecycle === 'admitted') {
        return { status: 'reused', record: prior };
      }
      if (prior && prior.lifecycle === 'revoked' && prior.revocationGeneration >= pkg.revocationGeneration) {
        fail('CAPABILITY_PACKAGE_REVOKED');
      }
      const record = {
        schema: CAPABILITY_PACKAGE_MEMORY_SCHEMA,
        projectId,
        descriptor: packageDescriptor(pkg),
        identity: pkg.identity,
        executableDigest: pkg.executableDigest,
        lifecycle: 'admitted',
        revocationGeneration: pkg.revocationGeneration ?? 0,
        receipt: receipt ?? null
      };
      packages.set(pkg.identity, structuredClone({ ...pkg, content: undefined }));
      admissions.set(key, record);
      if (pkg.content) content.set(pkg.executableDigest, structuredClone(pkg.content));
      return { status: 'admitted', record };
    },
    async revoke({ projectId, name, reason = 'revoked', generation = null }) {
      const key = projectId + ':' + name;
      const prior = admissions.get(key) ?? {
        schema: CAPABILITY_PACKAGE_MEMORY_SCHEMA, projectId, descriptor: { name },
        identity: null, executableDigest: null, lifecycle: 'admitted', revocationGeneration: 0
      };
      const record = {
        ...prior,
        lifecycle: 'revoked',
        revocationGeneration: generation ?? (prior.revocationGeneration + 1),
        reason
      };
      admissions.set(key, record);
      return { status: 'revoked', record };
    },
    async getAdmitted({ projectId, name }) {
      return admissions.get(projectId + ':' + name) ?? null;
    },
    async listAdmitted({ projectId }) {
      return [...admissions.values()].filter(item => item.projectId === projectId);
    },
    async loadPackage({ projectId, name }) {
      const admitted = admissions.get(projectId + ':' + name);
      if (!admitted || admitted.lifecycle !== 'admitted') return null;
      const meta = packages.get(admitted.identity);
      const files = content.get(admitted.executableDigest) ?? [];
      return meta ? { ...meta, content: files, lifecycle: 'admitted' } : null;
    }
  };
}

export function createProjectMemoryCapabilityPackageStore({
  projectMemoryStore,
  projectId,
  missionId = null,
  runId = null
} = {}) {
  if (!projectMemoryStore || typeof projectMemoryStore.remember !== 'function' ||
      typeof projectMemoryStore.list !== 'function') {
    fail('CAPABILITY_PACKAGE_STORE_REQUIRED');
  }
  const memory = createMemoryCapabilityPackageStore();
  const hydrate = async () => {
    const records = await projectMemoryStore.list({ projectId });
    for (const record of records) {
      const metadata = record?.metadata;
      if (record?.status !== 'active' || record.projectId !== projectId) continue;
      if (metadata?.schema === CAPABILITY_PACKAGE_CONTENT_SCHEMA && SHA256.test(metadata.digest ?? '')) {
        await memory.putContent({ digest: metadata.digest, files: metadata.files ?? [] });
      }
    }
    const latest = new Map();
    for (const record of records) {
      const metadata = record?.metadata;
      if (record?.status !== 'active' || metadata?.schema !== CAPABILITY_PACKAGE_MEMORY_SCHEMA) continue;
      if (metadata.projectId !== projectId) continue;
      const name = metadata.descriptor?.name;
      if (!name) continue;
      const prior = latest.get(name);
      if (!prior || (metadata.revocationGeneration ?? 0) > (prior.revocationGeneration ?? 0) ||
          ((metadata.revocationGeneration ?? 0) === (prior.revocationGeneration ?? 0) && metadata.lifecycle === 'revoked')) {
        latest.set(name, metadata);
      }
    }
    for (const metadata of latest.values()) {
      if (metadata.lifecycle === 'revoked') {
        await memory.revoke({
          projectId, name: metadata.descriptor.name, reason: metadata.reason ?? 'revoked',
          generation: metadata.revocationGeneration
        });
        continue;
      }
      const files = await memory.getContent(metadata.executableDigest);
      if (!files) continue;
      await memory.admit({
        projectId,
        pkg: {
          ...metadata.package,
          content: files,
          identity: metadata.identity,
          executableDigest: metadata.executableDigest,
          name: metadata.descriptor.name,
          revocationGeneration: metadata.revocationGeneration,
          lifecycle: 'admitted'
        },
        receipt: metadata.sourceReceipt ?? null
      });
    }
  };
  return {
    hydrate,
    getContent: digest => memory.getContent(digest),
    listAdmitted: input => memory.listAdmitted(input),
    getAdmitted: input => memory.getAdmitted(input),
    loadPackage: input => memory.loadPackage(input),
    async admit({ pkg, receipt }) {
      if (!verifyExecutableCapabilityPackage(pkg) && !pkg?.content) fail('CAPABILITY_PACKAGE_INVALID');
      await memory.putContent({ digest: pkg.executableDigest, files: pkg.content ?? [] });
      const admitted = await memory.admit({ projectId, pkg, receipt });
      const sourceReceipt = receipt?.receiptId || receipt?.id
        ? {
          runId: receipt.runId ?? runId,
          receiptId: receipt.receiptId ?? receipt.id,
          receiptHash: receipt.receiptHash ?? receipt.hash
        }
        : null;
      if (!sourceReceipt) fail('CAPABILITY_ADMISSION_RECEIPT_REQUIRED');
      await projectMemoryStore.remember({
        projectId, kind: 'fact', by: 'agent',
        text: ('Capability content ' + pkg.executableDigest.slice(0, 16)).slice(0, 400),
        source: { missionId, runId },
        metadata: {
          schema: CAPABILITY_PACKAGE_CONTENT_SCHEMA,
          projectId,
          digest: pkg.executableDigest,
          files: pkg.content ?? []
        }
      });
      await projectMemoryStore.remember({
        projectId, kind: 'lesson', by: 'agent',
        text: ('Admitted capability ' + pkg.name + ' ' + pkg.identity.slice(0, 12)).slice(0, 400),
        source: { missionId, runId },
        metadata: {
          schema: CAPABILITY_PACKAGE_MEMORY_SCHEMA,
          projectId,
          descriptor: packageDescriptor(pkg),
          identity: pkg.identity,
          executableDigest: pkg.executableDigest,
          lifecycle: 'admitted',
          revocationGeneration: pkg.revocationGeneration ?? 0,
          package: { ...pkg, content: undefined },
          sourceReceipt
        }
      });
      return admitted;
    },
    async revoke({ name, reason = 'revoked' }) {
      const revoked = await memory.revoke({ projectId, name, reason });
      if (revoked.status === 'revoked') {
        await projectMemoryStore.remember({
          projectId, kind: 'lesson', by: 'agent',
          text: ('Revoked capability ' + name + ' generation ' + revoked.record.revocationGeneration).slice(0, 400),
          source: { missionId, runId },
          metadata: {
            schema: CAPABILITY_PACKAGE_MEMORY_SCHEMA,
            projectId,
            descriptor: revoked.record.descriptor,
            identity: revoked.record.identity,
            executableDigest: revoked.record.executableDigest,
            lifecycle: 'revoked',
            revocationGeneration: revoked.record.revocationGeneration,
            reason,
            sourceReceipt: { runId: runId ?? 'run', receiptId: 'r1', receiptHash: digestValue(revoked.record) }
          }
        });
      }
      return revoked;
    }
  };
}

export function createDurableCapabilityPackageStore(options = {}) {
  if (options.projectMemoryStore) return createProjectMemoryCapabilityPackageStore(options);
  if (options.storage) {
    return createProjectMemoryCapabilityPackageStore({
      ...options,
      projectMemoryStore: createDurableObjectProjectMemoryStore({ storage: options.storage })
    });
  }
  return createMemoryCapabilityPackageStore();
}

export function assertPackageMatchesInvocation(pkg, { executableDigest, environmentDigest, revocationGeneration } = {}) {
  if (!pkg || pkg.lifecycle === 'revoked' || pkg.revoked === true) fail('CAPABILITY_PACKAGE_REVOKED');
  if (executableDigest && pkg.executableDigest !== executableDigest) fail('CAPABILITY_PACKAGE_DIGEST_MISMATCH');
  if (pkg.environmentDigest && !environmentDigest) fail('CAPABILITY_PACKAGE_ENVIRONMENT_IDENTITY_MISSING');
  if (environmentDigest && pkg.environmentDigest !== environmentDigest) fail('CAPABILITY_PACKAGE_ENVIRONMENT_MISMATCH');
  if (Number.isInteger(revocationGeneration) && pkg.revocationGeneration !== revocationGeneration) {
    fail('CAPABILITY_PACKAGE_GENERATION_MISMATCH');
  }
  return true;
}

export function isRecordPackage(value) {
  return isRecord(value);
}
