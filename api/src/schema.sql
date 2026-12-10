-- Runs as the database owner on every boot; every statement is idempotent.
-- The API itself connects as askdocs_app, which row-level security applies to.

create extension if not exists vector;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash bytea primary key,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null
);

-- A document is the thing the user thinks of ("the lease"). Its content lives
-- in versions. active_version_id is the only thing search looks at: null means
-- nothing from this document can be used in an answer.
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  name text not null,
  active_version_id uuid,
  similar_to uuid references documents on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists documents_user on documents (user_id);

-- The original file is stored here, not on disk, so that deleting a document
-- is one transaction with nothing left to clean up afterwards.
create table if not exists versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null,
  user_id uuid not null,
  number int not null,
  filename text not null,
  kind text not null check (kind in ('pdf', 'docx', 'text')),
  size int not null,
  sha256 text not null,
  file bytea not null,
  status text not null default 'processing' check (status in ('processing', 'ready', 'failed')),
  progress int not null default 0,
  error text,
  warnings jsonb not null default '[]',
  page_count int,
  fingerprint int[],
  created_at timestamptz not null default now(),
  unique (document_id, number),
  unique (id, user_id),
  foreign key (document_id, user_id) references documents (id, user_id) on delete cascade
);

create table if not exists chunks (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null,
  user_id uuid not null,
  ordinal int not null,
  heading text,
  content text not null,
  -- [{ "start": offset into content, "page": page number }]
  pages jsonb not null,
  embedding vector(384) not null,
  tsv tsvector not null,
  foreign key (version_id, user_id) references versions (id, user_id) on delete cascade
);
-- No approximate vector index. Search is always within one user's chunks, where
-- an exact scan is fast and never drops a match the way a filtered ANN can.
create index if not exists chunks_version on chunks (version_id);
create index if not exists chunks_user on chunks (user_id);

create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists conversations_user on conversations (user_id);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  conversation_id uuid not null,
  user_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  body jsonb not null,
  created_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (conversation_id, user_id) references conversations (id, user_id) on delete cascade
);
create index if not exists messages_conversation on messages (conversation_id, seq);

-- Every document whose text the model saw while writing a message. Deleting a
-- document removes all of these answers; replacing one only dates the answers
-- that cited it.
create table if not exists message_sources (
  message_id uuid not null,
  user_id uuid not null,
  document_id uuid not null,
  version_id uuid not null,
  cited boolean not null,
  primary key (message_id, version_id),
  foreign key (message_id, user_id) references messages (id, user_id) on delete cascade
);
create index if not exists message_sources_document on message_sources (document_id);

-- Second lock on the door. Queries also filter by user, but if one ever
-- forgets to, Postgres returns nothing rather than somebody else's documents.
do $$
declare t text;
begin
  foreach t in array array['documents', 'versions', 'chunks', 'conversations', 'messages', 'message_sources'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format(
      'create policy own_rows on %I to askdocs_app
         using (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)
         with check (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)', t);
  end loop;
end $$;

grant usage on schema public to askdocs_app;
grant select, insert, update, delete on all tables in schema public to askdocs_app;
