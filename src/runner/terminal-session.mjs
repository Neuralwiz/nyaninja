/**
 * NyaNinja's terminal as a real working shell: a persistent session (cwd + exported env), full head+tail output
 * capture that never cancels a running command, detached background jobs (dev servers, watchers, long builds)
 * and bounded file moves between the browser and the container. Pure module: the execution agent runs these
 * scripts inside the isolated Linux container; nothing here touches Worker secrets.
 */
import { redactSensitiveText } from '../core/secret-redaction.mjs';
import { MAX_RUNNING_JOBS, MAX_TERMINAL_BATCH_PARALLELISM } from '../core/mission-concurrency-budget.mjs';
import {
  PRODUCT_SOURCE_ROOT,
  TERMINAL_WORKSPACE_ROOT,
  isConfinedTerminalCwd,
  terminalCwdOutsideWorkspaceMessage
} from './product-source-workspace.mjs';

export { MAX_RUNNING_JOBS, MAX_TERMINAL_BATCH_PARALLELISM };

const decoder = new TextDecoder();
const encoder = new TextEncoder();
export const MAX_TERMINAL_OUTPUT_CHARS = 10_000;
export const MAX_TERMINAL_TIMEOUT_SECONDS = 900;
// Terminal output keeps the start and, above all, the end of a long run (test summaries, the last error).
export const TERMINAL_HEAD_CHARS = 2_000;
const TERMINAL_TAIL_CHARS = MAX_TERMINAL_OUTPUT_CHARS - TERMINAL_HEAD_CHARS;
export const MAX_JOB_WAIT_SECONDS = 300;
// A diagnostic wave may contain six tasks; the executor schedules at most four at once.
export const MAX_TERMINAL_BATCH_COMMANDS = 6;
export const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 1024 * 1024;
export const RESERVED_PREVIEW_PORTS = new Set([22]);

/**
 * The persistent shell session: the working directory and exported variables (a venv, nvm, PATH, project
 * env vars) carry from one terminal command to the next, like a real terminal. $1 = command, $2 = explicit cwd.
 */
export const TERMINAL_SESSION_WRAPPER = [
  'S="${NYANINJA_STATE:-/root/.nyaninja}/session"; mkdir -p "$S"',
  '[ -f "$S/env" ] && . "$S/env" >/dev/null 2>&1',
  'if [ -n "$2" ]; then cd "$2" || exit 97; elif [ -f "$S/cwd" ] && [ -d "$(cat "$S/cwd")" ]; then cd "$(cat "$S/cwd")"; fi',
  '__nyaninja_save() { __nyaninja_status=$?; pwd > "$S/cwd" 2>/dev/null; __ny_skip="PWD|OLDPWD|SHLVL|_|NYANINJA_EPHEMERAL_ENV_NAMES"; [ -n "${NYANINJA_EPHEMERAL_ENV_NAMES:-}" ] && __ny_skip="$__ny_skip|$NYANINJA_EPHEMERAL_ENV_NAMES"; export -p | grep -v -E "^declare -x ($__ny_skip)=" > "$S/env.tmp" 2>/dev/null && mv "$S/env.tmp" "$S/env"; return $__nyaninja_status; }',
  'trap __nyaninja_save EXIT',
  'eval "$1"'
].join("\n");

/** A background job starts from the session (read-only) and records its exit code. $1 = command, $2 = cwd, $3 = exit file. */
export const TERMINAL_JOB_WRAPPER = [
  'S="${NYANINJA_STATE:-/root/.nyaninja}/session"',
  '[ -f "$S/env" ] && . "$S/env" >/dev/null 2>&1',
  'if [ -n "$2" ]; then cd "$2" || { echo 97 > "$3"; exit 97; }; elif [ -f "$S/cwd" ] && [ -d "$(cat "$S/cwd")" ]; then cd "$(cat "$S/cwd")"; fi',
  // A subshell, so an `exit` inside the command still records its status.
  '( eval "$1" ); __nyaninja_status=$?; echo $__nyaninja_status > "$3"; exit $__nyaninja_status'
].join("\n");

/** Background jobs live in the container: start detached, inspect, wait for text/port/exit, stop the whole group. */
const GROUP_MEMBERS = String.raw`
def group_members(meta):
    members = []
    pgid, sid = meta.get('pgid'), meta.get('sid')
    if not isinstance(pgid, int) or not isinstance(sid, int) or pgid < 1 or sid < 1:
        return None
    for entry in os.listdir('/proc'):
        if not entry.isdigit(): continue
        try:
            with open('/proc/' + entry + '/stat') as f: fields = f.read().rsplit(')', 1)[1].strip().split()
            if int(fields[2]) == pgid and int(fields[3]) == sid:
                members.append({'pid': int(entry), 'startTicks': fields[19], 'state': fields[0], 'active': fields[0] not in ('Z', 'X', 'x')})
        except (FileNotFoundError, ProcessLookupError): continue
        except (OSError, ValueError, IndexError): return None
    return members
`;

