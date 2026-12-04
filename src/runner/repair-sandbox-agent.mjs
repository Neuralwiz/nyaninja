import { Agent } from "agents";

const NETWORK_POLICY_KEY = "nyaninja:repair-sandbox:network-policy:v1";
const NETWORK_POLICY = "deny-public-egress-v1";
const HOST_SENTINEL = "/tmp/nyaninja-repair-host-only-probe";
const WORKSPACE_SENTINEL = "/workspace/.nyaninja-repair-write-probe";

const PROBE_SOURCE = [
  "import json, pathlib, socket",
  "host_hidden = not pathlib.Path(" + JSON.stringify(HOST_SENTINEL) + ").exists()",
  "workspace_read_only = False",
  "try:",
  "    pathlib.Path(" + JSON.stringify(WORKSPACE_SENTINEL) + ").write_text('must-not-write')",
  "except OSError as error:",
  "    workspace_read_only = error.errno == 30",
  "network_blocked = False",
  "try:",
  "    connection = socket.create_connection(('1.1.1.1', 80), timeout=1.2)",
  "    connection.close()",
  "except OSError:",
  "    network_blocked = True",
  "print(json.dumps({'hostHidden': host_hidden, 'workspaceReadOnly': workspace_read_only, 'networkBlocked': network_blocked}, separators=(',', ':')))"
].join("\n");

function readOutput(output) {
  const decoder = new TextDecoder();
  return {
    exitCode: Number.isInteger(output?.exitCode) ? output.exitCode : null,
    stdout: decoder.decode(output?.stdout ?? new ArrayBuffer(0)).slice(-16_000),
    stderr: decoder.decode(output?.stderr ?? new ArrayBuffer(0)).slice(-4_000)
  };
}

async function execute(container, argv) {
  const process = await container.exec(argv, { cwd: "/workspace" });
  return readOutput(await process.output());
}

/**
 * Dedicated disposable repair-evaluation microVM.
 *
 * It is intentionally separate from NyaNinjaExecutionAgent: that interactive
 * container needs outbound access for normal development. This container is
 * started with public egress disabled and never inherits the interactive
 * container's snapshot or credentials.
 */
export class NyaNinjaRepairSandbox extends Agent {
  startPromise = null;

  async ensureIsolatedContainer() {
    const container = this.ctx.container;
    if (!container) throw new Error("NYANINJA_REPAIR_SANDBOX_CONTAINER_NOT_CONFIGURED");

    if (container.running) {
      const policy = await this.ctx.storage.get(NETWORK_POLICY_KEY);
      if (policy !== NETWORK_POLICY) {
        throw new Error("NYANINJA_REPAIR_SANDBOX_RUNNING_POLICY_UNVERIFIED");
      }
    } else {
      if (!this.startPromise) {
        this.startPromise = (async () => {
          await container.start({
            image: container.images?.base ?? "cloudflare/debian-trixie",
            entrypoint: ["sleep", "infinity"],
            enableInternet: false,
            instance: "standard-2"
          });
          await this.ctx.storage.put(NETWORK_POLICY_KEY, NETWORK_POLICY);
        })();
      }
      try {
        await this.startPromise;
      } catch (error) {
        this.startPromise = null;
        throw error;
      }
    }
    await container.setInactivityTimeout(5 * 60 * 1000);
    return container;
  }

  /**
   * Infrastructure-only probe. No user command or candidate source is accepted.
   * Candidate execution is deliberately not exposed until this boundary is
   * proven on the deployed Cloudflare container runtime.
   */
  async probeIsolation() {
    const container = await this.ensureIsolatedContainer();
    const hostSetup = await execute(container, [
      "python3", "-c",
      "from pathlib import Path; Path(" + JSON.stringify(HOST_SENTINEL) + ").write_text('host-only')"
    ]);
    if (hostSetup.exitCode !== 0) {
      return {
        status: "failed",
        errorCode: "REPAIR_SANDBOX_HOST_PROBE_SETUP_FAILED",
        stderr: hostSetup.stderr
      };
    }

    const bwrapArgs = [
      "--die-with-parent", "--new-session",
      "--unshare-user", "--unshare-pid", "--unshare-net",
      "--unshare-ipc", "--unshare-uts", "--disable-userns",
      "--uid", "65534", "--gid", "65534", "--cap-drop", "ALL",
      "--clearenv",
      "--ro-bind", "/usr", "/usr",
      "--ro-bind", "/bin", "/bin",
      "--ro-bind", "/lib", "/lib",
      "--ro-bind-try", "/lib64", "/lib64",
      "--dir", "/etc",
      "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
      "--dev", "/dev", "--proc", "/proc",
      "--tmpfs", "/tmp",
      "--ro-bind", "/workspace", "/workspace",
      "--chdir", "/workspace",
      "--setenv", "PATH", "/usr/bin:/bin",
      "--setenv", "LANG", "C.UTF-8",
      "--", "/usr/bin/python3", "-c", PROBE_SOURCE
    ];

    let result;
    try {
      result = await execute(container, ["bwrap", ...bwrapArgs]);
    } finally {
      await execute(container, [
        "python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(HOST_SENTINEL) + ").unlink(missing_ok=True)"
      ]).catch(() => undefined);
    }

    if (result.exitCode !== 0) {
      return {
        status: "unsupported",
        errorCode: "REPAIR_SANDBOX_BWRAP_PROBE_FAILED",
        stderr: result.stderr.slice(-2000),
        networkPolicy: NETWORK_POLICY
      };
    }

    let boundaryProbe = null;
    try {
      const lines = result.stdout.trim().split(/\r?\n/);
      boundaryProbe = JSON.parse(lines.at(-1));
    } catch {
      return {
        status: "inconclusive",
        errorCode: "REPAIR_SANDBOX_PROBE_OUTPUT_INVALID",
        networkPolicy: NETWORK_POLICY
      };
    }

    const isolated = boundaryProbe.hostHidden === true &&
      boundaryProbe.workspaceReadOnly === true &&
      boundaryProbe.networkBlocked === true;

    return {
      status: isolated ? "verified" : "failed",
      networkPolicy: NETWORK_POLICY,
      boundaryProbe,
      verifiedAt: new Date().toISOString(),
      errorCode: isolated ? null : "REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN"
    };
  }
}
