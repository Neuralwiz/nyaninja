import test from 'node:test';
import assert from 'node:assert/strict';
import {
  missionPolicyMessage, chatAgentPolicy, chatReasoningEffort, chatModelForMessage, isQuickBoundedGameRequest,
  isQuickArcadeRequest, projectAssetScopeForGoal, shouldOfferGameAssetTools,
  sourcesReadFromReceipts, searchCandidatesFromReceipts, partialReadExcerpts, swedishToolLabel, isBrowserExecutionRequest, shouldResumeRepairVerification,
  isPublicResearchRequest, isMissionResearchRequest, isGameSimulationRequest, isOrdinaryChatQuestion,
  isDirectKnowledgeQuestion, isIndependentWebMission, isOwnProductSourceRequest, isRepositoryEngineeringRequest,
  isSimpleConversation, isBoundedSourceInspectRequest, composeAdaptiveResourcePlan,
  isSourceInspectionRequest, isEngineeringRepairRequest, isConstructionExecutionRequest
} from '../src/runner/chat-policy.mjs';

test('chat policy keeps bounded-game optimization narrow and backwards compatible', () => {
  const prompt = 'Skapa ett enkelt Snake-spel med poäng och restart-knapp';
  assert.equal(isQuickBoundedGameRequest(prompt), true);
  assert.equal(isQuickArcadeRequest(prompt), true);
  assert.equal(isQuickBoundedGameRequest('Build a multiplayer open-world game'), false);
  assert.equal(chatReasoningEffort({ message: prompt }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Bygg ett stort RPG med berättelse' }), 'medium');
  assert.equal(chatReasoningEffort({ message: 'Explain DNS' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'What is the latest game engine news?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Build a multiplayer open-world game' }), 'medium');
});

test('chat model routing uses the economical model by default and escalates complex engineering', () => {
  assert.equal(chatModelForMessage({ message: 'Explain DNS' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'How is NyaNinja doing today?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'What is the latest game engine news?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Explain what a roguelike is' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Build a multiplayer open-world game' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Audit NyaNinja for unnecessary paid API calls and security bugs' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Can the webagent sign into a site?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'What is NyaNinja?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Explain Godot' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'How does the WebAgent work?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Skapa ett enkelt Snake-spel' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Refactor the NyaNinja agent-model gateway and verify the full chain' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Build a multiplayer open-world game' }), 'grok-4.7');
});

test('interactive website tasks are escalated while explanatory WebAgent questions stay economical', () => {
  const chessRequest = 'Kan du gå in på min Chess hemsida och spela en match och där jag kan se i webby eller något medans du spelar? Inne på min railway finns sovereign chess hostat där du kan spela mot stockfish';
  assert.equal(isBrowserExecutionRequest(chessRequest), true);
  assert.equal(chatModelForMessage({ message: chessRequest }), 'grok-4.7');
  assert.equal(chatReasoningEffort({ message: chessRequest }), 'medium');
  assert.equal(isBrowserExecutionRequest('How does the WebAgent work?'), false);
  assert.equal(isBrowserExecutionRequest('Can the webagent sign into a site?'), false);
  assert.equal(chatModelForMessage({ message: 'How does the WebAgent work?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Can the webagent sign into a site?' }), 'grok-4.3');
  assert.equal(isBrowserExecutionRequest('Can you open my chess website and play a match?'), true);
  assert.equal(isBrowserExecutionRequest('Find my Sovereign Chess service in Railway'), true);
  assert.equal(chatModelForMessage({ message: 'Find my Sovereign Chess service in Railway' }), 'grok-4.7');
  const liveGithubIssues = 'gå till github.com/cloudflare/agents, öppna Issues och hämta titel och nummer';
  assert.equal(isBrowserExecutionRequest(liveGithubIssues), true);
  assert.equal(chatAgentPolicy({ message: liveGithubIssues }).maxRunCostUsd, 2);
  const repositoryFilename = 'Find the bug in src/core/agent-loop.mjs and fix it';
  assert.equal(isBrowserExecutionRequest(repositoryFilename), false);
  assert.equal(chatAgentPolicy({ message: repositoryFilename }).maxRunCostUsd, 0);
  assert.equal(isBrowserExecutionRequest('Undersök apple.com och sammanfatta startsidan'), false);
  assert.equal(isIndependentWebMission('Gå till apple.com och öppna Mac-sidan'), true);
  assert.equal(isPublicResearchRequest('Undersök apple.com och sammanfatta startsidan'), true);
  const simpleBrowserGame = 'Play a simple game in my browser';
  assert.equal(isQuickBoundedGameRequest(simpleBrowserGame), true);
  assert.equal(chatModelForMessage({ message: simpleBrowserGame }), 'grok-4.7');
  assert.equal(chatReasoningEffort({ message: simpleBrowserGame }), 'medium');
  const browserPolicy = chatAgentPolicy({ message: simpleBrowserGame });
  assert.equal(browserPolicy.maxSteps, 100);
  assert.equal(browserPolicy.maxToolCalls, 300);
  assert.equal(browserPolicy.maxContextImages, 2);
  assert.equal(chatAgentPolicy({ message: 'Build a 3D model in Blender of a core and an arm.' }).maxContextImages, 12);
  assert.equal(browserPolicy.maxRunCostUsd, 2);
  assert.equal(chatAgentPolicy({ message: 'Explain DNS' }).maxRunCostUsd, 0);
});

test('pending repair verification resumes only for a project continuation, not ordinary questions', () => {
  assert.equal(shouldResumeRepairVerification('Fortsätt med reparationen och verifiera ändringen'), true);
  assert.equal(shouldResumeRepairVerification('Continue the repair and verify the change'), true);
  assert.equal(shouldResumeRepairVerification('Kör på'), true);
  assert.equal(shouldResumeRepairVerification('What does repair verification mean?'), false);
  assert.equal(shouldResumeRepairVerification('Vad tycker du om schack?'), false);
  assert.equal(shouldResumeRepairVerification('Explain how the repair verifier works'), false);
});

test('chat policy preserves mission execution budgets', () => {
  const quick = chatAgentPolicy({ message: 'Skapa ett enkelt Snake-spel' });
  const normal = chatAgentPolicy({ message: 'Explain DNS' });
  const paidNormal = chatAgentPolicy({ message: 'Explain DNS', modelProvider: 'xai' });
  const localNormal = chatAgentPolicy({ message: 'Explain DNS', modelProvider: 'ollama' });
  assert.equal(quick.maxSteps, 36);
  assert.equal(quick.maxToolCalls, 56);
  assert.equal(normal.maxSteps, 100);
  assert.equal(normal.maxToolCalls, 300);
  assert.equal(paidNormal.maxModelTimeoutRetries, 0);
  assert.equal(localNormal.maxModelTimeoutRetries, 1);
  assert.equal(quick.maxModelTimeoutRetries, 0);
});

test('asset scope follows current task and product intent', () => {
  assert.equal(projectAssetScopeForGoal('Create a Diablo-like game', 'Make armor more detailed'), 'game');
  assert.equal(projectAssetScopeForGoal('Create a game', 'Build a website for the studio'), 'product');
  assert.equal(projectAssetScopeForGoal('Create a website', 'Add a game trailer'), 'product');
});

test('own-codebase requests bind NyaNinja source instead of the empty Studio workspace', () => {
  const prompt = 'Undersök din egen kodbas. Identifiera ett verkligt problem, analysera grundorsaken, planera en lösning, implementera den, kör relevanta tester, granska resultatet och skapa en verifierad pull request.';
  assert.equal(isRepositoryEngineeringRequest(prompt), true);
  assert.equal(isOwnProductSourceRequest(prompt), true);
  assert.equal(isOwnProductSourceRequest('Skapa ett enkelt Snake-spel'), false);
});

test('defect reports keep the engineering catalog without requiring an explicit repo noun', () => {
  assert.equal(isRepositoryEngineeringRequest('The checkout button returns 500'), true);
  assert.equal(isRepositoryEngineeringRequest('CI failing on the health worker test'), true);
  assert.equal(isRepositoryEngineeringRequest('Login-formuläret fungerar inte efter deploy'), true);
  assert.equal(isRepositoryEngineeringRequest('Vad är DNS?'), false);
  assert.equal(isRepositoryEngineeringRequest('Kontrollera min anslutna GitHub-identitet och hämta senaste commit på main i Neuralwiz/nyaninja.'), true);
  assert.equal(isRepositoryEngineeringRequest('Fetch latest commit from GitHub'), true);
  assert.equal(isRepositoryEngineeringRequest('Lista mina spel'), false);
  assert.equal(isRepositoryEngineeringRequest('Tests fail after the last change'), true);
  assert.equal(isRepositoryEngineeringRequest('Knappen fungerar inte'), true);
  assert.equal(isRepositoryEngineeringRequest('Spara-knappen ger 500'), true);
  assert.equal(isRepositoryEngineeringRequest('Efter deploy fungerar inloggningen inte'), true);
  assert.equal(isRepositoryEngineeringRequest('Auth webhook times out'), true);
  assert.equal(isRepositoryEngineeringRequest('Kan du felsöka varför testerna failar?'), true);
  assert.equal(isOrdinaryChatQuestion('Kan du felsöka varför testerna failar?'), false);
  assert.equal(composeAdaptiveResourcePlan({ message: 'Kan du felsöka varför testerna failar?' }).toolScope, 'full');
  assert.equal(isOrdinaryChatQuestion('Vad är DNS?'), true);
  const followUp = composeAdaptiveResourcePlan({
    message: 'The checkout button returns 500',
    ownerGoal: 'Audit NyaNinja for unnecessary paid API calls and security bugs',
    remainingUsd: 0.9
  });
  assert.equal(followUp.toolScope, 'full');
  assert.equal(followUp.promptScope, 'full');
  assert.equal(
    missionPolicyMessage({
      message: 'The checkout button returns 500',
      ownerGoal: 'Audit NyaNinja for unnecessary paid API calls and security bugs',
      hasMission: true
    }).includes('Audit NyaNinja'),
    true
  );
});

test('tool labels have stable fallbacks and asset availability is configuration based', () => {
  assert.equal(swedishToolLabel('browser_act'), 'Utför ett webbsteg');
  assert.equal(swedishToolLabel('browser_unknown'), 'Arbetar i webbläsaren');
  assert.equal(swedishToolLabel('github_inspect_public_source'), 'Läser publik GitHub-källkod');
  assert.equal(swedishToolLabel('github_diagnose_source'), 'Diagnostiserar källåtkomst');
  assert.equal(swedishToolLabel('product_source_save_patch'), 'Sparar ändringarna som en patch');
  assert.equal(swedishToolLabel('github_writeback_publish'), 'Publicerar en godkänd GitHub-ändring');
  assert.equal(shouldOfferGameAssetTools('configured'), true);
  assert.equal(shouldOfferGameAssetTools(' '), false);
  assert.equal(shouldOfferGameAssetTools(null), false);
});

test('read-source projection accepts only successful read receipts and bounds output', () => {
  const receipts = [
    { kind: 'tool', status: 'ok', name: 'web_read', output: { status: 'ok', url: 'https://example.com/a', title: 'A', totalChars: 12 } },
    { kind: 'tool', status: 'failed', name: 'web_read', output: { status: 'ok', url: 'https://example.com/b' } },
    { kind: 'tool', status: 'ok', name: 'browser_read', output: { status: 'error', url: 'https://example.com/c' } },
    { kind: 'tool', status: 'ok', name: 'browser_snapshot', output: { status: 'ok', url: 'http://preview.internal/', title: 'Preview' } }
  ];
  assert.deepEqual(sourcesReadFromReceipts(receipts), [
    { title: 'A', url: 'https://example.com/a', via: 'web_read', receiptId: null, chars: 12 }
  ]);
  assert.deepEqual(searchCandidatesFromReceipts([
    { kind: 'tool', status: 'ok', name: 'search_web', output: { sources: [
      { title: 'Docs', url: 'https://example.com/docs' },
      { title: 'Local', url: 'http://localhost/secret' }
    ] } },
    { kind: 'tool', status: 'failed', name: 'search_web', output: { sources: [{ url: 'https://example.com/failed' }] } }
  ]), [
    { title: 'Docs', url: 'https://example.com/docs', via: 'search_web', receiptId: null, read: false }
  ]);
  assert.deepEqual(partialReadExcerpts([
    { url: 'https://example.com/a', text: 'Alpha page body with enough text to quote.' },
    { url: 'https://unread.example/', text: 'This page was never read.' }
  ], receipts), [
    { url: 'https://example.com/a', title: 'A', excerpt: 'Alpha page body with enough text to quote.', truncated: false }
  ]);
  assert.deepEqual(partialReadExcerpts([
    { url: 'https://example.com/a', text: 'x'.repeat(40) }
  ], receipts, { maxChars: 12 }), [
    { url: 'https://example.com/a', title: 'A', excerpt: 'xxxxxxxxxxxx', truncated: true }
  ]);
});

test('research labs stay scoped to explicit science work, while game simulations stay on game turns', () => {
  assert.equal(isMissionResearchRequest('What is the latest game engine news?'), false);
  assert.equal(isMissionResearchRequest('Skapa ett enkelt Snake-spel'), false);
  assert.equal(isMissionResearchRequest('Jämför två hypoteser med ett habitat-experiment'), true);
  assert.equal(isMissionResearchRequest('Hydrate research memory from the journal'), true);
  assert.equal(isMissionResearchRequest('Kör en intelligence cycle efter forskningsminne'), true);
  assert.equal(isGameSimulationRequest('Skapa ett enkelt Snake-spel'), true);
  assert.equal(isGameSimulationRequest('What is the latest game engine news?'), false);
});

test('mission follow-ups keep engineering tools when the bound goal is project work', () => {
  assert.equal(isPublicResearchRequest('jämför de två filerna'), true);
  assert.equal(isPublicResearchRequest('jämför de två filerna', { ownerGoal: 'Skapa ett enkelt Snake-spel med poäng' }), false);
  assert.equal(isPublicResearchRequest('undersök källor för sprites', { ownerGoal: 'Build a multiplayer open-world game' }), false);
  assert.equal(isPublicResearchRequest('jämför implementationerna', { ownerGoal: 'Audit NyaNinja for unnecessary paid API calls and security bugs' }), false);
  assert.equal(isPublicResearchRequest('undersök vem som vann VM', { ownerGoal: 'Vad är DNS?' }), true);
  assert.equal(chatAgentPolicy({ message: 'jämför de två filerna', ownerGoal: 'Skapa ett enkelt Snake-spel med poäng' }).maxContextChars, 160_000);
  assert.equal(chatAgentPolicy({ message: 'undersök vem som vann VM' }).maxContextChars, 96_000);
});

test('mission continuation preserves engineering complexity without contaminating unrelated questions',()=>{
  const ownerGoal='Build a multiplayer open-world game';
  const message=missionPolicyMessage({message:'fortsätt',ownerGoal,hasMission:true});
  assert.equal(chatModelForMessage({message}),'grok-4.7');
  assert.equal(chatReasoningEffort({message}),'medium');
  assert.equal(missionPolicyMessage({message:'Vad är DNS?',ownerGoal,hasMission:true}),'Vad är DNS?');
  assert.equal(missionPolicyMessage({message:'fortsätt',ownerGoal,hasMission:false}),'fortsätt');
  const quick=missionPolicyMessage({message:'fortsätt',ownerGoal:'Skapa ett enkelt Snake-spel med poäng och restart-knapp',hasMission:true});
  assert.equal(chatAgentPolicy({message:quick}).maxSteps,36);
  assert.equal(chatAgentPolicy({message}).maxSteps,100);
  assert.equal(chatAgentPolicy({ message: 'Reparera den här funktionen och kör testerna' }).maxOpenPlanContinuations, 6);
  assert.equal(chatAgentPolicy({ message: 'Vad är DNS?' }).maxOpenPlanContinuations, 6);
  assert.equal(chatAgentPolicy({ message: 'Say hello in one word.' }).maxOpenPlanContinuations, 2);
});

test('ordinary knowledge questions stay on the short chat path', () => {
  assert.equal(isOrdinaryChatQuestion('Förklara kort på 3 punkter skillnaden mellan Durable Objects och vanlig serverless i Cloudflare Workers.'), true);
  assert.equal(isOrdinaryChatQuestion('Vad är DNS?'), true);
  assert.equal(isOrdinaryChatQuestion('Lägg nu till en funktion subtract(a,b) i math.js'), false);
  assert.equal(isOrdinaryChatQuestion('Bygg en enkel Pomodoro-timer i index.html'), false);
  assert.equal(isDirectKnowledgeQuestion('Förklara kort på 3 punkter skillnaden mellan Durable Objects och vanlig serverless i Cloudflare Workers.'), true);
  assert.equal(isDirectKnowledgeQuestion('Vad är DNS?'), true);
  assert.equal(isDirectKnowledgeQuestion('Vad är nytt i Godot 4.5?'), false);
  assert.equal(isDirectKnowledgeQuestion('What is the latest game engine news?'), false);
  assert.equal(isDirectKnowledgeQuestion('Lägg nu till en funktion subtract(a,b) i math.js'), false);
});

test('simple conversation and bounded inspect stay off the full Operator catalog', () => {
  assert.equal(isSimpleConversation('Say hello in one word.'), true);
  assert.equal(isSimpleConversation('Inspect GET /health in Neuralwiz/nyaninja'), false);
  assert.equal(isBoundedSourceInspectRequest('Inspect GET /health in Neuralwiz/nyaninja and report the production health tag currently served. Use github_inspect_public_source. Do not modify files.'), true);
  assert.equal(isBoundedSourceInspectRequest('Repair the health route in Neuralwiz/nyaninja'), false);
  assert.equal(isBoundedSourceInspectRequest('Diagnose a real code problem in Neuralwiz/nyaninja: inspect how GET /ready is implemented. Propose a minimal patch only if the source evidence shows a defect. Do not modify files, do not publish, and stop before writeback.'), true);
  assert.equal(composeAdaptiveResourcePlan({
    message: 'Diagnose a real code problem in Neuralwiz/nyaninja: inspect how GET /ready is implemented. Propose a minimal patch only if the source evidence shows a defect. Do not modify files, do not publish, and stop before writeback.',
    remainingUsd: 0.85
  }).toolScope, 'source_inspect');
  assert.equal(isBoundedSourceInspectRequest('Call only github_diagnose_source for Neuralwiz/nyaninja. Quote publicRead, publicError, connection, visibility and next from that receipt. Do not call github_inspect_public_source or any other tool. Do not modify files.'), true);
  const diagnoseOnly = composeAdaptiveResourcePlan({
    message: 'Call only github_diagnose_source for Neuralwiz/nyaninja. Quote publicRead, publicError, connection, visibility and next from that receipt. Do not call github_inspect_public_source or any other tool. Do not modify files.',
    remainingUsd: 0.25
  });
  assert.equal(diagnoseOnly.promptScope, 'inspect');
  assert.equal(diagnoseOnly.toolScope, 'source_inspect');
  assert.equal(diagnoseOnly.tightBudget, true);
  const hello = composeAdaptiveResourcePlan({ message: 'Say hello in one word.' });
  assert.equal(hello.promptScope, 'simple');
  assert.equal(hello.toolScope, 'none');
  assert.equal(hello.model, 'grok-4.3');
  assert.equal(hello.maxOutputTokens, 1024);
  assert.equal(hello.raisesBudgetCeiling, false);
  const inspect = composeAdaptiveResourcePlan({
    message: 'Inspect GET /health in Neuralwiz/nyaninja and report the production health tag currently served. Use github_inspect_public_source. Do not modify files.',
    remainingUsd: 0.93
  });
  assert.equal(inspect.promptScope, 'inspect');
  assert.equal(inspect.toolScope, 'source_inspect');
  assert.equal(inspect.model, 'grok-4.3');
  const repair = composeAdaptiveResourcePlan({ message: 'Repair the failing health test in Neuralwiz/nyaninja', remainingUsd: 0.9 });
  assert.equal(repair.promptScope, 'full');
  assert.equal(repair.model, 'grok-4.7');
  const tight = composeAdaptiveResourcePlan({ message: 'Repair the failing health test in Neuralwiz/nyaninja', remainingUsd: 0.1 });
  assert.equal(tight.model, 'grok-4.3');
  assert.equal(tight.tightBudget, true);
  assert.equal(tight.toolScope, 'full');
  const partner = composeAdaptiveResourcePlan({
    message: 'Report only the live Worker health tag if a read-only tool can observe it. If that capability is missing, name the missing capability and stop.',
    remainingUsd: 0.12
  });
  assert.equal(partner.promptScope, 'full');
  assert.equal(partner.toolScope, 'full');
  assert.equal(partner.tightBudget, true);
  assert.equal(partner.maxOutputTokens, 2048);
  assert.equal(partner.raisesBudgetCeiling, false);
  assert.equal(chatAgentPolicy({ message: 'Say hello in one word.' }).maxSteps, 4);
  assert.equal(isSourceInspectionRequest('Hur fungerar NyaNinjas chat?'), true);
  assert.equal(composeAdaptiveResourcePlan({ message: 'Hur fungerar NyaNinjas chat?' }).toolScope, 'full');
  assert.equal(composeAdaptiveResourcePlan({ message: 'Läs src/core/agent-loop.mjs' }).toolScope, 'full');
  assert.equal(isEngineeringRepairRequest('Reparera felet i src/core/agent-loop.mjs'), true);
  assert.equal(composeAdaptiveResourcePlan({ message: 'Reparera felet i src/core/agent-loop.mjs' }).toolScope, 'full');
  const webRead = 'Read https://example.com and summarize it. Read-only.';
  assert.equal(isBoundedSourceInspectRequest(webRead), false);
  assert.equal(composeAdaptiveResourcePlan({ message: webRead }).toolScope, 'full');
});

test('read-only runtime investigation keeps the authorized catalog instead of GitHub source-inspect scope', () => {
  const prompts = [
    'Undersök dina faktiska resurser, verktyg, applikationer och compute via nödvändiga read-only kontroller.',
    'Investigate your actual resources, tools, applications and compute using the necessary read-only checks.',
    'Kan du undersöka dina faktiska resurser, verktyg, applikationer och compute med nödvändiga read-only kontroller?'
  ];
  for (const message of prompts) {
    assert.equal(isBoundedSourceInspectRequest(message), false, message);
    const plan = composeAdaptiveResourcePlan({ message });
    assert.equal(plan.toolScope, 'full', message);
    assert.equal(plan.promptScope, 'full', message);
  }
  assert.equal(isBoundedSourceInspectRequest('Inspect GET /health in Neuralwiz/nyaninja and report the production health tag currently served. Use github_inspect_public_source. Do not modify files.'), true);
  assert.equal(composeAdaptiveResourcePlan({
    message: 'Läs src/core/agent-loop.mjs. Do not modify files.'
  }).toolScope, 'source_inspect');
});

test('construction delivery stays on the full catalog when the prompt also says show it in chat', () => {
  const prompt = 'Skapa en liten original 3D-modell av en enkel papperslykta med en kort gunganimation. Lagra GLB-filen och visa den här i chatten. Håll uppdraget kort och leverera en fungerande animerad modell.';
  assert.equal(isConstructionExecutionRequest(prompt), true);
  assert.equal(isBoundedSourceInspectRequest(prompt), false);
  assert.equal(composeAdaptiveResourcePlan({ message: prompt }).toolScope, 'full');
  assert.equal(composeAdaptiveResourcePlan({ message: prompt }).promptScope, 'full');
  assert.equal(composeAdaptiveResourcePlan({ message: 'Läs src/core/agent-loop.mjs' }).toolScope, 'full');
});

test('paid stream has an idle timeout and cannot exceed its host deadline', () => {
  const policy = chatAgentPolicy({message: 'Build a 3D model in Blender', remainingHostMs: 900000});
  assert.equal(policy.modelStreamTimeoutMs, 885000);
  assert.equal(policy.modelIdleTimeoutMs, 75000);
  assert.equal(policy.maxModelTimeoutRetries, 0);
  assert.equal(chatAgentPolicy({message:'Explain DNS', remainingHostMs: 20000}).modelStreamTimeoutMs, 5000);
});
