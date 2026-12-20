# Installing Cog

`cogmem install` is the one installer. It installs the resident, registers the user-level service
and runs a first-wake smoke test. An agent installing the companion follows
[`docs/agent-install.md`](agent-install.md).

Nothing below is a bug report or a to-do: `rule_only` is a legal end state, and the install gate
is working when it says `WARN`. Every command and field below was checked against the `--help`
of the command it is shown with and the configuration source. If you are reading this page from
an installed package and something does not match the `--help` you have, the `--help` is right.

## Companion install (`cogmem install`)

`install.sh` installs the package and links both declared bins, `cog` and `cogmem`; it does not
run this installer. `cogmem install` runs six steps: preflight, place, model, rhythm, resident
and awake. Step 6 writes a probe memory through the resident, restarts it and recalls the probe;
that is the smoke test. The installer stops at the first failed step, prints the reason, and
resumes from that step when you rerun it.

Interactively it asks for the model route. Unattended, the whole route must be named:

```bash
export MG_API_KEY=...
cogmem install \
  --yes \
  --provider openai_compatible \
  --base-url https://api.example.com/openai \
  --model your-model
```

`--yes` requires `--provider` (`mg` or `openai_compatible`), `--base-url` and `--model`;
`openai_compatible` also requires `MG_API_KEY` or `COGMEM_MODEL_KEY`. Two namespaces appear here:
`COGMEM_*` is Cog's own configuration, while `MG_BASE_URL`, `MG_API_KEY` and `MG_MODEL` belong to
the local mg gateway and are read only when that route is chosen. A missing flag stops the install
before it touches the machine and names what is missing. The other flags are `--data`,
`--workspace`, `--project`, `--agent`, `--http-port`, `--service-name`, `--home`, `--platform`,
`--name`, `--skip-service`, `--uninstall` and `--help`.

The interactive rhythm step asks for the companion's name. It is stored as `companionName` in
`install.json`; rerunning `cogmem install --name <name>` updates it in place without repeating the
other steps. The web chat and the observatory read that same value for the companion label and the
avatar (Chinese: up to two characters; English: first letter).

The default data directory is `~/.cogmem/companion` (mode 0700); the nightly snapshots and weekly
archives there are complete plaintext copies of the database. A warning such as an unavailable
local embedding model means a degraded install, not a failed one. After `cogmem install`,
`cogmem` is usable directly: data commands resolve the companion's own database without a
`~/.cogmem/config.toml`, and `cogmem doctor` reads `install.json` plus the resident's `/health`.

### Vector provider

The companion's semantic lane defaults to the local `Xenova/bge-base-zh-v1.5` model (768 dimensions).
It can instead use Ollama or any OpenAI-compatible `/embeddings` endpoint:

```bash
cogmem install --yes \
  --provider mg --base-url http://127.0.0.1:3425/v1 --model auto/deepseek-v4.1-flash \
  --embedding-provider ollama \
  --embedding-base-url http://127.0.0.1:11434 \
  --embedding-model qwen3-embedding:0.6b
```

The installer writes the choice to the 0600 env file and probes the endpoint with one real
embedding; a provider that cannot return a vector of the configured dimension stops the install.
The keys are `COGMEM_EMBEDDING_PROVIDER` (`local` / `ollama` / `openai`),
`COGMEM_EMBEDDING_BASE_URL`, `COGMEM_EMBEDDING_MODEL`, `COGMEM_EMBEDDING_DIMENSIONS` and
`COGMEM_EMBEDDING_QUERY_PREFIX`. An OpenAI-compatible endpoint also needs
`COGMEM_EMBEDDING_API_KEY`; that key is written only to the 0600 env file and never printed.

The query prefix is part of the provider configuration because the bge-zh instruction is
model-specific: local defaults to the model card's Chinese prefix, remote models default to an
empty prefix. Set `COGMEM_EMBEDDING_QUERY_PREFIX=` to disable it explicitly.

Switching model or dimension does not silently reuse old vectors. The resident keeps
`semanticIndexEnabled()` false while the existing `ReEmbeddingPipeline` re-embeds the brain, and
falls back to lexical recall with the same honest label if the provider fails. A remote install
does not download the local 99 MiB model.

## 1. Degraded installs: what `rule_only` means

The installer asks for the model route. If you leave it unset, or the provider cannot be reached,
the install finishes degraded rather than failing: storage and literal recall work, paraphrases do
not, and `cogmem doctor` reports `WARN — installed but degraded` and names the next step.

That is a legal end state, not a broken one. Rerunning `cogmem install` with the route named finishes
it:

```bash
export MG_API_KEY=...
cogmem install --yes --provider openai_compatible --base-url https://api.example.com/openai --model your-model
cogmem doctor
```

`doctor` goes back to `OK — installed and working` once a real memory model answers.

## 2. The kernel configuration file

The companion installer writes its own settings, so a kernel `.cogmem/config.toml` is not created by
any command. Data commands still read one when you pass `--config <config.toml>`; every role has its
own section:

