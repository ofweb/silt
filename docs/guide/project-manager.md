# Project Manager

See the [workspace design notes](../research/project-manager.md) for goals and open questions.

Project Manager is an experimental web view for delivering a milestone with Silt agents. Use it for a small change with clear acceptance checks and a diff you can review yourself. **Manual tracker** groups existing threads and prepares a planning prompt when you want to coordinate the work yourself.

## Start the Manager

You need Node.js 22.22 or newer, the web dependencies, and the [WASM bindings](../contributing.md). Use the installed `silt` on your `PATH` and an agent already configured in Silt. Run this from the root of this worktree.

```sh
pnpm -C web dev:manager
```

Open the full URL printed in the terminal on the same machine. It contains a daemon credential, so keep it private. The service listens on `127.0.0.1:5173` by default. Set `PORT` if that port is in use, or `SILT` to point to a different installed binary.

In **Manager**, choose a workspace that shows your project, then pick its clone in **Project** and open **Team delivery**. The project needs a local single-repository Git clone registered with the daemon. If you see only the manual tracker, check the project and the Manager terminal for service errors.

## Plan and approve

1. Fill in **Outcome**, **Evidence required**, and **Authority and limits**. Add relevant decisions or check commands under **Notes and existing evidence**. Pick the agent, verifier, permission preset, and run limits. **Save milestone** records the clone's current `HEAD` as the base.
2. Select **Request manager plan**. The planner runs in plan mode before worker dispatch. If it asks a question, answer under **Open decisions** and request the plan again.
3. Review and edit the proposed tasks, dependencies, and machines. Choose `local` for any task with dependencies. Approval rejects dependent tasks assigned to SSH workers. Select **Approve and dispatch** to authorize the plan and start its deadline.

For a first task, pick a test clone with a `README.md`. Set the outcome to “Fix one typo in `README.md`.” Ask for the corrected line, `git diff --check` output, and a local commit. Limit edits to `README.md`, keep the worker on `local`, and specify “No push.” One concurrent run and six attempts leave room for planning, work, verification, and a briefing.

## Review and take delivery

Workers use isolated checkouts and report local commit SHAs with evidence. Manager assembles their commits and starts a separate verifier thread against the candidate revision. You can choose a different verifier agent. Give it checks it can rerun and review its findings against your original criteria, including **Documentation review**. Failed checks can trigger up to two automated corrections within the run budget.

Ask the verifier to run checks from a clean working tree at the candidate revision and leave it clean. The agent runs the checks and reports evidence. To confirm that a required command ran, inspect the verifier's thread for its output or rerun the check yourself.

When verification passes and all decisions are resolved, Manager automatically creates the local `delivery/<milestone-id>` branch at the verified revision. A later verified replacement gets a separate delivery branch with a commit suffix. In **Morning briefing**, check the current branch and revision under **Milestone evidence**. Open the worker and verifier threads to inspect the diff and check results. **Request fresh briefing** uses another attempt. When you're satisfied, select **Mark reviewed**, then **Close milestone**. Merging, pushing, and deploying are manual steps.

## Handle interruptions

- Start with **Ask before commands**. Plan approval authorizes dispatch. Silt handles command permissions separately in each attempt thread. Open a waiting local thread to answer its prompt or review its permission request. Handle a remote prompt on its worker machine. **Auto** uses Silt's [Auto mode](auto.md).
- Answer open decisions in the briefing. Use **Steer** to redirect an active worker or **Checkpoint** to record progress. For blocked work, use **Retry task** or **Claim** it and submit a full local commit SHA and evidence with **Deliver commit**.
- After an uncertain launch, Manager looks for the Silt thread by its `attempt` label on subsequent polls and reconnects when it finds the thread. If the launch stays unresolved, check the daemon on the assigned machine for a live worker. Use `silt log --label attempt=ID` with the attempt ID and check the status of any matching thread. Acknowledge only after confirming there is no live worker, then select **Retry task** to request a new attempt.
- **Pause** prevents new launches while active runs may continue. **Stop active attempts** also asks Silt to stop current runs. The deadline pauses delivery and requests stops. **Extend budget** adds time or attempts. Check thread status if a stop remains uncertain.
- The initial limits are 1–8 concurrent runs, 1–100 attempts, and 1–1,440 minutes after approval. Planning, verification, and briefings count toward attempts. Keep the Manager process running to advance delivery. Closing the browser leaves it running. Exiting the process halts coordination, and Silt threads may continue.

## Storage, machines, and privacy

Team delivery stores one current milestone per project under `SILT_HOME/team-manager`, with completed records archived when you start the next milestone. On Linux the default is `~/.local/share/silt/team-manager`, or `$XDG_DATA_HOME/silt/team-manager` when set. Use a data directory outside the worktree. Only one Manager process can use it at a time. Manual tracker briefs and review history live in the browser. Agent threads follow your normal [Silt storage and sync settings](servers.md).

For SSH workers, create `~/.config/silt/team-remotes.json`, or use `$XDG_CONFIG_HOME/silt/team-remotes.json`. The file and its `silt` directory must belong to you and deny group and other write access. Map the Silt project repo ID to SSH aliases and absolute clone paths.

```json
{
  "example.org/team/project": {
    "build-box": "/home/me/code/project"
  }
}
```

The host needs noninteractive SSH access with a known host key, `silt`, Git, `curl`, the chosen worker agent, and a clone that already contains the exact task base. Manager imports the reported commit over SSH. Planning, integration, and verification stay local.

Manager saves objectives, decisions, selected excerpts from committed project Markdown, and run evidence locally. Agents receive milestone context, including excerpts, through their normal provider. SSH workers receive their task context on the remote host. Review **Project documents** and keep secrets out of briefs and project context. See [What Silt sends over the network](network.md) and [Silt's sandbox](sandbox.md) for what your agent and permissions allow.
