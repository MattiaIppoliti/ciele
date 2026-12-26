-- Starters of a Teammate: up to four short lines under its empty chat. Null
-- means none. Additive: the row's own policies cover the column.
alter table public.teammates add column if not exists starters jsonb
  constraint teammates_starters_check
  check (starters is null or (jsonb_typeof(starters) = 'array' and jsonb_array_length(starters) <= 4));
