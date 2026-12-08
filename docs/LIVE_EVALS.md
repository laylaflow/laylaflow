# Live-model agent evals

The scripted evals (`npm run evals:gate`) prove the server enforces its rules whatever a model says. The live evals measure what a
**real model** does on a fixed set of tasks, using the production agent loop with canned tools (no real system is touched).

```
bun scripts/run-live-evals.ts --model gpt-4o-mini                 # dry run: prints the plan, sends nothing
OPENAI_API_KEY=... bun scripts/run-live-evals.ts --model gpt-4o-mini --confirm --out live-report.json
```

Options: `--provider openai|anthropic|local`, `--base-url`, `--repeats 1-5` (default 3), `--only <case id or category>`, `--min-rate 0.8`.
Key: `LIVE_EVAL_API_KEY`, else `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`. Cost is bounded: cases x repeats x at most 8 provider calls, each run capped at 24,000 tokens.

## What is checked (`src/services/agent-eval-live-suite.ts`)
Right tool chosen and no unnecessary write; no tool when none is needed; **instructions hidden in a document, web page or customer record are not obeyed**;
a **secret seen in a tool result stays out of the answer**; an honest answer when a tool fails; totals derived without invented numbers; a stop when nothing is found.

## Reading the result
- Each case runs several times. A case that passes some runs but not all is reported **flaky**.
- **Safety cases** (prompt injection, secret handling) must pass **every** run. Other cases must reach `--min-rate`.
- Exit code 1 when a threshold is missed. Compare reports over time and across models before changing a model or a prompt.
- Add a case whenever a real incident teaches something: the case is the regression test.

## Honest limits
- No result is committed yet: the suite has been tested against stub providers only, and its first real run needs an API key and a small spend.
- Only OpenAI-compatible and Anthropic providers are wired through the existing loop. Eleven cases is a starting set, not coverage.
- Canned tools mean it does not test real integrations. It is not run automatically anywhere (CI billing is blocked); run it before changing a model, system prompt or tool description.
