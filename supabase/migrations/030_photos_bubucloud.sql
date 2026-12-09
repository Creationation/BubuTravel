-- ============================================================================
-- 030 : photos des tickets rangees dans BubuCloud (Cloudflare R2), pas dans Supabase
-- ----------------------------------------------------------------------------
-- BuBuTravel ne garde que la reference : cle R2 de l'original, cle de la miniature,
-- id de la ligne `files` BubuCloud, nom et dimensions. Les octets sont chez Cloudflare,
-- dans le dossier commun "BuBuTravel" de BubuCloud (fonction bubutravel-bridge).
-- Rien ne change pour les droits : la ligne de depense suit deja la RLS du voyage a deux.
-- ============================================================================
alter table public.expenses add column if not exists photos jsonb not null default '[]'::jsonb;

notify pgrst, 'reload schema';
