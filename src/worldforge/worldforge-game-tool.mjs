/**
 * Mission tool that turns two explicit WorldForge alternatives into one
 * evidence-linked, model-derived game brief. It does not spend asset budget,
 * write project files, execute a build, or promote a candidate.
 */
const worldResourceMap = {
  type: 'object',
  additionalProperties: { type: 'number', minimum: 0 }
};
const worldModelInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79},
    seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
    horizon: { type: 'integer', minimum: 1, maximum: 120 },
    resources: {
      type: 'array', minItems: 1, maxItems: 3,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 80 },
          unit: { type: 'string', minLength: 1, maxLength: 24 },
          storageLossPerTick: { type: 'number', minimum: 0, maximum: 1 }
        },
        required: ['id', 'unit'],
        additionalProperties: false
      }
    },
    nodes: {
      type: 'array', minItems: 1, maxItems: 6,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 80 },
          stocks: worldResourceMap, production: worldResourceMap,
          demand: worldResourceMap, capacity: worldResourceMap,
          productionVolatility: worldResourceMap, demandVolatility: worldResourceMap
        },
        required: ['id', 'stocks', 'production', 'demand'],
        additionalProperties: false
      }
    },
    flows: {
      type: 'array', maxItems: 8,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 80 },
          from: { type: 'string', minLength: 1, maxLength: 80 },
          to: { type: 'string', minLength: 1, maxLength: 80 },
          resource: { type: 'string', minLength: 1, maxLength: 80 },
          rate: { type: 'number', minimum: 0 },
          efficiency: { type: 'number', exclusiveMinimum: 0, maximum: 1 }
        },
        required: ['id', 'from', 'to', 'resource', 'rate', 'efficiency'],
        additionalProperties: false
      }
    }
  },
  required: ['id', 'seed', 'horizon', 'resources', 'nodes', 'flows'],
  additionalProperties: false
};

export const WORLDFORGE_GAME_TOOL_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    baselineWorld: worldModelInputSchema,
    candidateWorld: worldModelInputSchema,
    maxScenarios: { type: 'integer', minimum: 1, maximum: 12 }
  },
  required: ['baselineWorld', 'candidateWorld'],
  additionalProperties: false
});

