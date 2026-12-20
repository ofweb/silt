# Agents that run work for you, in the open

## What this is for
People want to hand a larger piece of work to agents and keep only the decisions for themselves. For example: one agent follows an initiative that spans three repositories. It starts a designer, a reviewer, an implementer and a second reviewer, keeps an eye on them, and asks its person only when a decision needs them. The person approves every merge.

Silt already has most of what this needs:
- asks start agents in threads of their own, on another harness or model (ADR 0120);
- agents in one project know about and message each other (ADR 0090);
- steering mid-turn (ADR 0111, ADR 0138);
- notifications and phones (ADR 0028);
- chats outside a project (ADR 0059);
- everything recorded, with its history and search.

This issue tracks what's missing. It extends M36, *Agents ask other agents*.

## Principles
1. **Every agent runs in an ordinary thread.** An agent that starts another starts the same kind of thread the person would, which they can open, steer, resume, fork and search.
2. **Every message is in a thread, with its sender.** What an agent is told shows in its thread like a prompt, marked as from a person, an agent, a script or Silt. The agent sees the sender too, so it knows who is asking and how to reply.
3. **The person sees all of it:** what each agent was sent, and its thinking, tool calls and replies.
4. **The person keeps the decisions that matter.** Only a person answers a permission request, approves a plan or merges. An agent may settle routine questions in threads it started, and brings its person in when it needs them. Messages from agents and scripts never give an agent more than its thread's preset allows.
5. **Questions are discussions.** A question comes with its background, can be talked through or stepped back from, ends with a recorded outcome, and never times out.
6. **Silt provides the building blocks, not a workflow.** How someone organises the work (stages, reviews, checklists) lives in their skills and prompts, not in Silt.

## Building blocks
Each gets its own issue and record, in this order:

| # | Building block | Record |
|---|---|---|
| 0 | **Every message in a thread names its sender.** Messages from agents, scripts and Silt are recorded and shown like prompts, and delivered like the person's prompts and steers, so they also wake an idle agent. The agent sees a header Silt writes. Adds `silt message` for scripts. | [draft](0-messages-with-their-sender.md) |
| 1 | **Agents start ordinary threads.** In any project of the person's, with the agent, model and place (Local, Worktree or Cloud) a person could choose. The new thread links back to the one that started it. Asks become the case of a thread forked from the caller's. | [draft](1-agents-start-ordinary-threads.md) |
| 2 | **Wake-ups.** An agent asks to be woken after some minutes, or when a thread it started has made no progress for a while. Messages from #0 cover the rest. | [draft](2-wake-ups.md) |
| 3 | **Questions for discussion.** An agent raises a question with its background and keeps working. The question opens a discussion, which the person can join from a phone, and ends with a recorded outcome. Never times out. A starter takes up its started threads' questions and brings in the person when it needs to. | [draft](3-ask-the-person.md) |
| 4 | **Choosing an agent and model on purpose.** Per-workspace defaults by kind of task, and what each ask or started thread cost. Agents can read plan usage (ADR 0095). | to write |
| 5 | **The person merges.** A rule that lets agents take a thread's changes into a branch but leaves merging to the default branch to the person. | to write |

Later: the same across machines and cloud sessions (ADR 0038, ADR 0040, M26).

## How we'll know it works
One person runs an initiative across several repositories from one chat on their laptop, with agents in threads they can all see:
- the person is interrupted only for decisions;
- every claim an agent makes ("tests pass") can be checked against the commands recorded in its thread;
- nothing an agent was told is missing from the threads.

## Not in scope
- A built-in workflow, stages or roles.
- Agents running on the server. They still run only on people's machines (ADR 0026).
- Live multiplayer.
