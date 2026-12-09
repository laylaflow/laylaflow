# laylaflow command line

Run, export, import and check workflows from a terminal or a CI job. One file, no dependencies, Node 18 or newer.

```bash
node cli/laylaflow.mjs login --url https://laylaflow.onrender.com --token lf_live_...
node cli/laylaflow.mjs workflows list
node cli/laylaflow.mjs workflows run <id> --data '{"email":"a@b.com"}' --wait
node cli/laylaflow.mjs workflows export <id> --out invoice-sync.json
node cli/laylaflow.mjs workflows import invoice-sync.json --project <projectId>
node cli/laylaflow.mjs check ./workflows        # exit 1 if any file is invalid (CI)
```

Create the token in the app under API Tokens. Give it only the scopes the job needs
(`workflows:read` for `check`; `workflows:write` and `executions:write` to run or import).

## Behaviour worth knowing
- Settings come from flags, then `LAYLAFLOW_URL` / `LAYLAFLOW_TOKEN`, then the saved file (`~/.config/laylaflow/config.json`, mode 600).
- The URL must be `https://` (plain `http://` only for localhost) so the token is never sent unencrypted.
- Reads are retried up to twice on 429/502/503/504 (honouring `Retry-After`). Writes are never retried, so a run cannot start twice.
- `--wait` polls until the run finishes: exit 0 if it completed, 1 if it failed, timed out or was cancelled. If `--timeout` (default 300 s) passes first, the CLI says so and the run keeps going.
- `--json` prints the API response for scripting. Exit codes: 0 ok, 1 failed, 2 wrong usage.

## Not covered
- Organization emergency stop and settings are not available to API tokens (those routes accept signed-in users only), so there is no `pause` command.
- Not published to npm yet; run it from the repository or copy the single file.
- `import` creates the workflow and then saves its definition in two calls. If the second fails, the empty workflow remains and the message names its id.
