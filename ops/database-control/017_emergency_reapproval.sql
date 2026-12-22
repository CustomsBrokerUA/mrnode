-- One independently owner-signed decision at a time per quarantined restore.
-- No emails, passwords, raw identity proofs or client declarations here.
CREATE TABLE mrnode_control.emergency_reapproval (
    decision_id uuid PRIMARY KEY,
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    restore_id uuid NOT NULL REFERENCES mrnode_control.restore_request(restore_id),
    claim_id uuid NOT NULL REFERENCES mrnode_control.restore_request(emergency_claim_id),
    decision_digest text NOT NULL UNIQUE CHECK(decision_digest ~ '^[a-f0-9]{64}$'),
    decision jsonb NOT NULL CHECK(jsonb_typeof(decision)='object'),
    verification_key_fingerprint text NOT NULL CHECK(verification_key_fingerprint ~ '^[a-f0-9]{64}$'),
    verification_receipt_digest text NOT NULL UNIQUE CHECK(verification_receipt_digest ~ '^[a-f0-9]{64}$'),
    approval_kind text NOT NULL CHECK(approval_kind IN ('account','owner-account','company-access')),
    account_id text NOT NULL CHECK(length(account_id) BETWEEN 1 AND 128),
    company_id text,
    CHECK((approval_kind='company-access')=(company_id IS NOT NULL)),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    verified_at timestamptz,
    target_evidence_digest text CHECK(target_evidence_digest ~ '^[a-f0-9]{64}$'),
    CHECK((verified_at IS NULL)=(target_evidence_digest IS NULL))
);
CREATE UNIQUE INDEX emergency_reapproval_one_pending
    ON mrnode_control.emergency_reapproval(restore_id) WHERE verified_at IS NULL;
CREATE UNIQUE INDEX emergency_reapproval_one_account
    ON mrnode_control.emergency_reapproval(restore_id,account_id) WHERE company_id IS NULL;
CREATE UNIQUE INDEX emergency_reapproval_one_membership
    ON mrnode_control.emergency_reapproval(restore_id,account_id,company_id) WHERE company_id IS NOT NULL;
REVOKE ALL ON mrnode_control.emergency_reapproval FROM PUBLIC;
-- Role for reapproval may SELECT/INSERT and UPDATE verified_at,target_evidence_digest only.
-- No new ordinary restore catalog entries or runtime/connection authorizations.
