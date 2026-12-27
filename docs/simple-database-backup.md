# Owner-only database backup: smallest release

This stage is intentionally separate from draft #131. It solves the immediate
migration prerequisite: save one complete encrypted PostgreSQL backup locally,
authenticate the file, and rehearse recovery into a separate database. It does
not introduce a second control database, provider API keys, a hosted backup
operator, automatic database selection, promotion, deletion, or emergency
account reapproval. Those user requirements stay in the queue. Never merge the
old draft together with this stage: the routes have overlapping purposes.

## Enable only after a successful synthetic test

1. Keep `MRNODE_SIMPLE_BACKUP_ENABLED=0` (default) on working MRNode until
   a separate release decision and fresh provider backup. The UI and POST
   are unavailable when disabled. Existing archives/auth/sync are unchanged.
2. Owner generates a native age X25519 identity on a trusted local machine
   `age-keygen -o mrnode-recovery-key.txt`. The secret identity remains with
   the owner; store a second protected copy separately from the backup.
   Provision only the printed **public recipient** in app configuration.
3. Provision an Ed25519 signing private key only in the protected service
   environment. Keep its public key out-of-band with the owner's recovery kit;
   verify its fingerprint independently. Never rely on a key shipped with
   an untrusted backup. Do not log or commit actual keys.
4. Configure the exact owner account ID (not merely admin role) and exact
   HTTPS origin; the app database URL already in use is the sole backup
   source. No user-provided DSN or provider access is accepted. The direct endpoint must support strict verified TLS. On native Render, the
   private endpoint may use a self-signed certificate. Only the external
   Virginia TLS hostname with the exact same Render service ID is accepted
   via `MRNODE_SIMPLE_BACKUP_RENDER_TLS_HOST`; immediately before dumping, use
   strict TLS with the existing app credentials and independently compare DB
   name, role, OID, PostgreSQL process start and server version to app
   metadata. No extra database user, provider API or access-list change. The app can use Prisma
   `sslmode=require&sslaccept=strict`, but pg_dump always uses `verify-full`
   and the trusted system root or a separately provisioned absolute CA bundle.
   Private endpoint, pooler, missing certificate, missing binary, unsupported
   MAJOR client, insufficient DB permissions, or a failed dump must block
   backup. Do not relax TLS or create broader DB access just to pass.
5. Confirm `/usr/bin/pg_dump` is not older than the source PostgreSQL major;
   confirm `/usr/bin/age` (or use protected absolute paths to verified installed binaries). The native Render build can install age 1.1.1 from the exact Debian Bookworm package hash
   pinned from the signed repository index: set `MRNODE_SIMPLE_BACKUP_INSTALL_TOOLS=1`
   and point `MRNODE_SIMPLE_BACKUP_AGE` at `.mrnode-backup-tools/age` using its
   absolute build/runtime path. The prebuild installer verifies hash and
   version; failure stops build. No root privileges, new service, or provider API.
   Before release verify that pg_dump and pg_restore major versions match the
   actual recovery scenario and the age binary is usable. Render preflight detected
   pg_dump/pg_restore 19, source PostgreSQL 18; use pg_restore 19 for this custom
   archive (a separate PG18 destination was verified in the synthetic rehearsal).
6. Test exact synthetic route: owner and matching password can download, other
   users/passwords/origins cannot; current access is checked again before
   export and before file delivery. Eight attempts/10 min using existing app
   tables, one cross-process preparation lock, two-minute generation cap.
   No new migration. Same-origin native POST form hands the attachment directly to the browser download manager; no page-owned writer and no Blob accumulation. Each native response suggests a unique timestamped name. Keep the browser and page open until the download manager confirms completion; background tabs are supported by the browser, but browser shutdown, navigation or OS policies may interrupt the request. An incomplete or zero-byte file is never a valid backup. Verify signature and restore separately; the UI does not claim persistence merely because the request was submitted.
   The app never persists plaintext dump data; a temporary owner-private
   encrypted file expires in five minutes.

## Recover without touching working MRNode

This is an owner-local/operator-assisted procedure, not a browser restore
button. Never run it against the original database, connect MRNode to the
restored database, or enable scheduled workers merely because a file verifies.

- Copy the backup file to the owner's trusted computer or a specifically
  approved isolated recovery computer. Verify the envelope and extract only
  ciphertext (Node 20+, directly from the checked repository):

      node scripts/verify-encrypted-database-backup.mjs trusted-archive-public.pem mrnode-backup.mrnode restored.age

  This checks MRNODE01, size, age framing and the independently pinned Ed25519
  signer. A valid signature alone is not proof of recovery. It never decrypts.
- On the owner's isolated PostgreSQL instance (matching or newer major),
  provision a *new empty database* with a dedicated restore login. Use a
  separate isolated cluster if possible. Verify cluster/DB/role, empty schema,
  no app connections, and block external access. Use a private owner-controlled
  machine or an explicitly approved separate environment; no public ingress.
  Have a current local copy of the age identity. Never supply the private
  identity to the app, provider, Notion, GitHub or chat.
- Decrypt directly into pg_restore using the verified destination (example
  Bash, local Unix socket only; no connection string in command line). Do not
  point these variables at the original cluster. No --clean or overwrite:

      set -o pipefail
      export PGHOST=/absolute/path/to/isolated/private/pgsocket
      export PGDATABASE=mrnode_recovery_new
      export PGUSER=dedicated_local_restore_role
      age --decrypt --identity /owner/private/mrnode-recovery-key.txt restored.age |
        pg_restore --single-transaction --exit-on-error --no-owner --no-privileges --no-password --dbname "$PGDATABASE"

  Use an owner-controlled password file or local peer auth where applicable.
  The shell must confirm both stages succeeded. If either fails, quarantine
  that destination, inspect and use a new empty DB after reconciliation;
  never repeat against a possibly partially restored target.
- Compare expected schema, applied migrations, record counts (users,
  companies, declarations, comments), and access data with source evidence.
  In a separate synthetic rehearsal confirm PDF/Excel read supply. Do not
  expose real restored data to QA, logs or the assistant.
- The original `ENCRYPTION_KEY` is needed for decrypting previously encrypted
  application tokens. Preserve it and other necessary app configuration
  separately in the owner's secure password/secret store, never in the archive
  or journal. Do not reuse historical sessions or assume old passwords and
  Google/Customs accesses are still valid after an emergency restore.
  The future recovery/activation step must respect the explicitly agreed
  independent reapproval policy. Nothing in this stage activates a restored DB.
- Retain current Render and backup until an independent complete restore and
  later migration cutover are verified. The backup is not a migration guarantee.
