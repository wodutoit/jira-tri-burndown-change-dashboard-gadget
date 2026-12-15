# Team Availability — design plan

Status: **design agreed, not started**. Decisions confirmed 2026-12-15 (see Decisions below). [AI: Claude – requirements & mockups]
Interactive mockups: [`team-availability-mockups.html`](team-availability-mockups.html) (download and open in a browser). It uses sample people and sample holiday dates.

Records who is on each team, where they work and when they're away, once per person. Each sprint or iteration's
capacity can then start from the person-days actually available, not a flat story-point figure.

## Decisions (proposed)

| Area | Decision |
| --- | --- |
| Where | New **Team & availability** sub-tab on the Capacity page, next to the existing table (renamed **Sprints**). Views: Sprint, Release, People. |
| Person record | One per Atlassian account ID, shared by every team the person is on: home region, working-day pattern, leave. Leave is entered once and shows in all their teams. |
| Team membership | Per space: account ID, allocation % (default 100), optional on-team from/to dates. |
| Region | Country + optional state/area, e.g. `Australia \| NSW`. Codes follow ISO 3166-2 (`AU-NSW`, `NZ-WGN`, `US`, `ZA`, `PH`, `FJ`). |
| Leave | Blocks (from–to) with optional half day at either end; single days and half days from the grid (click to cycle, drag to paint). Values are only "away" or "half day". **No reason, type or free text.** |
| Holidays | Bundled file for 2027–2029: Australia (8 states/territories), New Zealand (national + regional anniversary days), USA (federal), South Africa, Philippines, Fiji. Admins can add, hide or rename dates per region site-wide. Per-space custom days cover shutdowns and offsites. |
| Roles | Each member has a role **per team** (site list: Developer, QA, Business analyst, Designer, Tech lead; admins can add more). Each person can also list roles they "can cover". |
| Coverage | A space can set a minimum headcount per working day for **any** role (default: QA needs 1; the mockup also sets Developer ≥ 3). Headcount counts allocation % and half days. The sprint grid shows a coverage row per such role. A day is a **gap** when the role is below its minimum on a day the team is working. Roles with no minimum are never flagged. |
| Cover | Click a gap to pick cover: a teammate who can cover the role, or someone with that role on another team. Candidates show their availability that day, including leave and their own holidays. Cross-team cover is *proposed* until the coverer or their space admin confirms it; once confirmed it moves that day from their team to this one. |
| Capacity | Suggested = Base Capacity × availability. It's shown beside Capacity and never overwrites it; "Use" writes it as the row's override. A phase 2 setting can make it the default for rows with no override. |
| Dashboard | New gadget **TRI Team Availability**: one release across spaces on a shared date axis. It follows TRI Release Filter and matches releases by name. It shows totals only unless the viewer can browse the space. |

## Capacity formula

```
availability (display) = Σ (allocation × days available) ÷ Σ (allocation × working days)
suggested capacity     = Base Capacity × Σ (allocation × days available) ÷ (baseline FTE × sprint business days)
```

