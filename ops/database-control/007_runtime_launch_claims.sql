-- Independent control database only. One irrevocable process reservation per
-- already-authorized opening claim; no automatic reset or expiry/retry.
CREATE TABLE mrnode_control.runtime_launch_claim (
    claim_id uuid PRIMARY KEY REFERENCES mrnode_control.switch_step_claim(claim_id),
    nonce text NOT NULL UNIQUE CHECK (nonce ~ '^[a-f0-9]{64}$'),
    deployment_id text NOT NULL CHECK (length(deployment_id) BETWEEN 1 AND 128),
    database_id text NOT NULL CHECK (database_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
    bound_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON mrnode_control.runtime_launch_claim FROM PUBLIC;
-- Only independent operator SELECT, INSERT. No UPDATE, DELETE or application access.
