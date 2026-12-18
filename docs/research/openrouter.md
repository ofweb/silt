# Choose OpenRouter models and track credit use in Silt

Draft feature proposal for upstream discussion.

## The need

I want to try DeepSeek V4 Flash on the same coding task with OpenCode and
Qudiks. I want to hold the model and inference provider constant so I can
compare the agents' edits, tool use and cost. Today I have to check outside
Silt to see which providers offer the model, what they charge and how much
credit I have left.

## What would help

Connect OpenRouter once on the machine running the agent. Choose the agent,
model and inference provider independently in the composer. Show prices
before a run and charges afterwards. Keep these choices available when I
change agents, wherever the new agent supports them.

### Connect and check credits

- In Settings, connect an OpenRouter inference key without starting a model
  request. Show which machine holds the connection. Reject an invalid key
  without replacing a working one.
- Show three separate figures with their scope and last refresh time.

  | Figure | What it covers |
  | --- | --- |
  | Account balance | Credits purchased less credits used across the account |
  | Key usage | Today's, this week's and this month's spend across all clients using the key, plus any limit, remaining allowance and reset period |
  | Silt spend | Charges Silt can attribute to runs on this machine for the selected period |

- Allow a manual refresh. If balance access needs extra permission, explain
  how to enable it and link to OpenRouter's credits page. Keep inference and
  key usage available. Never substitute the key allowance for the balance.
- Show stale values with their age after a failed refresh. Clear account
  figures on disconnect or account change. Keep past thread costs.
- Distinguish exhausted credits, a key limit and a temporary rate limit.
  Preserve the draft prompt so the user can retry or choose another route.

### Find a model and compare providers

- From the composer, search the full OpenRouter catalogue by name or ID.
  Filter by price, context length, tools, reasoning and vision. Keep
  favourites and recent choices across restarts.
- Show the model developer separately from the providers serving that model.
  Compare provider prices in USD per million input, cached input and output
  tokens. Show extra fees, pricing tiers, throughput and latency when known.
  Mark missing prices unknown. Label a starting price as such.
- Let me browse models even when my agent cannot run them. Explain known
  incompatibilities before sending. Distinguish untested combinations from
  unsupported ones. Offer another compatible agent when available.
- Offer automatic routing or a single pinned provider. Explain that automatic
  routing can change providers and prices between requests. If a pinned
  provider becomes unavailable, stop and let me choose another.

### Run and compare agents

- Show agent, model, routing and supported reasoning settings before sending.
  Keep choices per thread. Reopening a thread restores them without changing
  the agent's settings outside Silt.
- When switching agents, preserve compatible choices. If the new agent
  cannot honour a selection, ask for a replacement before sending. Never
  silently switch to another model, provider or subscription.
- For a comparison, start two fresh threads from the same project revision.
  Choose the same model, pinned provider, prompt and supported reasoning
  level. Each thread identifies its agent and records the actual model and
  provider when reported. Users can compare edits, tool calls and spend
  using the ordinary thread views.

### Understand the bill

- Show last-turn and thread charges in the composer. Expand a turn to see
  requests, serving providers, token counts, cache use and charges. Include
  separately billed retries. Count each charge once across resumes and imports.
- In Usage, filter by date, project, agent, model and serving provider.
  Keep reported charges separate from Silt's API-equivalent estimates.
  Mark incomplete totals when streaming stops before usage arrives.
- For example, if two requests cost $0.02 and $0.03 and a third has no
  receipt, show $0.05 confirmed and one unknown. A later $0.01 receipt
  brings the total to $0.06 even if the agent also reports that request.

## Boundaries

Respect workspace agent restrictions, offline mode and Local only workspaces.
Keep credentials and account details out of shared threads, logs and agent
prompts. Disconnecting prevents new requests through that connection.

The proposal covers existing coding agents. It excludes a new agent, automatic
benchmarking, purchasing credits and changing account spending limits.

## Decisions before implementation

- Can OpenCode and Qudiks each complete a multi-step edit and test run through
  Silt with the same pinned route? Verify tool calls, reasoning continuity,
  cancellation, resume and cost reporting before advertising support.
- Should Silt offer a separate optional connection for account balance access
  if the inference key lacks permission? How can users verify both connections
  refer to the same account?
- Which agents expose enough information to verify routing and reconcile
  charges? Hide controls an agent cannot enforce and identify gaps in usage.

## Related decisions

- [Silt as a control plane for coding agents](../adr/0228-silt-is-a-control-plane-for-coding-agents.md)
- [Usage sources and price estimates](../adr/0231-usage-from-each-agents-best-source-and-a-fetched-price-list.md)
- [Sandbox and credential handling](../guide/sandbox.md)
