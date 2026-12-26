# Local installation and recovery

Use fictional inputs only. The supported target is a single local Linux x86-64 machine, a maintained Docker Engine 28+ and the Compose plugin 2.30+ with BuildKit. Use an ordinary user able to run Docker, Bash, GNU core utilities, `cmp` (GNU diffutils), awk and flock. Docker access is powerful: inspect the source before building. Check `docker version`, `docker compose version` and `docker context show` first. Use the local default daemon, no Docker overrides, remote builders, forwarding or external proxy. The launcher rejects client endpoint overrides and non-default contexts. Windows shells, WSL2, Mac/ARM, rootless Docker and user namespace remapping are unverified. Pulls from Docker Hub and the npm registry require network access during the first build. No registry login or cloud service is part of the application.

## Two separate modes

Start in the clean source root. Keep the two modes in **separate browser profiles**. Cookies ignore port numbers: never open the demo on the numeric host from an authenticated profile. Do not mix other untrusted loopback applications into these profiles. Never expose a port off loopback. Keep the same checkout directory and project identity across starts, without Compose overrides.

| Mode | Start | Access | Stop and retain |
| --- | --- | --- | --- |
| Simulated roles | `docker compose up --build --wait` | `http://localhost:3417` (IPv4 loopback) | `docker compose down` |
| Authenticated workspace | `./bin/fd up` | Use the printed North or South link on `http://127.0.0.1:3418` | `./bin/fd stop` |

Compose alone starts only the non-root demo. It owns a project-scoped SQLite volume at `/state`. The local replay parser never uploads files. Do not use a destructive volume reset: for a fresh demo, stop it and start from a clean directory with a distinct Compose project name. If 3417 is occupied, stop your own previous demo first. No command here removes a volume.

`./bin/fd` selects only the self-host file. The default instance is `local`. For another, prefix **every** command with `FD_INSTANCE=second` (short lower-case names, digits and hyphens). Only one authenticated instance can use 3418 at once. Stop the first before starting another. Use a fresh browser profile per instance; the preview origin is intentionally fixed. Only web publishes a port. The web and operator use the private Compose service name `db`; the database publishes no ports. Containers listen inside their network, not on all host interfaces. The native servers still bind loopback. HTTP is for the exact built-in loopback preview only. Other native origins require HTTPS and secure cookies.

### First login

