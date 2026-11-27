-- UK address (structured) and UK phone validation for salons.
--
-- Replaces the free-text salons.address with line1/line2/city/postcode and adds
-- database-level format checks (the API validates and normalises first; these are the
-- backstop). Phone numbers are stored in E.164 (+44...). Constraints are NOT VALID so
-- any pre-existing development rows do not block the migration; new and updated rows
-- are always checked.

alter table public.salons
  add column address_line1 text,
  add column address_line2 text,
  add column city text,
  add column postcode text;

-- Keep whatever free text existed rather than losing it.
update public.salons set address_line1 = address where address is not null;
alter table public.salons drop column address;

alter table public.salons
  add constraint salons_postcode_format check (
    postcode is null or postcode ~ '^([A-Z]{1,2}[0-9][A-Z0-9]? [0-9][A-Z]{2}|GIR 0AA)$'
  ) not valid,
  add constraint salons_phone_uk_e164 check (
    phone is null or phone ~ '^\+44[0-9]{9,10}$'
  ) not valid;

grant update (address_line1, address_line2, city, postcode) on public.salons to authenticated;

-- Onboarding RPC with the structured address. Identity still comes from auth.uid().
drop function if exists public.create_salon_with_owner(text, text, text, text, jsonb, text);

create or replace function public.create_salon_with_owner(
  p_name text,
  p_category text,
  p_address_line1 text default null,
  p_address_line2 text default null,
  p_city text default null,
  p_postcode text default null,
  p_phone text default null,
  p_opening_hours jsonb default '{}'::jsonb,
  p_owner_name text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_salon uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from public.salon_members where user_id = v_user) then
    raise exception 'user already belongs to a salon' using errcode = '23505';
  end if;

  insert into public.salons (name, category, address_line1, address_line2, city, postcode, phone, opening_hours)
  values (p_name, p_category, p_address_line1, p_address_line2, p_city, p_postcode, p_phone,
          coalesce(p_opening_hours, '{}'::jsonb))
  returning id into v_salon;

  insert into public.salon_members (salon_id, user_id, role) values (v_salon, v_user, 'owner');
  insert into public.salon_settings (salon_id) values (v_salon);

  if p_owner_name is not null then
    update public.users set full_name = p_owner_name where id = v_user;
  end if;
  return v_salon;
end $$;

revoke execute on function public.create_salon_with_owner(text, text, text, text, text, text, text, jsonb, text)
  from public, anon;
grant execute on function public.create_salon_with_owner(text, text, text, text, text, text, text, jsonb, text)
  to authenticated;
