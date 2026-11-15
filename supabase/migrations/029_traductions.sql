-- ============================================================================
-- 029 : traductions du contenu, rangees une fois pour toutes
-- ----------------------------------------------------------------------------
-- Chaque texte ecrit par un voyageur ou genere par l'IA est traduit UNE seule
-- fois par l'analyseur (Claude Haiku), au moment ou il apparait, puis range
-- ici dans les deux langues. L'app lit ensuite cette table : plus aucun appel
-- a l'IA pour afficher un texte deja traduit, sur aucun appareil.
--
-- Confidentialite : la table n'est pas lisible directement. On ne retrouve une
-- traduction qu'en donnant l'empreinte (hash) du texte exact, donc seulement
-- pour un texte qu'on a deja sous les yeux. Seul l'analyseur (cle service)
-- ecrit dedans.
-- ============================================================================

create table if not exists public.translations (
  hash        text primary key,
  fr          text not null,
  en          text not null,
  created_at  timestamptz not null default now()
);

alter table public.translations enable row level security;
-- Aucune policy : ni lecture ni ecriture directe pour les comptes.

create or replace function public.get_translations(p_hashes text[])
returns table (hash text, fr text, en text)
language sql
stable
security definer
set search_path = public
as $$
  select t.hash, t.fr, t.en
  from public.translations t
  where auth.uid() is not null
    and t.hash = any (p_hashes[1:500])
$$;

revoke all on function public.get_translations(text[]) from public, anon;
grant execute on function public.get_translations(text[]) to authenticated;
