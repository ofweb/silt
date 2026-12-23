# Offline team rehearsal

Run from the repository root with Node 22.22, Git, an installed Silt binary,
and the assembled team service.

```sh
cd web
node team/rehearsal/run.mjs
```

Set `SILT=/path/to/silt` to select a binary. The script starts a fixture
daemon and service on loopback. It creates a temporary repository, home, and
Silt data directory, then loads two scripted ACP agents from `agents.json`.
It stops the fixture processes and removes the temporary directory on exit.

The rehearsal saves a draft and requests a plan. It restarts the team service
while the plan awaits approval and checks that the assignment survives.
After approval, the worker commits a file in its isolated checkout and the
verifier checks that file in the candidate checkout. The script checks the
delivery branch, waits for the manager briefing, records human review, and
closes the milestone. It checks that each role ran once and that the fixture
user's branch, HEAD, and working tree stayed the same.