// Keep the session leader unreaped until cleanup completes. WNOWAIT pins its
// PID (and therefore the PGID) even when the leader exits before its children.
const SUPERVISE = String.raw`
import os, signal, subprocess, sys, time
${GROUP_MEMBERS}
cancelled = False
def cancel(*_):
    global cancelled
    cancelled = True
signal.signal(signal.SIGTERM, cancel)
signal.signal(signal.SIGCHLD, signal.SIG_DFL)
deadline = time.monotonic() + int(sys.argv[1])
if cancelled: sys.exit(143)
child = subprocess.Popen(sys.argv[2:], start_new_session=True)
meta = dict(pgid=child.pid, sid=child.pid)
def active():
    members = group_members(meta)
    return members is None or any(m['active'] for m in members)
def stop(sig):
    try: os.killpg(child.pid, sig)
    except ProcessLookupError: pass
try:
    timed_out = False
    while not cancelled and time.monotonic() < deadline:
        if os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT): break
        time.sleep(0.025)
    else:
        timed_out = not cancelled
        stop(signal.SIGTERM)
        until = time.monotonic() + 1.5
        while active() and time.monotonic() < until: time.sleep(0.05)
finally:
    # Also drain orphaned foreground children on ordinary shell exit.
    stop(signal.SIGKILL)
    until = time.monotonic() + 2
    while active():
        if time.monotonic() >= until:
            print('JOB_TERMINATION_UNCONFIRMED', file=sys.stderr)
            sys.exit(125)
        stop(signal.SIGKILL)
        time.sleep(0.05)
code = child.wait()
sys.exit(143 if cancelled else 124 if timed_out else code if code >= 0 else 128-code)
`;

