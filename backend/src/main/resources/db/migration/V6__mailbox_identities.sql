-- Keep email UNIQUE for mailbox sign-in. A third-party address asserted by
-- Google is contact information only, never proof of mailbox ownership.
ALTER TABLE app_users
    ALTER COLUMN email DROP NOT NULL,
    ADD COLUMN google_email VARCHAR(254) UNIQUE;

-- Keep IDs, subjects, data and login addresses of all existing accounts.
UPDATE app_users SET google_email = email, email = NULL
WHERE google_sub IS NOT NULL AND email NOT LIKE '%@gmail.com';

ALTER TABLE app_users ADD CONSTRAINT account_email_present CHECK (
    (email IS NOT NULL AND google_email IS NULL AND (google_sub IS NULL OR email LIKE '%@gmail.com'))
    OR (email IS NULL AND google_email IS NOT NULL AND google_sub IS NOT NULL
        AND google_email NOT LIKE '%@gmail.com')
);
