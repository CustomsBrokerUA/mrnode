-- QA: independent control database only. No route is enabled by this migration.
-- An operator publishes a source freeze receipt before any verifier may issue
-- evidence. Resume protocol: commit invalidation here BEFORE resuming the source.
-- Never publish receipts or resume writes outside that operator protocol.
BEGIN;
CREATE TABLE mrnode_control.recovery_handoff (
    installation_id uuid PRIMARY KEY REFERENCES mrnode_control.registry(installation_id),
    source_database_id text NOT NULL CHECK (length(source_database_id) BETWEEN 1 AND 128),
    target_database_id text NOT NULL CHECK (length(target_database_id) BETWEEN 1 AND 128),
    registry_revision integer NOT NULL CHECK (registry_revision >= 0),
    source_epoch bigint NOT NULL CHECK (source_epoch >= 0),
    active boolean NOT NULL,
    CHECK (source_database_id <> target_database_id)
);
CREATE TABLE mrnode_control.recovery_source_high_water (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    source_database_id text NOT NULL,
    source_epoch bigint NOT NULL CHECK (source_epoch >= 0),
    PRIMARY KEY (installation_id,source_database_id)
);
REVOKE ALL ON mrnode_control.recovery_handoff, mrnode_control.recovery_source_high_water FROM PUBLIC;

CREATE FUNCTION mrnode_control.set_recovery_handoff(
    p_installation uuid, p_source text, p_target text, p_revision integer,
    p_epoch bigint, p_publish boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE current_registry mrnode_control.registry%ROWTYPE;
BEGIN
    IF p_installation IS NULL OR p_publish IS NULL OR p_epoch IS NULL OR p_epoch < 0
       OR p_revision IS NULL OR p_revision < 0 OR p_source IS NULL
       OR p_target IS NULL OR p_source = p_target THEN RETURN false; END IF;
    SELECT * INTO current_registry FROM mrnode_control.registry
    WHERE installation_id=p_installation FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(p_installation::text, 31991::bigint));

    IF p_publish THEN
        IF current_registry.revision <> p_revision OR current_registry.operation_id IS NOT NULL
           OR current_registry.catalog->>'activeDatabaseId' IS DISTINCT FROM p_source
           OR NOT EXISTS (SELECT FROM jsonb_array_elements(current_registry.catalog->'entries') entry
                          WHERE entry->>'id'=p_target AND entry->>'state' IN ('restored','retired'))
           OR EXISTS (SELECT FROM mrnode_control.recovery_handoff
                      WHERE installation_id=p_installation AND active)
           OR EXISTS (SELECT FROM mrnode_control.recovery_source_high_water
                      WHERE installation_id=p_installation AND source_database_id=p_source
                        AND source_epoch>=p_epoch) THEN
            RETURN false;
        END IF;
        INSERT INTO mrnode_control.recovery_handoff AS previous
            (installation_id, source_database_id, target_database_id, registry_revision, source_epoch, active)
            VALUES (p_installation,p_source,p_target,p_revision,p_epoch,true)
        ON CONFLICT (installation_id) DO UPDATE SET
            source_database_id=excluded.source_database_id, target_database_id=excluded.target_database_id,
            registry_revision=excluded.registry_revision, source_epoch=excluded.source_epoch, active=true
        WHERE NOT previous.active;
        IF NOT FOUND THEN RETURN false; END IF;
        INSERT INTO mrnode_control.recovery_source_high_water (installation_id,source_database_id,source_epoch)
        VALUES (p_installation,p_source,p_epoch)
        ON CONFLICT (installation_id,source_database_id) DO UPDATE SET source_epoch=excluded.source_epoch;
    ELSE
        -- Invalidation must remain possible even if the registry revision moved.
        UPDATE mrnode_control.recovery_handoff SET active=false
        WHERE installation_id=p_installation AND source_database_id=p_source AND target_database_id=p_target
          AND registry_revision=p_revision AND source_epoch=p_epoch;
    END IF;
    IF NOT FOUND THEN RETURN false; END IF;

    -- A new receipt is not access evidence. Neither replacing nor invalidating
    -- one may preserve an older positive decision.
    UPDATE mrnode_control.recovery_authority SET complete=false WHERE installation_id=p_installation;
    DELETE FROM mrnode_control.recovery_observation WHERE installation_id=p_installation;
    RETURN true;
END $$;
REVOKE ALL ON FUNCTION mrnode_control.set_recovery_handoff(uuid,text,text,integer,bigint,boolean) FROM PUBLIC;
-- Grant EXECUTE only to the independent operator. This only manages a receipt;
-- generating/verifying the snapshot and binding it to promotion are separate.
COMMIT;
