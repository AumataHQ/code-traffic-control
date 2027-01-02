# Provider usage records: batch v1 storage contract

**Tower first.** Today no parser, pricing or sender activates these provider records. The tower accepts and stores them before any sender emits them, so deploy the tower with this change before updating senders. This document describes only storage; it does not promise that a provider will be priced, split or shown. The current CLI summary (`usage-summary.js`) omits all four new apps until their attribution, labels and pools are implemented; Claude/Codex summaries remain unchanged. All examples are synthetic.

## Batch v1 on the wire

An existing batch remains `{v: 1, batch, sent, rows, bars}` with the existing validation. The optional extension adds new app names and provider bar fields only; no schema version bump, new endpoint or financial wire field is introduced. Amounts belong to the local meter, not the wire.

### Request rows (`rows[]`)

Existing fields and validation are unchanged: `k` 32 hex, `at` whole ms, `source: "log"`, `tank` 20 lowercase hex or `unsure: true` with `tank: "unassigned:<app>"`, bounded whole `input`, `cached`, `write5`, `write1`, `output` (0..1e9 each), and `model`/`effort`/`speed` validated as before. `unsure` must be boolean when present. For the four new providers, `cached` must be present as a whole number; an unsplit count must send explicit `cached: 0` (never omit `cached`).

- `app` accepts `claude`, `codex`, `muse`, `cursor`, `grok`, `antigravity`.
- `input` is uncached/unsplit input, `cached` is cache reads, and `output` includes reasoning (do not add reasoning again). `write5` and `write1` are unchanged. For Muse, preserve the exact served model variant in `model` when evidenced (for example `muse-wonder-1.0-contributor`); this is a normal model identifier, not a raw account identity.
- **Unsplit input:** if a provider cannot separate cached from uncached input, send the combined count in `input` with explicit `cached: 0`; omitting `cached` is invalid. The schema cannot distinguish a combined unsplit input from a genuinely observed `cached: 0`; consumers must not claim that `cached: 0` proves no cache. Do not invent split counts.
- Optional `reasoning`: whole number 0..1e9 for any of the four new providers (`muse`, `cursor`, `grok`, `antigravity`), never greater than `output`. It is part of `output`, stored per request only when present and valid. Omit it when unknown; do not send strings, booleans, negatives or floats. Claude and Codex requests reject `reasoning`.
- Optional `costUsdTicks`: strictly local-only. It is not accepted from senders or on the wire (an entry carrying that property is counted as `bad`); pricing may derive it locally later.
- No proof of account: set `unsure: true` and `tank: "unassigned:<app>"`. Otherwise `tank` is a 20-lowercase-hex pseudonymous value unique to the account; never a real email, account ID or username.

Retries and corrections use the same `k`: a duplicate is not summed twice. A longer corrected row (larger `output`) replaces counts, time and machine together; a shorter row never overwrites it. A short copy may resolve an unknown account. Reattribution to another account replaces the prior group. Reasoning is kept only for the stored row: a longer correction that omits `reasoning` clears old detail, while a same-output account correction that omits it preserves the existing reasoning; a shorter copy never overwrites a row; a longer correction that supplies `reasoning` writes the supplied value; reattribution does not carry another account's detail unless supplied. The writer consults old detail only when preserving an older longer or same-output new-provider path; replacement/deletion relies on `ON DELETE CASCADE`, so ordinary old-provider writes add no detail lookup or delete. Deleting/pruning a request removes its detail through the foreign-key cascade, so no stale reasoning remains. Existing `usage.db` `user_version` and the positional `request` insert contract are unchanged; existing rows and backups continue to work.

Durable detail lives in the additive `request_detail(k, reasoning)` table, keyed by request `k`, with `ON DELETE CASCADE`. `request` keeps its original positional insert contract and `total` keeps aggregating existing token counts only.

### Bars (`bars[]`)

Existing Claude, Codex and Antigravity bars keep their prior fields and limits. Existing aggregate limits stay separate; these new provider parts are not aggregates.

New `app` values accepted for bars are `muse` and `cursor` (not `grok`). For these new bars, `part`, `name` and `scoped` must match exactly one row of this fixed table (no free-form names or mismatched labels). The five new pool parts are reserved for their correct app: Claude, Codex and Antigravity bars claiming a new pool part are rejected even with the matching new label and scope; legacy real parts remain valid:

| app | part | required `name` | required `scoped` |
|---|---|---|---|
| `muse` | `muse:session` | `"Session"` | `false` |
| `muse` | `muse:weekly` | `"Weekly"` | `false` |
| `cursor` | `cursor:autoPercentUsed` | `"Cursor Models"` | `true` |
| `cursor` | `cursor:apiPercentUsed` | `"Other Models"` | `true` |
| `cursor` | `cursor:totalPercentUsed` | `"Overall"` | `false` |


`mins` is the actual window in minutes (positive whole number), `left` is fractional percent remaining from 0 to 100 (not rounded), `read` is the provider check time (`checkedAt`) in whole milliseconds, `seen` is the observation time (`observedAt`, whole ms or `null`), and `resets` is whole ms or `null`. Cursor's two per-model-pool parts are scoped; `cursor:totalPercentUsed` is unscoped. Do not send free-form account or plan names in `name`. `tank` is a 20-lowercase-hex pseudonymous account key, unique per account across providers and never a real identity. `unsure` must be omitted or `false`; new bars cannot be unassigned. `plan` is optional and validated as before. Existing aggregate bars (for example `weekly_all`) remain separate and are not merged into these parts.

The batch response keeps the existing `{ok: true, batch}` (plus `bad` count when invalid entries were dropped). Valid future `at`/`read`/`seen` entries trigger the existing `{ok: false, reason: 'clock'}` retry behavior; invalid fields are counted in `bad` and do not become rows. The normal batch size limit remains 1,000 rows and 1,000 bars.

## Local-only cost

`costUsdTicks` is a local representation for future pricing, not an accepted wire field. Tiny ticks avoid floating money; the wire contract contains no financial ticks. Pricing and display changes are intentionally out of scope for this storage change.

## Compatibility and limits

The new app names and optional `reasoning` are additive to batch v1. Claude/Codex request rules, Claude/Codex/Antigravity bar rules, sender/collector behavior, `usage.db` `user_version`, and all existing `request` columns and positional inserts remain unchanged. `request_detail` is strict, keyed by `k`, bounded to 0..1e9 and cascades on request deletion. The `total` table continues to aggregate the existing five token counters only; `reasoning` is not added to `total`. No new parser, pricing, installer or dashboard behavior is activated here; the CLI summary intentionally filters to Claude and Codex only.
