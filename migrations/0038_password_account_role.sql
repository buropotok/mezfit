CREATE TABLE password_account_role (
  user_id INTEGER PRIMARY KEY CHECK (user_id BETWEEN 4503599627370496 AND 9007199254740991)
    REFERENCES password_credentials(user_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('client', 'coach'))
) STRICT;
