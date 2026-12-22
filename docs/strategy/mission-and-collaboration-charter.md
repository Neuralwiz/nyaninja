# NyaNinja — mission, research and collaboration charter

**Status:** strategic direction for the project; capability claims remain evidence-gated.  
**North star:** build a durable, independently verifiable engineering capability that creates real value, attracts serious collaborators and can grow into a lasting technical venture.

## 1. What we are building

NyaNinja is not being optimized primarily as a product to sell or as another general-purpose AI assistant.

We are building a unified autonomous engineering system: one Operator that can understand a real project, reason about its intended behaviour, use controlled execution environments, change it within explicit authority, observe the result and submit its own work to independent verification.

The original proving ground was game engineering because it forces the system to connect source code, assets, runtime behaviour, player input, visual quality and regression risk. The underlying capabilities should remain useful beyond games.

The ambition is large; the claims must stay small until evidence earns them.

## 2. The strategic thesis

A language model can generate code. NyaNinja's intended value is the integrated capability around the model:

1. **Project understanding:** derive a working model from unfamiliar source, documentation, assets, build contracts and observed runtime behaviour.
2. **Reality access:** execute and interact with the actual project in a controlled environment rather than infer success from source text.
3. **Bounded evolution:** form hypotheses, choose changes, create isolated candidates and preserve the original state.
4. **Independent challenge:** test whether the change solves the real problem, detect regressions and reject unsupported claims.
5. **Continuity:** retain source-bound Mission history, decisions, artifacts and evidence so long-running work can recover and be reviewed.

The potential moat is the reliability of this whole loop across unfamiliar projects—not a proprietary prompt, a collection of agents, or a feature checklist.

This thesis is a research direction, not a claim that NyaNinja already outperforms existing systems.

## 3. One system, four workstreams

These are workstreams over the same Operator, Mission, policy, source context and evidence lifecycle. They are not separate products, agents, journals or schedulers.

### A. Core engineering

Make the single Operator dependable: identity and authorization, project snapshots, execution, Mission continuity, repair, browser/runtime access, evidence and recovery.

### B. Game Lab

Use real game projects to develop and test project understanding, gameplay diagnosis, asset integration, game evolution and player-experience verification.

### C. Proof and research

Maintain controlled fixtures, hidden holdouts, external-project trials, matched baselines, negative controls and independent review. Publish methods and results with limitations, not marketing scores.

### D. Collaboration and stewardship

Make it easy for qualified developers, researchers, studios and institutions to inspect the work, propose experiments, contribute safely and build a relationship without surrendering ownership or weakening security.

## 4. The flagship proof

The first signature demonstration is:

> Give NyaNinja an unfamiliar, permission-compatible game project and a goal. It must discover how the project works, identify and reproduce a real gameplay or engineering problem, create its own bounded candidate change, run the exact candidate, and let an independent verifier decide whether the result improved without unacceptable regressions.

A valid demonstration includes the untouched baseline, pinned source revision, exact task, tool/model versions, all interventions, candidate patch, runtime captures, test outputs, verifier identity and final evidence bundle.

A build, screenshot, generated patch or successful fixture test alone is not enough.

The [Autonomous Game Engineering Benchmark](../experiments/autonomous-game-engineering-benchmark.md) defines the acceptance gates. It must remain the authority for benchmark claims; this charter does not override it.

## 5. Evidence before reputation

Use explicit maturity labels in internal and external communication:

- **Implemented:** code exists and its relevant tests pass.
- **Integrated:** the real product path calls it under the intended authority and state model.
- **Environment verified:** required external services and runtime configuration were exercised.
- **Demonstrated:** a complete, repeatable scenario succeeded and its evidence is retained.
- **Externally validated:** an independent party reviewed or reproduced the result.
- **Not run / unknown / blocked:** the work has not been proven; do not imply otherwise.

Every public capability statement should point to a specific demonstration, commit, test run or evidence package. Keep failed attempts and limitations available for review. Do not select only favourable runs.

## 6. Collaboration strategy

The goal is to create reasons for serious people to approach, evaluate and collaborate with us. This does not depend on selling access to NyaNinja.

Potential collaboration paths:

