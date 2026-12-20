/**
 * Sandboxed real-Python execution for the `python` node.
 *
 * Engine: the host CPython interpreter (3.10+), run as a hardened subprocess.
 * The JS node uses QuickJS-WASM precisely because a VM ships no host bindings;
 * CPython cannot be embedded that way, so this sandbox rebuilds the same
 * guarantees around a child process:
 *
 * - Interpreter isolation flags: `-I` (isolated: ignores PYTHON* env vars and
 *   user site-packages), `-S` (stdlib only — no site-packages on sys.path),
 *   `-B` (no bytecode writes). The child also runs with an EMPTY environment
 *   so host secrets (API keys, DATABASE_URL, ...) are never reachable via
 *   os.environ.
 * - Audit hooks (sys.addaudithook, CPython 3.8+; cannot be removed once
 *   installed) deny every escape hatch BEFORE it runs: sockets and all
 *   networking, subprocess/os.system/exec/spawn/fork, pty, webbrowser,
 *   ctypes and other native-code entry points, every filesystem mutation
 *   (remove/rename/mkdir/truncate/chmod/...), and any open() with a write,
 *   append or exclusive mode. Reads and directory listings are limited to
 *   Python's own standard library and the run's empty work folder, so user
 *   code cannot read /proc/<parent>/environ (the app's secrets), the app's
 *   source, .env files or other host files.
 * - Resource limits inside the child: RLIMIT_AS (address space) and
 *   RLIMIT_CPU (CPU seconds, backstop for busy loops), plus a parent-side
 *   wall-clock deadline enforced with SIGKILL. Timeout classification
 *   distinguishes the wall clock from SIGXCPU.
 * - Data passes in as one JSON document on stdin and out as one JSON
 *   envelope on stdout; user print()/stderr are captured into the logs list,
 *   so stdout carries nothing but the envelope. Oversized results are
 *   truncated at the byte cap and rejected, mirroring the JS contract.
 *
 * The code contract matches the `javascript` node: `input` holds the
 * execution context, the value of the global `result` variable is the node
 * output (it must be JSON-serializable), and logs land in the run timeline.
 *
 * Known limits (documented, accepted): each run pays ~100ms of interpreter
 * startup and the memory floor of a real CPython process, so this node is
 * for orchestration logic and bespoke transforms, not bulk data crunching.
 * Pure-stdlib only: third-party packages are deliberately off sys.path.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ─── Limits (env-overridable within hard caps) ──────────────────────────────

const DEFAULT_MAX_CODE_BYTES = 64 * 1024
const HARD_MAX_CODE_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 3_000
const HARD_MAX_TIMEOUT_MS = 10_000
const DEFAULT_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024
const HARD_MAX_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024
const HARD_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const MAX_LOGS = 100
const MAX_ERROR_CHARS = 2_000

function readByteLimit(envVar: string, fallback: number, hardMax: number): number {
  const raw = process.env[envVar]
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, hardMax)
}

/** Effective default limits, resolved from env within hard caps. */
export function pythonSandboxLimits(): {
  maxCodeBytes: number
  timeoutMs: number
  memoryLimitBytes: number
  maxOutputBytes: number
} {
  return {
    maxCodeBytes: readByteLimit('LAYLAFLOW_PY_SANDBOX_MAX_CODE_BYTES', DEFAULT_MAX_CODE_BYTES, HARD_MAX_CODE_BYTES),
    timeoutMs: readByteLimit('LAYLAFLOW_PY_SANDBOX_TIMEOUT_MS', DEFAULT_TIMEOUT_MS, HARD_MAX_TIMEOUT_MS),
    memoryLimitBytes: readByteLimit(
      'LAYLAFLOW_PY_SANDBOX_MEMORY_LIMIT_BYTES',
      DEFAULT_MEMORY_LIMIT_BYTES,
      HARD_MAX_MEMORY_LIMIT_BYTES,
    ),
    maxOutputBytes: readByteLimit('LAYLAFLOW_PY_SANDBOX_MAX_OUTPUT_BYTES', DEFAULT_MAX_OUTPUT_BYTES, HARD_MAX_OUTPUT_BYTES),
  }
}

// ─── Result contract (mirrors js-sandbox) ────────────────────────────────────

export type PySandboxFailureKind = 'syntax' | 'timeout' | 'memory' | 'runtime' | 'policy'

export interface PySandboxSuccess {
  ok: true
  result: unknown
  logs: string[]
  durationMs: number
}

export interface PySandboxFailure {
  ok: false
  kind: PySandboxFailureKind
  message: string
  logs: string[]
  durationMs: number
}

export type PySandboxResult = PySandboxSuccess | PySandboxFailure

// ─── Interpreter availability ────────────────────────────────────────────────

