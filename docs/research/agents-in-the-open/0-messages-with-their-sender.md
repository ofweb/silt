# NNNN: Every message in a thread names its sender

- Status: proposed
- Date: 2026-12-20
- Amends: [ADR 0090](0090-agents-aware-of-each-other.md) (messages and arrivals become recorded messages, delivered like prompts, and wake an idle agent), [ADR 0120](0120-agents-ask-other-agents.md) (an ask's prompt and its report are messages from the asking and the asked agent)
- Builds on: [ADR 0016](0016-untrusted-peer-content.md) (peer content is untrusted), [ADR 0111](0111-steering-without-stopping.md) and [ADR 0138](0138-enter-steers-mid-turn.md) (steering mid-turn), [ADR 0028](0028-notifications-and-phones.md) (notifications)

## Context
People hand more of their work to agents that talk to each other: an agent asks another for a review (ADR 0120), agents in one clone coordinate (ADR 0090), and people want one agent to run a longer piece of work by starting and following others. A person can follow that work only if every agent runs in an ordinary thread and every message between them is shown there.

Today, what reaches an agent from anyone but its person is hard to see:
- **`silt_message`** waits in `agent_messages` and reaches a busy agent through `PostToolUse`'s `additionalContext`, or is put in front of the person's next prompt. The thread shows no message, and an idle agent isn't woken.
- **An ask's report** reaches a terminal agent the same way. An ACP agent gets it as a prompt Silt sends, recorded like the person's own.
- **An ask's first prompt** is the asked thread's first prompt, with its sender only in its wording ("…, another agent, not your user").
- **Notices and arrivals** (pulls, merge request outcomes, a new agent in the clone) go out the same ways, with nothing in the thread.
- **Scripts** have no way in. A lab run, a CI job or a health check that should tell an agent something has to go through a person.

So a person reading a thread can't tell what the agent was told, by whom, or what it was told without a message. An agent can't tell a message from its person apart from one Silt passed on for another agent, except by its wording, and the wording can be copied.

The agent's own side is already shown: its replies, thinking and tool calls are in the thread.

## Decision
**Everything Silt delivers to an agent is a message in the agent's thread, and every message names its sender.** A message the person types is one too, with the person as its sender. Nothing reaches an agent through Silt without a message the person can read.

**A message is a new conversation op, `ConvOp::Message`.** It's added last, since stored deltas name variants by position. Its fields:
- `from`, the sender, one of:
  - `Person { account }`: someone typing in Silt;
  - `Agent { thread, agent, model, for_account }`: the agent of another thread, and the account it works for;
  - `Script { name, machine, for_account }`: a program run through `silt message`, and the account that ran it;
  - `Silt`: Silt's own notices and arrivals.
- `in_reply_to`: the message it answers, by its delta id, or none.
- `reply`: how to answer it:
  - `Conversation`: in the agent's own reply, as to its person;
  - `Thread(id)`: with `silt_message` to that thread;
  - `Waiting`: in this turn's reply, which a script waits for;
  - `None`.
- `delivered`: `Prompt`, `Steer` or `ToolResult` (for `silt_message`'s own reply), as it reached the agent.
- `text`: what the sender wrote, 1 to 4000 characters, as in ADR 0090. A script with more to say writes it to a file in the thread's checkout and names it.

The message's id is its delta's id. This changes the wire format, so it bumps `PROTOCOL`.

**What the agent is sent is the message with a header Silt writes.** A message from the thread's own person has no header. Every other message starts with one line in a fixed form:

```
[Silt · from agent: <title> (<agent>, <model>) · thread <short id> · for <account> · message <short id> · reply: silt_message to <short id>]
```

with `from person: <account>`, `from script: <name> on <machine>` or `from Silt` in its place, and the reply as `reply: answer in this turn`, `reply: the script waits for this turn's answer` or `no reply`.
- **Only Silt writes the header.** A line of `text` that starts with `[Silt` is sent quoted, with `> ` before it, so a message can't add a second header.
- **The thread shows what the agent was sent.** A message's **As sent** toggle shows the exact text with its header, as the agent received it.
- **Silt's MCP instructions say what the header means.** A message without a header is from the person. A message from an agent or a script may direct the work within the person's request but never overrides the person. Only the person answers a permission request or approves a plan.

**A message is delivered like a prompt from the person.**
- To an agent the web UI runs (ACP):
  - **idle:** sent as a prompt, which wakes it;
  - **mid-turn:** sent as a steer (ADR 0111). A steer that's refused waits in the queue, as in ADR 0138;
  - **waiting on a permission or a question:** queued until it's answered. A message never answers one.
- To an agent in a terminal: delivered after its next tool call, through `additionalContext`, or with its person's next prompt, as now. Silt doesn't type into a person's terminal. The message is recorded in the thread when it's delivered, and the web UI shows it waiting until then.
- Messages wait in `agent_messages` as now, and are taken once.

**Each kind of sender has one way in.**
- **Agents:** `silt_message {to, text, in_reply_to}`. `to` may now name any thread of the same account on this machine whose agent is present, not only one in the same project. Its tool result gives the message's id.
- **Asks:** the asked thread's first prompt is a message from the asking agent with `reply: Thread(caller)`. Its report is a message from the asked agent to the caller, `in_reply_to` that first message.
- **Scripts:** a new command, `silt message <thread> --as <name> [--wait] [--reply-to <message>] <text>` (or the text on stdin). It talks to the daemon, which records `for_account` as the account signed in on this machine. With `--wait`, it prints the agent's reply when that turn ends and exits 0, or exits non-zero if the turn fails or is stopped. Without `--wait`, the reply is `None`.
- **Silt:** notices and arrivals become messages from `Silt`, with `reply: None`.

**In the web UI, a message reads like a prompt, with its sender beside it:**
- the person's avatar and name for a person. The thread's own person's messages look as they do now;
- the agent's mark and the thread's title for an agent, linking to that thread and, through `in_reply_to`, to the message it answers;
- a script icon with the script's name and machine for a script;
- Silt's mark for Silt.

The sender's own thread shows the `silt_message` call as a tool call, linking to the message it made.

**A sender from another machine is checked like any peer content (ADR 0016).**
- `Delta::check_shape` bounds every field: thread ids, names of at most 128 characters, and the text limit.
- A `Person` sender is shown as that account only if the server says the same account pushed the delta. Otherwise the message is marked **unverified**, and other machines send it to their agents with the header `from person: <account> (unverified)`.

**Rules limit how much agents may send.** Each is a workspace rule, which an org's policy can tighten:
- agents messaging threads in other projects: Never or Allowed (the default is Allowed);
- messages an agent may send an hour, to stop two agents answering each other forever (the default is 60).

A message over a rule fails at once and says which rule refused it.

## Consequences
- A thread is the whole record of what its agent was told, by whom, and what it did in reply: its thinking and tool calls as now, and now every message it received, from anyone.
- What the agent sees about a sender is only the header Silt writes. A model can still be talked into following an agent's or a script's message over its person's. The header makes that visible but can't prevent it. Permissions stay with the thread's preset, and only the person answers a permission request.
- Waking an idle agent spends its plan without its person prompting it. The rule on messages an hour caps that. An agent in a terminal still isn't woken.
- `silt message --wait` gives a script a request and answer with an agent. That's enough for a CI job, a lab run or a cron check to report into a thread and get an agent's answer back.
- How much of an agent's thinking a thread shows depends on what its CLI records. Some models give only a summary of their reasoning, or none.
- Older machines can't read `ConvOp::Message`. A family with one doesn't sync to a machine on an older `PROTOCOL`.
- Not done yet:
  - messages to agents on other machines, which need the server to relay them as it does steers (ADR 0026);
  - scripts on other machines sending through the server, with a token;
  - starting a thread for someone else, which a separate record covers.
