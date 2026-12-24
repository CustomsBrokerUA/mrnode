-- Apply to the independent control database after 001_registry.sql.
CREATE TABLE mrnode_control.reauth_window (
    installation_id uuid PRIMARY KEY REFERENCES mrnode_control.registry(installation_id),
    blocked_until timestamptz NOT NULL,
    attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 8)
);
-- A separate role needs schema USAGE and SELECT/INSERT/UPDATE on this
-- table only, plus the referenced installation must be provisioned first.
-- Do not give the read-only cabinet role access to this table.