1. Run `./bin/fd up`, then `./bin/fd provision /absolute/path/to/protected-file`. For this synthetic evaluation use a regular file owned by you, mode `0600`, outside the checkout, never a symlink. Supply **different** 16–96 character printable ASCII passwords without spaces, seller first, reviewer second, one per line including a final newline. Store them securely. Remove the disposable input afterward. Never pass passwords as arguments, environment settings or build inputs. The alternative hidden prompts (`./bin/fd provision`) were not verified.
2. Run `./bin/fd status`. Open the North link as `seller@example.invalid` in one fresh profile and `reviewer@example.invalid` in another. No public registration is available. The reviewer can also open South in a second tab of the **same reviewer profile**. Both show FD-001; only North shows commercial terms. The seller has no South membership.
3. Follow the [two-file walkthrough](postgres.md#75-second-synthetic-walkthrough). Keep the original JSON and CSV for comparison. Expect one follow-up when 180,000 becomes 195,000, not a price change. Sign out in both profiles when finished.

Provision is opt-in. The operator uses Better Auth in memory and inserts both identities, credentials, workspaces and permissions in one database transaction. Repeating setup doesn't reset passwords or restore removed grants. No mail is sent. No passwords are saved in the web image. This is not a user-management service.

### Storage and startup

The launcher locks each instance under `~/.local/state/forecast-desk` (directory 700, secret files 600). Keep that state, including the installation identifier, checksums and checkout binding, private and separate from the source. Never copy secrets from another instance. The first start generates independent 32-byte random values using the pinned Node image. No runtime credential travels through a build or a Compose variable. File-backed secrets require an ordinary local daemon that preserves host ownership. Web runs as the invoking non-root UID and receives only its session secret and two restricted passwords. Its read-only root and temporary scratch space are separate from PG storage.

The stock PG18 image stores `/var/lib/postgresql/18/docker` under the project `data` volume mounted at `/var/lib/postgresql`. The image initializes the privileged `fd_admin` and `forecast` database, with SCRAM for network connections. The launcher waits for final TCP readiness, uses a privileged operator to bootstrap roles and database grants transactionally, and runs the existing [migration chain](postgres.md#bootstrap-and-repair) as `fd_migrate`. Owners cannot log in. Web has no administrator, migration or setup route. It starts only after successful migration and both real runtime probes. The launcher prints URLs only after `/api/ready` succeeds. See [health and shutdown](postgres.md#reading-the-signals).

## Backup, restore and upgrade

Backups contain identity **and** business data, including password hashes and sessions. Protect them like credentials; do not share, commit or upload them. Use only a trusted synthetic dump from this installation. A database restore executes trusted SQL with administrative privileges. Retain the source and verify the restored copy before relying on it.

1. Stop submitting changes. While the source database is running, run `./bin/fd backup`. Keep the absolute path it prints. This uses the matching PG18 `pg_dump -Fc` as the isolated cluster administrator through a non-TTY stream, not a filtered web login. It checks the archive list before naming the protected file. The dump covers the application database, not the cluster roles, local configuration or a point-in-time recovery log. Save an owner-only copy separately from the machine if needed.
2. Run `./bin/fd stop`. This removes the source containers, **not** their volume or secrets. Choose an unused instance and run `FD_INSTANCE=restored ./bin/fd restore /absolute/path/to/backup.pgcustom`. The target gets a new volume, network, secrets, roles and database grants. Restore uses fatal errors and one transaction, preserves owners and ACLs, deletes historical sessions, then checks the migration chain before web startup. Do not provision again.
3. Run `FD_INSTANCE=restored ./bin/fd status`. Sign in with the original synthetic accounts in new profiles. Verify North's approved version, evidence revision and history, compare the original files byte-for-byte, check South lacks prices and recheck any removed access. Run `FD_INSTANCE=restored ./bin/fd stop`. `./bin/fd up` returns to the original instance.
4. Before upgrading, perform a verified restore rehearsal. Stop the application and update the reviewed files in the original directory. Run `./bin/fd up`. This rebuilds images, stops any previous web process before migration and rechecks the applied prefix under a transaction lock. A migration failure leaves web stopped. Repair an unapplied change and rerun; never edit applied SQL. For incompatible committed changes, use the previous verified source and restore the pre-upgrade backup into a **new** instance. Do not point old software at an incompatible volume. The test target is populated schema 002 through 003 and 004, including a historical approval before 004, not a previous Docker release. Major PG upgrades require a separate plan.

### Troubleshooting

- **Port 3418 busy:** stop the other evaluation instance using its own name. Do not kill unknown processes. `./bin/fd status` reports only this project. For a database interruption expect live 200 but ready 503 until the same web process can query both roles again.
- **Interrupted first start:** if the database initialized successfully, repeat `./bin/fd up` with its exact state. Role creation and migration are separately transactional. If PG initialization itself failed or the state is missing, do not overwrite or patch individual secrets. Recover the matching protected state and volume together, or use a fresh name and restore a verified backup. A failed restore stays quarantined; stop that instance and retry into another new one.
- **Permission error:** verify directory and file ownership and local Docker mapping. Never make a secret world-readable. **No access:** use the exact URL, correct account and an isolated profile. No admin bypass exists.
- **Unexpected files or versions:** start from a clean reviewed checkout. Do not print resolved Compose configuration, environment, raw inspect output or dumps. Do not prune the host. Review the [build inventory](source.md) before changing pinned images.

No production identity lifecycle, distributed throttling, external TLS termination, monitored backup rotation, high availability, compliance assessment or real customer validation is implied.
