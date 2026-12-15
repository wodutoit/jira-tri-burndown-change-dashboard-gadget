# Atlassian Marketplace app approval guidelines

Source: [developer.atlassian.com/platform/marketplace/app-approval-guidelines](https://developer.atlassian.com/platform/marketplace/app-approval-guidelines/) (fetched 2026-07-20 — re-check the live page periodically, Atlassian can update these).

This file exists so future changes to this app get checked against these guidelines before shipping, not after a rejected submission. Compliance status below reflects the last check on 2026-07-20; if you change scopes, add network calls, change how data is stored, or change branding/naming, re-verify the relevant section.

## Pre-submission (administrative, not code)

- Get the Privacy and Security tab approved (ticket)
- Complete partner verification (ticket)
- Resolve any pending security vulnerability tickets
- Accept the Marketplace Partner Agreement
- Register at least one contact with the Atlassian Developer Community

None of these are checkable from code — they're steps in the Developer Console / submission flow.

## UI and performance

- **Doesn't break the host Atlassian app UI.** ✅ All 9 gadgets render entirely inside their own Custom UI iframes; nothing touches Jira's surrounding UI. TRI Sprint Filter's cross-gadget updates use `@forge/bridge`'s in-page `events` API — this is a standard Custom UI bridge capability, not a workaround that reaches outside the iframe sandbox.
- **Doesn't degrade host app performance.** ⚠️ Mostly fine, but see the known pagination-cap limitation in `PROJECT-CONTEXT.md` — an unusually large sprint could be slow. TRI Velocity (2026-07-29 rework) no longer contributes to this at all — it reads pre-computed Capacity data (`@forge/kvs` reads only) instead of running its own issue+changelog fetch, so a multi-space config's cost is now just a handful of small Jira/kvs reads, not N issue-fetches. `getCapacityEnabledProjects` (used by its Edit screen) does fire one property-check request per project in the site (up to 100), but that's Edit-mode-only, not something a dashboard viewer ever triggers.

## Branding and naming

- **Doesn't infringe Atlassian trademarks.** ✅ checked 2026-07-20 — app icon is an original design (teal descending-bar-chart mark), no resemblance to Atlassian/Jira marks or colors.
- **Naming convention: "App X for Jira," not "Jira App X."** ⚠️ Individual gadget titles (TRI Burndown, TRI Scope Change, TRI Rework, TRI Cycle Time, TRI Sprint Filter, TRI Velocity, TRI Kanban Burnup, TRI Kanban Rework, TRI Kanban Cycle Time) don't include "Jira" at all, so they're already safe. **The overall Marketplace listing name is chosen separately in the Developer Console (not in `manifest.yml`) — apply this rule there too when it's picked.**
- **Logos/banners comply with brand guidelines.** ✅ per above, original design.

## Functionality and transparency

- **Performs as described.** ✅ each gadget's `manifest.yml` description matches its actual implemented behavior (verified against the code, not just the description text). TRI Sprint Filter's description was written and checked against `TriSprintFilterGadgetView.jsx`/`Edit.jsx` on 2026-07-27. TRI Velocity's description was rewritten and re-checked against `TriVelocityGadgetView.jsx`/`Edit.jsx` on 2026-07-29, after it was changed to read Capacity's saved data instead of computing its own (see `PROJECT-CONTEXT.md`) — the description now says "read from each space's Capacity Planning data" and "only spaces with Capacity Planning enabled can be added", both true of the current implementation. TRI Kanban Burnup/Rework/Cycle Time's descriptions (added 2026-07-31) were checked against their actual `getKanbanBurnupData`/`getKanbanReworkData`/`getKanbanCycleTimeData` resolvers and each say "Only spaces with Capacity Planning enabled (Kanban) can be added" — true, since their Edit screens call `getCapacityEnabledProjects({ boardTypeFilter: 'kanban' })`.
- **Third-party service disclosure.** N/A — the app requires no third-party account or service, only the installing Atlassian site itself. (Save to Confluence, added 2026-10-19, is opt-in per space and uses the same site's Confluence, which the app must also be installed on — it's Atlassian-to-Atlassian, not a third party. Confirmed working cross-product in production.)
- **No misleading freemium.** ✅ fully free, fully functional, no paywalled tiers, no external account required.

## Documentation and marketing

- **Listing references setup/usage documentation.** ✅ `USAGE.md` — written for end users, not developers. Link this from the listing, not `README.md` (that one's for people modifying the code).
- **Marketing assets (logo/banner/screenshots).** Logo: ✅ done (`static/gadgets/public/icons/app-icon-*.png`). Screenshots: ✅ done, 14 screenshots in `docs/screenshots/` covering the 4 reporting gadgets (including config screens and Chart/Table/Both display modes), embedded into `USAGE.md`. TRI Sprint Filter (added 2026-07-27), TRI Velocity (added 2026-07-28), and TRI Kanban Burnup/Rework/Cycle Time (added 2026-07-31) have no screenshots yet — worth adding before submission. The three Kanban gadgets also temporarily reuse existing gadgets' icon files as thumbnails (see `PROJECT-CONTEXT.md`) — dedicated icons for these three are a pre-submission task too, not just screenshots. Banner image: still not created as of 2026-07-20 — not required for a free listing, worth adding before submission for a stronger listing page.
- **Open source / license consistency.** ✅ repo is public; `LICENSE` is a genuine MIT license matching `"license": "MIT"` in `package.json`.

## Listing and pricing

- **Reasonable pricing.** N/A — free.
- **No advertisements for other products.** ✅ checked README/SUPPORT/PRIVACY/TERMS/USAGE — nothing promotes unrelated products.
- **No duplicate listing (cloud app duplicating an existing server/DC app).** N/A — Forge-only, no server/DC equivalent exists.
- **Valid company email for paid-via-Atlassian apps.** N/A — free.

## Security and authentication

- **No Basic Auth against Atlassian product REST APIs.** ✅ verified 2026-07-20 — `src/index.js` makes zero raw `fetch()` calls and has zero hardcoded URLs or `Authorization`/`Basic` headers anywhere in the codebase (backend or frontend). Every Jira call goes through Forge's `asUser().requestJira()`, which uses Forge's own OAuth-based platform auth. **Re-run this check (`grep -rn "Authorization\|Basic \|btoa\|apiToken" src/ static/gadgets/src/`) if anyone ever adds a raw HTTP call.**
- **Secure secrets storage.** ✅ N/A in the sense that the app holds no secrets at all — no API tokens, no OAuth client secrets in code. Forge handles all auth natively.
- **Security requirements per the security workflow.** Administrative (formal security review), not code-checkable — but the underlying posture is good: minimal scopes (`read:jira-work`, `read:issue:jira`, `read:project:jira`, `read:board-scope:jira-software`, `read:sprint:jira-software`, `read:issue-details:jira`, `read:jql:jira`, `storage:app`, `read:project.property:jira`, `write:project.property:jira`, `write:sprint:jira-software`, and — added 2026-10-19 for Save to Confluence — `read:space:confluence`, `read:page:confluence`, `write:page:confluence`, `read:folder:confluence`), no `permissions.external`/egress declared, no PII stored beyond issue keys/titles/story points/status names/timestamps (see `PRIVACY.md`; issue titles were added 2026-07-27 for the event-table Issue ID/Title columns — no new scope required, `summary` was already fetched but unused). TRI Sprint Filter (2026-07-27) also required no new scope — it only adds a new storage key (`dashboard-filter:*`, via `@forge/kvs`) and uses the `events` Custom UI bridge API, neither of which is scope-gated. (Also fixed same day: the app previously depended on `@forge/storage`, whose v2 API has no working `storage` export — every cache read/write had been silently failing since v1.0.0; switched to `@forge/kvs`, the currently-documented package, still under the same `storage:app` scope.) TRI Velocity (2026-07-28) also required no new scope — it's built entirely on the same `route`/`asUser().requestJira()` Agile REST API calls and `@forge/kvs` cache the other gadgets already use (`getSprintRawData`, board/sprint lookups), just called per configured space instead of once. **The Capacity tab infrastructure (2026-07-29) added `read:project.property:jira`/`write:project.property:jira`**, needed because `jira:projectPage`'s `displayConditions.entityPropertyEqualTo` can only gate visibility on a Jira **project entity property**, not on `@forge/kvs` data — so the on/off toggle (`TriCapacitySettingsPage.jsx`) writes a `tri-capacity-planning` project property via the platform REST API instead of kvs. **The Capacity page's real content (same day) added `write:sprint:jira-software`** — the app's first write to a content resource (not just metadata): the Scrum edit dialog's `POST /rest/agile/1.0/sprint/{id}` updates a sprint's Goal and dates only (never name, never state — no add/remove/start/complete capability at all, by design, see `PROJECT-CONTEXT.md`). Kanban's "iterations" are entirely app-invented and stored in `@forge/kvs` — no Jira write involved, no new scope needed for that half of the feature. **TRI Kanban Burnup/Rework/Cycle Time (2026-07-31) also required no new scope** — they read Kanban iterations and Jira issues exactly like the existing Kanban Capacity path, under scopes already granted (`read:jira-work`, `read:issue-details:jira`, `read:jql:jira`, `storage:app`); they're a `forge deploy`, not a scope-adding `forge install --upgrade`. **TRI Velocity's switch to reading Capacity data instead of computing its own (2026-07-29) also required no new scope** — `getCapacityEnabledProjects` reuses the existing `read:project.property:jira` scope (same property `getCapacityPlanningEnabled` already reads, just checked across every project instead of one) and `getVelocityData` reuses the existing Agile REST/`@forge/kvs` access other resolvers already have; it now reads *less* Jira issue data than before, since it no longer runs its own issue+changelog fetch at all.

### Team Availability (2026-12-15) — re-check before submission

- **New scopes:** `read:jira-user` (user picker, display names at read time, `mypermissions` checks) and `report:personal-data` (Atlassian personal data reporting). New `scheduledTrigger` (weekly). Re-consent needed (`forge install --upgrade`), deploy with `--approve MAJOR_VERSION_RULE`.
- **Personal data:** the first feature that stores personal data (account IDs + leave dates). Only account IDs are stored; profile data is fetched at read time; no leave reasons; 18-month retention; closed accounts erased via the weekly report. `PRIVACY.md` rewritten to say so — the old "no user-identifying information" statement now applies only to the issue cache.
- **No egress:** public holidays are bundled (`src/holidays/holidays.json`), not fetched. Still no `permissions.external`.
- **Licence:** the bundled holiday data is hand-compiled from official government sources (dates and holiday names only, no third-party dataset); sources and attribution are in `src/holidays/SOURCES.md`. Do not reintroduce a share-alike (CC BY-SA) holiday package — the date-holidays package was removed for that reason.
- **Listing:** TRI Team Availability needs a screenshot and a dedicated icon (it borrows `tri-velocity.svg`), and a USAGE.md section (added).

## Legal and community

- **Privacy Policy.** ✅ `PRIVACY.md`, live at `https://github.com/wodutoit/jira-tri-burndown-change-dashboard-gadget/blob/main/PRIVACY.md`.
- **Terms of Service.** ✅ `TERMS.md` — adopts Atlassian's standard Marketplace Terms of Use rather than a custom EULA (simpler for a solo/small publisher), live at `https://github.com/wodutoit/jira-tri-burndown-change-dashboard-gadget/blob/main/TERMS.md`.
- **Support contact.** ✅ `SUPPORT.md` → GitHub Issues, live at `https://github.com/wodutoit/jira-tri-burndown-change-dashboard-gadget/blob/main/SUPPORT.md`.
- Partner Agreement acceptance, community registration, other legal obligations: administrative, done during submission.

## Testing and integration

- **Third-party integration testing credentials.** N/A — no third-party integrations of any kind.

## If you change something later, re-check this section

| If you... | Re-check |
| --- | --- |
| Add a new manifest scope | Update `PRIVACY.md`'s data-access description, and re-verify "reasonable/minimal scopes" reasoning above |
| Add any `fetch()`/external URL call in `src/index.js` or the gadget frontend | Re-run the Basic Auth / secrets grep above; update `PRIVACY.md` if it changes what leaves Atlassian's platform |
| Change what's stored via `@forge/kvs` | Update `PRIVACY.md`'s "What the app stores" section |
| Rename the app or change its icon/branding | Re-check the trademark and "X for Jira" naming rule above |
| Add Confluence (or any other product) scopes/calls | Cross-product Forge calls work for this Marketplace-listed app (confirmed in production for Save to Confluence — see `PROJECT-CONTEXT.md`), but the app must be installed on the other product too; update `PRIVACY.md` and the "Third-party service disclosure" / "Security and authentication" notes above |
| Add a paid tier | This whole "Listing and pricing" section changes — billing/refund terms, valid company email, `TERMS.md` all need revisiting |
