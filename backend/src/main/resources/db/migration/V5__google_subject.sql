-- Existing email accounts remain unlinked unless a verified Google sign-in
-- satisfies the explicit owner-linking policy.
ALTER TABLE app_users ADD COLUMN google_sub VARCHAR(255) UNIQUE;
ALTER TABLE app_users ADD CONSTRAINT google_subject_present
    CHECK (google_sub IS NULL OR google_sub <> '');
