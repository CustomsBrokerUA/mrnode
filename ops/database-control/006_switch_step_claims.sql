-- Independent control database only, never customer-data migrations.
-- Claims are durable and never automatically expired/recycled. An uncertain
-- external side effect stays blocked until a separate reconciliation workflow.
CREATE TABLE mrnode_control.switch_step_claim (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    operation_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    claim_id uuid NOT NULL UNIQUE,
    phase text NOT NULL,
    claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    completed_at timestamptz,
    deployment_id text CHECK (deployment_id IS NULL OR length(deployment_id) BETWEEN 1 AND 200),
    PRIMARY KEY (installation_id, operation_id, revision)
);
REVOKE ALL ON mrnode_control.switch_step_claim FROM PUBLIC;
-- Trusted independent operator only: SELECT, INSERT and UPDATE of
-- completed_at,deployment_id. No DELETE, no claim reset or browser access.
