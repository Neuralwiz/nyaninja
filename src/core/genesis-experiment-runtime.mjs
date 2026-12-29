import {createHash} from 'node:crypto';
import {buildDiscoveryAtlas} from './engineering-discovery-atlas.mjs';
import {buildWorldState} from './genesis-world-state.mjs';
import {verifyBeamResult} from './genesis-beam-verifier.mjs';
import {runBeamDiscovery} from './engineering-beam-discovery.mjs';
import {runBeamScreening,createBeamScreeningTool} from './engineering-beam-tool.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function evolveBeam({conditions,baseline,axes,generations=4,evaluationBudget=32}){
 if(!Number.isInteger(generations)||generations<1||generations>16||!Number.isInteger(evaluationBudget)||evaluationBudget<2||evaluationBudget>64)throw Error('GENESIS_BUDGET_INVALID');
 if(!baseline||/^g\d+_\d+$/.test(baseline.id))throw Error('GENESIS_RESERVED_BASELINE_ID');
 const contract={conditions,baseline,axes,generations,evaluationBudget};
 const contractSha256=hash(contract);
 const initial=runBeamScreening({...conditions,candidates:[baseline]});
 if(!initial.results[0].feasible)throw Error('GENESIS_FEASIBLE_BASELINE_REQUIRED');
 let best=initial.results[0],evaluations=1,previousGenerationSha256=contractSha256;
 const metrics={massKg:'kg',stressPa:'Pa',deflectionM:'m',widthM:'m',heightM:'m'};
 if(!Array.isArray(axes)||axes.length!==2||axes.some(a=>!a||!Object.hasOwn(metrics,a.metric)||metrics[a.metric]!==a.unit))throw Error('DISCOVERY_METRIC_INVALID');
 const observation=(r,evidenceSha256)=>({id:r.id,evidenceSha256,coordinates:axes.map(a=>r[a.metric]),score:r.massKg,feasible:r.feasible});
 const history=[],all=[observation(best,initial.evidenceSha256)],seen=new Set([hash([best.widthM,best.heightM])]);
 for(let g=0;g<generations&&evaluations<evaluationBudget;g++){
  const step=.2/2**g,candidates=[];
  for(const [w,h] of [[1-step,1],[1,1-step],[1-step,1+step],[1+step,1-step]]){
   const widthM=best.widthM*w,heightM=best.heightM*h,key=hash([widthM,heightM]);
   if(widthM<.0001||heightM<.0001||widthM>conditions.lengthM/10||heightM>conditions.lengthM/10||seen.has(key)||evaluations+candidates.length>=evaluationBudget)continue;
   seen.add(key);candidates.push({id:'g'+g+'_'+candidates.length,widthM,heightM});
  }
  if(!candidates.length)continue;
  const result=runBeamDiscovery({conditions,baseline:{id:best.id,widthM:best.widthM,heightM:best.heightM},candidates,axes});
  evaluations+=candidates.length;
  const winner=result.screening.results.filter(r=>r.feasible).sort((a,b)=>a.massKg-b.massKg||a.deflectionM-b.deflectionM)[0];
  const candidateChecks=result.screening.results.map(candidate=>verifyBeamResult(conditions,candidate));
  if(candidateChecks.some(check=>!check.passed))throw Error('GENESIS_CANDIDATE_VERIFICATION_FAILED');
  all.push(...result.screening.results.slice(1).map(r=>observation(r,result.screening.evidenceSha256)));
  const check=verifyBeamResult(conditions,winner);
  if(!check.passed)throw Error('GENESIS_GENERATION_VERIFICATION_FAILED');
  const generation={generation:g,contractSha256,previousGenerationSha256,baseline:best,winner,candidates:result.screening.results,feedbackSha256:result.feedbackSha256,screeningSha256:result.screening.evidenceSha256,verificationSha256:check.verificationSha256,candidateVerificationSha256:hash(candidateChecks),evaluations};
  previousGenerationSha256=hash(generation);
  history.push({...generation,generationSha256:previousGenerationSha256});
  best=winner;
 }
 const atlas=buildDiscoveryAtlas({experimentSha256:contractSha256,axes,objective:'min',candidates:all});
 const replay=runBeamScreening({...conditions,candidates:[{id:best.id,widthM:best.widthM,heightM:best.heightM}]});
 const replayMatches=JSON.stringify(replay.results[0])===JSON.stringify(best);
 const formulaCheck=verifyBeamResult(conditions,best);
 const body={schema:'nyaninja/genesis-beam-evolution/v1',formulaCheck,contract,contractSha256,historyHeadSha256:previousGenerationSha256,initial:initial.results[0],best,evaluations,evaluationBudget,solverEvaluations:evaluations+history.length+1,solverAccounting:'evaluationBudget limits unique designs; solverEvaluations includes repeated baseline and replay; archive uses existing observations',history,atlas,replayMatches,replaySha256:replay.evidenceSha256,verification:'same_solver_replay',physicalValidation:'not_run',independentVerification:'not_run',globalOptimality:'not_established'};
 return {...body,evolutionSha256:hash(body)};
}

