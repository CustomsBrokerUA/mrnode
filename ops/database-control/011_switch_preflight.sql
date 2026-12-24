-- Independent operator-only evidence, never writable by MRNode runtime or owner
-- browser. Re-observe current authorization and both physical targets before
-- first switch claim. Evidence is revision-bound and expires after 30 minutes.
CREATE TABLE mrnode_control.switch_preflight (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    source_id text NOT NULL CHECK(length(source_id) BETWEEN 1 AND 128),
    source_revision integer NOT NULL CHECK(source_revision>=0),
    target_id text NOT NULL CHECK(length(target_id) BETWEEN 1 AND 128 AND target_id<>source_id),
    target_revision integer NOT NULL CHECK(target_revision>=0),
    source_recovery_checked_at timestamptz NOT NULL,
    target_checked_at timestamptz NOT NULL,
    source_archive_downloadable boolean NOT NULL,
    source_archive_restored_separately boolean NOT NULL,
    target_isolated boolean NOT NULL,
    target_schema_compatible boolean NOT NULL,
    target_background_disabled boolean NOT NULL,
    access_epoch integer NOT NULL CHECK(access_epoch>=0),
    target_snapshot jsonb NOT NULL CHECK(jsonb_typeof(target_snapshot)='object'),
    PRIMARY KEY(installation_id,catalog_revision,target_id)
);
REVOKE ALL ON mrnode_control.switch_preflight FROM PUBLIC;
-- Independent proof writer only may INSERT/UPDATE. Switch admission reads only.
-- Same fence as authority writers; admission holds it through the commit.
CREATE TRIGGER fence_switch_preflight_write
BEFORE INSERT OR UPDATE OR DELETE ON mrnode_control.switch_preflight
FOR EACH ROW EXECUTE FUNCTION mrnode_control.fence_recovery_authority_write();