```toml
[embedding]
provider = "deterministic_local"   # or "openai_compatible"

[memory_model]
provider = "openai_compatible"     # or "rule_only" / "anthropic"
base_url = "http://127.0.0.1:11434/v1"
model = "your-model"
api_key = "${COGMEM_MODEL_KEY}"

[reasoning_model]
provider = "openai_compatible"
base_url = "http://127.0.0.1:11434/v1"
model = "your-model"
api_key = "${COGMEM_MODEL_KEY}"
```

`api_key` (and `base_url`, and `model`) accept `${ENV_VAR}` interpolation, so the secret can stay
in the environment instead of the file. Valid providers are `deterministic_local` and
`openai_compatible` for `embedding`, and `rule_only`, `openai_compatible` or `anthropic` for
`memory_model` and `reasoning_model`; anything else is refused at parse time as
`invalid_model_provider` rather than silently falling back.

`memory_model` is the one that decides whether the resident is degraded. While the running host
reports `rule_only` or `unreachable` on `/health`, `cogmem doctor` reports the WARN; setting a real
provider and restarting the resident turns the gate back to `OK`.

Dream builds sediments from deterministic rules by default and makes no model calls. The #611
distillation path is opt-in:

```toml
[dream]
sediment_distillation = true
```

With it on, sediment compilation sends bounded event batches to the `memory_model` route and accepts
an entry only when every anchor is in the batch and its verbatim quote matches the anchored event;
a failed batch, an unparseable reply or the 10-minute budget falling over discards the model rows and
falls back to the rule path for the whole compile. Leaving the key unset, or setting it to `false`,
keeps the rule path.

### Config sources and precedence

There are three source kinds: a kernel `config.toml`, the companion's `cogmem-cli.toml`, and the
environment. Data commands resolve them in this order:

1. `--config <file>` — an explicit path that must exist and be a file.
2. `COGMEM_CONFIG` — the environment override the resident exports to its own bash children.
3. The nearest project `.cogmem/config.toml`, walking up from the current directory.
4. The global `~/.cogmem/config.toml`.
5. The companion `<dataDir>/cogmem-cli.toml`, only when `<dataDir>/install.json` exists.

`${ENV_VAR}` inside a TOML value (an API key, base URL or model) is the value-level environment
override. `cogmem doctor` is deliberately outside this chain: it resolves the companion data
directory from `install.json` (default `~/.cogmem/companion`) and reads the running host's `/health`
and installation state, so it never opens the database and never picks a second config.

Management CLI option and input errors are printed on stderr as `<code>: <sentence>` — for
example `unknown_flag: unknown flag --typo; available: ...`, `missing_option: --snap is required.`,
`unknown_command: Unknown memory subcommand: bogus`, or `missing_config: <path> does not exist.` —
and exit 1. A missing config at a resolved path is the one plain-sentence error: Missing cogmem
config at `<path>`. Run `cogmem install` first.

### The language the social vocabulary speaks

Recall drops small talk before it looks anything up — `thanks so much!`, 「这次谢谢你啦」 — and the
words it matches against are **per language**. The project's own `language` selects the pack; without
it, the Chinese vocabulary is the one in use:

```toml
[project]
language = "en"        # zh is the default when nothing is declared
```

Both spellings are accepted — `[project] language` wins over a top-level `language`, the same way
`timezone` works. One language per project, so a project whose turns are English wants them declared:
measured on a fresh install, `thanks so much!` comes back with an answer while no language is declared,
and comes back empty with `residue_empty` once `language = "en"` is set.

## 3. Installer environment variables

`install.sh` installs the package and links the CLI, then stops. It never runs the wizard and
never writes config, so `curl | bash` cannot ask questions on one machine and invent answers on
another.

| Variable | What it does |
| --- | --- |
| `COGMEM_PACKAGE_SPEC` | Selects what is installed: a version, a range, a tarball, a path, or a URL or `npm:`/`github:` location. |
| `COGMEM_NPM_SPEC`, `COGMEM_RELEASE_TARBALL` | Older names for the same setting, in that order of precedence. |
| `COGMEM_INSTALL_HOME`, `COGMEM_BIN_DIR` | Move the package home and the linked CLI, so the same script installs a locally packed build without the package itself coming from the registry — its dependencies still resolve from the registry unless they are already cached. |
| `COGMEM_UPDATE_CHECK` | `0` turns the version check off for this process, the same switch `[update] check = false` sets. |
| `COGMEM_UPDATE_REGISTRY` | The registry the version check reads, for a mirror or a private one. Defaults to `https://registry.npmjs.org`. |

A `github:` or `git+https:` spec is treated as source: the package is installed with lifecycle
scripts off, built where it landed and relinked, because bun does not install a git dependency's
devDependencies before its `prepare` and the build would otherwise fail and roll the install back.

If the next command reports `cogmem: command not found`, the CLI was linked into a directory
outside your `PATH`. The installer prints the exact `export` line to fix it, and `cogmem doctor`
reports the same directory as a WARN.

## 4. Staying current

