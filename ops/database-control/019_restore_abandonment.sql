-- Independent registry only; apply after 009 and 010, never to the app DB.
-- An abandoned reservation is an immutable audit fact, NOT a restored copy.
ALTER TABLE mrnode_control.restore_request
    ADD COLUMN abandoned_at timestamptz,
    ADD COLUMN abandoned_by text CHECK(length(abandoned_by) BETWEEN 1 AND 128),
    ADD COLUMN abandonment_session_version integer CHECK(abandonment_session_version >= 0),
    ADD COLUMN abandonment_kind text CHECK(abandonment_kind IN ('unclaimed','target-absent','empty-quarantined','issued-quarantined')),
    ADD COLUMN abandonment_reason text CHECK(abandonment_reason IN ('unclaimed','target-absent','empty-quarantined','restored-access-mismatch','restore-failed-closed')),
    ADD COLUMN abandonment_observation_id uuid UNIQUE,
    ADD COLUMN abandonment_checked_at timestamptz,
    ADD COLUMN abandonment_digest text CHECK(abandonment_digest ~ '^[a-f0-9]{64}$'),
    ADD COLUMN abandonment_target_resource text CHECK(length(abandonment_target_resource) BETWEEN 1 AND 128),
    ADD CONSTRAINT restore_abandonment_complete CHECK(
        (abandoned_at IS NULL AND abandoned_by IS NULL AND abandonment_session_version IS NULL
            AND abandonment_kind IS NULL AND abandonment_reason IS NULL AND abandonment_observation_id IS NULL
            AND abandonment_checked_at IS NULL AND abandonment_digest IS NULL AND abandonment_target_resource IS NULL)
        OR (abandoned_at IS NOT NULL AND abandoned_by IS NOT NULL AND abandonment_session_version IS NOT NULL
            AND abandoned_by=owner_id AND abandonment_session_version=session_version
            AND abandonment_kind IS NOT NULL AND abandonment_reason IS NOT NULL AND abandonment_observation_id IS NOT NULL
            AND ((abandonment_kind<>'issued-quarantined' AND abandonment_reason=abandonment_kind)
                OR (abandonment_kind='issued-quarantined' AND abandonment_reason IN ('restored-access-mismatch','restore-failed-closed')))
            AND abandonment_checked_at IS NOT NULL AND abandonment_digest IS NOT NULL
            AND abandonment_checked_at>=reserved_at AND abandonment_checked_at<=abandoned_at
            AND completed_at IS NULL AND emergency_claim_id IS NULL
            AND emergency_promoted_at IS NULL
            AND ((abandonment_kind='unclaimed' AND plan_issued_at IS NULL AND provision_started_at IS NULL AND abandonment_target_resource IS NULL)
              OR (abandonment_kind IN ('target-absent','empty-quarantined') AND plan_issued_at IS NULL AND provision_started_at IS NOT NULL
                AND abandonment_checked_at>=provision_started_at
                AND ((abandonment_kind='target-absent' AND abandonment_target_resource IS NULL)
                  OR (abandonment_kind='empty-quarantined' AND abandonment_target_resource IS NOT NULL)))
              OR (abandonment_kind='issued-quarantined' AND plan_issued_at IS NOT NULL AND plan_expires_at<=abandonment_checked_at
                AND abandonment_target_resource IS NOT NULL AND abandonment_target_resource=target_resource)))
    );

CREATE FUNCTION mrnode_control.protect_abandoned_restore() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.abandoned_at IS NOT NULL THEN
        IF TG_OP='DELETE' THEN
            RAISE EXCEPTION 'Abandoned restore history is immutable';
        END IF;
        IF NEW IS DISTINCT FROM OLD THEN
            RAISE EXCEPTION 'Abandoned restore history is immutable';
        END IF;
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION mrnode_control.protect_abandoned_restore() FROM PUBLIC;
CREATE TRIGGER immutable_restore_abandonment BEFORE UPDATE OR DELETE ON mrnode_control.restore_request
FOR EACH ROW EXECUTE FUNCTION mrnode_control.protect_abandoned_restore();

CREATE OR REPLACE VIEW mrnode_control.restore_pending_status AS
SELECT installation_id,
    CASE WHEN plan_issued_at IS NOT NULL THEN
        CASE WHEN plan_expires_at<=clock_timestamp() THEN 'expired' ELSE 'plan-issued' END
    WHEN provision_started_at IS NOT NULL THEN 'provisioning'
    ELSE 'reserved' END AS state
FROM mrnode_control.restore_request WHERE completed_at IS NULL AND emergency_promoted_at IS NULL AND abandoned_at IS NULL;
REVOKE ALL ON mrnode_control.restore_pending_status FROM PUBLIC;
-- Give only a separately enrolled independent abandonment operator SELECT
-- on restore_request and registry, UPDATE(revision) on registry for locking,
-- and UPDATE on the nine new audit columns. No DELETE, provisioning, plan,
-- completion, registry mutation, browser endpoint, or runtime credential.
