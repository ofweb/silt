# NNNN: Agents ask to be woken

- Status: proposed
- Date: 2026-12-20
- Builds on: [draft 0](0-messages-with-their-sender.md) (messages name their sender and wake an idle agent), [draft 1](1-agents-start-ordinary-threads.md) (agents start ordinary threads), [ADR 0090](0090-agents-aware-of-each-other.md) (an agent's `seen_ms` and `doing`), [ADR 0051](0051-subagents-and-background-tasks.md) (background tasks), [ADR 0065](0065-workspaces.md) (workspace rules)

## Context
With drafts 0 and 1, an agent is woken by what happens to it: a message from its person, an agent or a script, a started thread's turn ending, or a started thread waiting on its person. Two things still need someone to come back later:
- **Later.** "Check the lab batch in 20 minutes", "look at CI once it has had time to run", "see tomorrow morning whether the overnight run finished". Nothing happens at that moment that Silt could send as a message. Today the agent has to keep its turn open, polling with `sleep` and holding its plan's time, or its person has to remember to prompt it.
- **Nothing.** A started thread that's working but has made no progress for a long time sends no message. It may be stuck on a command that never returns, looping, or working on the wrong thing. Its starter finds out only when its person looks.

Both are what a person following a piece of work does: come back later, and notice when something has gone quiet.

## Decision
**An agent can ask to be woken at a time, with a note to itself.** `silt_wake` is a new MCP tool:
- `in` (minutes, 1 to 10080) or `at` (an RFC 3339 time, at most 7 days ahead);
- `note`: what to do then, 1 to 1000 characters.

It answers with the wake's id and when it's due. `silt_wakes` lists the thread's pending wakes, and `silt_wake_cancel {id}` cancels one.

**A wake is a message from Silt** (draft 0), `reply: None`, with the agent's note and when it was asked for:

```
[Silt · from Silt · wake w3, asked for at 14:02 · no reply]
Check the lab batch: vpn-leak and storage on Haiku.
```

**A due wake is delivered when the agent is free.**
- **Idle:** sent as a prompt, which wakes it.
- **Mid-turn or waiting on its person:** held until that ends, then sent. A wake is never a steer: an agent that's working doesn't need waking.
- **Several due at once:** sent as one message, oldest first.
- **Late:** a wake whose time passed while the machine was asleep or the daemon was stopped is sent when the daemon is back. It says how late it is.

**A started thread can be watched for going quiet.** `silt_start` (draft 1) takes `quiet_after` in minutes, and `silt_watch {thread, quiet_after}` sets or clears it later for any thread the agent started.
- A thread is **quiet** while it's working and nothing new has entered its history: no tool call started or finished, no text from its agent, no message. A command that's running counts as quiet, as Silt can't tell a long build from a hang.
- When a thread has been quiet for `quiet_after`, its starter gets a message from Silt naming:
  - the thread;
  - how long it has been quiet;
  - what it's doing (ADR 0090's `doing`);
  - the tool call it's in, and for how long, with the command for a shell call.

  The starter then decides: wait, read the thread (`silt_thread_read`), steer it, or stop it.
- One message per quiet stretch: the next comes only after the thread has made progress and gone quiet again.

**The person sees and controls every wake.**
- A thread with pending wakes shows them above its composer: when each is due and its note. The person can cancel any of them.
- Asking for a wake, cancelling one and setting a watch are tool calls in the thread like any other. A delivered wake is a message in the thread.
- **Stop ends the thread's pending wakes,** and says so in the thread. A steer doesn't.
- `silt_started` (draft 1) shows each started thread's `quiet_after`.

**Wakes are kept by the machine that runs the agent.** The store has a `wakes` table: thread, due time, note, when asked for, and the tool call that asked. Wakes survive a daemon restart. They aren't in the family's log, so a thread handed to another machine doesn't take its pending wakes with it. The handoff says how many it left behind.

**Wakes are for agents the web UI runs.** As with draft 0's messages, Silt doesn't type into a terminal. A terminal agent's due wake waits until its next tool call or its person's next prompt, and the web UI shows it waiting.

**Rules bound what wakes can spend.** These are workspace rules, which an org's policy can tighten:
- agents asking to be woken: Never or Allowed. The default is Allowed;
- pending wakes per thread. The default is 5;
- wakes delivered per thread a day. The default is 48, so an agent that keeps waking itself every few minutes stops before its plan does.

A wake over a rule is refused at once with the rule's reason. Watching for quiet threads needs no rule of its own: it sends only to the starter, at most once per quiet stretch.

**The tool's description says what waking costs.** Every wake is a turn and spends the agent's plan. Providers reuse a prompt's cached start for a short time, often minutes. So a short wait while work is moving may be cheaper per wake than a long one, and waiting for a message (draft 0) is cheaper than waking to look. Silt doesn't choose for the agent.

## Consequences
- An agent can follow work over hours or days without holding a turn open, and its person can see, in its thread, when it will next look and why.
- A started thread that goes quiet reaches its starter without anyone polling.
- No wire-format change: a wake is local to its machine until it's delivered, and a delivered wake is a draft 0 message.
- A wake on a laptop that's asleep is late, not lost. Work that must be followed while the laptop is closed needs the agent on a machine that stays on, which draft 1 leaves for later.
- "Quiet" is a guess: a quiet build and a hang look the same. The message gives the starter what it needs to judge, not a verdict.
- Not done yet:
  - wakes that repeat. An agent asks again from the turn a wake starts;
  - waking on a condition Silt can check itself, such as a commit landing or a pull request's checks finishing. Scripts and plugins can send those as messages (draft 0);
  - wakes on another machine.