export const GENESIS_BEAM_MEMORY_SCHEMA = 'nyaninja/genesis-beam-memory/v1';

export function createGenesisBeamMemoryRecord({ projectId, report, worldState = null } = {}) {
  if (typeof projectId !== 'string' || !projectId || !report || report.schema !== 'nyaninja/genesis-beam-evolution/v1') {
    throw Error('GENESIS_MEMORY_INVALID');
  }
  if (!verifyGenesisHistory(report) || report.formulaCheck?.passed !== true || report.replayMatches !== true) {
    throw Error('GENESIS_MEMORY_UNVERIFIED');
  }
  return Object.freeze({
    schema: GENESIS_BEAM_MEMORY_SCHEMA,
    projectId,
    evolutionSha256: report.evolutionSha256,
    contractSha256: report.contractSha256,
    worldSha256: worldState?.worldSha256 ?? null,
    conditions: { ...report.contract.conditions },
    best: {
      id: report.best.id,
      widthM: report.best.widthM,
      heightM: report.best.heightM,
      massKg: report.best.massKg,
      stressPa: report.best.stressPa,
      deflectionM: report.best.deflectionM
    },
    evaluations: report.evaluations,
    verification: report.verification,
    physicalValidation: 'not_run',
    independentVerification: 'not_run',
    grantsPermission: false
  });
}

const GENESIS_MEMORY_LIMIT = 3;
const recency = row => Date.parse(row?.updatedAt ?? row?.createdAt ?? '') || 0;
const newestGenesis = records => (Array.isArray(records) ? records : [])
  .filter(row => row?.status === 'active' && row.metadata?.schema === GENESIS_BEAM_MEMORY_SCHEMA)
  .sort((left, right) => recency(right) - recency(left));

export function renderGenesisBeamSummary(records) {
  const rows = newestGenesis(records).slice(0, GENESIS_MEMORY_LIMIT);
  if (!rows.length) return null;
  return 'STORED GENESIS BEAM RESULTS (analytical same-solver replay only; not physical validation or permission):\n' +
    rows.map(row => {
      const item = row.metadata;
      return '- evolution ' + String(item.evolutionSha256).slice(0, 12) +
        ' best ' + item.best.id + ' ' + item.best.widthM + 'x' + item.best.heightM +
        ' massKg=' + item.best.massKg + ' conditions=' + JSON.stringify(item.conditions ?? null) + ' physicalValidation=not_run';
    }).join('\n');
}

export function createGenesisExperimentTool({ emit, projectId, projectMemoryStore = null, missionId = null, runId = null } = {}) {
  const beam = createBeamScreeningTool({ emit }).inputSchema;
  const { candidates, ...conditions } = beam.properties;
  const number = { type: 'number' };
  return {
    name: 'genesis_beam_evolution',
    description: 'Run bounded deterministic beam design evolution from a feasible baseline. Mass minimization with stress and deflection constraints, archive and same-solver replay. Analytical only; no independent physical validation. A passed result is stored as project reference data for later missions.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        conditions: { type: 'object', properties: conditions, required: Object.keys(conditions), additionalProperties: false },
        baseline: candidates.items,
        axes: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'object', properties: { metric: { type: 'string' }, unit: { type: 'string' }, min: number, max: number, bins: { type: 'integer', minimum: 2, maximum: 32 } }, required: ['metric', 'unit', 'min', 'max', 'bins'], additionalProperties: false } },
        generations: { type: 'integer', minimum: 1, maximum: 16 },
        evaluationBudget: { type: 'integer', minimum: 2, maximum: 64 }
      },
      required: ['conditions', 'baseline', 'axes', 'generations', 'evaluationBudget'],
      additionalProperties: false
    },
    execute: async input => {
      const r = evolveBeam(input);
      const passed = r.replayMatches && r.formulaCheck.passed && verifyGenesisHistory(r);
      const worldState = passed && projectId ? projectGenesisWorld(projectId, r) : null;
      let stored = { status: 'not_run', reason: passed ? 'GENESIS_MEMORY_UNAVAILABLE' : 'GENESIS_NOT_PASSED' };
      if (passed && projectMemoryStore?.remember && projectId) {
        try {
          const metadata = createGenesisBeamMemoryRecord({ projectId, report: r, worldState });
          const previous = typeof projectMemoryStore.list === 'function' ? newestGenesis(await projectMemoryStore.list({ projectId })) : [];
          const same = previous.find(row => row.metadata.evolutionSha256 === r.evolutionSha256);
          const replaced = same ?? (previous.length >= GENESIS_MEMORY_LIMIT ? previous.at(-1) : null);
          await projectMemoryStore.remember({
            ...(replaced?.id ? { supersedes: replaced.id } : {}),
            projectId,
            kind: 'lesson',
            by: 'agent',
            text: ('Genesis beam ' + r.best.id + ' ' + r.evolutionSha256.slice(0, 12) + ' analytical replay only').slice(0, 400),
            source: { missionId, runId },
            metadata
          });
          stored = { status: 'stored', evolutionSha256: r.evolutionSha256, grantsPermission: false };
        } catch (error) {
          stored = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 80) };
        }
      }
      emit({
        type: 'engineering.genesis_evolution_observed',
        evolutionSha256: r.evolutionSha256,
        contractSha256: r.contractSha256,
        replayMatches: r.replayMatches,
        worldSha256: worldState?.worldSha256 ?? null,
        independentVerification: r.independentVerification
      });
      return { status: passed ? 'passed' : 'failed', ...r, worldState, stored };
    }
  };
}

