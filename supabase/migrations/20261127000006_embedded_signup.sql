-- Support for one-click "Embedded Signup" connections.
--
-- registration_pin_encrypted: when ClinicMate registers a number with the Cloud API it sets a
--   two-step-verification PIN. Meta needs that PIN again if the number is ever re-registered, so
--   it is kept (AES-256-GCM encrypted, like the access token). Like the token column it is NOT
--   granted to browser sessions (the column grants in migration 2 are an explicit allow-list).
-- connected_via: how the connection was made, for support and for the Settings screen.

alter table public.whatsapp_accounts
  add column registration_pin_encrypted text,
  add column connected_via text not null default 'manual'
    check (connected_via in ('manual', 'embedded_signup'));
