-- Independent control DB. Pre-enrolled offline owner identity; neither
-- application password nor AGE private key lives here.
CREATE TABLE mrnode_control.owner_recovery_identity (
    installation_id uuid PRIMARY KEY REFERENCES mrnode_control.registry(installation_id),
    owner_id text NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
    key_fingerprint text NOT NULL CHECK(key_fingerprint ~ '^[a-f0-9]{64}$'),
    public_key text NOT NULL CHECK(length(public_key) BETWEEN 64 AND 256),
    generation integer NOT NULL CHECK(generation>0),
    active boolean NOT NULL DEFAULT true
);
CREATE TABLE mrnode_control.owner_recovery_challenge (
    challenge_id uuid PRIMARY KEY,
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    key_generation integer NOT NULL CHECK(key_generation>0),
    catalog_revision integer NOT NULL CHECK(catalog_revision>=0),
    purpose text NOT NULL CHECK(purpose IN ('inspect','stage-archive','prepare-isolated','quarantine-isolated')),
    receipt_id uuid,
    CHECK((purpose IN ('prepare-isolated','quarantine-isolated'))=(receipt_id IS NOT NULL)),
    nonce text NOT NULL UNIQUE CHECK(nonce ~ '^[a-f0-9]{64}$'),
    request_nonce text NOT NULL UNIQUE CHECK(request_nonce ~ '^[a-f0-9]{64}$'),
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);
CREATE INDEX owner_recovery_recent_challenges ON mrnode_control.owner_recovery_challenge(installation_id,issued_at);
REVOKE ALL ON mrnode_control.owner_recovery_identity,mrnode_control.owner_recovery_challenge FROM PUBLIC;
-- Provision/rotate identity separately with verified owner and offline key.
-- Independent recovery gateway can read identity and insert/consume challenges;
-- no ability to change key enrollment or activate production databases.
-- Identity rotation/revocation serializes with gateway challenge consume.
CREATE FUNCTION mrnode_control.fence_owner_recovery_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE install_id uuid;
BEGIN
    IF TG_OP='UPDATE' AND NEW.installation_id<>OLD.installation_id THEN
        RAISE EXCEPTION 'Offline owner installation is immutable';
    END IF;
    IF TG_OP='DELETE' THEN install_id:=OLD.installation_id; ELSE install_id:=NEW.installation_id; END IF;
    PERFORM 1 FROM mrnode_control.registry WHERE installation_id=install_id FOR UPDATE;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER fence_owner_recovery_identity_write
BEFORE INSERT OR UPDATE OR DELETE ON mrnode_control.owner_recovery_identity
FOR EACH ROW EXECUTE FUNCTION mrnode_control.fence_owner_recovery_identity();