let availabilityPromise: Promise<{ available: boolean; version: string; problem?: string }> | null = null

function pythonBin(): string {
  return process.env.LAYLAFLOW_PY_SANDBOX_PYTHON_BIN || 'python3'
}

/**
 * One-shot probe (cached): is a usable CPython present on this host? The
 * executor turns a negative answer into a clear policy error instead of a
 * confusing spawn failure, and the UI can use it to disable the node.
 */
export function pythonSandboxAvailability(): Promise<{ available: boolean; version: string; problem?: string }> {
  // Fail closed: Python audit hooks are not a security boundary, so the step stays off unless an operator
  // has deliberately provisioned an isolated runner (no network, no shared filesystem) and switched it on.
  if (process.env.LAYLAFLOW_ENABLE_PYTHON_NODE !== 'true') {
    return Promise.resolve({ available: false, version: '', problem: 'The Python step is switched off on this server' })
  }
  if (!availabilityPromise) {
    availabilityPromise = new Promise((resolve) => {
      const child = spawn(/*turbopackIgnore: true*/pythonBin(), ['-I', '-S', '-c', 'import sys; print("%d.%d" % (sys.version_info[0], sys.version_info[1]))'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      let out = ''
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
      child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
      child.on('error', (err) => {
        clearTimeout(timer)
        availabilityPromise = null // allow a later retry (e.g. runtime installed)
        resolve({ available: false, version: '', problem: `Python runtime not found (${err.message.split('\n')[0]})` })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        const version = out.trim()
        const major = Number.parseInt(version.split('.')[0] ?? '', 10)
        if (code !== 0 || !version || !Number.isFinite(major) || major < 3) {
          availabilityPromise = null
          resolve({ available: false, version, problem: 'Python 3.10+ is required for the Python node' })
          return
        }
        if (major < 3 || (major === 3 && Number.parseInt(version.split('.')[1] ?? '', 10) < 10)) {
          // Audit-hook denials exist since 3.8; 3.10 is the supported floor we test against.
          availabilityPromise = null
          resolve({ available: false, version, problem: 'Python 3.10+ is required for the Python node' })
          return
        }
        resolve({ available: true, version })
      })
    })
  }
  return availabilityPromise
}

// ─── The hardened wrapper that runs INSIDE the child ─────────────────────────
// Passed to `python -c`; it receives limits as argv[1] and the user payload as
// one JSON document on stdin, and writes exactly one JSON envelope to stdout.

const PY_WRAPPER = String.raw`
import sys, json, io, os, resource, contextlib

BLOCKED_EVENTS = frozenset([
    "socket.__new__", "socket.bind", "socket.connect", "socket.listen",
    "socket.getaddrinfo", "socket.gethostbyname", "socket.getnameinfo",
    "subprocess.Popen", "os.system", "os.exec", "os.posix_spawn",
    "os.posix_spawnp", "os.fork", "os.forkpty", "os.kill", "os.startfile",
    "pty.spawn", "webbrowser.open",
    "ctypes.dlopen", "ctypes.dlsym", "ctypes.call_function",
    "ctypes.cdata", "ctypes.cfunction_pointer", "ctypes.get_pointer",
    "os.remove", "os.rename", "os.rmdir", "os.mkdir", "os.truncate",
    "os.link", "os.symlink", "os.chmod", "os.chown",
])

WRITE_MODE_CHARS = frozenset("wax+")

# Reads are limited to where Python itself lives and this run's own empty work directory. Without this,
# user code could open /proc/<parent pid>/environ (the app's secrets), the app's source, .env files, or
# any other file the server account can read, and return the contents as its result.
_CWD = os.path.realpath(os.getcwd())
_ALLOWED_READ_ROOTS = tuple(sorted(set([
    os.path.realpath(os.path.dirname(os.__file__)),
    _CWD,
])))
_ALLOWED_READ_FILES = frozenset(["/dev/null", "/dev/urandom", "/dev/random"])

def _read_allowed(path):
    if path is None:
        return True
    if isinstance(path, int):
        return True
    try:
        text = os.fsdecode(os.fspath(path))
    except Exception:
        return False
    if text in _ALLOWED_READ_FILES:
        return True
    real = os.path.realpath(os.path.join(_CWD, text))
    for root in _ALLOWED_READ_ROOTS:
        if real == root or real.startswith(root + os.sep):
            return True
    return False

def _audit(event, args):
    if event in ("os.listdir", "os.scandir"):
        if not _read_allowed(args[0] if args else None):
            raise PermissionError("sandbox policy: directory is outside the allowed area")
        return
    if event == "open":
        if not _read_allowed(args[0] if args else None):
            raise PermissionError("sandbox policy: file is outside the allowed area")
        mode = ""
        if len(args) >= 2:
            mode = args[1] or ""
        if isinstance(mode, int):
            mode = "r" if (mode & (os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC)) == 0 else "w"
        if any(c in str(mode) for c in WRITE_MODE_CHARS):
            raise PermissionError("sandbox policy: file writes are not allowed")
        return
    if event in BLOCKED_EVENTS:
        raise PermissionError("sandbox policy: blocked " + event)

sys.addaudithook(_audit)

limits = json.loads(sys.argv[1])
mem = int(limits.get("memoryLimitBytes", 268435456))
cpu = max(1, int(limits.get("timeoutMs", 3000)) // 1000 + 1)
resource.setrlimit(resource.RLIMIT_AS, (mem, mem))
resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))

MAXLOGCHARS = 1000
MAXLOGTOTAL = 20000

def _clip(text):
    lines = (text or "").splitlines()
    picked = []
    total = 0
    for line in lines[:100]:
        line = line[:MAXLOGCHARS]
        total += len(line) + 1
        if total > MAXLOGTOTAL:
            picked.append("[truncated]")
            break
        picked.append(line)
    if len(lines) > 100 and len(picked) < 100:
        picked.append("[truncated]")
    return picked

OUT = io.StringIO()
sys.stdout = OUT

def emit(payload):
    sys.__stdout__.write(json.dumps(payload, ensure_ascii=True))
    sys.__stdout__.flush()

def fail(kind, message, logs=None):
    emit({"ok": False, "kind": kind, "message": message[:2000], "logs": logs or []})
    raise SystemExit(0)

try:
    payload = json.load(sys.stdin)
    code = payload.get("code")
    input_obj = payload.get("input")
except Exception as exc:
    fail("policy", "sandbox payload could not be read: " + str(exc))

try:
    compiled = compile(code, "<laylaflow python node>", "exec")
except SyntaxError as exc:
    fail("syntax", "SyntaxError: " + str(exc.msg) + " (line " + str(exc.lineno) + ")")

logs_stream = io.StringIO()
ns = {"__name__": "__laylaflow__", "input": input_obj}
try:
    with contextlib.redirect_stdout(logs_stream), contextlib.redirect_stderr(logs_stream):
        exec(compiled, ns)
except PermissionError as exc:
    fail("policy", str(exc), _clip(logs_stream.getvalue()))
except MemoryError:
    fail("memory", "Python execution exceeded the sandbox memory limit", _clip(logs_stream.getvalue()))
except KeyboardInterrupt:
    fail("timeout", "Python execution was interrupted", _clip(logs_stream.getvalue()))
except SystemExit as exc:
    fail("runtime", "Python code called SystemExit(" + str(exc.code) + "); set the 'result' variable instead", _clip(logs_stream.getvalue()))
except BaseException as exc:
    fail("runtime", type(exc).__name__ + ": " + str(exc), _clip(logs_stream.getvalue()))

result = ns.get("result")
try:
    emit({"ok": True, "result": result, "logs": _clip(logs_stream.getvalue())})
except (TypeError, ValueError) as exc:
    fail("policy", "the result variable is not JSON-serializable: " + str(exc), _clip(logs_stream.getvalue()))
`

// ─── Failure classification (host side) ──────────────────────────────────────

interface Envelope {
  ok?: unknown
  kind?: unknown
  message?: unknown
  logs?: unknown
  result?: unknown
}

function clampLogs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((line): line is string => typeof line === 'string')
    .slice(0, MAX_LOGS)
}

// ─── Public API ──────────────────────────────────────────────────────────────

export async function runPythonSandbox(params: {
  code: string
  input?: Record<string, unknown>
  timeoutMs?: number
  memoryLimitBytes?: number
  maxOutputBytes?: number
}): Promise<PySandboxResult> {
  const limits = pythonSandboxLimits()
  const timeoutMs = Math.min(Math.max(1, Math.trunc(params.timeoutMs ?? limits.timeoutMs)), HARD_MAX_TIMEOUT_MS)
  const memoryLimitBytes = Math.min(
    Math.max(64 * 1024 * 1024, Math.trunc(params.memoryLimitBytes ?? limits.memoryLimitBytes)),
    HARD_MAX_MEMORY_LIMIT_BYTES,
  )
  const maxOutputBytes = Math.min(Math.max(1024, Math.trunc(params.maxOutputBytes ?? limits.maxOutputBytes)), HARD_MAX_OUTPUT_BYTES)

  const startedAt = Date.now()
  const fail = (kind: PySandboxFailureKind, message: string, logs: string[] = []): PySandboxFailure => ({
    ok: false, kind, message, logs, durationMs: Date.now() - startedAt,
  })

  if (typeof params.code !== 'string' || !params.code.trim()) {
    return fail('policy', 'Python node code is empty')
  }
  const codeBytes = Buffer.byteLength(params.code, 'utf8')
  if (codeBytes > limits.maxCodeBytes) {
    return fail('policy', `Python node code exceeds the ${limits.maxCodeBytes}-byte limit (${codeBytes} bytes)`)
  }
  let stdinPayload: string
  try {
    stdinPayload = JSON.stringify({ code: params.code, input: params.input ?? {} })
  } catch {
    return fail('policy', 'Sandbox input is not JSON-serializable')
  }

  // Reserve headroom for the envelope around the result so an oversized
  // result is reported as a policy failure, not a parse error.
  const stdoutCapBytes = maxOutputBytes + 16 * 1024

  const workDir = mkdtempSync(join(tmpdir(), 'laylaflow-py-'))
  try {
    const availability = await pythonSandboxAvailability()
    if (!availability.available) {
      return fail('policy', availability.problem ?? 'Python runtime is not available on this host')
    }

    return await new Promise<PySandboxResult>((resolve) => {
      // Bun merges Node's spawn overloads; the intersection confuses tsc, so
      // pin the concrete pipe-backed shape the default stdio actually gives us.
      const child = spawn(/*turbopackIgnore: true*/
        pythonBin(),
        ['-I', '-S', '-B', '-c', PY_WRAPPER, JSON.stringify({ memoryLimitBytes, timeoutMs })],
        {
          cwd: workDir,
          // Minimal environment: NODE_ENV only (Bun's ProcessEnv type requires
          // it). Host secrets — API keys, service keys — never reach the child.
          env: { NODE_ENV: process.env.NODE_ENV ?? 'production' },
          // Default stdio: all three pipes — stdin gets the payload, stdout
          // carries the envelope, stderr collects interpreter diagnostics.
        },
      ) as unknown as ChildProcessWithoutNullStreams

      let stdout = ''
      let stderr = ''
      let stdoutOver = false
      let settled = false
      let timedOut = false

      const finish = (result: PySandboxResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { child.kill('SIGKILL') } catch { /* already exited */ }
        resolve(result)
      }

      const timer = setTimeout(() => {
        timedOut = true
        finish(fail('timeout', `Python execution exceeded the ${timeoutMs}ms deadline`))
      }, timeoutMs)

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
        if (Buffer.byteLength(stdout, 'utf8') > stdoutCapBytes) {
          stdoutOver = true
          finish(fail('policy', `Python node result exceeds the ${maxOutputBytes}-byte output limit`))
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_ERROR_CHARS) stderr += chunk.toString('utf8')
      })

      child.on('error', (err) => {
        availabilityPromise = null // the interpreter vanished mid-flight; re-probe next run
        finish(fail('policy', `Python runtime could not be started (${err.message.split('\n')[0]})`))
      })

      child.on('close', (code, signal) => {
        if (settled) return
        if (stdoutOver) return
        if (timedOut) return
        if (signal === 'SIGXCPU') {
          finish(fail('timeout', 'Python execution exceeded its CPU seconds limit'))
          return
        }
        if (signal === 'SIGKILL') {
          // Parent deadline already handles timeout; a SIGKILL we did not
          // send is the kernel reclaiming an over-limit process.
          finish(fail('memory', 'Python process was killed by the host (memory limit?)'))
          return
        }
        if (code !== 0 && !stdout) {
          finish(fail('runtime', `Python exited with code ${code}${stderr ? `: ${stderr.slice(0, MAX_ERROR_CHARS)}` : ''}`))
          return
        }
        let envelope: Envelope
        try {
          envelope = JSON.parse(stdout) as Envelope
        } catch {
          finish(fail('runtime', `Python returned an unreadable result${stderr ? `: ${stderr.slice(0, MAX_ERROR_CHARS)}` : ''}`))
          return
        }
        const logs = clampLogs(envelope.logs)
        if (envelope.ok !== true) {
          const kind = typeof envelope.kind === 'string' && ['syntax', 'timeout', 'memory', 'runtime', 'policy'].includes(envelope.kind)
            ? (envelope.kind as PySandboxFailureKind)
            : 'runtime'
          finish(fail(kind, String(envelope.message ?? 'Python execution failed'), logs))
          return
        }
        const serialized = JSON.stringify(envelope.result ?? null)
        if (Buffer.byteLength(serialized, 'utf8') > maxOutputBytes) {
          finish(fail('policy', `Python node result exceeds the ${maxOutputBytes}-byte output limit`, logs))
          return
        }
        finish({ ok: true, result: envelope.result ?? null, logs, durationMs: Date.now() - startedAt })
      })

      // Feed the payload; stdin errors are non-fatal (the child may have died).
      child.stdin?.on('error', () => { /* handled via close/error */ })
      child.stdin?.end(stdinPayload, 'utf8')
    })
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* best-effort cleanup */ }
  }
}
