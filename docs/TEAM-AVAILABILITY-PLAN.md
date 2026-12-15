# Team Availability — design plan

Status: **design draft, not started**. [AI: Claude – requirements & mockups]; needs human review before any build work.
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

## Holidays data

- File `src/holidays/holidays-2027-2029.json` (under 150 KB). Record: `{ region, date, name, observed, estimated, source, verified }`.
- Generated offline by a developer-run script, for example the `date-holidays` npm package as a pinned dev dependency after licence review. Before each commit the output is checked by hand against official sources.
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
| Dashboard names and days | Only spaces the viewer can browse; others see totals |

Validate all input server-side: dates, ranges of at most 366 days, region allowlist, allocation 0–100, account ID format.
Review tier: the authorization checks are Tier 1 (access control). The manifest scopes and trigger are Tier 2.

## Storage (`@forge/kvs`)

| Key | Holds |
| --- | --- |
| `avail-person:{accountId}` | Region, working days, leave blocks `{start, end, startHalf, endHalf}`, `updatedAt` |
| `avail-team:{projectKey}` | Members `{accountId, allocationPct, from, to}`, baseline FTE |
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
   - Suggested column on the Sprints tab
   - Personal data reporting, privacy docs
2. **Release**:
   - Release heatmap
   - "Use availability" capacity-source setting
   - Availability summary in the Confluence export
3. **Dashboard**:
   - TRI Team Availability gadget
   - Release Filter support
   - Permission-checked drill-down
4. **Later**:
   - Velocity-per-person-day calibration
   - "My availability" self-service page
   - Holiday data for 2030 onwards

## Open decisions (recommended first)

| Decision | Recommended | Alternative |
| --- | --- | --- |
| US holidays | Federal only; company days added as overrides | All 50 states as regions |
| Who edits others' leave | Project admins, plus self-service | Anyone on the team |
| Holiday override scope | Site-wide per region, plus per-space custom days | Per space only |
| Capacity formula | Base Capacity × availability | Story points per person-day |
| Suggestion baseline | Record team FTE when Base Capacity is set | Current roster only |
| Names on the dashboard | Totals only, with drill-down for project members | Always show names |
| Leave retention | 18 months, then deleted | Life of the space |
| Editor audit trail | `updatedAt` only | Also `updatedBy` account ID (more personal data to report) |
