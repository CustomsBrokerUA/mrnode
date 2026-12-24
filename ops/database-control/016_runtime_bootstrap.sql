-- Independent registry only. Fresh per-deploy token hash, never raw token.
-- Render has instance/service/commit env, but not a documented deploy ID.
-- Bind exact deploy ID from provider and one new instance, only once.
CREATE TABLE mrnode_control.runtime_bootstrap (
    claim_id uuid PRIMARY KEY REFERENCES mrnode_control.switch_step_claim(claim_id),
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    operation_id uuid NOT NULL,
    target_id text NOT NULL,
    token_digest text NOT NULL UNIQUE CHECK(token_digest ~ '^[a-f0-9]{64}$'),
    service_id text NOT NULL,
    expected_artifact text NOT NULL,
    prior_instances jsonb NOT NULL CHECK(jsonb_typeof(prior_instances)='array'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    deployment_id text,
    instance_id text,
    nonce text UNIQUE CHECK(nonce ~ '^[a-f0-9]{64}$'),
    bound_at timestamptz,
    CHECK((instance_id IS NULL)=(nonce IS NULL)),
    CHECK((instance_id IS NULL)=(bound_at IS NULL)),
    CHECK(bound_at IS NULL OR deployment_id IS NOT NULL)
);
REVOKE ALL ON mrnode_control.runtime_bootstrap FROM PUBLIC;
-- Independent operator SELECT, INSERT, narrow UPDATE only. No runtime access.
