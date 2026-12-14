import { referencedProjectAssetPaths } from '../core/project-asset-audit.mjs';

const fail = code => { throw new Error(code); };

/**
 * Delete one project-owned binary asset without creating a second lifecycle.
 * Source references are checked against the exact durable workspace snapshot;
 * R2 bytes are retained because content-addressed objects may still be shared
 * by historical revisions or another asset ID.
 */
export function createProjectAssetDeleteTool({
  coordinator, projectId, emit = () => {},
  assertMissionRunFence = async () => {},
  getMissionRunFence = () => null
} = {}) {
  if (typeof coordinator?.getProjectAsset !== 'function' ||
      typeof coordinator?.getWorkspaceExecutionSnapshot !== 'function' ||
      typeof coordinator?.deleteProjectAsset !== 'function' ||
      typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
      typeof assertMissionRunFence !== 'function' ||
      typeof getMissionRunFence !== 'function') {
    fail('PROJECT_ASSET_DELETE_ADAPTERS_REQUIRED');
  }

  return Object.freeze({
    name: 'project_asset_delete',
    description: 'Delete one saved binary asset from this project after checking the exact current SHA-256 and the current durable source snapshot. Refuses deletion while a source file or loaded asset manifest still references its path. Mission-plan execution treats project.asset.delete as owner-approval work; direct chat execution requires an explicit owner request. Keeps immutable metadata history and content-addressed R2 bytes; only the active project inventory/path and quota are updated.',
    risk: 'write',
    version: '1.0.0',
    capabilities: ['workspace.read', 'workspace.write', 'workspace.delete'],
    effects: ['project.asset.delete'],
    inputSchema: {
      type: 'object',
      properties: {
        assetId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' },
        expectedSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
      },
      required: ['assetId', 'expectedSha256'],
      additionalProperties: false
    },
    execute: async ({ assetId, expectedSha256 } = {}, context = {}) => {
      const assertFence = typeof context.assertMissionRunFence === 'function'
        ? context.assertMissionRunFence : assertMissionRunFence;
      const missionFence = context.missionFence ?? getMissionRunFence();
      await assertFence();
      const asset = await coordinator.getProjectAsset({ projectId, assetId });
      if (!asset) return { status: 'not_found', reason: 'PROJECT_ASSET_NOT_FOUND', assetId };
      if (asset.sha256 !== expectedSha256) fail('PROJECT_ASSET_CONCURRENT_MODIFICATION');

      const snapshot = await coordinator.getWorkspaceExecutionSnapshot();
      if (!snapshot || !Array.isArray(snapshot.files) || !Number.isSafeInteger(snapshot.revision)) {
        fail('PROJECT_ASSET_REFERENCE_SNAPSHOT_UNAVAILABLE');
      }
      const references = referencedProjectAssetPaths(snapshot.files);
      if (references.has(asset.path)) {
        return {
          status: 'blocked',
          reason: 'PROJECT_ASSET_STILL_REFERENCED',
          assetId, path: asset.path,
          recommendation: 'Remove or replace the source reference first, then retry with the current asset hash.'
        };
      }

      await assertFence();
      const result = await coordinator.deleteProjectAsset({
        projectId, assetId, expectedSha256,
        expectedWorkspaceRevision: snapshot.revision,
        missionRunFence
      });
      emit({
        type: 'workspace.asset_deleted',
        assetId: result.assetId, scope: result.scope, path: result.path,
        sha256: result.sha256, version: result.version,
        revision: result.revision, workspaceRevision: snapshot.revision, size: result.size
      });
      return { status: 'deleted', ...result, workspaceRevision: snapshot.revision };
    }
  });
}
