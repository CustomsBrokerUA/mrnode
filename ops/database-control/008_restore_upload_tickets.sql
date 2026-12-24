-- Independent control database only; no archive bytes, paths, password,
-- recovery key or raw bearer stored here. One short-lived owner ticket.
CREATE TABLE mrnode_control.restore_upload_ticket (
    ticket_digest text PRIMARY KEY CHECK(ticket_digest ~ '^[a-f0-9]{64}$'),
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    receipt_id uuid NOT NULL UNIQUE,
    owner_id text NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
    session_version integer NOT NULL CHECK(session_version >= 0),
    catalog_revision integer NOT NULL CHECK(catalog_revision >= 0),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '10 minutes'),
    claimed_at timestamptz,
    verified_at timestamptz,
    ciphertext_sha256 text CHECK(ciphertext_sha256 ~ '^[a-f0-9]{64}$'),
    archive_bytes integer CHECK(archive_bytes BETWEEN 73 AND 268435456),
    CHECK((verified_at IS NULL)=(ciphertext_sha256 IS NULL)),
    CHECK((verified_at IS NULL)=(archive_bytes IS NULL)),
    CHECK(verified_at IS NULL OR claimed_at IS NOT NULL)
);
CREATE INDEX restore_upload_ticket_installation
    ON mrnode_control.restore_upload_ticket(installation_id,expires_at);
REVOKE ALL ON mrnode_control.restore_upload_ticket FROM PUBLIC;
-- Provisioned stage runtime: SELECT, INSERT, UPDATE(claimed_at,verified_at,
-- ciphertext_sha256,archive_bytes); row-lock access to independent registry.
-- Retention cleanup is a separate independent operator job; no app role DELETE.