export async function runTerminalGroup(container, argv, seconds, options, signal, read, limit) {
  if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
  // A transport abort could kill the supervisor before it drains the group.
  const proc = await container.exec(['python3', '-I', '-c', SUPERVISE, String(seconds), ...argv], options);
  const exit = Promise.resolve(proc.exitCode);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    try { Promise.resolve(proc.kill(15)).catch(() => {}); } catch {}
  };
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  try {
    const [out, err, code] = await Promise.all([
      read(proc.stdout, limit, limit * 2), read(proc.stderr, limit, limit * 2), exit
    ]);
    if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
    return [out, err, Number.isInteger(code) && code >= 0 && code <= 255 ? code : null];
  } catch (error) {
    stop();
    await exit.catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

export const TERMINAL_JOB_SCRIPT = String.raw`
import json, os, sys, time, signal, subprocess
data = json.load(sys.stdin)
root = os.environ.get('NYANINJA_STATE', '/root/.nyaninja') + '/jobs'
os.makedirs(root, exist_ok=True)
op = data.get('op')
def path(i, ext): return os.path.join(root, i + ext)
def load(i):
    try:
        with open(path(i, '.json')) as f: return json.load(f)
    except Exception: return None
def save(i, meta):
    temporary = path(i, '.json.tmp')
    with open(temporary, 'w') as f: json.dump(meta, f)
    os.replace(temporary, path(i, '.json'))
def process_start_ticks(pid):
    try:
        with open('/proc/%d/stat' % pid) as f: fields = f.read().rsplit(')', 1)[1].strip().split()
        return fields[19] if len(fields) > 19 else None
    except Exception: return None
def alive(meta):
    try:
        pid = int(meta['pid'])
        with open('/proc/%d/stat' % pid) as f: fields = f.read().rsplit(')', 1)[1].strip().split()
        if not fields or fields[0] == 'Z': return False
        expected = meta.get('pidStartTicks')
        return (expected is not None and len(fields) > 19 and fields[19] == expected
                and int(fields[2]) == meta.get('pgid', pid)
                and int(fields[3]) == meta.get('sid', pid))
    except Exception: return False
${GROUP_MEMBERS}
def signal_verified_member(meta, member, sig):
    # Caller must supply a previously authenticated member, not merely a matching group number.
    if not hasattr(os, 'pidfd_open') or not hasattr(signal, 'pidfd_send_signal'):
        return False
    pid = member.get('pid')
    if not isinstance(pid, int) or pid < 1 or not member.get('startTicks'):
        return False
    fd = None
    try:
        fd = os.pidfd_open(pid)
        with open('/proc/%d/stat' % pid) as f: fields = f.read().rsplit(')', 1)[1].strip().split()
        if (fields[0] in ('Z', 'X', 'x') or fields[19] != member['startTicks']
                or int(fields[2]) != meta.get('pgid') or int(fields[3]) != meta.get('sid')):
            return False
        signal.pidfd_send_signal(fd, sig)
        return True
    except (OSError, ValueError, IndexError):
        return False
    finally:
        if fd is not None: os.close(fd)
def exit_code(i):
    try:
        with open(path(i, '.exit')) as f: return int(f.read().strip())
    except Exception: return None
def listening(port):
    found = []
    for table in ('/proc/net/tcp', '/proc/net/tcp6'):
        try:
            with open(table) as f: lines = f.read().splitlines()[1:]
        except Exception: continue
        for line in lines:
            parts = line.split()
            if len(parts) < 4 or parts[3] != '0A': continue
            address, hexport = parts[1].split(':')
            if int(hexport, 16) == port: found.append(address)
    return found
LOOPBACK = ('0100007F', '00000000000000000000000001000000', '0000000000000000FFFF00000100007F')
def tail(i, limit, since=None):
    p = path(i, '.log')
    try: size = os.path.getsize(p)
    except Exception: return {'text': '', 'size': 0, 'from': 0}
    start = max(0, size - limit) if since is None else min(max(0, int(since)), size)
    if size - start > limit: start = size - limit
    with open(p, 'rb') as f:
        f.seek(start)
        raw = f.read(limit)
    return {'text': raw.decode('utf-8', 'replace'), 'size': size, 'from': start}
def describe(i):
    meta = load(i)
    if not meta: return None
    running = alive(meta)
    code = exit_code(i)
    state = 'running' if running else ('stopped' if meta.get('stoppedAt') else ('exited' if code is not None else 'lost'))
    out = {'jobId': i, 'name': meta.get('name'), 'command': meta['command'][:300], 'state': state, 'exitCode': code,
           'startedAt': meta['startedAt'], 'runtimeSeconds': round(((meta.get('stoppedAt') or time.time() * 1000) - meta['startedAt']) / 1000) if running or meta.get('stoppedAt') else None}
    members = group_members(meta)
    out['groupObservation'] = 'unknown' if members is None else 'observed'
    out['activeGroupMembers'] = None if members is None else sum(1 for member in members if member['active'])
    if meta.get('port'):
        addresses = listening(meta['port'])
        out['port'] = meta['port']
        out['listening'] = bool(addresses)
        out['loopbackOnly'] = bool(addresses) and all(a in LOOPBACK for a in addresses)
    return out
def running_count():
    n = 0
    for name in os.listdir(root):
        if name.endswith('.json'):
            meta = load(name[:-5])
            if meta and alive(meta): n += 1
    return n
def wait(i, seconds, pattern, since):
    deadline = time.time() + seconds
    # waitFor is a literal log marker, not a user-supplied regular expression.
    # This avoids regex injection and catastrophic backtracking on attacker-controlled output.
    needle = pattern if pattern else None
    meta = load(i)
    matched = False
    while True:
        info = describe(i)
        if needle:
            chunk = tail(i, 2000000, since)
            if needle in chunk['text']: matched = True; break
        if info['state'] != 'running': break
        if meta.get('port') and not needle and info.get('listening'): break
        if time.time() >= deadline: break
        time.sleep(0.5)
    return matched
result = {}
if op == 'start':
    i = data['id']
    if os.path.exists(path(i, '.json')) or os.path.exists(path(i, '.log')):
        print(json.dumps({'error': 'JOB_ID_ALREADY_EXISTS'})); sys.exit(0)
    if running_count() >= data.get('maxRunning', 6):
        print(json.dumps({'error': 'TOO_MANY_RUNNING_JOBS'})); sys.exit(0)
    log = open(path(i, '.log'), 'xb')
    proc = subprocess.Popen(['bash', '-lc', data['wrapper'], 'nyaninja', data['command'], data.get('cwd') or '', path(i, '.exit')],
                            stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True, cwd=os.environ.get('NYANINJA_WORKSPACE', '/workspace'))
    save(i, {'pid': proc.pid, 'pgid': proc.pid, 'sid': proc.pid, 'pidStartTicks': process_start_ticks(proc.pid), 'command': data['command'], 'name': data.get('name'), 'startedAt': int(time.time() * 1000), 'port': data.get('port')})
    matched = wait(i, data.get('waitSeconds', 3), data.get('waitFor'), 0)
    result = {'job': describe(i), 'matched': matched, 'log': tail(i, data.get('tailChars', 6000))}
elif op in ('status', 'logs', 'wait'):
    i = data['id']
    if not load(i):
        print(json.dumps({'error': 'JOB_NOT_FOUND'})); sys.exit(0)
    matched = None
    if op == 'wait': matched = wait(i, data.get('waitSeconds', 30), data.get('waitFor'), data.get('since'))
    result = {'job': describe(i), 'matched': matched, 'log': tail(i, data.get('tailChars', 6000), data.get('since'))}
elif op == 'stop':
    i = data['id']
    meta = load(i)
    if not meta:
        print(json.dumps({'error': 'JOB_NOT_FOUND'})); sys.exit(0)
    if alive(meta):
        observed = group_members(meta)
        if observed is not None and alive(meta):
            meta['verifiedMembers'] = [member for member in observed if member['active']]
            save(i, meta)
        # Only signal the original process group; never a recycled PID belonging to another job.
        try:
            if os.getpgid(meta['pid']) == meta.get('pgid', meta['pid']) == meta['pid'] and alive(meta): os.killpg(meta['pid'], signal.SIGTERM)
        except Exception: pass
        for _ in range(20):
            if not alive(meta): break
            time.sleep(0.25)
        if alive(meta):
            try:
                if os.getpgid(meta['pid']) == meta.get('pgid', meta['pid']) == meta['pid'] and alive(meta): os.killpg(meta['pid'], signal.SIGKILL)
            except Exception: pass
            time.sleep(0.2)
        if alive(meta):
            print(json.dumps({'error': 'JOB_TERMINATION_UNCONFIRMED', 'job': describe(i)})); sys.exit(0)
    # Observe the entire group, not just its leader; never signal an unverified survivor.
    deadline = time.monotonic() + 2
    while True:
        members = group_members(meta)
        if members is not None and not any(member['active'] for member in members):
            meta['stoppedAt'] = int(time.time() * 1000)
            save(i, meta)
            break
        if time.monotonic() >= deadline:
            print(json.dumps({'error': 'JOB_TERMINATION_UNCONFIRMED', 'job': describe(i)})); sys.exit(0)
        if members is not None:
            known = {(m['pid'], m['startTicks']) for m in meta.get('verifiedMembers', [])}
            for member in members:
                if member['active'] and (member['pid'], member['startTicks']) in known:
                    signal_verified_member(meta, member, signal.SIGKILL)
        time.sleep(0.1)
    result = {'job': describe(i), 'log': tail(i, data.get('tailChars', 3000))}
elif op == 'list':
    jobs = []
    for name in sorted(os.listdir(root)):
        if name.endswith('.json'):
            info = describe(name[:-5])
            if info: jobs.append(info)
    jobs.sort(key=lambda job: job['startedAt'], reverse=True)
    result = {'jobs': jobs[:20]}
elif op == 'port':
    addresses = listening(int(data['port']))
    result = {'port': int(data['port']), 'listening': bool(addresses), 'loopbackOnly': bool(addresses) and all(a in LOOPBACK for a in addresses)}
else:
    result = {'error': 'JOB_OP_INVALID'}
print(json.dumps(result))
`;

/** Read real Linux cgroup/process capacity from the isolated project computer. */
export const EXECUTION_CAPACITY_SCRIPT = String.raw`
import json, os, re, shutil, time
def read(path):
    try:
        with open(path) as f: return f.read().strip()
    except Exception: return None
cpu_count = os.cpu_count() or 1
cpu_max = read('/sys/fs/cgroup/cpu.max')
if cpu_max:
    parts = cpu_max.split()
    if len(parts) == 2 and parts[0] != 'max':
        try: cpu_count = max(1, min(64, int(int(parts[0]) / int(parts[1]))))
        except Exception: pass
mem_limit = read('/sys/fs/cgroup/memory.max')
mem_current = read('/sys/fs/cgroup/memory.current')
available = None
try:
    if mem_limit and mem_limit != 'max': available = max(1, int(mem_limit) - int(mem_current or '0'))
except Exception: available = None
if available is None:
    meminfo = read('/proc/meminfo') or ''
    match = re.search(r'^MemAvailable:\s+(\d+)\s+kB$', meminfo, re.M)
    available = max(1, int(match.group(1)) * 1024) if match else 1
def pressure(path):
    value = read(path)
    if not value: return None
    match = re.search(r'^some\s+.*?avg10=([0-9.]+)', value, re.M)
    if not match: return None
    try: return max(0.0, min(1.0, float(match.group(1)) / 100.0))
    except Exception: return None
def alive(meta):
    try:
        pid = int(meta['pid'])
        with open('/proc/%d/stat' % pid) as f: fields = f.read().rsplit(')', 1)[1].strip().split()
        return bool(fields) and fields[0] != 'Z' and (meta.get('pidStartTicks') is None or fields[19] == meta['pidStartTicks'])
    except Exception: return False
jobs_root = os.environ.get('NYANINJA_STATE', '/root/.nyaninja') + '/jobs'
running_jobs = 0
try:
    for name in os.listdir(jobs_root):
        if name.endswith('.json'):
            try:
                with open(os.path.join(jobs_root, name)) as f: meta = json.load(f)
                if alive(meta): running_jobs += 1
            except Exception: pass
except Exception: pass
active = 0
try:
    for name in os.listdir('/proc'):
        if name.isdigit():
            stat = read('/proc/' + name + '/stat') or ''
            state = stat.rsplit(')', 1)[-1].strip().split()
            if state and state[0] in ('R', 'D'): active += 1
except Exception: pass
result = {
    'runtimeId': os.environ.get('NYANINJA_RUNTIME_ID') or (os.uname().nodename if hasattr(os, 'uname') else 'linux'),
    'observedAtMs': int(time.time() * 1000),
    'cpuSlots': cpu_count,
    'activeCpuProcesses': max(0, active - 1),
    'availableMemoryBytes': available,
    'memoryPerTaskBytes': int(os.environ.get('NYANINJA_MEMORY_PER_TASK_BYTES', '536870912')),
    'runnerSlots': max(0, int(os.environ.get('NYANINJA_MAX_RUNNING_JOBS', '6')) - running_jobs),
    'activeRunnerJobs': running_jobs,
    'cpuPressure': pressure('/proc/pressure/cpu'),
    'memoryPressure': pressure('/proc/pressure/memory'),
    'diskFreeBytes': shutil.disk_usage('.').free,
    'diskTotalBytes': shutil.disk_usage('.').total,
    'diskPerTaskBytes': int(os.environ.get('NYANINJA_DISK_PER_TASK_BYTES', '268435456'))
}
print(json.dumps(result, separators=(',', ':')))
`;
/** Bounded Linux computer observation for the Operator working set. No process command lines. */
export const COMPUTER_OBSERVE_SCRIPT = String.raw`
import hashlib, json, os, platform, re, shutil, subprocess, sys
try:
    data = json.load(sys.stdin)
except Exception:
    data = {}
if not isinstance(data, dict): data = {}
def read(path):
    try:
        with open(path) as f: return f.read().strip()
    except Exception: return None
cpu_count = os.cpu_count() or 1
cpu_max = read('/sys/fs/cgroup/cpu.max')
if cpu_max:
    parts = cpu_max.split()
    if len(parts) == 2 and parts[0] != 'max':
        try: cpu_count = max(1, min(64, int(int(parts[0]) / int(parts[1]))))
        except Exception: pass
mem_limit = read('/sys/fs/cgroup/memory.max')
mem_current = read('/sys/fs/cgroup/memory.current')
available = None
try:
    if mem_limit and mem_limit != 'max': available = max(1, int(mem_limit) - int(mem_current or '0'))
except Exception: available = None
if available is None:
    meminfo = read('/proc/meminfo') or ''
    match = re.search(r'^MemAvailable:\s+(\d+)\s+kB$', meminfo, re.M)
    available = max(1, int(match.group(1)) * 1024) if match else 1
def pressure(path):
    value = read(path)
    if not value: return None
    match = re.search(r'^some\s+.*?avg10=([0-9.]+)', value, re.M)
    if not match: return None
    try: return max(0.0, min(1.0, float(match.group(1)) / 100.0))
    except Exception: return None
def alive(meta):
    try:
        pid = int(meta['pid'])
        with open('/proc/%d/stat' % pid) as f: fields = f.read().rsplit(')', 1)[1].strip().split()
        return bool(fields) and fields[0] != 'Z' and (meta.get('pidStartTicks') is None or fields[19] == meta['pidStartTicks'])
    except Exception: return False
def exit_code(root, job_id):
    try:
        with open(os.path.join(root, job_id + '.exit')) as f: return int(f.read().strip())
    except Exception: return None
jobs_root = os.environ.get('NYANINJA_STATE', '/root/.nyaninja') + '/jobs'
jobs = []
running_jobs = 0
try:
    names = sorted(name[:-5] for name in os.listdir(jobs_root) if name.endswith('.json'))
except Exception:
    names = []
for job_id in names[:12]:
    try:
        with open(os.path.join(jobs_root, job_id + '.json')) as f: meta = json.load(f)
    except Exception:
        continue
    running = alive(meta)
    code = exit_code(jobs_root, job_id)
    state = 'running' if running else ('stopped' if meta.get('stoppedAt') else ('exited' if code is not None else 'lost'))
    if running: running_jobs += 1
    jobs.append({
        'jobId': job_id[:16],
        'name': (meta.get('name') or '')[:60] or None,
        'state': state,
        'exitCode': code,
        'port': meta.get('port') if isinstance(meta.get('port'), int) else None
    })
active = 0
try:
    for name in os.listdir('/proc'):
        if name.isdigit():
            stat = read('/proc/' + name + '/stat') or ''
            state = stat.rsplit(')', 1)[-1].strip().split()
            if state and state[0] in ('R', 'D'): active += 1
except Exception: pass
workspace = os.environ.get('NYANINJA_WORKSPACE', '/workspace')
if not os.path.isdir(workspace): workspace = os.getcwd()
disk_free = disk_total = None
try:
    usage = os.statvfs(workspace)
    disk_free = int(usage.f_bavail * usage.f_frsize)
    disk_total = int(usage.f_blocks * usage.f_frsize)
except Exception: pass
def probe(executable, argv, timeout=5):
    path = argv[0] if argv[0].startswith('/') else shutil.which(argv[0])
    if not path or (argv[0].startswith('/') and not os.path.exists(path)):
        return {'name': executable, 'available': False, 'version': None, 'path': None}
    try:
        completed = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
        text = ((completed.stdout or '') + '\n' + (completed.stderr or '')).strip().splitlines()
        version = text[0][:80] if text else None
        return {'name': executable, 'available': completed.returncode == 0, 'version': version, 'path': path[:160]}
    except Exception:
        return {'name': executable, 'available': False, 'version': None, 'path': path[:160] if path else None}
def blender_runtime_probe():
    blender = shutil.which('blender')
    missing = [
        {'name': 'blender', 'available': False, 'version': None, 'path': blender[:160] if blender else None},
        {'name': 'blenderPython', 'available': False, 'version': None, 'path': blender[:160] if blender else None},
        {'name': 'blenderNumpy', 'available': False, 'version': None, 'path': blender[:160] if blender else None}
    ]
    if not blender:
        return missing
    try:
        completed = subprocess.run(
            [blender, '--background', '--factory-startup', '--python-expr',
             'import bpy,sys\nprint("BLENDER Blender " + bpy.app.version_string)\nprint("PY " + sys.version.split()[0])\ntry:\n import numpy\n print("NP " + numpy.__version__)\nexcept Exception:\n print("NP missing")'],
            capture_output=True, text=True, timeout=20)
        lines = ((completed.stdout or '') + '\n' + (completed.stderr or '')).splitlines()
        blender_version = next((line[8:].strip()[:80] for line in lines if line.startswith('BLENDER ')), None)
        python_version = next((line[3:].strip()[:80] for line in lines if line.startswith('PY ')), None)
        numpy_version = next((line[3:].strip()[:80] for line in lines if line.startswith('NP ')), None)
        ok = completed.returncode == 0
        return [
            {'name': 'blender', 'available': ok and bool(blender_version), 'version': blender_version, 'path': blender[:160]},
            {'name': 'blenderPython', 'available': ok and bool(python_version), 'version': python_version, 'path': blender[:160]},
            {'name': 'blenderNumpy', 'available': ok and bool(numpy_version) and numpy_version != 'missing', 'version': None if numpy_version in (None, 'missing') else numpy_version, 'path': blender[:160]}
        ]
    except Exception:
        return missing
cached = data.get('toolchain')
toolchain_reused = False
toolchain = []
if isinstance(cached, list) and 1 <= len(cached) <= 12:
    cleaned = []
    valid = True
    for tool in cached:
        if not isinstance(tool, dict) or not isinstance(tool.get('name'), str) or not tool.get('name'):
            valid = False
            break
        version = tool.get('version')
        path = tool.get('path')
        cleaned.append({
            'name': tool['name'][:32],
            'available': tool.get('available') is True,
            'version': version[:80] if isinstance(version, str) else None,
            'path': path[:160] if isinstance(path, str) and path else None
        })
    if valid and cleaned:
        toolchain = cleaned
        toolchain_reused = True
if not toolchain_reused:
    toolchain = [
        probe('node', ['node', '--version']),
        probe('npm', ['npm', '--version']),
        probe('python3', ['python3', '--version']),
        probe('numpy', ['python3', '-I', '-c', 'import numpy; print(numpy.__version__)']),
        probe('git', ['git', '--version']),
        probe('ffmpeg', ['ffmpeg', '-version']),
        probe('mujoco', ['/opt/mujoco/bin/python', '-I', '-c', 'import mujoco; print(mujoco.__version__)']),
        probe('mujocoPython', ['/opt/mujoco/bin/python', '--version']),
        probe('godot', ['godot', '--version']),
        *blender_runtime_probe()
    ]
def file_digest(path):
    try:
        hashed = hashlib.sha256()
        with open(path, 'rb') as stream:
            for chunk in iter(lambda: stream.read(65536), b''):
                hashed.update(chunk)
        return hashed.hexdigest()
    except Exception:
        return None
result = {
    'schema': 'nyaninja/linux-computer-observation/v1',
    'toolchainReused': toolchain_reused,
    'os': (platform.system() + ' ' + platform.release()).strip()[:80],
    'arch': platform.machine()[:40],
    'hostname': (platform.node() or '')[:80] or None,
    'previewScriptSha256': file_digest('/usr/local/bin/glb-preview.py'),
    'cpuSlots': cpu_count,
    'cpuQuota': cpu_max[:40] if isinstance(cpu_max, str) and cpu_max else None,
    'activeCpuProcesses': max(0, active - 1),
    'availableMemoryBytes': available,
    'memoryLimitBytes': int(mem_limit) if mem_limit and mem_limit != 'max' and str(mem_limit).isdigit() else None,
    'memoryCurrentBytes': int(mem_current) if mem_current and str(mem_current).isdigit() else None,
    'memoryPerTaskBytes': int(os.environ.get('NYANINJA_MEMORY_PER_TASK_BYTES', '536870912')),
    'runnerSlots': max(0, int(os.environ.get('NYANINJA_MAX_RUNNING_JOBS', '6')) - running_jobs),
    'activeRunnerJobs': running_jobs,
    'cpuPressure': pressure('/proc/pressure/cpu'),
    'memoryPressure': pressure('/proc/pressure/memory'),
    'diskFreeBytes': disk_free,
    'diskTotalBytes': disk_total,
    'jobs': jobs,
    'toolchain': toolchain
}
print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
`;
/** Bounded files moved between the browser and the container. Writes may land in the shared artifact bus. */
export const CONTAINER_FILE_SCRIPT = String.raw`
import json, os, sys, base64, hashlib
data = json.load(sys.stdin)
workspace = os.path.realpath(os.environ.get('NYANINJA_WORKSPACE', '/workspace'))
logical = data['path'] if isinstance(data.get('path'), str) else ''
parts = logical.split('/')
def logical_under(prefix):
    return logical == prefix.rstrip('/') or logical.startswith(prefix)
# Validate the caller path first so a sandbox workspace under /tmp cannot widen writes.
unsafe = (not logical.startswith('/')) or any(part in ('', '.', '..') for part in parts[1:])
write_logical = (not unsafe) and (logical_under('/workspace/.artifacts/') or logical_under('/root/downloads/') or logical_under('/tmp/'))
read_logical = write_logical or ((not unsafe) and logical_under('/workspace/'))
if data['op'] == 'write' and not write_logical:
    print(json.dumps({'error': 'CONTAINER_PATH_NOT_ALLOWED'})); sys.exit(0)
if data['op'] == 'read' and not read_logical:
    print(json.dumps({'error': 'CONTAINER_PATH_NOT_ALLOWED'})); sys.exit(0)
requested = logical
if logical == '/workspace' or logical.startswith('/workspace/'):
    requested = workspace + logical[len('/workspace'):]
target = os.path.realpath(requested)
def under(root):
    resolved = os.path.realpath(root)
    return target == resolved or target.startswith(resolved.rstrip('/') + '/')
write_ok = under(os.path.join(workspace, '.artifacts')) or under('/root/downloads') or under('/tmp')
read_ok = write_ok or under(workspace)
if data['op'] == 'write' and not write_ok:
    print(json.dumps({'error': 'CONTAINER_PATH_NOT_ALLOWED'})); sys.exit(0)
if data['op'] == 'read' and not read_ok:
    print(json.dumps({'error': 'CONTAINER_PATH_NOT_ALLOWED'})); sys.exit(0)
try:
    if data['op'] == 'write':
        raw = base64.b64decode(data['contentBase64'])
        os.makedirs(os.path.dirname(target), exist_ok=True)
        mode = 'ab' if data.get('append') else 'wb'
        with open(target, mode) as f: f.write(raw)
        with open(target, 'rb') as f: whole = f.read()
        print(json.dumps({'path': data['path'], 'size': len(whole), 'sha256': hashlib.sha256(whole).hexdigest()}))
    elif data['op'] == 'read':
        if not os.path.isfile(target):
            print(json.dumps({'error': 'CONTAINER_FILE_NOT_FOUND'})); sys.exit(0)
        size = os.path.getsize(target)
        if size > data['maxBytes']:
            print(json.dumps({'error': 'CONTAINER_FILE_TOO_LARGE', 'size': size})); sys.exit(0)
        with open(target, 'rb') as f: raw = f.read()
        print(json.dumps({'path': data['path'], 'size': size, 'sha256': hashlib.sha256(raw).hexdigest(), 'contentBase64': base64.b64encode(raw).decode('ascii')}))
except Exception:
    print(json.dumps({'error': 'CONTAINER_FILE_IO_FAILED'})); sys.exit(0)
`;

/**
 * Read a whole output stream without ever cancelling it (a cancelled pipe can kill the command), keeping the
 * first `headBytes` and the last `tailBytes`. The end of a long run is where the result and the error are.
 */
export async function readHeadTail(stream, headBytes, tailBytes) {
  if (!stream) return { head: "", tail: "", totalBytes: 0, truncated: false };
  const reader = stream.getReader();
  const head = [];
  let headSize = 0, total = 0;
  let tail = [], tailSize = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      let chunk = value;
      if (headSize < headBytes) {
        const take = Math.min(headBytes - headSize, chunk.byteLength);
        head.push(chunk.subarray(0, take)); headSize += take;
        chunk = chunk.subarray(take);
      }
      if (chunk.byteLength) {
        tail.push(chunk); tailSize += chunk.byteLength;
        while (tailSize - tail[0].byteLength >= tailBytes) { tailSize -= tail[0].byteLength; tail.shift(); }
      }
    }
  } finally { try { reader.releaseLock(); } catch {} }
  const join = (parts, size) => { const bytes = new Uint8Array(size); let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; } return bytes; };
  let tailJoined = join(tail, tailSize);
  if (tailJoined.byteLength > tailBytes) tailJoined = tailJoined.subarray(tailJoined.byteLength - tailBytes);
  return { head: decoder.decode(join(head, headSize)), tail: decoder.decode(tailJoined), totalBytes: total, truncated: total > headSize + tailJoined.byteLength };
}

