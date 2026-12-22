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
    candidate_revision integer CHECK(candidate_revision >= 0),
    verification_epoch integer CHECK(verification_epoch >= 0),
    candidate_snapshot jsonb CHECK(jsonb_typeof(candidate_snapshot)='object'),
    verified_at timestamptz,
    target_resource text CHECK(length(target_resource) BETWEEN 1 AND 128),
    target_database text CHECK(length(target_database) BETWEEN 1 AND 63),
    plan_expires_at timestamptz,
    plan_issued_at timestamptz,
    -- Emergency recovery has a separate durable claim: never an ordinary restored
    -- catalog candidate until independent revalidation policy is complete.
    emergency_claim_id uuid UNIQUE,
    emergency_challenge_id uuid UNIQUE,
    emergency_started_at timestamptz,
    emergency_verified_at timestamptz,
    emergency_promoted_at timestamptz,
    emergency_evidence jsonb CHECK(jsonb_typeof(emergency_evidence)='object'),
    CHECK((emergency_claim_id IS NULL)=(emergency_challenge_id IS NULL)),
    CHECK((emergency_claim_id IS NULL)=(emergency_started_at IS NULL)),
    CHECK((emergency_verified_at IS NULL)=(emergency_evidence IS NULL)),
    CHECK(emergency_verified_at IS NULL OR emergency_started_at IS NOT NULL),
    CHECK(emergency_promoted_at IS NULL OR emergency_verified_at IS NOT NULL),
    CHECK(emergency_started_at IS NULL OR (plan_issued_at IS NOT NULL AND completed_at IS NULL)),
    CHECK((plan_issued_at IS NULL)=(target_resource IS NULL)),
    CHECK((plan_issued_at IS NULL)=(target_database IS NULL)),
    CHECK((plan_issued_at IS NULL)=(plan_expires_at IS NULL)),
    CHECK(plan_issued_at IS NULL OR provision_started_at IS NOT NULL),
    CHECK(completed_at IS NULL OR plan_issued_at IS NOT NULL),
    CHECK((completed_at IS NULL)=(candidate_revision IS NULL)),
    CHECK((completed_at IS NULL)=(verification_epoch IS NULL)),
    CHECK((completed_at IS NULL)=(candidate_snapshot IS NULL)),
    CHECK((completed_at IS NULL)=(verified_at IS NULL))
);
CREATE INDEX restore_request_installation ON mrnode_control.restore_request(installation_id,reserved_at);
REVOKE ALL ON mrnode_control.restore_request FROM PUBLIC;
-- Independent operator only: SELECT, INSERT and limited UPDATE of provisioning claim/target
-- identity/plan timestamp; no DELETE/reset/credentials and no web client access.
