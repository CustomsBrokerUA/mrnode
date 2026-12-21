-- Independent control database only. Provisioning role, never the application DB.
CREATE TABLE mrnode_control.permanent_promotion_audit (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    revision integer NOT NULL CHECK (revision > 0),
    active_database_id text NOT NULL,
    previous_database_id text NOT NULL,
    actor_account_id text NOT NULL,
    backup_verified_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (active_database_id <> previous_database_id),
    PRIMARY KEY (installation_id, revision)
);
REVOKE ALL ON mrnode_control.permanent_promotion_audit FROM PUBLIC;
-- Grant the dedicated runtime role INSERT only. Do not grant DELETE or UPDATE.
