-- Independent HMAC-only access artifacts from exact operator observation.
-- No raw passwords, emails, tokens, declarations or signing/HMAC key.
CREATE TABLE mrnode_control.switch_access_artifact (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    source_id text NOT NULL,
    source_revision integer NOT NULL CHECK(source_revision>=0),
    target_id text NOT NULL CHECK(target_id<>source_id),
    target_revision integer NOT NULL CHECK(target_revision>=0),
    access_epoch integer NOT NULL CHECK(access_epoch>=0),
    source_artifact_digest text NOT NULL CHECK(source_artifact_digest ~ '^[a-f0-9]{64}$'),
    target_artifact_digest text NOT NULL CHECK(target_artifact_digest ~ '^[a-f0-9]{64}$'),
    source_migration_digest text NOT NULL CHECK(source_migration_digest ~ '^[a-f0-9]{64}$'),
    target_migration_digest text NOT NULL CHECK(target_migration_digest ~ '^[a-f0-9]{64}$'),
    source_quiescent boolean NOT NULL,
    target_quiescent boolean NOT NULL,
    checked_at timestamptz NOT NULL,
    PRIMARY KEY(installation_id,catalog_revision,target_id)
);
CREATE TRIGGER fence_switch_access_artifact_write
BEFORE INSERT OR UPDATE OR DELETE ON mrnode_control.switch_access_artifact
FOR EACH ROW EXECUTE FUNCTION mrnode_control.fence_recovery_authority_write();
REVOKE ALL ON mrnode_control.switch_access_artifact FROM PUBLIC;
-- Read only to admission, write only to independent proof operator.
