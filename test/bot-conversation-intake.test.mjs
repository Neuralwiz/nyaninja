import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const markup = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
const intake = await readFile(new URL("../demo/studio/bot-conversation.js", import.meta.url), "utf8");
const styles = await readFile(new URL("../demo/studio/bot-conversation.css", import.meta.url), "utf8");
const studio = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
const worker = await readFile(new URL("../src/runner/worker-api.mjs", import.meta.url), "utf8");

test("new bot conversations load a guided, mobile-first intake", () => {
  assert.match(markup, /id="newMissionButton"[\s\S]*?Ny botkonversation/);
  assert.match(markup, /href="\.\/bot-conversation\.css"/);
  assert.match(markup, /src="\.\/bot-conversation\.js" defer/);
  assert.doesNotThrow(() => new Script(intake, { filename: "demo/studio/bot-conversation.js" }));
  assert.match(intake, /Ditt uppdrag/);
  assert.match(intake, /Specialist/);
  assert.match(intake, /Specialistteam · dela upp och samarbeta/);
  assert.match(intake, /executionMode: mode.value === "team"/);
  assert.match(intake, /boundContext.executionMode === "team"/);
  assert.match(worker, /BOT_CONVERSATION_EXECUTION_MODE_INVALID/);
  assert.match(worker, /OWNER-SELECTED EXECUTION MODE: SPECIALIST TEAM/);
  assert.match(intake, /Repository \/ arbetsyta/);
  assert.match(intake, /\/bots/);
  assert.match(intake, /\/connections\/github\/repositories/);
  assert.match(intake, /\/connections\/github\/snapshot/);
  assert.match(intake, /profileOption\.dataset\.version/);
  assert.match(intake, /materialization är fortfarande not_run/);
  assert.match(intake, /this\.dialog\.close\(\)/);
  assert.doesNotMatch(intake, /\.innerHTML\s*=/);
  assert.match(intake, /nyaninja\.bot-conversation-context\.v1:/);
  assert.match(studio, /requestBody\.botConversationContext=botConversationContext/);
  assert.match(worker, /normalizeBotConversationContext/);
  assert.match(worker, /getGitHubRepositorySnapshot/);
  assert.match(worker, /BOT_CONVERSATION_REPOSITORY_SNAPSHOT_MISMATCH/);
  assert.match(worker, /repositoryPlanningOnly && !new Set/);
  assert.match(worker, /GITHUB_REPOSITORY_NOT_MATERIALIZED/);
  assert.match(worker, /BOT CONVERSATION BINDING/);
  assert.match(worker, /botConversationContext \? \{ botConversationContext \} : \{\}/);
  assert.match(worker, /BOT_CONVERSATION_CONTEXT_MISMATCH/);
  assert.match(worker, /BOT_CONVERSATION_CONTEXT_NOT_BOUND_TO_MISSION/);
  assert.match(worker, /persistedBotContextRaw/);
  assert.match(worker, /botConversationContextPinned/);
  assert.match(worker, /pinnedExistingProfile/);
  assert.match(worker, /async function recordChatMission/);
  assert.ok(worker.includes("append('mission.accepted'"));
  assert.ok(worker.indexOf("BOT_CONVERSATION_CONTEXT_MISMATCH") < worker.indexOf("claimMissionRun"));
  assert.ok(worker.includes('repositoryPlanningOnly: Boolean(botConversationContext?.repository)'));
});

test("bot conversation intake has restrained desktop and thumb-friendly phone layouts", () => {
  assert.match(styles, /\.bot-intake::backdrop/);
  assert.match(styles, /\.bot-intake-goal:focus/);
  assert.match(styles, /@media\(max-width:600px\)/);
  assert.match(styles, /env\(safe-area-inset-bottom\)/);
  assert.match(styles, /prefers-reduced-motion:reduce/);
});
