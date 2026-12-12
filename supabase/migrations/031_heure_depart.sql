-- 031 : heure de depart de la maison le premier jour (compte a rebours a 00 a cette heure)
alter table public.trips add column if not exists start_time text;

notify pgrst, 'reload schema';
