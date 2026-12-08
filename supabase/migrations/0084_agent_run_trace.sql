-- Secret-free decision trail for an agent run (Phase 3: record decisions, outcomes and uncertainty).
--
-- A bounded JSON object written by the server when the run finishes:
--   {"version":1,"steps":[{"step":1,"kind":"tool","tool":"...","argKeys":["..."],"outcome":"ok","resultChars":120}, ...],
--    "droppedSteps":0,"stopReason":"answered","uncertainty":["tool_error"]}
-- It holds tool names, argument NAMES (never values), outcome classes, sizes, how the run
-- ended and a fixed vocabulary of uncertainty signals. It never holds prompts, model text,
-- tool arguments or tool results. NULL for runs that predate it or never finished.
ALTER TABLE public.agent_runs ADD COLUMN IF NOT EXISTS trace jsonb;
ALTER TABLE public.agent_runs DROP CONSTRAINT IF EXISTS agent_runs_trace_shape;
ALTER TABLE public.agent_runs ADD CONSTRAINT agent_runs_trace_shape CHECK (
  trace IS NULL OR (
    jsonb_typeof(trace) = 'object'
    AND trace ? 'version' AND trace ? 'steps' AND trace ? 'stopReason'
    AND jsonb_typeof(trace->'steps') = 'array'
    AND jsonb_array_length(trace->'steps') <= 40
    AND jsonb_typeof(trace->'stopReason') = 'string'
    AND pg_column_size(trace) <= 16384
  )
);
COMMENT ON COLUMN public.agent_runs.trace IS 'Bounded, secret-free decision trail: tool names, argument names, outcome classes, sizes, stop reason, uncertainty signals. Never prompts, model text, arguments or results.';
