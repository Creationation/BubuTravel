-- ============================================================================
-- 032 : l'assistant a plusieurs conversations sauvegardees par voyage
-- ----------------------------------------------------------------------------
-- assistant_conversations : une ligne par conversation (titre + resume tenu a
-- jour par l'assistant, pour garder des invites courtes meme apres des mois).
-- assistant_messages.conversation_id : a quelle conversation appartient le message.
-- Les messages restent du texte (quelques Ko) ; les photos partent dans BubuCloud
-- (Cloudflare R2), la colonne images ne garde que leurs cles « r2:... ».
-- Conversation privee : chacun la sienne, comme avant.
-- ============================================================================
create table if not exists public.assistant_conversations (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade default auth.uid(),
  title       text not null default '',
  summary     text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists assistant_conversations_idx on public.assistant_conversations (trip_id, user_id, updated_at desc);

alter table public.assistant_conversations enable row level security;

drop policy if exists "assistant: ses conversations" on public.assistant_conversations;
create policy "assistant: ses conversations"
  on public.assistant_conversations for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id and public.is_trip_member(trip_id));

alter table public.assistant_messages
  add column if not exists conversation_id uuid references public.assistant_conversations (id) on delete cascade;

create index if not exists assistant_messages_conversation_idx on public.assistant_messages (conversation_id, created_at);

-- Les anciens messages forment une premiere conversation par voyage et par personne
do $do$
declare r record; cid uuid;
begin
  for r in
    select trip_id, user_id, min(created_at) as first_at, max(created_at) as last_at
    from public.assistant_messages where conversation_id is null group by trip_id, user_id
  loop
    insert into public.assistant_conversations (trip_id, user_id, title, created_at, updated_at)
    values (r.trip_id, r.user_id, 'Première conversation', r.first_at, r.last_at)
    returning id into cid;
    update public.assistant_messages set conversation_id = cid
    where trip_id = r.trip_id and user_id = r.user_id and conversation_id is null;
  end loop;
end
$do$;

-- Filet de securite : une reponse ecrite sans conversation (ancien analyseur)
-- rejoint la conversation du dernier message du meme voyageur sur ce voyage
create or replace function public.assistant_message_conversation()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if new.conversation_id is null then
    select m.conversation_id into new.conversation_id
    from public.assistant_messages m
    where m.trip_id = new.trip_id and m.user_id = new.user_id and m.conversation_id is not null
    order by m.created_at desc limit 1;
  end if;
  return new;
end
$fn$;

drop trigger if exists assistant_message_conversation on public.assistant_messages;
create trigger assistant_message_conversation
  before insert on public.assistant_messages
  for each row execute function public.assistant_message_conversation();

notify pgrst, 'reload schema';
