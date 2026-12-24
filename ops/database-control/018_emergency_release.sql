-- Separate emergency release reservation. It never follows the normal
-- healthy-source switch path or permits automatic rollback to lost storage.
CREATE TABLE mrnode_control.emergency_release (
    release_id uuid PRIMARY KEY,
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    restore_id uuid NOT NULL UNIQUE REFERENCES mrnode_control.restore_request(restore_id),
    claim_id uuid NOT NULL UNIQUE REFERENCES mrnode_control.restore_request(emergency_claim_id),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    approval_digest text NOT NULL CHECK(approval_digest ~ '^[a-f0-9]{64}$'),
    release_digest text NOT NULL UNIQUE CHECK(release_digest ~ '^[a-f0-9]{64}$'),
    provider_receipt_digest text NOT NULL UNIQUE CHECK(provider_receipt_digest ~ '^[a-f0-9]{64}$'),
    provider_key_fingerprint text NOT NULL CHECK(provider_key_fingerprint ~ '^[a-f0-9]{64}$'),
    manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object'),
    reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    completed_at timestamptz,
    CHECK(completed_at IS NULL OR started_at IS NOT NULL)
);
REVOKE ALL ON mrnode_control.emergency_release FROM PUBLIC;
-- Only independently scoped release operator may INSERT and SELECT.
-- This record freezes new reapproval decisions; does not admit runtime.

-- Fresh independent deployment/readiness observation before the OPEN step.
-- Private provider operator only; evidence cannot be inferred from liveness.
CREATE TABLE mrnode_control.emergency_release_open_observation (
    release_id uuid PRIMARY KEY REFERENCES mrnode_control.emergency_release(release_id),
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    operation_revision integer NOT NULL CHECK(operation_revision>=0),
    deployment_id text NOT NULL CHECK(length(deployment_id) BETWEEN 1 AND 200),
    approval_digest text NOT NULL CHECK(approval_digest ~ '^[a-f0-9]{64}$'),
    new_secret_fingerprint text NOT NULL CHECK(new_secret_fingerprint ~ '^[a-f0-9]{64}$'),
    provider_receipt_digest text NOT NULL UNIQUE CHECK(provider_receipt_digest ~ '^[a-f0-9]{64}$'),
    checked_at timestamptz NOT NULL,
    source_fenced boolean NOT NULL CHECK(source_fenced),
    target_private boolean NOT NULL CHECK(target_private),
    access_rechecked boolean NOT NULL CHECK(access_rechecked),
    secret_applied boolean NOT NULL CHECK(secret_applied),
    workers_stopped boolean NOT NULL CHECK(workers_stopped)
);
REVOKE ALL ON mrnode_control.emergency_release_open_observation FROM PUBLIC;
