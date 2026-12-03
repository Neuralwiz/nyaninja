import { Agent } from "agents";
import { Browser, browserRun } from "agents/browser";
import { browserTool } from "agents/browser/ai-sdk";

const MAX_TERMINAL_OUTPUT_CHARS = 10_000;
const TERMINAL_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const BROWSER_KEEP_ALIVE_MS = 20 * 60 * 1000;
const TERMINAL_SNAPSHOT_KEY = "nyaninja:terminal:snapshot:v1";
const DEFAULT_TERMINAL_TIMEOUT_SECONDS = 120;
const MAX_TERMINAL_TIMEOUT_SECONDS = 300;
const decoder = new TextDecoder();

function validateTerminalInput({ command, cwd = "/workspace", timeoutSeconds = DEFAULT_TERMINAL_TIMEOUT_SECONDS } = {}) {
  if (typeof command !== "string" || !command.trim() || command.length > 20_000) {
    throw new Error("TERMINAL_COMMAND_INVALID");
  }
  if (typeof cwd !== "string" || !(cwd === "/workspace" || cwd.startsWith("/workspace/")) ||
      cwd.split(/[\\/]+/).includes("..")) {
    throw new Error("TERMINAL_CWD_OUTSIDE_WORKSPACE");
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > MAX_TERMINAL_TIMEOUT_SECONDS) {
    throw new Error("TERMINAL_TIMEOUT_INVALID");
  }
  return { command, cwd, timeoutSeconds };
}

/**
 * One execution computer per NyaNinja project.
 * Browser Run and the Linux container are attached to the same Agent identity.
 * The container receives no Worker bindings, API keys, or signing secrets.
 */
export class NyaNinjaExecutionAgent extends Agent {
  terminalQueue = Promise.resolve();
  browser = new Browser({
    provider: browserRun(this.env.BROWSER, { keepAliveMs: BROWSER_KEEP_ALIVE_MS })
  });

  constructor(ctx, env) {
    super(ctx, env);
    this.lifecycle.use(this.browser);
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(TERMINAL_IDLE_TIMEOUT_MS));
    }
  }

  executeTerminal(input = {}, signal) {
    const execution = this.terminalQueue.then(() => this.executeTerminalSerial(input, signal));
    this.terminalQueue = execution.catch(() => undefined);
    return execution;
  }

  async executeTerminalSerial(input = {}, signal) {
    const { command, cwd, timeoutSeconds } = validateTerminalInput(input);
    const container = this.ctx.container;
    if (!container) throw new Error("NYANINJA_LINUX_CONTAINER_NOT_CONFIGURED");

    if (!container.running) {
      const snapshotId = await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY);
      const startup = {
        entrypoint: ["sleep", "infinity"],
        enableInternet: true
      };
      if (typeof snapshotId === "string" && snapshotId) {
        await container.start({ ...startup, containerSnapshot: { id: snapshotId } });
      } else {
        await container.start({
          ...startup,
          image: "cloudflare/debian-trixie"
        });
      }
    }
    await container.setInactivityTimeout(TERMINAL_IDLE_TIMEOUT_MS);

    const process = await container.exec([
      "timeout", "--signal=TERM", "--kill-after=5", String(timeoutSeconds),
      "bash", "-lc", command
    ], { cwd, signal });
    const output = await process.output();
    let workspacePersistence = "unknown";
    try {
      const snapshot = await container.snapshotContainer({ name: "nyaninja-workspace" });
      await this.ctx.storage.put(TERMINAL_SNAPSHOT_KEY, snapshot.id);
      workspacePersistence = "durable";
    } catch {
      workspacePersistence = "snapshot_failed";
    }
    return {
      success: output.exitCode === 0,
      exitCode: output.exitCode,
      cwd,
      workspacePersistence,
      stdout: decoder.decode(output.stdout).slice(-MAX_TERMINAL_OUTPUT_CHARS),
      stderr: decoder.decode(output.stderr).slice(-MAX_TERMINAL_OUTPUT_CHARS)
    };
  }

  async executeBrowser({ code } = {}, signal) {
    if (typeof code !== "string" || !code.trim() || code.length > 24_000) {
      throw new Error("BROWSER_CODE_INVALID");
    }
    const tool = browserTool({
      browser: this.browser,
      loader: this.env.LOADER,
      scope: "nyaninja-chat"
    });
    return tool.execute({ code }, { scope: "nyaninja-chat", signal });
  }

  async getBrowserLiveView() {
    const view = await this.browser.liveView({ mode: "tab" });
    if (!view) return null;
    return {
      targets: view.targets
        .filter(target => typeof target.pageUrl === "string" && /^https?:\/\//i.test(target.pageUrl) &&
          typeof target.url === "string" && target.url.startsWith("https://live.browser.run/"))
        .map(target => ({
          title: String(target.title ?? "").slice(0, 180),
          pageUrl: target.pageUrl.slice(0, 2000),
          url: target.url
        })),
      expiresInMs: view.expiresInMs
    };
  }
}

export { validateTerminalInput };
