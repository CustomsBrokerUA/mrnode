-- Independent operator registry only. A pre-write rollback needs explicit
-- owner reauthentication and independently observed closure. Neither an
-- emergency release nor a successful switch can use this old-operation grant.
CREATE TABLE mrnode_control.ordinary_rollback_approval (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    operation_id uuid NOT NULL,
    rollback_revision integer NOT NULL CHECK(rollback_revision>0),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    original_id text NOT NULL CHECK(length(original_id) BETWEEN 1 AND 128),
    target_id text NOT NULL CHECK(target_id<>original_id AND length(target_id) BETWEEN 1 AND 128),
    actor_id text NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 128),
    fences_checked_at timestamptz NOT NULL,
    approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
    CHECK(fences_checked_at<=approved_at AND fences_checked_at>approved_at-interval '60 seconds' AND expires_at>approved_at AND expires_at<=approved_at+interval '15 minutes 1 second'),
    PRIMARY KEY(installation_id,operation_id)
);
REVOKE ALL ON mrnode_control.ordinary_rollback_approval FROM PUBLIC;
-- SELECT to exact switch/bootstrap operators. A distinct independent approval
-- role may INSERT only, with SELECT registry/switch_step_claim and UPDATE(revision)
-- for row lock. No browser write, delete, replace, extend or reset.
