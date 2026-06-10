# Japanese Shadowing Generator

This repository currently contains Milestone 1: a fully local mock interactive prototype.

## Milestone 1 scope

- Static sample lesson only.
- No AI, no TTS, no backend, no database, no authentication, no cloud.
- No external runtime network calls.

## Run the prototype

From repository root:

1. Start a local static server.

Preferred command (primary):

```powershell
npx serve prototype
```

Fallback command (deprecated for media testing in this repository):

```powershell
python -m http.server 8080 --directory prototype
```

Python `http.server` is deprecated here for Milestone 1 media verification because in this setup it produced a non-usable seekable range (`0..0`) for the MP3.

2. Open the prototype in browser:

If using `npx serve` default port:

```text
http://localhost:3000
```

If using a different configured port, open that local URL instead.

## Local server requirement for audio testing

The local server must support HTTP byte-range requests (`Range` / `206 Partial Content`) for correct audio seeking and transcript click-to-seek behavior. Without byte-range support, MP3 seeking can fail even when synchronization logic is correct.

## Legacy URL example

If running a server on port 8080, use:

```text
http://localhost:8080
```

## Run automated tests

From repository root:

```powershell
node --test "prototype/tests/*.test.js"
```

Expected result: all tests pass.

## Optional browser test runner

After starting local server, open:

```text
http://localhost:8080/tests/test-runner.html
```

## Local validation commands used

Check local data consistency:

```powershell
node -e "const fs=require('fs'); const lesson=JSON.parse(fs.readFileSync('prototype/data/lesson.mock.json','utf8')); const sync=JSON.parse(fs.readFileSync('prototype/data/sync.mock.json','utf8')); const txt=fs.readFileSync('prototype/assets/downloads/lesson-script.txt','utf8').trim().split(/\r?\n/); const lessonTexts=lesson.segments.map(s=>s.text); const ids=new Set(lesson.segments.map(s=>s.id)); let ok=true; const errs=[]; if(lessonTexts.length!==txt.length){ok=false; errs.push('TXT line count differs from lesson segments');} for(let i=0;i<Math.min(lessonTexts.length,txt.length);i++){ if(lessonTexts[i]!==txt[i]){ok=false; errs.push('TXT mismatch at line '+(i+1)); break; }} for(const seg of sync.segments){ if(!ids.has(seg.id)){ok=false; errs.push('Sync id missing in lesson: '+seg.id);} } for(let i=1;i<sync.segments.length;i++){ const p=sync.segments[i-1], c=sync.segments[i]; if(c.startMs<p.endMs){ok=false; errs.push('Sync overlap at '+c.id); break;} } if(ok){console.log('Local data consistency checks passed');} else {console.log('FAILED'); errs.forEach(e=>console.log('- '+e)); process.exit(1);} "
```

Check for external endpoint/secret markers in prototype files:

```powershell
Get-ChildItem -Path prototype -Recurse -File | Select-String -Pattern 'https://|http://|apiKey|token|Authorization'
```

Expected result: no matches.
