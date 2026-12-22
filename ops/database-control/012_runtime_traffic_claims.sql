-- Independent control DB. One traffic permit per already reserved launch.
-- Unknown delivery requires explicit reconciliation; never expiry/reissue.
CREATE TABLE mrnode_control.runtime_traffic_claim (
    claim_id uuid PRIMARY KEY REFERENCES mrnode_control.runtime_launch_claim(claim_id),
    reserved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON mrnode_control.runtime_traffic_claim FROM PUBLIC;
-- Independent operator SELECT/INSERT only. No application or browser access.
