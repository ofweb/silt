# A personal engineering workspace

Discussion notes, 24 December 2026. These goals guide exploration. We have yet to choose an architecture or authorise implementation.

## Where the experiment stands

The [Project Manager guide](../guide/project-manager.md) describes the experiment at `444f0e19`. A person approves a plan for one milestone in a local Git project. Manager tracks attempts, assembles commits, requests independent verification and prepares a morning briefing. Closing the browser leaves coordination running. Stopping Manager halts coordination while workers may continue.

The earlier review of [personal at 25b21222](https://github.com/ofweb/silt/tree/25b21222) found two ways to delegate. Cancelling a caller can stop its asks. A script can instead start an independent thread and monitor it by ID. The experiment already uses attempt labels to find workers after an uncertain launch.

## Goals

- **Server ownership.** The server keeps authoritative workspace state. Closing a client leaves work running. If the laptop also executes work, powering it off removes that capacity. Show the last confirmed checkpoint and flag any missing files.
- **Projects.** A project can span several repositories or have none. It owns direction, roadmap, architecture, decisions, vocabulary, conversations, work, agent responsibilities, automations and access to environments.
- **Conversation continuity.** Switch between voice and text, devices and providers. A fresh session should recover the open question, evidence and prior decisions. Keep proposals distinct from commitments.
- **Independent work.** Conversations can start, inspect, redirect or cancel work. Preserve its objective, authority, progress and evidence across attempts. A standing responsibility can generate many assignments.
- **Reasoning and execution.** Choose the model, harness and execution environment independently where supported. A hosted service may bundle all three.
- **Programmatic access.** Expose every UI action to authorised clients and automations under the same rules. Support passive, reactive and proactive behaviour per responsibility. GitHub events, email and shared files are examples. An event grants no authority.
- **Native tools.** Prefer each model’s familiar harness, shell, editor and search tools. Use Silt’s sandbox to constrain access. Add workspace tools for capabilities the harness lacks.

## Who owns what

- **System owner and architect.** Sune owns the overall direction and architecture of the system, including how components fit together across repositories.
- **Project manager.** Owns the project roadmap, features and priorities across repositories.
- **Tech lead.** Owns the architecture, design rules and coding standards of a repository or component.
- **Worker.** Implements stories within the agreed scope and repository rules.

Sune works directly with both project managers and tech leads. Either can raise a concern or ask him for clarification. They work together on assignments that span their responsibilities.

A role defines responsibilities. A discussion, assignment or review can start a session. Each session can end independently. Several sessions can act as tech lead for the same component at once. Each needs access to the same decisions, current design and outstanding reviews.

## From feature request to delivery

1. The project manager requests a feature and explains the intended outcome.
2. The affected tech leads assess how it fits. Sune can explore each component with them to understand its design, protocols and trade-offs.
3. The project manager and tech leads draft and review stories together before delegating them. They check that the stories cover the feature and fit the architecture.
4. Once Sune is satisfied with the architecture and the team has reviewed the stories, workers implement them. Plan on the team doing the implementation. Sune rarely has time to write code.
5. The tech leads and project manager review both the result and the story. Did the implementation follow the design? Did the story capture what the feature needed? What evidence supports each conclusion?

The review process must work even when a model readily agrees with a suggestion. Give reviewers the original rationale, agreed constraints and evidence to compare against the proposal.

## Working preferences

Use existing subscriptions and native harnesses first. Keep agy for Google AI Pro. Explore hosted environments for agy, Claude and Codex. Check unattended access, credentials, skills, transfers, cancellation, costs and result retrieval before relying on any provider. A targeted Codex fork such as Qudiks is an option if a specific limitation warrants the maintenance.

Separate reasoning and execution at task boundaries when remote tools fall short. For example, a hosted agent can propose a patch, a build server can compile it and a hardware bench can test it. A fresh reviewer needs the exact revision and measurements.

Keep short project documents current. Record confirmed choices once, flag proposed changes to intent and tell affected workers when direction changes. Preserve pending reviews across sessions.

## Tests for the design

1. Close the laptop with an unresolved design question and local edits. Continue by voice, commission research and decide by phone. Overnight, advance authorised work from accessible files. Keep heavy computation off the bedroom NUC. In the morning, show verified results, failures, drift and decisions across projects.
2. Return after six months. Recover the purpose, design and trade-offs from a few short documents.
3. Work directly with one agent on one project without planning a milestone.
4. A feature requires a firmware change and a companion app update. Both repositories pass their tests. Can the team show that the new app still works with devices running older firmware?

## Open questions

- **Architecture approval.** When does an existing design give the team enough direction to proceed? Which changes need a new discussion with Sune?
- **Concurrent reviews.** How should two sessions acting as tech lead for the same component reconcile conflicting conclusions before workers start?
- **Delegated decisions.** Which interface changes can tech leads agree on within the existing architecture? When should they consult Sune? Who verifies that the components work together?

- **Standing authority.** If asked to keep repositories tidy, may the manager inspect, propose, archive or delete? What evidence permits each action? What happens when a checkout is offline?
- **Ownership.** Should the server absorb the experimental Manager or should a separate coordinator use Silt as a worker? Compare recovery, duplicate state and the ongoing cost of rebasing the fork.
- **Context.** What must a fresh manager know to explain a result, distinguish a suggestion from a decision and recognise stale instructions?
