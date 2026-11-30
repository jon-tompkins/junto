-- StayDirect starter schema (Postgres / Supabase). Draft — see SPEC.md.
create extension if not exists postgis;
create extension if not exists btree_gist;
create extension if not exists vector;

create table owners (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  phone text,
  name text,
  stripe_account_id text,
  identity_status text not null default 'unverified'
    check (identity_status in ('unverified','pending','verified','rejected')),
  plan text not null default 'free' check (plan in ('free','direct_book','pro')),
  telegram_chat_id text,
  created_at timestamptz not null default now()
);

create table properties (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references owners(id) on delete cascade,
  slug text not null unique,
  title text not null,
  description text,
  summary_embedding vector(1024),
  geo geography(point, 4326) not null,
  address_private text,              -- never returned by guest tools
  locality text,                     -- public: city / region shown to guests
  bedrooms int, beds int, baths numeric(3,1),
  max_guests int not null,
  pets_allowed boolean not null default false,
  amenities jsonb not null default '[]'::jsonb,
  house_rules text,
  check_in_time time, check_out_time time,
  cancellation_policy text not null default 'moderate'
    check (cancellation_policy in ('flexible','moderate','strict')),
  permit_number text,
  instant_book boolean not null default false,
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified','pending','verified','rejected')),
  status text not null default 'draft' check (status in ('draft','live','paused')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index properties_geo_idx on properties using gist (geo);

create table property_photos (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  url text not null,
  caption text,
  sort int not null default 0
);

create table rate_rules (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  kind text not null check (kind in ('base','weekend','season')),
  start_date date, end_date date,    -- null for base
  nightly_cents int not null,
  min_nights int not null default 1
);

create table fees (
  property_id uuid primary key references properties(id) on delete cascade,
  cleaning_cents int not null default 0,
  extra_guest_cents int not null default 0,
  extra_guest_after int,
  deposit_cents int not null default 0,
  tax_rate numeric(5,4) not null default 0
);

create table calendar_sources (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  channel text not null,             -- airbnb, vrbo, booking, other
  ical_url text not null,
  last_synced_at timestamptz,
  last_error text
);

create table guests (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  phone text,
  name text,
  created_at timestamptz not null default now()
);

create table quotes (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  check_in date not null,
  check_out date not null,
  guests int not null,
  line_items jsonb not null,         -- [{label, amount_cents}]
  total_cents int not null,
  currency text not null default 'usd',
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (check_out > check_in)
);

create table bookings (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references quotes(id),
  property_id uuid not null references properties(id),
  guest_id uuid references guests(id),
  check_in date not null,
  check_out date not null,
  status text not null default 'held'
    check (status in ('held','requested','confirmed','declined','expired','cancelled','completed')),
  stripe_payment_intent_id text,
  stripe_deposit_intent_id text,
  agreement_url text,
  hold_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Single source of truth for occupancy. Overlaps are impossible by construction.
create table availability_blocks (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  during daterange not null,         -- [check_in, check_out)
  source text not null check (source in ('ical','booking','hold','manual')),
  booking_id uuid references bookings(id) on delete cascade,
  calendar_source_id uuid references calendar_sources(id) on delete cascade,
  external_uid text,
  exclude using gist (property_id with =, during with &&)
);

create table inquiries (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  guest_email text not null,
  body text not null,
  reply text,
  status text not null default 'open' check (status in ('open','replied','closed')),
  via_agent text,                    -- MCP client name, if any
  created_at timestamptz not null default now()
);

create table agent_events (
  id bigint generated always as identity primary key,
  tool text not null,
  property_id uuid references properties(id) on delete set null,
  client_name text,
  created_at timestamptz not null default now()
);
