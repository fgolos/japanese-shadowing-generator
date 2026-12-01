-- Disposable PostgreSQL metadata fixture; no Auth signups or object bytes.
begin;
set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
select * from public.accept_library_consent(array['private_episode_audio','source_text_and_images',
  'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics']);
do $$
declare
  episode constant text := '33333333-3333-4333-8333-333333333333';
  op uuid;
  base_switch uuid;
  first_switch uuid;
  rev text;
  expected text;
  prefix text;
  manifest text;
  transcript text;
  receipt record;
  first_manifest text;
  first_transcript text;
  grant_at timestamptz := (select accepted_at from public.library_consents where user_id=auth.uid());
  originals jsonb := (select jsonb_agg(jsonb_build_object('relativePath',name,'sha256',repeat('c',64),'size',80))
    from unnest(array['metadata.json','generation-result.json','sync.json','script.txt','settings.json',
                      'diagnostics.json','validation-meta.json']) name);
begin
  for i in 1..2 loop
    op := gen_random_uuid();
    rev := repeat(case when i=1 then 'a' else 'b' end,64);
    prefix := auth.uid()::text || '/' || episode || '/' || rev || '/';
    transcript := jsonb_build_object('lessonId',episode,'revision',rev,'status','ok','kind','real','hasSync',true,
      'episode','{"sections":[{"steps":[{"id":"a","text":"Synthetic"}]}]}'::jsonb,
      'sync','{"durationMs":1000,"instances":[{"sourceStepId":"a","startMs":0,"endMs":1000}]}'::jsonb)::text;
    manifest := jsonb_build_object('schemaVersion',1,'episodeId',episode,'packageRevision',rev,
      'packageSha256',repeat('c',64),'audioSha256',repeat('d',64),'audioSize',100,'title','Synthetic',
      'files',originals || jsonb_build_array(jsonb_build_object('relativePath','audio.mp3','sha256',repeat('d',64),'size',100),
        jsonb_build_object('relativePath','transcript.json','sha256',encode(sha256(convert_to(transcript,'UTF8')),'hex'),
        'size',octet_length(transcript))))::text;
    insert into storage.objects (bucket_id, name, metadata)
      select 'private-library', prefix || (f->>'relativePath'),jsonb_build_object('size',f->'size')
      from jsonb_array_elements(manifest::jsonb->'files') f
      union all select 'private-library',prefix || 'manifest.json',jsonb_build_object('size',octet_length(manifest));
    begin
      perform public.commit_library_operation(op,episode,rev,expected,manifest,null,grant_at);
      raise exception 'Missing transcript unexpectedly accepted';
    exception when check_violation then
      if sqlerrm <> 'LIBRARY_TRANSCRIPT_REQUIRED' then raise; end if;
    end;
    for attempt in 1..2 loop
      select * into strict receipt from public.commit_library_operation(op,episode,rev,expected,manifest,transcript,grant_at,false,base_switch);
      if receipt.operation_id is distinct from op or receipt.state is distinct from 'committed'
        or receipt.receipt_manifest_sha256 is distinct from encode(sha256(convert_to(manifest,'UTF8')),'hex') then
        raise exception 'Unexpected commit receipt';
      end if;
    end loop;
    begin
      insert into storage.objects(bucket_id,name,metadata) values ('private-library',prefix || 'study.json','{"size":12}');
      raise exception 'Committed inventory changed';
    exception when sqlstate '42501' then
      if sqlerrm <> 'LIBRARY_REVISION_SEALED' then raise; end if;
    end;
    if i = 1 then
      first_manifest := manifest;
      first_switch := op;
      first_transcript := transcript;
    end if;
    expected := rev;
    base_switch := op;
  end loop;
  op := gen_random_uuid();
  for attempt in 1..2 loop
    perform public.commit_library_operation(op,episode,repeat('a',64),rev,first_manifest,first_transcript,grant_at,true,base_switch);
  end loop;
  if (select count(*) from public.library_operations where episode_id=episode) <> 3
    or not exists (select from public.library_catalog where episode_id=episode and owner_id=auth.uid()
      and listener_visible and active_revision=repeat('a',64) and previous_revision=rev) then
    raise exception 'Rollback pointers or receipts inconsistent';
  end if;
  begin
    perform public.commit_library_operation(gen_random_uuid(),episode,rev,repeat('a',64),manifest,transcript,grant_at,false,first_switch);
    raise exception 'Stale operation accepted after rollback to its original base';
  exception when sqlstate 'PT409' then
    if sqlerrm <> 'LIBRARY_CATALOG_STALE' then raise; end if;
  end;
  perform public.revoke_library_consent(grant_at);
  perform public.accept_library_consent(array['private_episode_audio','source_text_and_images',
    'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics']);
  begin
    perform public.commit_library_operation(op,episode,repeat('a',64),rev,first_manifest,first_transcript,grant_at,true);
    raise exception 'Previous consent generation unexpectedly accepted';
  exception when insufficient_privilege then
    if sqlerrm <> 'LIBRARY_CONSENT_REQUIRED' then raise; end if;
  end;
  begin
    perform public.revoke_library_consent(grant_at);
    raise exception 'Stale revocation changed the new grant';
  exception when sqlstate 'PT409' then
    if sqlerrm <> 'LIBRARY_CONSENT_CHANGED' then raise; end if;
  end;
end $$;
-- Ordinary read under an unaffiliated subject (not a second identity).
set local request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
do $$
declare
  owner_prefix constant text := '11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333/';
  object_name text := owner_prefix || repeat('a',64) || '/audio.mp3';
begin
  if exists (select from public.library_catalog) or exists (select from public.library_revisions)
    or exists (select from public.library_transcripts) or exists (select from public.library_operations)
    or exists (select from storage.objects where bucket_id='private-library') then
    raise exception 'Unexpected visibility';
  end if;
  begin
    insert into storage.objects(bucket_id,name,metadata)
      values ('private-library',owner_prefix || repeat('f',64) || '/audio.mp3','{"size":100}');
    raise exception 'Unexpected storage insert';
  exception when insufficient_privilege then null;
  end;
  update storage.objects set metadata='{"size":1}' where bucket_id='private-library' and name=object_name;
  if found then raise exception 'Unexpected storage update'; end if;
  delete from storage.objects where bucket_id='private-library' and name=object_name;
  if found then raise exception 'Unexpected storage delete'; end if;
end $$;
rollback;
