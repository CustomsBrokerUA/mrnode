-- Independent registry, read-only summary. No target connection or credentials,
-- hashes, owner identity, snapshot or restore plan contents are exposed.
CREATE VIEW mrnode_control.restore_pending_status AS
SELECT installation_id,
    CASE WHEN plan_issued_at IS NOT NULL THEN
        CASE WHEN plan_expires_at<=clock_timestamp() THEN 'expired' ELSE 'plan-issued' END
    WHEN provision_started_at IS NOT NULL THEN 'provisioning'
    ELSE 'reserved' END AS state
FROM mrnode_control.restore_request WHERE completed_at IS NULL AND emergency_promoted_at IS NULL;
REVOKE ALL ON mrnode_control.restore_pending_status FROM PUBLIC;
-- Grant SELECT on this view only to the independently configured read role.
