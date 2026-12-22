-- Independent registry only. Provider identity must be independently recorded
-- for each managed DB (not a browser-supplied URL). No physical deletion here.
CREATE TABLE mrnode_control.database_deletion_observation (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    database_id text NOT NULL CHECK(length(database_id) BETWEEN 1 AND 128),
    database_revision integer NOT NULL CHECK(database_revision>=0),
    active_id text NOT NULL CHECK(active_id<>database_id),
    active_revision integer NOT NULL CHECK(active_revision>=0),
    target_resource text NOT NULL CHECK(length(target_resource) BETWEEN 1 AND 128),
    target_database text NOT NULL CHECK(length(target_database) BETWEEN 1 AND 63),
    active_resource text NOT NULL CHECK(active_resource<>target_resource),
    checked_at timestamptz NOT NULL,
    inactive_fenced boolean NOT NULL,
    active_healthy boolean NOT NULL,
    recovery_verified boolean NOT NULL,
    PRIMARY KEY(installation_id,catalog_revision,database_id)
);
CREATE TRIGGER fence_database_deletion_observation_write
BEFORE INSERT OR UPDATE OR DELETE ON mrnode_control.database_deletion_observation
FOR EACH ROW EXECUTE FUNCTION mrnode_control.fence_recovery_authority_write();
CREATE TABLE mrnode_control.database_deletion_claim (
    deletion_id uuid PRIMARY KEY,
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    database_id text NOT NULL,
    database_revision integer NOT NULL CHECK(database_revision>=0),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    active_id text NOT NULL CHECK(active_id<>database_id),
    target_resource text NOT NULL,
    target_database text NOT NULL,
    actor_id text NOT NULL,
    admitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    completed_at timestamptz,
    CHECK(completed_at IS NULL OR started_at IS NOT NULL),
    UNIQUE(installation_id,database_id)
);
CREATE UNIQUE INDEX one_pending_database_deletion ON mrnode_control.database_deletion_claim(installation_id) WHERE completed_at IS NULL;
REVOKE ALL ON mrnode_control.database_deletion_observation,mrnode_control.database_deletion_claim FROM PUBLIC;
-- Operator proof writer only for observation; deletion worker INSERT/limited UPDATE.
