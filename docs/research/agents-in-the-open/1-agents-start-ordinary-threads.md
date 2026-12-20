# NNNN: Agents start ordinary threads

- Status: proposed
- Date: 2026-12-20
- Amends: [ADR 0120](0120-agents-ask-other-agents.md) (an ask becomes a started thread forked from its caller's)
- Builds on: [draft 0](0-messages-with-their-sender.md) (messages name their sender), [ADR 0058](0058-new-threads-settings-outside-the-composer.md) (a new thread's project and place), [ADR 0059](0059-chats-without-a-project.md) (chats), [ADR 0065](0065-workspaces.md) (workspaces and their rules), [ADR 0089](0089-a-checkout-per-thread-in-a-shared-clone.md) (a checkout per thread), [ADR 0114](0114-one-set-of-permissions-and-agents-by-their-marks.md) (presets), [ADR 0040](0040-cloud-sessions-from-the-web-ui.md) (cloud sessions from the web UI)

## Context
An ask (ADR 0120) starts another agent in a thread forked from the caller's: in the caller's working tree, or in a checkout of the caller's head. That suits a second opinion on the caller's own change. It doesn't suit an agent that runs a larger piece of work for its person, such as one that follows an initiative across several repositories from a chat:
- **One project.** An ask works where its caller works. An agent in a chat, or in one project, can't start work in another of its person's projects.
- **A fork of the caller.** The asked thread is in the caller's family and starts from the caller's head. Work that's meant to start from the project's main branch, in a thread of its own, has no way to.
- **Not what a person starts.** New thread lets a person pick a project, an agent and its settings, and Local, Worktree or Cloud. An agent can pick only the agent and its settings.
- **A report, then silence.** An ask's caller gets the asked agent's last message, then nothing more unless it asks again. It can't see whether a thread it started is working, waiting on its person or stuck.

A person who hands work to an agent should find every thread that agent started where they'd find their own, and be able to open, steer, resume and fork it like their own.

## Decision
**An agent starts a thread as a person would from New thread.** `silt_start` is a new MCP tool:
- `project`: a project of the person's, as `silt_projects` lists it, or `here` for the starter's own;
- `place`: `worktree` (the default) for a checkout of its own, `local` for the clone itself, or `cloud`;
- `base`: a branch, tag or commit for a worktree to start from; the clone's checked-out branch when unset;
- `fork`: `true` to fork the starter's thread at its head instead, only with `project: here`. This is today's ask;
- `agent`, `model`, `effort` and `mode`, chosen as an ask's are (ADR 0120);
- `title`;
- `prompt`.

`silt_projects` lists the person's projects that have a clone on this machine, with each project's workspace and default branch. A project without a clone here can't be started in. The refusal says so, and the person can clone it from the Projects page.

**The daemon starts it through the same path as New thread.** `silt_start` becomes `Request::AcpStart` with the project's clone and the options a person's start would carry, or `Request::CloudStart` for `place: cloud`. A started thread is an ordinary thread of its project:
- it's in the project's sidebar section, with its own family unless it was forked;
- it can be resumed, forked, searched, shared and steered like any other thread;
- it's in the project's workspace, so that workspace's agents, sandbox and rules apply (ADR 0065), not the starter's.

**Its first prompt is a message from the starter** (draft 0): `from agent`, with `reply: Thread(<starter>)`. The person sees the prompt in the new thread with the starter's mark, and the started agent knows who asked and how to answer.

**The thread records who started it.** A new op, `ConvOp::StartedBy { thread, message }`, is the started thread's first after its title. It names the starting thread and the message that started it. It's checked as peer content (ADR 0016), and shares draft 0's `PROTOCOL` bump if the two ship together.
- The started thread's header says "Started by ⟨starter's title⟩", linking to it.
- The starter's thread lists what it started under it in the sidebar, as asks are listed now (ADR 0120). Threads in other projects are listed too, each with its project's name.

**The starter hears from what it started.** When a started thread's turn ends, its last message reaches the starter as a message from that agent (draft 0), `in_reply_to` the message that started the turn, with the turn's outcome: finished, failed or stopped. When the started thread waits on a permission or a plan, the starter gets a message from Silt saying so. Only the person answers those. A started thread's questions go to its starter, as [draft 3](3-ask-the-person.md) says.

**The starter follows and steers what it started:**
- `silt_started` lists the threads it started, each with its project, agent, model and place, its state (working, waiting on its person, idle, failed, stopped), what it's doing now (ADR 0090's `doing`) and when it was last active;
- `silt_thread_read {thread, from, limit}` reads a started thread's history, as `silt_history_read` reads its own, tool calls and their results included;
- `silt_message` steers it. A started thread is always a valid `to`;
- `silt_stop {thread}` ends its turn, as Stop in the web UI does.

**`silt_ask` stays, as a shortcut for `silt_start` with `project: here`, `fork: true`, and a wait of up to 50 s for the report.** Its card, `silt_ask_take` and its rules carry on. An ask's prompt and report become messages, as draft 0 says.

**Rules decide what an agent may start.** Each is a workspace rule of the *target* project's workspace, capped by an org's:
- agents starting threads here: Never, Ask or Allowed. The default is Ask, which shows a permission card in the starter's thread naming the project, place and agent;
- places agents may start in: Local, Worktree, Cloud. The default is Worktree and Cloud;
- the most a started agent may do. It's the lower of the starter's preset and this rule, and never more than the starter's;
- threads one thread may have working at once. The default is 3;
- whether a started thread may start threads. The default is No: one level, as for asks.

A refused start fails at once, with the rule's reason, and nothing is started. The workspace rules on asks (ADR 0120) still apply to `silt_ask`.

**Starting counts as a command.** As for an ask, the starter's preset decides: on Ask before commands or stricter, `silt_start` waits on a permission card. On Auto or Full access, only the rules above can stop it.

**A cloud start is recorded when the cloud session arrives.** `place: cloud` runs ADR 0040's launch. `silt_start` answers with the launch, and the thread becomes a started thread when the session's hooks record it (ADR 0038). Until ADR 0040 is accepted, `place: cloud` is refused.

## Consequences
- An agent in a chat can run work across several of its person's projects, and every thread it starts is one the person can find, read and steer in that project.
- A thread an agent starts is subject to the rules of the project it's in. An agent can't take more permissions into another project than that project's workspace allows, nor more than its own.
- What the starter does is recorded in its own thread, its tool calls and messages included. What each started agent does is recorded in its own thread.
- A started thread spends its agent's plan, as an ask does.
- The started thread's family has a new op, so an older machine can't read it. With draft 0 it's one protocol bump.
- `silt_start` and New thread share one path, so a change to how threads start changes both.
- Not done yet:
  - starting on another machine of the person's, such as an always-on one. Silt would need to send the start through the server, as steers are (ADR 0026);
  - `place: cloud` for Codex's cloud;
  - cloning a project that has no clone here, on the person's approval;
  - what a started thread cost, on its row.