/** Backwards-compatible terminal export backed by the shared core redactor. */
export const redactTerminalOutput = redactSensitiveText;

/** The head and tail of an output stream as one bounded text, marking what was left out. */
export function terminalText(captured, maxChars = MAX_TERMINAL_OUTPUT_CHARS) {
  const whole = captured.head + captured.tail;
  if (!captured.truncated && whole.length <= maxChars) return whole;
  const head = captured.head.slice(0, TERMINAL_HEAD_CHARS);
  const omitted = Math.max(0, captured.totalBytes - encoder.encode(head).byteLength - encoder.encode(captured.tail.slice(-TERMINAL_TAIL_CHARS)).byteLength);
  return head + "\n…[" + omitted + " bytes of output omitted; the end of the output follows]…\n" + captured.tail.slice(-TERMINAL_TAIL_CHARS);
}

/**
 * The terminal's working-directory rule: /workspace, or the verified product-source
 * checkout root. Parent segments and every other host path stay denied.
 */
export function validateTerminalCwd(cwd) {
  if (typeof cwd !== "string" || cwd.includes("\\") || cwd.split(/[\\/]+/).includes("..") ||
      !(isConfinedTerminalCwd(cwd, TERMINAL_WORKSPACE_ROOT) || isConfinedTerminalCwd(cwd, PRODUCT_SOURCE_ROOT))) {
    throw new Error(terminalCwdOutsideWorkspaceMessage());
  }
  return cwd;
}