export function createWorldForgeGameTool({ runtime, emit = () => {} } = {}) {
  const methods = ['createWorldModel', 'simulateWorld', 'createWorldBreakPlan',
    'compareWorlds', 'createWorldGameBrief'];
  if (!runtime || methods.some(method => typeof runtime[method] !== 'function')) {
    throw new Error('WORLDFORGE_GAME_TOOL_RUNTIME_REQUIRED');
  }
  const modelOutput = ({ output }) => JSON.stringify({
    schema: output.schema, status: output.status,
    baseline: output.baseline, candidate: output.candidate,
    comparison: output.comparison, simulationEvidence: output.simulationEvidence,
    gameBrief: {
      digest: output.gameBrief.digest,
      world: output.gameBrief.world,
      simulation: output.gameBrief.simulation,
      gameDesign: {
        genre: output.gameBrief.gameDesign.genre,
        coreLoop: output.gameBrief.gameDesign.coreLoop,
        gameplayObjectives: output.gameBrief.gameDesign.gameplayObjectives,
        worldSystems: output.gameBrief.gameDesign.worldSystems,
        interactiveControls: output.gameBrief.gameDesign.interactiveControls,
        scenarioFindings: output.gameBrief.gameDesign.scenarioFindings,
        failStates: output.gameBrief.gameDesign.failStates,
        successStates: output.gameBrief.gameDesign.successStates
      },
      assetSetDraft: { ...output.gameBrief.assetSetDraft,
        assets: output.gameBrief.assetSetDraft.assets.map(asset => ({ ...asset, prompt: asset.prompt.slice(0, 700) })) },
      realityLoop: output.gameBrief.realityLoop
    },
    nextActions: output.nextActions, authority: output.authority
  });
  return {
    name: 'worldforge_design_game',
    version: '1.0.0',
    description: 'Create a data-driven playable-world design from two paired WorldForge models. Supply baselineWorld and candidateWorld with the same seed and topology: resources (id, unit, storageLossPerTick), nodes (id, stocks, production, demand, optional volatility and capacity), flows (id, from, to, resource, rate, efficiency), plus id, seed and horizon. This tool validates both worlds, runs their simulations, generates bounded adversarial scenarios, compares both worlds under the same scenarios and records every step in the current Mission journal. It returns a verified game brief with world-derived gameplay systems, scenario findings, interaction controls and a ready-to-use 2–6 item assetSetDraft compatible with game_asset_generate_set, including a deterministic palette/style proposal derived from the world. Before using it, inspect assets/art-bible.json: if a locked art bible already exists, omit assetSetDraft.styleBible so the asset tool reuses the existing style; do not silently restyle. After this tool, use the assetSetDraft as the basis for cohesive assets, implement the game against the returned world data and controls, then run project_build for actual browser/playtest evidence, and call worldforge_record_game_reality with gameBrief.digest to bind the exact build receipt back to this Mission. This tool itself does NOT generate images, spend asset budget, write project files, build or execute the game, claim real-world validation, or promote the candidate. Keep simulation and runtime evidence separate.',
    risk: 'write',
    capabilities: ['workspace.read'],
    effects: ['mission.journal.append'],
    approvalPolicy: 'never',
    idempotency: 'required',
    timeoutMs: 120000,
    inputSchema: WORLDFORGE_GAME_TOOL_SCHEMA,
    execute: async ({ baselineWorld, candidateWorld, maxScenarios = 8 } = {}, context = {}) => {
      if (context?.signal?.aborted) throw new Error('WORLDFORGE_GAME_TOOL_ABORTED');
      const boundedWorld = world => world && Array.isArray(world.resources) &&
        Array.isArray(world.nodes) && Array.isArray(world.flows) &&
        world.resources.length >= 1 && world.resources.length <= 3 &&
        world.nodes.length >= 1 && world.nodes.length <= 6 &&
        world.flows.length <= 8 && Number.isInteger(world.horizon) &&
        world.horizon >= 1 && world.horizon <= 120;
      if (!boundedWorld(baselineWorld) || !boundedWorld(candidateWorld) ||
          baselineWorld.seed !== candidateWorld.seed ||
          baselineWorld.horizon !== candidateWorld.horizon ||
          baselineWorld.id === candidateWorld.id) {
        throw new Error('WORLDFORGE_GAME_TOOL_PAIRED_INPUT_REQUIRED');
      }
      emit({ type: 'worldforge.game_design_started', baselineWorldId: baselineWorld.id,
        candidateWorldId: candidateWorld.id, seed: baselineWorld.seed });
      const baseline = await runtime.createWorldModel(baselineWorld);
      const candidate = await runtime.createWorldModel(candidateWorld);
      const baselineRun = await runtime.simulateWorld({ model: baseline });
      const candidateRun = await runtime.simulateWorld({ model: candidate });
      const breakPlan = await runtime.createWorldBreakPlan({ model: baseline, maxScenarios });
      if (context?.signal?.aborted) throw new Error('WORLDFORGE_GAME_TOOL_ABORTED');
      const comparison = await runtime.compareWorlds({ baseline, candidate, breakPlan });
      const gameBrief = await runtime.createWorldGameBrief({
        model: candidate, simulation: candidateRun, comparison
      });
      const result = {
        schema: 'nyaninja/worldforge-game-design-result/v1',
        status: 'brief_ready',
        baseline: { id: baseline.id, digest: baseline.digest, metrics: {
          unmetDemand: baselineRun.metrics.unmetDemand, spill: baselineRun.metrics.spill,
          losses: baselineRun.metrics.losses, ticksCompleted: baselineRun.ticksCompleted
        } },
        candidate: { id: candidate.id, digest: candidate.digest, metrics: {
          unmetDemand: candidateRun.metrics.unmetDemand, spill: candidateRun.metrics.spill,
          losses: candidateRun.metrics.losses, ticksCompleted: candidateRun.ticksCompleted
        } },
        comparison: { digest: comparison.digest, summary: comparison.summary,
          scenarioFindings: gameBrief.gameDesign.scenarioFindings },
        simulationEvidence: { baselineDigest: baselineRun.digest,
          candidateDigest: candidateRun.digest, conservationChecked:
            baselineRun.evidence.perResourceConservationChecked &&
            candidateRun.evidence.perResourceConservationChecked,
          simulationOnly: true, realWorldValidated: false },
        gameBrief,
        nextActions: [
          { tool: 'game_asset_generate_set', purpose: 'Create the cohesive world-derived asset set using assetSetDraft.' },
          { tool: 'workspace_write_file', purpose: 'Implement world graph, resource simulation and player controls from gameBrief.' },
          { tool: 'project_build', purpose: 'Build the exact project and run its browser/playtest verification.' },
          { tool: 'worldforge_record_game_reality', purpose: 'Read the exact build receipt and return Reality evidence to the same WorldForge Mission.' }
        ],
        authority: { projectFilesWritten: false, assetsGenerated: false, buildExecuted: false,
          candidateAccepted: false, candidatePromoted: false, executionAuthority: 'none' }
      };
      emit({ type: 'worldforge.game_design_completed', status: result.status,
        baselineDigest: baseline.digest, candidateDigest: candidate.digest,
        comparisonDigest: comparison.digest, gameBriefDigest: gameBrief.digest,
        assetRequestCount: gameBrief.assetSetDraft.assets.length,
        projectFilesWritten: false, assetsGenerated: false, buildExecuted: false });
      return Object.freeze(result);
    },
    toModelOutput: modelOutput
  };
}

