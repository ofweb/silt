# NNNN: Agents raise questions for discussion

- Status: proposed
- Date: 2026-12-20
- Builds on: [draft 0](0-messages-with-their-sender.md) (messages name their sender), [draft 1](1-agents-start-ordinary-threads.md) (agents start ordinary threads), [draft 2](2-wake-ups.md) (wake-ups), [ADR 0026](0026-hosted-mode-and-remote-control.md) (the hosted app relays commands), [ADR 0028](0028-notifications-and-phones.md) (notifications and phones)

## Context
An agent can already ask its person something. A question tool, such as Claude Code's or an ACP form, shows as a card in the thread, and the agent waits in `awaiting_input` until it's answered. People handing longer work to agents find it a poor fit:
- **Picking an answer isn't how decisions are made.** A card offers a few answers to choose from. Often the right response is a conversation: "why do you need this?", "what did you find?", "neither, because…". Sometimes the person needs the agent to step back and hear a principle that changes the question, not answer it.
- **Too little context.** A question often arrives as one line and a few choices. The person has to open the thread and read back to find out what led to it, what the agent found and what the choice affects, and often can't answer at all from a phone.
- **The turn waits.** While its question is open, an agent can't take a report from a thread it started, steer one that's going wrong, or act on a wake (draft 2).
- **Everything comes to the person.** An agent that started threads (draft 1) can't answer their questions, even when it holds the context and the decision is routine. Each one interrupts its person.

## Decision
**A question opens a discussion. It doesn't ask for a choice.** An agent raises one with `silt_question`, and it stays open, with no time limit, until it's settled. The agent keeps working meanwhile.

**A question must carry its context.** `silt_question` takes:
- `question`: what needs deciding or explaining, 1 to 300 characters;
- `background`, required: what led here, what the agent found, and what it's unsure of and why, 200 to 6000 characters. A question with less is refused, saying what's missing;
- `options`: optional. The approaches the agent sees, each with its trade-offs. These are material for the discussion, not answers to pick;
- `leaning`: optional. What the agent would do and why;
- `meanwhile`, required: what the agent will do, or hold, until it's settled;
- `links`: threads, files, commits, artifacts or URLs the person may want to open: each with a few words on why it matters;
- `to`: who should take it up. By default, the thread's starter if the thread was started by an agent (draft 1) and the rules give its questions to starters, else the person.

It answers at once with the question's id. `silt_questions` lists the thread's questions, open and settled.

**The question is a card in the agent's thread,** led by the agent's mark. It shows the question, the background, the options, the leaning, what happens meanwhile, the links, and the discussion so far. Open questions also show above the thread's composer, and a thread with one open is marked in the sidebar.

**The discussion is ordinary messages, grouped under the card.**
- Anything said in reply to the question is a message (draft 0) `in_reply_to` it: from the card, from the composer with the question picked, or from a phone. It reaches the agent at once:
  - idle: as a prompt, which wakes it;
  - mid-turn: as a steer.
- The agent answers in its own turn, as to any message. A turn started by a message about a question is shown under that question's card as well as in the thread.
- Several open questions don't tangle: each card holds its own discussion.

**The person can ask the agent to step back.** Alongside the reply box, **Step back** sends the person's text with a fixed opening from Silt:

```
[Silt · your person asks you to step back on question q2]
```

Silt's instructions tell the agent what it means: stop acting on the question's premise, listen to what the person explains, say back what it understood and how that changes its approach, and ask again only if something is still open. The agent settles or withdraws the question, or raises a new one, once the discussion has changed it.

**A question is settled with an outcome.** `silt_question_settle {id, outcome, reach}` closes it:
- `outcome`: what was decided or learned, in the agent's words, 1 to 2000 characters;
- `reach`: `question` (it settles this question only), `work` (it applies to the rest of this work, such as an initiative), or `project` (it's a principle for the project).

The card shows the outcome. The person can **reopen** a settled question, with a message saying why, and the discussion carries on. An outcome reaching beyond the question is marked on its card. Silt's instructions tell the agent to record it where the project keeps its decisions and principles, as the project's own instructions say. Silt doesn't keep a second copy.

The person can also settle a question themselves, with their own outcome. `silt_question_withdraw {id, why}` lets the agent take back a question that no longer matters. Its card shows why.

**Questions never time out.** Silt never answers, settles or withdraws one by itself. An agent that wants to go ahead says so in `meanwhile`, can ask for a wake (draft 2) to look again, and can withdraw or settle the question when it decides. Its person sees all of that.

**A thread's starter answers its questions, and can bring in the person.** Under a workspace rule (below), a question raised in a thread an agent started goes to the starter:
- The starter gets the question as a message from Silt, with the whole card. It discusses it with `silt_message` to that thread, `in_reply_to` the question. Its messages are marked as from that agent, as draft 0 says.
- A blocking question a started thread's question tool asks is answered the same way: `silt_answer {thread, text}` answers it as the starting agent, marked as such.
- When the starter needs its person, it raises a question of its own, linking to the started thread's question. The person can also join any discussion directly, in any thread, at any time. A person's message on a question takes precedence over an agent's, and Silt's instructions say so.
- Permissions and plans stay with the person. A starter never answers a permission request or approves a plan in a thread it started.

**The person is notified only of questions addressed to them.** A new inbox kind, `question`, notifies by default (ADR 0028):
- **The notification shows** the thread's title, the question and the first lines of the background.
- **Opening it** shows the whole card and its discussion, in the app or on a phone, with a box to reply and **Step back**.
- **Replies from the inbox** or the hosted app are relayed to the daemon that runs the agent (ADR 0026).
- **On a phone:** a paired phone's default capabilities gain "discuss questions".
- **Deduplication** is per question: a new message from the agent in a discussion brings that question's notification up to date rather than adding another.

Questions a starter takes up don't notify the person. They're in the started thread like everything else.

**Rules.** Each is a workspace rule, which an org's policy can tighten:
- who takes up questions from threads an agent started: their **Starter** (the default) or the **Person**;
- open questions per thread, 5 by default. A question over the limit is refused until one is settled or withdrawn.

## Consequences
- The person is asked fewer, better questions: each with its background, and only those the starting agent couldn't settle itself.
- Decisions are discussions in threads, with their outcomes, so a later agent can find not only what was decided but why, with Silt's history tools. Outcomes reaching beyond a question are written where the project keeps its decisions.
- An agent with an open question keeps working, so a discussion that takes a day holds up only what depends on it.
- A starter answering its started threads speaks for its person on routine matters. Everything it says is marked as its own, and the person can step in on any discussion. Permissions and plans stay with the person.
- The required background makes questions longer to write. That's the point: an agent that can't explain a question hasn't finished thinking about it.
- Blocking question tools stay. In a person's own turn they're answered as now. In a started thread they're answered by the starter, as above.
- The server gains a new inbox kind, and the hosted app's relayed commands gain replying to a question. The wire format between machines doesn't change: a card is drawn from its recorded tool calls (`silt_question`, `silt_question_settle`, `silt_question_withdraw`), and every reply is a draft 0 message.
- Not done yet:
  - questions for someone other than the thread's person, such as a teammate;
  - a page of the person's open questions across threads, with their background, to work through in one sitting;
  - replying by voice from a phone.