| Partner type | A useful first collaboration |
|---|---|
| Game studio | Provide a permissioned project or isolated reproduction target; review whether a detected issue and repair are genuinely useful |
| Game technology / engine team | Challenge runtime, asset, build or gameplay integration against a representative project |
| AI or systems research group | Independently evaluate planning, tool use, recovery, causal diagnosis and verifier independence |
| University / applied research group | Co-design a controlled study, benchmark protocol or student research project |
| Experienced independent engineer | Review architecture, threat model, benchmark integrity or one bounded implementation |
| Infrastructure / platform partner | Help validate secure execution, artifact storage, identity, observability or scalable runtime operation |

Start with a small, well-scoped technical evaluation—not a broad request for investment or a vague strategic partnership.

A first partner package should contain:
- a concise system and research brief;
- a short, permissioned live demonstration;
- a reproducible evidence bundle;
- architecture and security boundaries;
- known limitations and the next measurable research question;
- a clear, low-risk request of the partner (for example: one project, one review session, or one benchmark challenge).

No partner endorsement, customer result or independent validation may be implied before it exists.

## 7. Protect the work while making it inspectable

- Keep credentials, private customer source, security-sensitive implementation details and unpublished exploit material out of public demonstrations.
- Use explicit permission and scope for every external repository; pin the source revision and define retention before execution.
- Share evidence and outcomes by default; share proprietary implementation details only deliberately.
- Keep a clear inventory of original work, third-party dependencies, licenses, model/provider dependencies and contribution provenance.
- Contributions require a documented license/ownership arrangement before they are merged into core.
- Do not grant exclusivity, transfer core IP or promise equity in an informal technical conversation. Obtain qualified legal advice before binding agreements, company formation, investment or IP transfer.
- Prefer reversible, non-exclusive evaluation agreements until there is a concrete reason to do otherwise.

The project can be open enough to earn trust without publishing every implementation detail or exposing other people's data.

## 8. A durable venture, not a premature company structure

Build venture readiness before making legal structure the main task:

1. Establish who owns the repository, domains, credentials, original code and third-party obligations.
2. Keep reproducible technical records, decision history and contributor provenance.
3. Measure real infrastructure/model costs and the resources required to reproduce demonstrations.
4. Create a small external advisory/review circle based on relevant expertise, not titles.
5. Explore company structure, grants, research partnerships, sponsorship or investment only when a specific opportunity and its obligations are understood.

A company may become the right vehicle. It is not proof of technical value, and incorporation alone does not create a durable business.

## 9. Long-term stewardship and family

The work should be documented so that it can outlive any one person's memory: clear architecture, reproducible setup, ownership records, decision logs, security practices and a maintainable roadmap.

Frank may one day choose to learn, experiment or contribute if he is interested. Keep that door open through accessible learning projects and good documentation, without making him responsible for the project's success or assuming a future role on his behalf.

## 10. Decision filter

Before starting a major upgrade, answer:

1. Does it increase a real end-to-end capability?
2. Can we verify the improvement independently?
3. Does it strengthen reliability, safety, generalization or usability on real projects?
4. Does it create a useful demonstration or a credible collaboration opportunity?
5. Does it reuse and strengthen the single Operator rather than create a parallel system?
6. Can we maintain and explain it?

Prefer a smaller complete capability over several disconnected abstractions.

## 11. Historical game-first sequence (superseded)

The active engineering priority is defined exclusively by [Engineering core focus](engineering-core-focus-2026-12-21.md). The following original sequence is retained as a historical research and collaboration plan, not an active implementation queue. Game-specific expansion is deferred until the general engineering acceptance gate is met.

1. **Close the model-generated game repair proof:** connect the existing model-generated Repair Agent candidate path to the frozen browser-game evaluator and bind the result to the same source, patch, artifact and Mission identity.
2. **Prove the verifier boundary:** evaluator outside candidate write scope; fresh independent verification; negative controls that must be rejected.
3. **Run unfamiliar external projects:** attempt at least three permission-compatible games, record every result, and complete the full loop on at least two before claiming repeatability.
4. **Prepare the collaboration demonstration:** use one externally reviewable project with permission, a polished before/after experience and replayable evidence.
5. **Invite targeted independent review:** ask qualified people to challenge the evidence, not merely praise the concept.
6. **Expand only from demonstrated strengths:** grow into broader engineering domains after the game-engineering capability is repeatable.

The enduring principle is proof before branding or organizational expansion; the current proof target is the non-game engineering loop.