/** Validate a small batch of shell-free, read-only diagnostics for parallel execution. */
export function validateTerminalBatchInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Array.isArray(input.commands) || input.commands.length < 2 || input.commands.length > MAX_TERMINAL_BATCH_COMMANDS) {
    throw new Error('TERMINAL_BATCH_COMMANDS_INVALID');
  }
  const ids = new Set();
  const allowed = new Set(['pwd', 'ls', 'find', 'rg', 'grep', 'cat', 'head', 'tail', 'wc', 'git', 'node', 'npm', 'python3', 'du', 'file', 'stat']);
  const gitSubcommands = new Set(['status', 'diff', 'log', 'branch', 'rev-parse', 'ls-files', 'remote', 'tag']);
  return {
    commands: input.commands.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
          typeof item.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(item.id) || ids.has(item.id) ||
          typeof item.command !== 'string' || !item.command.trim() || item.command.length > 2000 ||
          /[\u0000-\u001f;&|<>\x60$\\'"(){}\[\]*?!]/.test(item.command)) {
        throw new Error('TERMINAL_BATCH_COMMAND_INVALID');
      }
      ids.add(item.id);
      const tokens = item.command.trim().split(/\s+/);
      const executable = tokens[0];
      if (!allowed.has(executable) || tokens.length > 32 ||
          tokens.some(token => token === '..' || token.split('/').includes('..') ||
            /^-(?:exec|execdir|delete|ok|okdir|fprint|fprintf|fls|pre|command)(?:$|=)/i.test(token))) {
        throw new Error('TERMINAL_BATCH_COMMAND_NOT_READ_ONLY');
      }
      const pathArguments = tokens.slice(1).filter(token => !token.startsWith('-'));
      if (pathArguments.some(token =>
        (token.startsWith('/') && token !== '/workspace' && !token.startsWith('/workspace/')) ||
        token.split('/').some(part => part.startsWith('.') && part !== '.'))) {
        throw new Error('TERMINAL_BATCH_PATH_OUTSIDE_PROJECT');
      }
      if (['node', 'npm', 'python3'].includes(executable) &&
          !(tokens.length === 2 && ['--version', '-v'].includes(tokens[1]))) {
        throw new Error('TERMINAL_BATCH_COMMAND_NOT_READ_ONLY');
      }
      if (executable === 'git') {
        if (!gitSubcommands.has(tokens[1])) throw new Error('TERMINAL_BATCH_GIT_OPERATION_NOT_READ_ONLY');
        const args = tokens.slice(2);
        const permitted = {
          status: new Set(['--short', '--branch', '--porcelain', '--untracked-files=no']),
          diff: new Set(['--stat', '--name-only', '--check', '--cached', '--no-ext-diff', '--no-textconv']),
          log: new Set(['--oneline', '--decorate', '-n']),
          branch: new Set(['--show-current', '-a', '--all']),
          'rev-parse': new Set(['--show-toplevel', '--is-inside-work-tree', 'HEAD', '--short']),
          'ls-files': new Set(['--cached', '--others', '--exclude-standard', '--stage']),
          remote: new Set(['-v', '--verbose']),
          tag: new Set(['--list'])
        }[tokens[1]];
        for (let i = 0; i < args.length; i++) {
          const arg = args[i];
          if (permitted.has(arg)) continue;
          if (tokens[1] === 'log' && arg === '-n' && /^\d{1,3}$/.test(args[i + 1] ?? '')) { i++; continue; }
          if (tokens[1] === 'log' && /^\d{1,3}$/.test(arg) && args[i - 1] === '-n') continue;
          if (tokens[1] === 'ls-files' && !arg.startsWith('-')) continue;
          throw new Error('TERMINAL_BATCH_GIT_ARGUMENT_NOT_READ_ONLY');
        }
      }
      if (executable === 'find' && tokens.some(token => /^-(?:exec|execdir|delete|ok|okdir|fprint|fprintf|fls)$/i.test(token))) {
        throw new Error('TERMINAL_BATCH_FIND_ACTION_FORBIDDEN');
      }
      if (executable === 'rg' && tokens.some(token => /^--(?:pre|command|engine|hidden|no-ignore|follow)(?:$|=)/i.test(token))) {
        throw new Error('TERMINAL_BATCH_RG_EXECUTION_FLAG_FORBIDDEN');
      }
      if (executable === 'grep' && tokens.some(token => /^-(?:r|R)$/.test(token))) {
        throw new Error('TERMINAL_BATCH_GREP_RECURSION_FORBIDDEN');
      }
      const cwd = item.cwd === undefined ? '/workspace' : validateTerminalCwd(item.cwd);
      const timeoutSeconds = item.timeoutSeconds === undefined ? 30 : item.timeoutSeconds;
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 120) {
        throw new Error('TERMINAL_BATCH_TIMEOUT_INVALID');
      }
      const argv = executable === 'git'
        ? ['--no-pager', ...(tokens.slice(1, 2).concat(tokens.slice(2)))]
        : tokens.slice(1);
      if (executable === 'git' && tokens[1] === 'diff') argv.push('--no-ext-diff', '--no-textconv');
      return { id: item.id, command: item.command.trim(), executable, argv, cwd, timeoutSeconds };
    })
  };
}

