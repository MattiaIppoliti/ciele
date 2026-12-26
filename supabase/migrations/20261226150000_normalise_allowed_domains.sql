-- Allowed domains hold bare host names.
--
-- The Widget's origin check compares the host of the embedding page with each
-- entry of `assistants.allowed_domains`. The Publish form reduces what a
-- Member types to a host name, but `/api/v1`, the CLI and the MCP server
-- stored the value as sent, and so did the form before it normalised. An entry
-- such as `https://School.edu/portal` matched no website. That did no harm
-- while nothing enforced the list. The same release enforces it, so the entry
-- has to say what its author meant.
--
-- Every entry is reduced the way `allowedDomainHost` in
-- `packages/core/src/allowed-domains.ts` reduces it: the scheme, a `*.` prefix,
-- credentials, the path and the port are dropped and the rest is lower-cased.
-- Blank entries and duplicates go. An entry this cannot read as a host name
-- (a name that needs punycode, a port above 65535, a typing mistake) is left
-- exactly as it is: the application reads it again with the full parser, and
-- the Publish form names it the next time the list is saved. Nothing a Member
-- typed is discarded.
--
-- Publications are not touched. A Publication is an immutable snapshot, and
-- the Widget normalises the list it finds in one when it reads it.

update public.assistants a
set allowed_domains = n.domains
from (
  select a2.id,
         coalesce(array_agg(e.host order by e.first_ord) filter (where e.host is not null), '{}') as domains
  from public.assistants a2
  left join lateral (
    select k.host, min(k.ord) as first_ord
    from (
      select u.ord,
             case
               when x.host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' and x.host !~ '\.\.' then x.host
               else btrim(u.entry)
             end as host
      from unnest(a2.allowed_domains) with ordinality as u(entry, ord)
      cross join lateral (
        select lower(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(
                  regexp_replace(btrim(u.entry), '^[a-zA-Z][a-zA-Z0-9+.-]*://', ''),
                  '^\*\.', ''),
                '^[^/?#@]*@', ''),
              '[/?#].*$', ''),
            -- A port from 0 to 65535, or none. Any other number is not a port,
            -- so its colon stays and the entry is not read as a host name.
            ':0*(6553[0-5]|655[0-2][0-9]|65[0-4][0-9]{2}|6[0-4][0-9]{3}|[1-5][0-9]{4}|[0-9]{1,4})?$', '')
        ) as host
      ) x
      where btrim(u.entry) <> ''
    ) k
    group by k.host
  ) e on true
  where cardinality(a2.allowed_domains) > 0
  group by a2.id
) n
where n.id = a.id
  and n.domains is distinct from a.allowed_domains;
