-- Independent control database only. Verified upload receipt may authorize
-- at most one separate restore operation. No app key, URL/password or file
-- path in this durable registry. Provider effects are never automatically retried.
CREATE TABLE mrnode_control.restore_request (
    restore_id uuid PRIMARY KEY,
    receipt_id uuid NOT NULL UNIQUE REFERENCES mrnode_control.restore_upload_ticket(receipt_id),
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    catalog_revision integer NOT NULL CHECK(catalog_revision >= 0),
    source_entry_id text NOT NULL CHECK(length(source_entry_id) BETWEEN 1 AND 128),
    target_entry_id text NOT NULL UNIQUE CHECK(length(target_entry_id) BETWEEN 1 AND 128),
    owner_id text NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
    session_version integer NOT NULL CHECK(session_version >= 0),
    ciphertext_sha256 text NOT NULL CHECK(ciphertext_sha256 ~ '^[a-f0-9]{64}$'),
    reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    provision_started_at timestamptz,
    completed_at timestamptz,
    target_resource text CHECK(length(target_resource) BETWEEN 1 AND 128),
    target_database text CHECK(length(target_database) BETWEEN 1 AND 63),
    plan_expires_at timestamptz,
    plan_issued_at timestamptz,
    CHECK((plan_issued_at IS NULL)=(target_resource IS NULL)),
    CHECK((plan_issued_at IS NULL)=(target_database IS NULL)),
    CHECK((plan_issued_at IS NULL)=(plan_expires_at IS NULL)),
    CHECK(plan_issued_at IS NULL OR provision_started_at IS NOT NULL),
    CHECK(completed_at IS NULL OR plan_issued_at IS NOT NULL)
);
CREATE INDEX restore_request_installation ON mrnode_control.restore_request(installation_id,reserved_at);
REVOKE ALL ON mrnode_control.restore_request FROM PUBLIC;
-- Independent operator only: SELECT, INSERT and limited UPDATE of provisioning claim/target
-- identity/plan timestamp; no DELETE/reset/credentials and no web client access.
