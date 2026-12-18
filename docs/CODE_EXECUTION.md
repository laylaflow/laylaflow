# Where user-supplied code runs

Last checked: 2026-12-12, against the code and the production Dockerfile.

| Feature | Engine | Boundary | Status in production |
|---|---|---|---|
| Expressions (`{{ ... }}`, `code` node, `/api/v1/expressions/evaluate`) | `src/services/safe-evaluator.ts`, a hand-written interpreter | No `eval`, no `new Function`, no host access; step and time budgets | On |
| `javascript` node | QuickJS compiled to WebAssembly (`src/services/js-sandbox.ts`) | A real VM boundary. The only host binding is `console`; no `fetch`, `process`, `require`, timers or filesystem. Fresh context per run. 3 s default deadline (10 s hard cap), 64 MB default memory (256 MB cap), 1 MB output cap, JSON-only in and out | On |
| `python` node | The host's `python3` as a child process (`src/services/python-sandbox.ts`) | Audit hooks, rlimits, empty environment, wall-clock kill. This is hardening, not a VM: it relies on the interpreter and the host kernel behaving | **Unavailable.** The runtime image (`node:22-slim`) has no Python, so the node returns a clear "runtime not found" error |
| SDK node packages (marketplace) | Packages can be submitted, reviewed and installed, but nothing executes a package's code yet | n/a | Stored only. No packages exist in production |

## What this means

- Untrusted JavaScript is already isolated by a VM, not by convention. A customer's code cannot reach the app's secrets, files or network.
- The Python node is the weakest boundary and is switched off by the image, not by a flag. A test (`397`) fails if the runtime image starts installing Python, so enabling it has to be a deliberate decision made with this page in front of you.

## Known gaps

1. **Runaway code blocks the process it runs in.** QuickJS runs synchronously, so on the main thread a `while (true) {}` ties up the server thread until the deadline (3 s by default) before it is interrupted. **Mitigation, shipped on by default:** code nodes run on a worker thread (`src/services/js-sandbox-pool.ts`) unless `LAYLAFLOW_SANDBOX_WORKER=0` is set, one job at a time, with the parent killing and replacing the thread if a job outlives its deadline by 1.5 s. The production build produces `js-sandbox-worker.js` next to `server.js`; if that optional build step fails the build still succeeds, and in that case jobs silently run on the main thread as before, with a failed worker start retried after a minute. The pool logic is tested with real threads and stand-in scripts (test 399); the real QuickJS-in-a-worker path has **not** been run in a deployed container, so verify on staging: run a code node and a `while(true){}` node while `/api/v1/live` keeps answering.
2. **Per-organization time budget (added 2026-12-12).** Each organization may use 20 s of sandbox time per rolling minute (`LAYLAFLOW_SANDBOX_MS_PER_MINUTE`, `0` turns it off). Past that, code nodes fail with the retryable error `SANDBOX_BUSY` and a wait time, so one customer's loops cannot starve the others. It is per process, so with several instances each enforces its own share. It limits the damage of gap 1; it does not remove it.
3. **`node_vm` is still an accepted runtime in the package manifest.** Node's `vm` module is not a security boundary. Nothing executes packages today, so there is no exposure, but when package execution is built, `node_vm` must be refused or run in a real isolate. Tests 249 and 250 currently assert that it is accepted with a warning, so changing that is a deliberate product decision.
4. **If Python is ever enabled**, run it in a container or microVM with no network and a read-only filesystem, not as a bare child process of the app.

## Containers

A container per run (gVisor, Firecracker, or a hosted sandbox service) is the right boundary for Python and for any future package executors. It needs infrastructure beyond Render's free plan and is a larger project than the gaps above. For the JavaScript node it would add cost and startup time without adding a stronger boundary than the WebAssembly VM already gives.

## The worker-thread sandbox on Railway
The image bundles `js-sandbox-worker.js` (plus the QuickJS files) into the standalone output, and the Docker build fails if either is missing, so an image cannot ship without them by accident. The switch is on by default on both the `laylaflow` and `laylaflow-worker` services; set `LAYLAFLOW_SANDBOX_WORKER=0` on a service to run its code nodes on the main thread instead. Verify on the live service: run a JavaScript node containing `while (true) {}` and confirm it is stopped at the deadline while `/api/v1/live` keeps answering. This has been tested with a stand-in engine only, not with real QuickJS in a deployed container.
