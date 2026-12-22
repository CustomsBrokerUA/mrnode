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
    manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object'),
    reserved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON mrnode_control.emergency_release FROM PUBLIC;
-- Only independently scoped release operator may INSERT and SELECT.
-- This record freezes new reapproval decisions; does not admit runtime.
