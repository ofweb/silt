# NNNN: Agents ask their person without waiting

- Status: proposed
- Date: 2026-12-20
- Builds on: [draft 0](0-messages-with-their-sender.md) (messages name their sender), [draft 1](1-agents-start-ordinary-threads.md) (agents start ordinary threads), [draft 2](2-wake-ups.md) (wake-ups), [ADR 0026](0026-hosted-mode-and-remote-control.md) (the hosted app relays commands), [ADR 0028](0028-notifications-and-phones.md) (notifications and phones)

## Context
An agent can already ask its person something. A question tool, such as Claude Code's or an ACP form, shows as a card in the thread, and the agent waits in `awaiting_input` until it's answered. That suits a question in the middle of a person's own turn: the person is there, and nothing else is going on.

It doesn't suit an agent following longer work for its person, such as one that started threads in several projects (draft 1):
- **The turn waits.** While its question is open, the agent can't take a report from a thread it started, steer a thread that's going wrong or act on a wake (draft 2). One question stops all of it.
- **One at a time.** An agent with two decisions for its person has them asked one after the other, each waiting for the last.
- **Away from the machine.** ADR 0028 notifies for permissions, plans, errors and finished turns. A phone can answer a permission and approve a plan, but there's no notification made to be answered with a choice from a phone.
- **Out of date.** A question whose answer no longer matters stays open until the person answers it or the turn is stopped.

People handing work to agents want to be asked only for decisions, from wherever they are, and not to hold the work up while they decide.

## Decision
**An agent can ask its person a question and keep working.** `silt_question` is a new MCP tool:
- `question`: what's to be decided, 1 to 1000 characters. Write it so it can be answered from a phone, without opening the thread;
- `choices`: 2 to 4, each a `label` of at most 60 characters with an optional `description` of at most 300. The person can always answer in their own words instead;
- `recommended`: the label the agent would pick, if any;
- `context`: optional, up to 2000 characters. What it found, what the choice affects, and what it will do meanwhile. Shown when the question is opened;
- `about`: optional, a thread the question concerns, such as a thread the agent started.

It answers at once with the question's id. The agent's turn carries on. `silt_questions` lists the thread's questions, open and answered. `silt_question_withdraw {id, why}` takes one back.

**The question is a card in the agent's thread,** led by the agent's mark:
- the question, its choices, the recommended one marked, and a box for an answer in the person's own words;
- the context, folded;
- a link to the `about` thread.

Open questions also show above the thread's composer. A thread with an open question is marked in the sidebar, as a thread waiting on its person is.

**The person's answer is a message from the person** (draft 0), `in_reply_to` the question:
- **The agent is idle:** the answer is sent as a prompt, which wakes it.
- **It's mid-turn:** sent as a steer.
- **It's waiting on its person for something else:** held until that's answered.

The answer names the choice, or holds the person's words, and quotes the question:

```
On your question q2 ("Merge the vpn-leak scenario now, or wait for the tunnel variant?"): Wait for the tunnel variant.
```

The card shows the question as answered, with the answer and who gave it.

**Only a person answers.** Another agent, a script or Silt can't. A question has no default answer and doesn't expire. An agent that wants to go ahead without an answer says so in `context`, asks for a wake (draft 2), and withdraws the question when it decides.

**A withdrawn question** shows as withdrawn on its card, with the agent's reason. Its notification is cleared, and an answer given after that is refused.

**A new inbox kind, `question`, notifies by default** (ADR 0028):
- **The notification shows** the thread's title, the question, its choices and the recommended one.
- **Its inline actions are the choices.** Answering in the person's own words opens the question in the app.
- **An answer from the inbox** or the hosted app is relayed to the daemon that runs the agent (ADR 0026), with the same checks as a permission's.
- **On a phone:** a paired phone's default capabilities gain "answer questions", beside answering permissions and reviewing.
- **Deduplication** is per question, not per thread, so two open questions in one thread are two notifications.
- **When the person answers in a browser,** the notification is marked read on every device.

**A started thread's questions go to the person, and its starter is told.** Any question an agent asks, with `silt_question` or a question tool, is its own person's to answer. When a thread an agent started (draft 1) asks one, Silt sends the starter a message saying so, with the question. When it's answered, Silt sends the starter the answer. The starter can't answer for the person.

**Rules limit how many questions wait at once.** Each is a workspace rule, which an org's policy can tighten:
- open questions per thread, 3 by default. A question over the limit is refused, and the agent has to wait for an answer or withdraw one;
- whether questions notify, which follows the person's own notification settings.

## Consequences
- An agent following work for its person asks for decisions and keeps going. The person answers from the inbox, a phone or the thread, and the answer is in the thread as their own message.
- Every decision the person made is a question and an answer in a thread, which a later agent can find with Silt's history tools.
- Blocking questions, through a question tool, stay as they are. They suit a question in a person's own turn.
- Asking spends nothing until the answer comes. Answering wakes the agent, which spends its plan as any prompt does.
- The server gains a new inbox kind, and the hosted app's relayed commands gain answering a `silt_question`. The wire format between machines doesn't change: a question's card is drawn from its recorded tool call, and its answer is a draft 0 message, which also marks the card answered.
- Not done yet:
  - questions asked of someone other than the thread's person, such as a teammate;
  - a digest of a person's open questions across threads, on the inbox's first screen;
  - answering by voice from a phone's notification.
