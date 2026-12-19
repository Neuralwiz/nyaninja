import { compileResearchRoleProtocol, verifyResearchRoleProtocol } from '../reality/research-role-protocol.mjs';

export function createResearchRoleProtocolTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_ROLE_PROTOCOL_EMITTER_REQUIRED');
  return {
    name: 'mission_research_role_protocol',
    description: 'Compile isolated specialist research-role briefs: two independent hypothesis scouts, adversarial reviewer, experiment designer, independent verifier and memory curator. This defines information boundaries and stage dependencies; it does not itself invoke separate model sessions.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: {
      question: { type: 'string', minLength: 1, maxLength: 1200 },
      evidence: { type: 'array', maxItems: 128, items: { type: 'object', additionalProperties: true } },
      constraints: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 500 } }
    }, required: ['question'], additionalProperties: false },
    execute: async input => {
      const protocol = compileResearchRoleProtocol(input);
      if (!verifyResearchRoleProtocol(protocol)) throw new Error('RESEARCH_ROLE_PROTOCOL_REPLAY_FAILED');
      const receipt = { ...protocol };
      emit({ type: 'mission.research_roles_proposed', status: 'observed',
        protocolSha256: protocol.protocolSha256, roleIds: protocol.roles.map(role => role.id),
        independence: protocol.independence, receipt });
      return receipt;
    }
  };
}
