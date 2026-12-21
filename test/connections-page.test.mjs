import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const page = await readFile(new URL("../demo/studio/connections.html", import.meta.url), "utf8");
const css = await readFile(new URL("../demo/studio/connections.css", import.meta.url), "utf8");
const studio = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
const connections = await readFile(new URL("../demo/studio/connections.js", import.meta.url), "utf8");
const index = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");

test("connections page presents GitHub and Cloudflare honestly without user key fields or fake controls", () => {
  assert.match(page, /GitHub/);
  assert.match(page, /Cloudflare/);
  assert.match(page, /Väntar på plattformsaktivering/);
  assert.match(page, /GITHUB ANSLUTS PER PROJEKT/);
  assert.match(page, /GitHub kan anslutas per projekt/);
  assert.match(page, /id="connectionsProject"/);
  assert.match(page, /id="connectionsBack"/);
  assert.match(connections, /searchParams\.set\('mission'/);
  assert.match(studio, /requestedStartupProjectId/);
  assert.doesNotMatch(page, /Plattformsanslutningar inväntar aktivering/);
  assert.match(page, /id="githubConnect"/);
  assert.match(page, /id="githubWorkspace"/);
  assert.match(connections, /Importera till projektet/);
  assert.match(connections, /\/materialize/);
  assert.match(connections, /installationCount === 0/);
  assert.match(connections, /\/v1\/workspace/);
  assert.match(connections, /GITHUB_OAUTH_TOKEN_EXCHANGE_FAILED/);
  assert.match(studio, /github\.workspace\.materialize/);
  assert.match(page, /connections\.js/);
  assert.doesNotMatch(page, /type=["']password|Personal Access Token/i);
  assert.match(page, /class="provider"/);
  assert.match(css, /@media\(max-width:700px\)/);
  assert.match(css, /\.provider:focus-visible/);
  assert.match(index, /href="\.\/connections\.html"/);
});

test("provider intent returns to chat as a draft and is never auto-submitted", () => {
  assert.match(page, /index\.html\?draft=/);
  assert.match(studio, /new URLSearchParams\(location\.search\)\.get\("draft"\)/);
  assert.match(studio, /field\.value=connectionDraft/);
  const draftHandler=studio.slice(studio.lastIndexOf("const connectionDraft="));
  assert.doesNotMatch(draftHandler, /\.submit\(|click\(\)/);
  assert.doesNotThrow(() => new Script(studio));
  assert.doesNotThrow(() => new Script(connections, { filename: 'demo/studio/connections.js' }));
});

test("integration contract separates project access from account identity and documents required provider setup", async () => {
  const docs = await readFile(new URL("../docs/architecture/connections-and-identity.md", import.meta.url), "utf8");
  assert.match(docs, /project-owner cookie\/key är projektbehörighet, inte en global användaridentitet/i);
  assert.match(docs, /credential vault/i);
  assert.match(docs, /engångsanvänt nonce|single-use OAuth state/i);
  assert.match(docs, /Cloudflare OAuth.*inte aktiverad|Cloudflare OAuth.*separat/i);
  assert.match(docs, /GITHUB_APP_CLIENT_ID/);
  assert.match(docs, /GITHUB_APP_CLIENT_SECRET/);
  assert.match(docs, /CLOUDFLARE_OAUTH_CLIENT_SECRET/);
});
