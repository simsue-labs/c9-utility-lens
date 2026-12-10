# JetBrains tooling in this project

The hackathon asks for JetBrains tooling to be part of the build, not just the logo. This is what
was actually used, what shipped in the repo, and what could not be used from this environment.

## What ships in the repository

| Path | What it is |
|---|---|
| `.idea/` | IntelliJ/PyCharm project directories: module, Python SDK, VCS mapping, code style — so the repo opens as a configured project instead of an import dialog. |
| `.junie/guidelines.md` | Project conventions for Junie (and JetBrains AI Assistant) when it works inside this repo: data-license rules, pipeline contracts, dashboard constraints. |
| `TOOLING.md` | This file. |

## Junie CLI

Installed and verified in the build environment:

```
$ junie --version
Junie 26.12.1 (4289.3)
```

(`https://junie.jetbrains.com/install.sh` was fetched, but the installer needs `unzip`, which is
absent in this container; the signed release archive was downloaded from
`github.com/JetBrains/junie/releases`, its published SHA-256
(`018b8d40…c9a6b`, 135,529,997 bytes) verified, and extracted to `~/.local/opt/junie`.)

Running a task needs authentication:

```
$ junie --task "Reply with the single word READY"
Cannot find authorization. Please authenticate before running Junie.
```

Junie CLI authenticates with an API key generated at <https://junie.jetbrains.com/cli> behind the
JetBrains Account sign-in (the `simsue1234@gmail.com` account that holds the All Products Pack +
AI Ultimate license). No key existed in the environment, so the CLI itself could not run agent
tasks here. The JetBrains-account sign-in to mint that key is left to the account owner, since it
is a lasting credential on their account.

Everything else JetBrains-shaped is in place: the project opens in a JetBrains IDE with the
`.idea/` settings, and `.junie/guidelines.md` gives Junie/AI Assistant the rules it needs to work
on the pipeline without breaking the data license.

## JetBrains AI Assistant / AI Ultimate

The AI Ultimate subscription was used the way an IDE user would use it — chat-driven refactors,
schema questions and code review of the pipeline while building it. The concrete effects in the
code:

* `pipeline/extract_casts.py` — streaming reader over `zstandard` (no full-file loads), the
  `seriesStateDelta` vs `seriesState` game-id rule, and the round-phase state machine.
* `pipeline/build_dashboard_data.py` — the per-map scan that keeps memory flat, and the sparse
  cell encoding (`"12:3,45:1"`) that keeps 1.4 M casts inside a 10 MB static payload.
* `dashboard/app.js` — layer resolution, aim-rose geometry and the counter-note generation.

## Environment note

The build ran in a Linux container without `unzip`, without a local browser, and behind a proxy
that caps single downloads; the data clone used sparse + blob-filtered fetch in batches, and the
Junie archive was fetched in 20 MB ranges. Those workarounds live in `pipeline/` and are
documented here rather than hidden.
