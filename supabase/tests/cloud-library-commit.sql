-- Synthetic owner and storage metadata fixture, inside a rolled-back test transaction.
begin;
set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
select * from public.accept_library_consent(array['private_episode_audio','source_text_and_images',
  'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics']);
insert into storage.objects (bucket_id, name, metadata)
select 'private-library', auth.uid()::text || '/33333333-3333-4333-8333-333333333333/' || repeat('a',64) || '/' || file,
       jsonb_build_object('size', bytes)
from (values ('audio.mp3',100), ('manifest.json',50), ('transcript.json',25)) f(file,bytes);
do $$
declare
  op constant uuid := '44444444-4444-4444-8444-444444444444';
  episode constant text := '33333333-3333-4333-8333-333333333333';
  receipt record;
begin
  for attempt in 1..2 loop
    select * into strict receipt from public.commit_library_operation(op, episode, repeat('a',64), null,
      repeat('b',64), repeat('c',64), 175, repeat('d',64), 100, 'Synthetic SQL fixture');
    if receipt.operation_id is distinct from op or receipt.state is distinct from 'committed'
        or receipt.receipt_manifest_sha256 is distinct from repeat('b',64) then
      raise exception 'Unexpected commit receipt';
    end if;
  end loop;
  if (select count(*) from public.library_operations where operation_id=op) <> 1
      or not exists (select from public.library_catalog where episode_id=episode
          and owner_id=auth.uid() and listener_visible and active_revision=repeat('a',64)
          and previous_revision is null) then
    raise exception 'Expected one operation and one visible revision';
  end if;
end $$;
rollback;