- **Working days** follow the person's pattern and on-team dates. Public holidays in their region and leave are subtracted. A half day counts as 0.5. A holiday on a day they don't work changes nothing.
- **Baseline FTE** (Σ allocation × working days ÷ 5) is recorded when Base Capacity is set. Without it, a leaver would drop out of the denominator and the suggestion would stay at Base. With it, leavers lower the suggestion and joiners raise it.
- Kanban iterations use their own dates the same way.
- All dates are date-only `YYYY-MM-DD` strings. Date maths reuses `getBusinessDays` / `addDaysToISODate`, never a round trip through local time and UTC (see bugs #2, #3 and #8 in `.claude/PROJECT-CONTEXT.md`).

## Roles and bottlenecks

Team-wide availability hides single points of failure. In the mockup, Apollo's only QA works from South Africa. In
Sprint 14 she has Human Rights Day, Good Friday and Family Day off while the US developer works, which gives three days
with no QA even though nobody took leave. Apollo also needs 3 developers a day. Over Easter, regional holidays plus
overlapping leave leave only 1–2.5 developers on four days. So:

- Summaries show availability **by role** and the number of **gap days**, and name the bottleneck role. The Sprints table gets a Gaps column.
- The Add leave dialog warns before saving if the leave would leave a role below its minimum.
- Release view and the dashboard gadget show gap days per role, per sprint and per space.
- Gaps don't change the suggested story points. They're a warning only (decided).
- Later (phase 4): compare test-phase story points, from the existing status → Test phase mapping, against QA person-days to show test load per QA day.

## Holidays data

- File `src/holidays/holidays-2027-2029.json` (under 150 KB). Record: `{ region, date, name, observed, estimated, source, verified }`.
- Compiled by hand from official government holiday pages (state/territory governments, employment.govt.nz, OPM, gov.za, the Philippine proclamation, fiji.gov.fj), with years not yet published following the statutory rules those pages state. No third-party holiday package or dataset: `date-holidays` was tried and removed because its data is CC BY-SA (share-alike). Sources are listed in `src/holidays/SOURCES.md`.
- **No runtime calls to an outside holiday service.** The listing keeps its "no data leaves Atlassian" claim.
- Not knowable in advance, so they're flagged `estimated` until confirmed and corrected through in-app overrides:
  - Philippines: Eid'l Fitr, Eid'l Adha, special non-working days.
  - Fiji: Diwali and the Prophet's Birthday.
  - AU/NZ: substitute and observed rules.

## Privacy and access (must-haves for phase 1)

This is the first feature that stores data about named people. No internal standard covers personal data stored by an
app feature, so this applies industry best practice: GDPR Art. 5 (minimisation, storage limitation), OWASP ASVS v4 V4/V8,
and Atlassian's Forge user-privacy guidelines.

- Store the **account ID only**. Names and avatars are looked up at read time.
- Forge storage only. Atlassian says entity/project properties must not hold personal data.
- Leave older than the retention period (default 18 months) is deleted automatically.
- **Personal data reporting**:
  - `report:personal-data` scope, plus a weekly `scheduledTrigger` that reports stored account IDs to `/app/report-accounts/`.
  - Up to 90 IDs per call. Honour `Cycle-Period` and `Retry-After`.
  - Erase all data for closed accounts.
  - Never store the placeholder ID `unknown`.
- `PRIVACY.md` currently says the app stores no user-identifying information. Rewrite it, and update `.claude/MARKETPLACE-APPROVAL-GUIDELINES.md`, before release.

| Action | Who (checked in the resolver, never only in the UI) |
| --- | --- |
| View roster and leave | Browse Projects on that space |
| Add/remove people, region, allocation | Project admins of that space |
| Add/edit leave | The person (identity from the resolver context, never from the client) or a project admin of any space they're on |
| Site-wide holiday corrections | Jira admins |
| Per-space custom days | Project admins of that space |
| Roles and role minimums | Project admins of that space |
| Plan cover | Project admins of the covered space. Cross-team cover needs the coverer or a project admin of their space to confirm. Candidates only from spaces the viewer can browse. |
| Dashboard names and days | Only spaces the viewer can browse; others see totals |

Validate all input server-side: dates, ranges of at most 366 days, region allowlist, allocation 0–100, account ID format.
Review tier: the authorization checks are Tier 1 (access control). The manifest scopes and trigger are Tier 2.

## Storage (`@forge/kvs`)

| Key | Holds |
| --- | --- |
| `avail-person:{accountId}` | Region, working days, "can cover" roles, leave blocks `{start, end, startHalf, endHalf}`, `updatedAt` |
| `avail-team:{projectKey}` | Members `{accountId, role, allocationPct, from, to}`, role minimums, baseline FTE |
| `avail-cover:{projectKey}` | Cover entries `{role, start, end, coverAccountId, fromProjectKey, status: proposed\|confirmed}` |
| `avail-roles` | Site role list |
| `avail-holiday-overrides:{region}` | Admin-added / hidden dates (site-wide) |
| `avail-custom-days:{projectKey}` | Non-working days for one space |
| `avail-pdr-state` | Personal-data-reporting progress, so an interrupted run resumes |

## Code and manifest

- New pure module `src/availability.js`, unit-tested like `src/portfolio.js`.
- One shared effective-capacity resolver (override → suggestion if enabled → base), used by TRI Velocity, Release Capacity, Portfolio and the Confluence export.
- `TriCapacityPage.jsx` gets a sub-tab bar for the first time. The holiday calendar goes on `TriCapacitySettingsPage.jsx`.
- Scopes:
  - A user-read scope: `read:jira-user`, or granular `read:user:jira` + `read:avatar:jira`. Confirm against the user-search endpoint used by the picker.
  - `report:personal-data`.
- Weekly `scheduledTrigger`. The phase 3 gadget module.
- Deploy: `forge deploy --approve MAJOR_VERSION_RULE`, then `forge install --upgrade` (new scopes need re-consent).

## Phases

1. **Foundation**:
   - People tab, regions, allocation
   - Leave grid and dialog
   - Holiday file and overrides
   - Sprint/iteration view
   - Roles, role minimums, gap detection, same-team cover
   - Suggested and Gaps columns on the Sprints tab
   - Personal data reporting, privacy docs
2. **Release**:
   - Release heatmap
   - Cross-team cover with confirmation
   - "Use availability" capacity-source setting
   - Availability summary in the Confluence export
3. **Dashboard**:
   - TRI Team Availability gadget
   - Release Filter support
   - Permission-checked drill-down
4. **Later**:
   - Velocity-per-person-day calibration
   - Test load per QA day
   - "My availability" self-service page
   - Holiday data for 2030 onwards

## Decisions (confirmed 2026-12-15)

Phase 1 uses the "Decided" option in every row. Alternatives are kept for reference.

| Decision | Decided | Not chosen |
| --- | --- | --- |
| US holidays | Federal only; company days added as overrides | All 50 states as regions |
| Who edits others' leave | Project admins, plus self-service | Anyone on the team |
| Holiday override scope | Site-wide per region, plus per-space custom days | Per space only |
| Capacity formula | Base Capacity × availability | Story points per person-day |
| Suggestion baseline | Record team FTE when Base Capacity is set | Current roster only |
| Bottleneck and suggested capacity | Warn only; suggestion stays Base × availability | Lower the suggestion by the scarcest role's availability |
| Cross-team cover | Proposed until the coverer or their space admin confirms | Saved straight away by the requesting admin |
| Where role lives | Per team membership, with "can cover" roles on the person | One role per person across all teams |
| Names on the dashboard | Totals only, with drill-down for project members | Always show names |
| Leave retention | 18 months, then deleted | Life of the space |
| Editor audit trail | `updatedAt` only | Also `updatedBy` account ID (more personal data to report) |