export function verifyGenesisHistory(report){
 if(!report||!Array.isArray(report.history)||report.history.length>16)return false;
 const {evolutionSha256,...body}=report;
 if(hash(body)!==evolutionSha256||!report.contract||hash(report.contract)!==report.contractSha256||report.contract.evaluationBudget!==report.evaluationBudget)return false;
 let previous=report.contractSha256,best=report.initial,evaluations=1,lastGeneration=-1;
 for(const entry of report.history){
  const {generationSha256,...generation}=entry;
  if(hash(generation)!==generationSha256||entry.previousGenerationSha256!==previous||entry.contractSha256!==report.contractSha256||hash(entry.baseline)!==hash(best)||!Number.isInteger(entry.generation)||entry.generation<=lastGeneration||!Array.isArray(entry.candidates)||entry.candidates.length<2||entry.candidates.length>5||!entry.winner?.feasible||entry.winner.massKg>best.massKg||!entry.candidates.some(c=>hash(c)===hash(entry.winner)))return false;
  const checks=entry.candidates.map(candidate=>verifyBeamResult(report.contract.conditions,candidate));
  if(checks.some(check=>!check.passed)||hash(checks)!==entry.candidateVerificationSha256||verifyBeamResult(report.contract.conditions,entry.winner).verificationSha256!==entry.verificationSha256)return false;
  evaluations+=entry.candidates.length-1;
  if(entry.evaluations!==evaluations||evaluations>report.evaluationBudget)return false;
  previous=generationSha256;best=entry.winner;lastGeneration=entry.generation;
 }
 return verifyBeamResult(report.contract.conditions,report.initial).passed&&verifyBeamResult(report.contract.conditions,report.best).passed&&previous===report.historyHeadSha256&&hash(best)===hash(report.best)&&evaluations===report.evaluations;
}

export function projectGenesisWorld(projectId,report){
 if(!verifyGenesisHistory(report)||!report.formulaCheck?.passed||!report.replayMatches)throw Error('GENESIS_WORLD_UNVERIFIED_REPORT');
 const nodes=[{id:'contract',kind:'experiment_contract',sha256:report.contractSha256,dependencies:[]},{id:'initial',kind:'design',sha256:hash(report.initial),dependencies:[{id:'contract',sha256:report.contractSha256}]}];
 let parent=nodes[1];
 for(const g of report.history){
  const node={id:'generation:'+g.generation,kind:'experiment_generation',sha256:g.generationSha256,dependencies:[{id:'contract',sha256:report.contractSha256},{id:parent.id,sha256:parent.sha256}]};
  nodes.push(node);parent=node;
 }
 nodes.push({id:'selected-design',kind:'design',sha256:hash(report.best),dependencies:[{id:parent.id,sha256:parent.sha256}]});
 nodes.push({id:'verification',kind:'analytical_verification',sha256:report.formulaCheck.verificationSha256,dependencies:[{id:'selected-design',sha256:hash(report.best)},{id:'contract',sha256:report.contractSha256}]});
 return buildWorldState({projectId,nodes});
}