Cog checks the registry for a newer release once a day, and tells you when there is one. It is
worth saying what the check does *not* do: it reads version metadata only, sends nothing about this
machine, and never waits on the network during a command — a detached helper does the read and
writes `~/.cogmem/update-check.json`, and the command you ran reads that cache and finishes. A
failed read is silent and is cached too, for an hour, so an offline machine retries tomorrow rather
than on every command.

When a newer release exists, a normal command adds one line on stderr:

```
cogmem <latest> is available (you have <current>). Run `/upgrade` in `cog`; it stops the resident, swaps the package, verifies it and starts it again.
```

The one-line notice is the update report. `cogmem doctor` does not read the release registry: it
reports the health of the resident that is running now, from that resident's own `/health`.

### Turning the check off

```toml
[update]
check = false
```

Nothing is read, and no line is added to any command's output. `COGMEM_UPDATE_CHECK=0` does the same
for one process.

### Upgrading

The resident upgrades itself from `/upgrade` in `cog`. It stages the next package beside the
serving one, snapshots the brain and writes a pre-migration copy of the database before the new
version opens it, then runs the health gate, and rolls back if any check fails. Only a silent
resident (`IDLE` or `DORMANT`) may start it, and the result is reported on the next attach. There is
no automatic upgrade and no second command.

## 5. Platforms

The resident is a user-level systemd service on Linux and a launchd user agent on macOS. It does not need root. Windows is
not supported in 5.0; `install.sh` and `cogmem install` refuse those platforms before any install
step runs, rather than half-installing. The runtime is Bun; the package declares `engines.bun` and
does not support Node for the resident.

The installer probes bubblewrap (`bwrap`). When it is missing, the bash tool has no isolation
boundary: the companion stays usable and reports the fact, `/status` and `doctor` show
`sandbox: off`, startup writes `bash_sandbox_unavailable` to the trace, and the hint names the
package to install.

The Linux unit runs with `ProtectSystem=strict` and `ProtectHome=read-only`; the workspace and the
data directory are the only writable paths, carved out with `ReadWritePaths` because both may live
under `$HOME`. `NoNewPrivileges`, `PrivateTmp`, `RestrictSUIDSGID`, `LockPersonality` and an
address-family allowlist (`AF_UNIX` for the attach socket, `AF_INET`/`AF_INET6` for the loopback
HTTP face, `AF_NETLINK` for interface discovery) complete the sandbox. The unit restarts a crashed
resident, but `StartLimitIntervalSec=300` / `StartLimitBurst=5` stop a deterministic crash loop so
the last log survives; `doctor` reports a unit that stopped that way instead of calling it healthy.

### Browser backend

The optional browser plugin (`browser_fetch`, `browser_screenshot`) is read-only and defaults to `none`. Choose a backend with `/browser <system|chromium|obscura|none>` inside `cog`, the launcher flag `--browser <backend>`, `COG_BROWSER_BACKEND`, or `<dataDir>/browser.json` (`{"backend":"system","stealth":false}`); `readBrowserConfig` rejects malformed JSON or an unknown backend with `browser_config_invalid` naming the config path, and missing binaries report `browser_backend_unavailable` with the missing backend. `obscura` currently reports unavailable because its fetch adapter is not implemented; `stealth` is fixed off. Browser fetches validate every redirect hop against the same public-address policy as `web_fetch`.

## 6. Old databases, snapshots and encryption

A database that has not reached the 5.0 schema — including every pre-4.0 file — cannot be opened
by this release. It is identified and refused with a message beginning `no_upgrade_path:`; the
file is left byte-for-byte unchanged, with no backup written beside it and no partial rewrite.
Keep the install that created it for that file. To move the history forward, export the
conversations from the old install into files, create a new database, and import those files
(`cogmem import openclaw` / `cogmem import hermes`, or
`cogmem episode import --format jsonl --file <path>`). Importing the old database or a snapshot of
it is not a migration — it meets the same refusal.

5.0 freezes the data structure and starts the migration chain. A database this release creates
records `5.0.0` in `_schema_migrations`. A later release applies each missing step in order — a
5.0 database opened by 5.1 does 5.0 → 5.1, and one opened by 6.0 also does 5.1 → 6.0 — after
copying the database to `snapshots/pre-migration-*`. The chain runs in one transaction and a step
may rebuild its derived layer from the ledger; the event count and a lexical recall probe are
checked after each step before its receipt is kept, a failure rolls the transaction back, and the
old version keeps the file. An applied step whose checksum changed is refused. A database that has
not reached the 5.0 schema still meets the `no_upgrade_path:` refusal above.

The nightly snapshot and the weekly archive are complete copies of the SQLite database in
plaintext. They live under `<data dir>/snapshots` with mode 0700, but mode 0700 is not encryption:
anyone who can read the disk, or a copy of it, can read every remembered turn. Use full-disk or
volume encryption (LUKS, FileVault, an encrypted directory) when the machine may be lost, shared
or backed up off-device. A range deletion removes the local snapshots, archives and exports that
were created after the earliest deleted row (see
[memory-sovereignty.md](memory-sovereignty.md)); copies exported outside the data directory and
backups already moved to another machine are not reached. See [SECURITY.md](../SECURITY.md).