/** Read the exact project_build receipt after a WorldForge brief and bind Reality evidence back to it. */
export function createWorldForgeRealityTool({ runtime } = {}) {
  if (!runtime || typeof runtime.recordWorldGameRealityFromMission !== 'function') {
    throw new Error('WORLDFORGE_REALITY_TOOL_RUNTIME_REQUIRED');
  }
  return {
    name: 'worldforge_record_game_reality',
    version: '1.0.0',
    description: 'After project_build has run for a WorldForge-generated game, call this with the exact gameBrief.digest returned by worldforge_design_game. It reads the newest project_build tool receipt recorded after that brief in the same authoritative Mission journal, binds the build artifact, asset audit, Browser Run and gameplay claim ledger to their exact artifact digests, and records the result back into the same Mission. It does not accept caller-invented pass/fail statuses. Missing build is not_run; malformed or mismatched evidence is unknown; browser or gameplay failures remain failures. Receipt-derived evidence is not an independent release attestation and never promotes a candidate.',
    risk: 'write',
    capabilities: ['workspace.read'],
    effects: ['mission.journal.append'],
    approvalPolicy: 'never',
    idempotency: 'required',
    timeoutMs: 30000,
    inputSchema: {
      type: 'object',
      properties: { briefDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
      required: ['briefDigest'],
      additionalProperties: false
    },
    execute: async ({ briefDigest }) => runtime.recordWorldGameRealityFromMission({ briefDigest })
  };
}
 },
    seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
    horizon: { type: 'integer', minimum: 1, maximum: 120 },
    resources: {
      type: 'array', minItems: 1, maxItems: 3,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 80 },
          unit: { type: 'string', minLength: 1, maxLength: 24 },
          storageLossPerTick: { type: 'number', minimum: 0, maximum: 1 }
        },
        required: ['id', 'unit'],
        additionalProperties: false
      }
    },
    nodes: {
      type: 'array', minItems: 1, maxItems: 6,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 80 },
          stocks: worldResourceMap, production: worldResourceMap,
          demand: worldResourceMap, capacity: worldResourceMap,
          productionVolatility: worldResourceMap, demandVolatility: worldResourceMap
        },
        required: ['id', 'stocks', 'production', 'demand'],
        additionalProperties: false
      }
    },
    flows: {
      type: 'array', maxItems: 8,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 80 },
          from: { type: 'string', minLength: 1, maxLength: 80 },
          to: { type: 'string', minLength: 1, maxLength: 80 },
          resource: { type: 'string', minLength: 1, maxLength: 80 },
          rate: { type: 'number', minimum: 0 },
          efficiency: { type: 'number', exclusiveMinimum: 0, maximum: 1 }
        },
        required: ['id', 'from', 'to', 'resource', 'rate', 'efficiency'],
        additionalProperties: false
      }
    }
  },
  required: ['id', 'seed', 'horizon', 'resources', 'nodes', 'flows'],
  additionalProperties: false
};

export const WORLDFORGE_GAME_TOOL_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    baselineWorld: worldModelInputSchema,
    candidateWorld: worldModelInputSchema,
    maxScenarios: { type: 'integer', minimum: 1, maximum: 12 }
  },
  required: ['baselineWorld', 'candidateWorld'],
  additionalProperties: false
});

