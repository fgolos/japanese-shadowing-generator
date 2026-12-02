-- A revision switch is not an owner decision to publish a hidden episode.
-- Receipt replay does not update the catalog and is unaffected.
create function public.library_guard_hidden_switch()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  raise exception 'LIBRARY_CATALOG_STALE' using errcode = 'PT409';
end;
$$;
revoke all on function public.library_guard_hidden_switch() from public, anon, authenticated;

create trigger library_keep_hidden_on_switch
before update of active_revision, switch_id on public.library_catalog
for each row when (not old.listener_visible and
  (new.active_revision is distinct from old.active_revision or new.switch_id is distinct from old.switch_id))
execute function public.library_guard_hidden_switch();
