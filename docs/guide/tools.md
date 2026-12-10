# Tools

Tools are callable functions exposed to the live model.

## Execution modes

- `inline`: blocking, result returned in-turn
- `background`: async handoff to subagent

On `gemini-3.8-live` — the default Live model — and on `gemini-4-live`, every
function is declared `BLOCKING` unless the tool sets `behavior` or the session
sets `functionBehavior`. Those models would otherwise run an undeclared call
`NON_BLOCKING` (4 Live at its default `MINIMAL` thinking level, per Google's
[Live API model comparison](https://aistudio.google.com/docs/live-api/capabilities.md),
row "Asynchronous function calling") and end their turn before the result
exists. Other Live models,
including `gemini-3.1-flash-live-preview` and the 2.5 native-audio models, are
sent no `behavior` and keep the server default they were measured with. Set
`'NON_BLOCKING'` to opt into asynchronous calls, or `'BLOCKING'` to ask for it
on a model that does not get it by default.

`gemini-3.8-live-extended-thinking` runs functions `NON_BLOCKING` only: it
refuses a `BLOCKING` declaration at setup, and function response scheduling on
any call. Its functions are sent no `behavior` unless you set `'NON_BLOCKING'`;
a `'BLOCKING'` on a tool or in `functionBehavior` is ignored there, with a
warning. No function response sent to it carries `scheduling`. It also needs a
thinking level, which the transport does not send: without one it closes the
connection at setup ("Thinking level must be specified for this model."), so a
session on it does not start today.

## Tool basics

Each tool defines:

- `name`, `description`
- `parameters` (zod schema)
- `execution`
- `execute(args, ctx)`

## Artifact Pipeline (Cross-Tool Data Flow)

The framework supports per-session artifact sharing across tools and subagents.

Use this when one tool generates binary data (image/document) and another tool needs it later (email, analysis, relay).

Typical flow:

1. Generator tool stores artifact in registry.
2. Registry returns `artifactId`.
3. Downstream tool receives `artifactId` and materializes/forwards data.

This avoids embedding base64 into prompt text and keeps handoffs structured.
