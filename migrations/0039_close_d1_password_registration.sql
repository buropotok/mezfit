-- Close registration on old Worker versions as soon as D1 applies the cutover.
-- Existing password credentials, replication and Telegram-linked inserts remain valid.
CREATE TRIGGER IF NOT EXISTS password_credentials_no_new_password_only_accounts
BEFORE INSERT ON password_credentials
WHEN NEW.app_user_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'PASSWORD_REGISTRATION_MOVED');
END;