/** One typed background-job request; the command is the only free text and runs only in the container. */
export function validateJobInput(input = {}) {
  const op = input.op;
  if (!["start", "status", "logs", "wait", "stop", "list", "preview"].includes(op)) throw new Error("JOB_OP_INVALID");
  const request = { op };
  if (op === "preview" || input.port !== undefined) {
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535 || RESERVED_PREVIEW_PORTS.has(input.port)) throw new Error("JOB_PORT_INVALID");
    request.port = input.port;
  }
  if (op === "preview") return request;
  if (op === "list") return request;
  if (typeof input.id !== "string" || !/^j[a-f0-9]{8}$/.test(input.id)) throw new Error("JOB_ID_INVALID");
  request.id = input.id;
  if (op === "start") {
    if (typeof input.command !== "string" || !input.command.trim() || input.command.length > 20_000) throw new Error("JOB_COMMAND_INVALID");
    request.command = input.command;
    if (input.cwd !== undefined) request.cwd = validateTerminalCwd(input.cwd);
    if (input.name !== undefined) request.name = String(input.name).replace(/[\u0000-\u001f]/g, " ").slice(0, 60);
  }
  if (input.waitSeconds !== undefined) {
    if (!Number.isInteger(input.waitSeconds) || input.waitSeconds < 0 || input.waitSeconds > MAX_JOB_WAIT_SECONDS) throw new Error("JOB_WAIT_INVALID");
    request.waitSeconds = input.waitSeconds;
  }
  if (input.waitFor !== undefined) {
    if (typeof input.waitFor !== "string" || !input.waitFor || input.waitFor.length > 200) throw new Error("JOB_WAIT_FOR_INVALID");
    request.waitFor = input.waitFor;
  }
  if (input.since !== undefined) {
    if (!Number.isSafeInteger(input.since) || input.since < 0) throw new Error("JOB_SINCE_INVALID");
    request.since = input.since;
  }
  if (input.tailChars !== undefined) {
    if (!Number.isInteger(input.tailChars) || input.tailChars < 500 || input.tailChars > 12_000) throw new Error("JOB_TAIL_INVALID");
    request.tailChars = input.tailChars;
  }
  return request;
}
