-- Default corner names (Alton, Nov 2026): every corner carries real
-- bilingual text instead of blanks — "Corner N" / "Esquina N". New corners
-- get this at creation (app code); this backfills the blanks already in
-- the database. Existing wording is never overwritten: each side fills
-- only where it is empty.
update public.corners
set name = jsonb_build_object(
  'en', coalesce(nullif(btrim(name->>'en'), ''), 'Corner ' || n),
  'es', coalesce(nullif(btrim(name->>'es'), ''), 'Esquina ' || n)
)
where coalesce(btrim(name->>'en'), '') = ''
   or coalesce(btrim(name->>'es'), '') = '';

-- Lock every corner under FM 1504 Wills Point TX (master + its lots), per
-- Alton — the geometry is the surveyor's CAD plat (guardrail #2). The
-- guard_corner_update trigger writes a corner_locked audit row for each.
-- No-op on databases without the property (local/CI).
update public.corners c
set locked = true
from public.properties p
where c.property_id = p.id
  and not c.locked
  and (
    p.slug = 'fm-1504-wills-point-tx'
    or p.parent_id = (select id from public.properties where slug = 'fm-1504-wills-point-tx')
  );
