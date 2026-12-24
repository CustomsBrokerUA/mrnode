-- Apply only to the independently provisioned control database. Never put this
-- in the application migrations or restore a customer backup into this database.
CREATE SCHEMA mrnode_control;
REVOKE ALL ON SCHEMA mrnode_control FROM PUBLIC;

CREATE TABLE mrnode_control.registry (
    installation_id uuid PRIMARY KEY,
    revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
    catalog jsonb NOT NULL CHECK (jsonb_typeof(catalog) = 'object'),
    operation_id uuid,
    operation jsonb CHECK (operation IS NULL OR jsonb_typeof(operation) = 'object'),
    CHECK ((operation_id IS NULL) = (operation IS NULL))
);

CREATE TABLE mrnode_control.switch_audit (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    revision integer NOT NULL CHECK (revision > 0),
    operation_id uuid NOT NULL,
    phase text NOT NULL,
    active_database_id text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (installation_id, revision)
);

-- A dedicated non-owner runtime role needs USAGE on this schema, SELECT and
-- column-limited UPDATE on registry, and INSERT on switch_audit. Use the
-- provisioning role to seed the verified installation row. No runtime DDL or
-- deletion permissions and no access from the application database role.
