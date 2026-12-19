# 0003 — Counting object-store requests

**Status:** counting implemented; enforcement at admission is milestone 3.

## Context

Oracle's free tier allows 50,000 Object Storage requests a month. A daily cap on jobs does
not respect that on its own: 200 jobs a day at about 12 requests each is 72,000 a month.

## Decision

- The control plane is the store's only client, so a wrapper (`CountingStore`) counts every
  request per UTC day and month in the `usage` table. The count is taken before the request
  is sent: a request that fails still counted at the provider.
- Requests per job are reduced: files up to 32 MiB use one `put`; larger files use multipart
  with 32 MiB parts; **the worker downloads the whole object in one streamed request**
  (`GET /internal/v1/jobs/{id}/audio`) instead of one request per part, as first drafted.
- Budget: 1,300 requests a day (`config/limits.ts`). 1,300 × 31 = 40,300, which is 80% of
  the allowance, so meeting the daily budget guarantees the monthly one.

| Job | Requests |
|---|---|
| Up to 32 MiB | 3: put, get, delete |
| 95 MB | 7: create, 3 parts, commit, get, delete |

## Not yet done

Admission does not yet refuse jobs when the budget is spent (`storage_quota`). Until
milestone 3 the count is recorded but nothing acts on it. This matters only once a real
Oracle bucket is attached.
