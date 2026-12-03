# Cloud library contract

The Windows app and iPhone listener use one owner-bound private cloud catalog.

## Startup

- Normal `npm run dev` and `npm run start` start the cloud library architecture without mode flags.
- A live run uses the prepared runtime root and the verified owner/project binding.
- Missing configuration, revoked consent, network failure or authentication failure does not fall back to local catalog records.
- Mock and evaluation runs use isolated roots and a mock backend; they use the same cloud-library contracts.

## Catalog and media

- The catalog source is `library_catalog`.
- The listener reads only `listener_visible` rows from that catalog.
- Audio and transcripts come from `private-library`, keyed by owner, episode and active revision.
- Local library records are not a second catalog source.

## Consent and operations

- New episodes enter the spool after explicit category consent and an owner binding.
- Pending operations survive restarts and support retry and reconciliation.
- Replacement and previous-revision restore use expected catalog pointers and immutable revisions.
- Revocation stops new transfers and leaves existing cloud data unchanged.

## Isolation

- The runtime root contains study context, spool, cache, consent and temporary state.
- Root validation rejects repository roots, old library roots and unsafe links.
- Authentication, RLS, Storage and the owner/project binding remain fail-closed.