export function createWorldForgeGameTool({ runtime, emit = () => {} } = {}) {
  const methods = ['createWorldModel', 'simulateWorld', 'createWorldBreakPlan',
    'compareWorlds', 'createWorldGameBrief'];
  if (!runtime || methods.some(method => typeof runtime[method] !== 'function')) {
    throw new Error('WORLDFORGE_GAME_TOOL_RUNTIME_REQUIRED');
  }
  const modelOutput = ({ output }) => JSON.stringify({
    schema: output.schema, status: output.status,
    baseline: output.baseline, candidate: output.candidate,
    comparison: output.comparison, simulationEvidence: output.simulationEvidence,
    gameBrief: {
      digest: output.gameBrief.digest,
      world: output.gameBrief.world,
      simulation: output.gameBrief.simulation,
      gameDesign: {
        genre: output.gameBrief.gameDesign.genre,
        coreLoop: output.gameBrief.gameDesign.coreLoop,
        gameplayObjectives: output.gameBrief.gameDesign.gameplayObjectives,
        worldSystems: output.gameBrief.gameDesign.worldSystems,
        interactiveControls: output.gameBrief.gameDesign.interactiveControls,
        scenarioFindings: output.gameBrief.gameDesign.scenarioFindings,
        failStates: output.gameBrief.gameDesign.failStates,
        successStates: output.gameBrief.gameDesign.successStates
      },
      assetSetDraft: { ...output.gameBrief.assetSetDraft,
        assets: output.gameBrief.assetSetDraft.assets.map(asset => ({ ...asset, prompt: asset.prompt.slice(0, 700) })) },
      realityLoop: output.gameBrief.realityLoop
    },
    nextActions: output.nextActions, authority: output.authority
  });
  return {
    name: 'worldforge_design_game',
    version: '1.0.0',
    description: 'Create a data-driven playable-world design from two paired WorldForge models. Supply baselineWorld and candidateWorld with the same seed and topology: resources (id, unit, storageLossPerTick), nodes (id, stocks, production, demand, optional volatility and capacity), flows (id, from, to, resource, rate, efficiency), plus id, seed and horizon. This tool validates both worlds, runs their simulations, generates bounded adversarial scenarios, compares both worlds under the same scenarios and records every step in the current Mission journal. It returns a verified game brief with world-derived gameplay systems, scenario findings, interaction controls and a ready-to-use 2–6 item assetSetDraft compatible with game_asset_generate_set, including a deterministic palette/style proposal derived from the world. Before using it, inspect assets/art-bible.json: if a locked art bible already exists, omit assetSetDraft.styleBible so the asset tool reuses the existing style; do not silently restyle. After this tool, use the assetSetDraft as the basis for cohesive assets, implement the game against the returned world data and controls, then run project_build for actual browser/playtest evidence, and call worldforge_record_game_reality with gameBrief.digest to bind the exact build receipt back to this Mission. This tool itself does NOT generate images, spend asset budget, write project files, build or execute the game, claim real-world validation, or promote the candidate. Keep simulation and runtime evidence separate.',
    risk: 'write',
    capabilities: ['workspace.read'],
    effects: ['mission.journal.append'],
    approvalPolicy: 'never',
    idempotency: 'required',
    timeoutMs: 120000,
    inputSchema: WORLDFORGE_GAME_TOOL_SCHEMA,
    execute: async ({ baselineWorld, candidateWorld, maxScenarios = 8 } = {}, context = {}) => {
      if (context?.signal?.aborted) throw new Error('WORLDFORGE_GAME_TOOL_ABORTED');
      const boundedWorld = world => world && Array.isArray(world.resources) &&
        Array.isArray(world.nodes) && Array.isArray(world.flows) &&
        world.resources.length >= 1 && world.resources.length <= 3 &&
        world.nodes.length >= 1 && world.nodes.length <= 6 &&
        world.flows.length <= 8 && Number.isInteger(world.horizon) &&
        world.horizon >= 1 && world.horizon <= 120;
      if (!boundedWorld(baselineWorld) || !boundedWorld(candidateWorld) ||
          baselineWorld.seed !== candidateWorld.seed ||
          baselineWorld.horizon !== candidateWorld.horizon ||
          baselineWorld.id === candidateWorld.id) {
        throw new Error('WORLDFORGE_GAME_TOOL_PAIRED_INPUT_REQUIRED');
      }
      emit({ type: 'worldforge.game_design_started', baselineWorldId: baselineWorld.id,
        candidateWorldId: candidateWorld.id, seed: baselineWorld.seed });
      const baseline = await runtime.createWorldModel(baselineWorld);
      const candidate = await runtime.createWorldModel(candidateWorld);
      const baselineRun = await runtime.simulateWorld({ model: baseline });
      const candidateRun = await runtime.simulateWorld({ model: candidate });
      const breakPlan = await runtime.createWorldBreakPlan({ model: baseline, maxScenarios });
      if (context?.signal?.aborted) throw new Error('WORLDFORGE_GAME_TOOL_ABORTED');
      const comparison = await runtime.compareWorlds({ baseline, candidate, breakPlan });
      const gameBrief = await runtime.createWorldGameBrief({
        model: candidate, simulation: candidateRun, comparison
      });
      const result = {
        schema: 'nyaninja/worldforge-game-design-result/v1',
        status: 'brief_ready',
        baseline: { id: baseline.id, digest: baseline.digest, metrics: {
          unmetDemand: baselineRun.metrics.unmetDemand, spill: baselineRun.metrics.spill,
          losses: baselineRun.metrics.losses, ticksCompleted: baselineRun.ticksCompleted
        } },
        candidate: { id: candidate.id, digest: candidate.digest, metrics: {
          unmetDemand: candidateRun.metrics.unmetDemand, spill: candidateRun.metrics.spill,
          losses: candidateRun.metrics.losses, ticksCompleted: candidateRun.ticksCompleted
        } },
        comparison: { digest: comparison.digest, summary: comparison.summary,
          scenarioFindings: gameBrief.gameDesign.scenarioFindings },
        simulationEvidence: { baselineDigest: baselineRun.digest,
          candidateDigest: candidateRun.digest, conservationChecked:
            baselineRun.evidence.perResourceConservationChecked &&
            candidateRun.evidence.perResourceConservationChecked,
          simulationOnly: true, realWorldValidated: false },
        gameBrief,
        nextActions: [
          { tool: 'game_asset_generate_set', purpose: 'Create the cohesive world-derived asset set using assetSetDraft.' },
          { tool: 'workspace_write_file', purpose: 'Implement world graph, resource simulation and player controls from gameBrief.' },
          { tool: 'project_build', purpose: 'Build the exact project and run its browser/playtest verification.' },
          { tool: 'worldforge_record_game_reality', purpose: 'Read the exact build receipt and return Reality evidence to the same WorldForge Mission.' }
        ],
        authority: { projectFilesWritten: false, assetsGenerated: false, buildExecuted: false,
          candidateAccepted: false, candidatePromoted: false, executionAuthority: 'none' }
      };
      emit({ type: 'worldforge.game_design_completed', status: result.status,
        baselineDigest: baseline.digest, candidateDigest: candidate.digest,
        comparisonDigest: comparison.digest, gameBriefDigest: gameBrief.digest,
        assetRequestCount: gameBrief.assetSetDraft.assets.length,
        projectFilesWritten: false, assetsGenerated: false, buildExecuted: false });
      return Object.freeze(result);
    },
    toModelOutput: modelOutput
  };
}

