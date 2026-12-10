-- Weekly follow-up for email leads (ticker/pulse capture): opt-out + last send.
alter table waitlist add column if not exists unsubscribed_at timestamptz; alter table waitlist add column if not exists last_digest_at timestamptz;