/** Read the exact project_build receipt after a WorldForge brief and bind Reality evidence back to it. */
export function createWorldForgeRealityTool({ runtime } = {}) {
  if (!runtime || typeof runtime.recordWorldGameRealityFromMission !== 'function') {
    throw new Error('WORLDFORGE_REALITY_TOOL_RUNTIME_REQUIRED');
  }
  return {
    name: 'worldforge_record_game_reality',
    version: '1.0.0',
    description: 'After project_build has run for a WorldForge-generated game, call this with the exact gameBrief.digest returned by worldforge_design_game. It reads the newest project_build tool receipt recorded after that brief in the same authoritative Mission journal, binds the build artifact, asset audit, Browser Run and gameplay claim ledger to their exact artifact digests, and records the result back into the same Mission. It does not accept caller-invented pass/fail statuses. Missing build is not_run; malformed or mismatched evidence is unknown; browser or gameplay failures remain failures. Receipt-derived evidence is not an independent release attestation and never promotes a candidate.',
    risk: 'write',
    capabilities: ['workspace.read'],
    effects: ['mission.journal.append'],
    approvalPolicy: 'never',
    idempotency: 'required',
    timeoutMs: 30000,
    inputSchema: {
      type: 'object',
      properties: { briefDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
      required: ['briefDigest'],
      additionalProperties: false
    },
    execute: async ({ briefDigest }) => runtime.recordWorldGameRealityFromMission({ briefDigest })
  };
}
