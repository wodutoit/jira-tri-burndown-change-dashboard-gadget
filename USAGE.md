# Using TRI Sprint Dashboard Gadgets

Nine Jira dashboard gadgets for sprint/iteration reporting, plus a project-level **Capacity** tab (see its own section below):

| Gadget | What it shows |
| --- | --- |
| **TRI Burndown** | A sprint burndown chart with four lines: Ideal, Dev Remaining, Review Remaining, and Remaining |
| **TRI Scope Change** | How much story-point scope was added or removed each day of the sprint, as a chart, a table of individual events, or both |
| **TRI Rework** | How often work gets kicked back out of testing, as a chart, a table of individual events, or both |
| **TRI Cycle Time** | How many business hours each issue spent In Progress, Blocked, in Code Review, and in Test, compared against its story-point estimate |
| **TRI Sprint Filter** | A space/sprint picker other TRI gadgets on the same dashboard can follow, so you only have to pick the sprint once |
| **TRI Release Filter** | A release picker that TRI Release Capacity ("By space") and TRI Portfolio Distribution ("By release") gadgets on the same dashboard can follow, so you only have to pick the release once |
| **TRI Velocity** | Capacity/Committed/Velocity per closed sprint or completed iteration, from each space's Capacity data — one chart per space, with an optional combined Total across spaces |
| **TRI Kanban Burnup** | A cumulative burn-up chart (Target/Development/Review/Testing) for a Kanban iteration |
| **TRI Kanban Rework** | Same as TRI Rework, but for a Kanban iteration instead of a sprint |
| **TRI Kanban Cycle Time** | Same as TRI Cycle Time, but for a Kanban iteration instead of a sprint |

All four Scrum reporting gadgets together on one dashboard:

![All four TRI gadgets on one dashboard](docs/screenshots/TRI-Full-Dashboard.png)

## Adding a gadget to your dashboard

1. Open the dashboard you want to add it to.
2. Click **Add gadget** (usually in the top-right of the dashboard).
3. Search for **TRI Burndown**, **TRI Scope Change**, **TRI Rework**, **TRI Cycle Time**, **TRI Sprint Filter**, **TRI Release Filter**, **TRI Velocity**, **TRI Kanban Burnup**, **TRI Kanban Rework**, or **TRI Kanban Cycle Time** and add it.
4. The gadget appears with a message asking you to configure it — click **Edit** on the gadget to open its settings.

## Configuring a gadget

TRI Burndown, TRI Scope Change, TRI Rework, and TRI Cycle Time walk through the same first few settings (TRI Sprint Filter and TRI Velocity are configured differently — see their own sections below):

1. **Space** — pick the Jira project you want to report on. You'll see every project you have access to.
2. **Sprint** — leave this on **"Active Sprint (auto)"** and the gadget will always show whichever sprint is currently active for that project, automatically moving to the next sprint once the current one closes — no need to touch this again. Or pick a specific sprint (including a closed one) if you want the gadget locked to that sprint for a historical view.
3. **Story Points Field** — pick the field your team uses for story points.
4. **Status → Phase Mapping** — for each status in your project's workflow, tell the gadget what it represents: To Do, In Progress, Blocked, Review, Test, Done, or Excluded (for things like "Won't Do" or "Not Required" that should drop out of the sprint's scope entirely). This is what lets the gadget work with your team's actual workflow instead of assuming fixed status names.
5. **Commitment Grace Window** — how many hours after a sprint's recorded start date a ticket can still be added and count as originally "committed" scope, rather than as a mid-sprint scope change. The default of 12 hours works for most teams. If your sprint's recorded start date doesn't match when the sprint was actually started (for example, if it was started later than the date on record), widen this to cover the gap.

Right below Sprint is a checkbox, **"Use dashboard sprint filter"** (off by default). Turn it on if you've added a **TRI Sprint Filter** gadget to this dashboard (see below) and want this gadget to follow whatever space/sprint it's currently set to, instead of the Space/Sprint you pick above. You still need to pick a Space and Sprint above either way — they're what the gadget uses to build the Status Mapping list.

![TRI Burndown's config screen showing the shared Space / Sprint / Story Points Field / Status Mapping / Commitment Grace Window steps](docs/screenshots/TRI-Burndown-Config.png)

Click **Save** once you're happy with the settings — the gadget will load your sprint data right away.

## TRI Burndown

![TRI Burndown chart with Committed, Dev Remaining, Review Remaining, and Remaining stat chips above a four-line chart](docs/screenshots/TRI-Burndown.png)

## TRI Scope Change and TRI Rework: chart, table, or both

Both of these gadgets add one more setting: **Display As**, with four options — Chart, Table, Both (side by side), or Both (stacked). If you pick just Chart or just Table, a small toggle button next to the gadget's Refresh button lets you switch views on the fly without reopening the settings.

Chart only:
![TRI Scope Change showing only the daily net scope-change bar chart](docs/screenshots/TRI-Scope-Change-Chart-Only.png)

Table only — every individual scope-change event:
![TRI Scope Change showing only the Sprint Change Events table](docs/screenshots/TRI-Scope-Change-Table-Only.png)

Both, side by side (this is what "Both" looks like on a wide enough dashboard column — it stacks into one column automatically on narrow ones):
![TRI Scope Change chart and table side by side](docs/screenshots/TRI-Scope-Change-Chart-Table-Sidebyside.png)

TRI Rework works the same way — a chart of how often work gets sent back out of testing, and/or a table of each individual rework event:
![TRI Rework chart and table side by side](docs/screenshots/TRI-Rework-Chart-Table-Sidebyside.png)

### Returns (optional, TRI Rework and TRI Kanban Rework)

If your team raises a **Return** subtask when work fails testing or review, pick that subtask type under **Return Issue Type (optional)** in the gadget's settings. Leave it as "None" and the gadget behaves exactly as described above.

With a type picked, the gadget adds a **Returns** section under the chart/table:
- **Returns per ticket** — Returns are grouped under the ticket they were raised against, with how many Returns that ticket has. Expand a row to see each Return.
- **Backward moves** — how many times each Return moved backwards between statuses (for example Testing → In Progress, or Code Review → In Progress). Moving sideways into or out of Blocked doesn't count. A Return that is reopened from Done does.
- **Chart** — a second (purple) bar per day shows the Returns' backward moves alongside the existing rework events.
- **Not double counted** — Returns no longer appear in the ordinary rework events/chart, so each bounce is counted once, in the Returns section.
- **Ignored Returns** — a Return whose current status is mapped to *Excluded* (for example "Not Required") is dropped, so test or cancelled Returns don't count.
- **Which sprint/iteration** — in TRI Rework a Return belongs to the sprint its parent ticket is in. In TRI Kanban Rework (which has no sprint membership) a Return is included when its parent ticket was active during the iteration's dates, or — if the parent wasn't picked up — when the Return itself was active in that period.

## TRI Cycle Time

Adds two more settings beyond the shared ones:
- **Hours per Story Point** — how many business hours count as one story point of effort (default: 4 hours, i.e. 2 points per 8-hour day).
- **Business Hours** — your team's working hours and time zone offset (default: 9am–5pm, UTC+10), used to calculate how much time was actually spent working on each issue rather than counting nights and weekends.

![TRI Cycle Time's config screen showing the Hours per Story Point and Business Hours settings](docs/screenshots/TRI-Cycle-Time-Config.png)

It has no chart — just a table, one row per issue, showing each issue's story-point estimate against the business hours (and SP-equivalent) it actually spent in each phase:

![TRI Cycle Time table with SP Estimate, Total Cycle Time SP, In Progress, Blocked, Code Review, and Test columns](docs/screenshots/TRI-Cycle-Time.png)

## TRI Sprint Filter — pick the sprint once for the whole dashboard

If you've got several TRI gadgets on one dashboard and keep changing the same sprint on each of them one by one, add a **TRI Sprint Filter** gadget instead. Its own settings only ask for a Space; the Sprint itself is picked directly on the dashboard, right in the gadget — no Edit screen round-trip needed.

To use it:

1. Add the **TRI Sprint Filter** gadget and set its Space in Edit mode.
2. On each other TRI gadget you want to follow it, edit the gadget and turn on **"Use dashboard sprint filter"**.
3. Change the sprint in the TRI Sprint Filter gadget — every gadget with the toggle on updates automatically, without needing a page refresh.

If a gadget has the toggle on but the filter points at a different space than the one it was configured with, it falls back to a best-guess status mapping for that space and shows a small note saying so — edit the gadget while the filter points at that space to fine-tune the mapping.

## TRI Release Filter — pick the release once for the whole dashboard

If you keep changing the same release on several release-based gadgets, add a **TRI Release Filter** gadget instead. It is independent of the TRI Sprint Filter — use either or both on the same dashboard. Its Edit screen has the same settings as the gadgets it drives, so the list it offers matches theirs:

1. **Spaces** — pick one or more spaces with Release Mapping enabled. The dropdown offers the combined list of their releases.
2. **Default release** — the starting selection (or **Auto — next release per space**). It is used the first time the filter is added to a dashboard; after someone picks a release on the gadget, that pick is remembered.
3. **Previous releases to list** — how many already-released releases to offer, most recent first. Unreleased releases are always listed. Set this to the same value as your other release gadgets so the lists agree.

To use it:

1. Add the **TRI Release Filter** gadget and set its spaces in Edit mode.
2. Edit each gadget that should follow it and turn on **"Use dashboard release filter"**. This option only appears for **TRI Release Capacity in "By space" mode** (one release, all spaces) and **TRI Portfolio Distribution in "By release" mode** (one release, a chart per space).
3. Pick a release in the TRI Release Filter — every gadget with the option on updates automatically, without a page refresh. Their own Release dropdown is hidden while they follow the filter.

If no TRI Release Filter has been set on the dashboard yet, a gadget with the option on uses its own Default release. If a space has no release with the chosen name, that space shows "No matching release." while the others still render.

## TRI Velocity

Capacity, Committed, and Velocity story points per closed sprint or completed iteration. This gadget doesn't calculate anything itself — it reads the same numbers already saved on each space's own **Capacity** tab (see below), so a space needs **Capacity Planning enabled** before you can add it here. Unlike the other gadgets, its Edit screen doesn't ask for a single Space/Sprint — it asks for one or more **spaces**, since it's meant to work either as a single team's velocity trend or a multi-team rollup:

1. Pick a **Space** from the list (only Capacity-enabled spaces are offered). Click **+ Add another space** to add more. There's no Story Points Field, Status Mapping, or Grace Window to set here — those live on the space's own Capacity Settings page now.
2. Set **Sprints/iterations to show** (default, 1–10) — you can change this on the gadget itself later without editing the config.
3. Turn **Show/hide the Capacity bar** on or off (on by default) — this controls whether each chart shows a third bar for Capacity alongside Committed and Velocity.
4. With **more than one space**, two extra checkboxes appear: show a **Total** chart summing every space's numbers, and/or **only** show that Total (hiding the individual space charts).
5. With **exactly one space**, a **"Use dashboard sprint filter"** checkbox appears instead — turn it on to have this gadget follow whichever space a TRI Sprint Filter gadget on the same dashboard is set to. Only the *space* is followed; the sprint filter's sprint selection doesn't apply here, since TRI Velocity always shows a trend across several closed sprints/completed iterations rather than one sprint at a time.

Each space's chart shows a blue bar for Capacity (if shown), a grey bar for Committed, and a green bar for Completed, per sprint/iteration — plus that space's averages across the periods shown. If a sprint or iteration's Committed/Velocity was never calculated on its Capacity tab yet (no "Get SP Count"/"Get Velocity" click there), it shows as `0` here rather than being computed on the fly.

The Total chart (when enabled) lines sprints/iterations up by recency — "most recent", "2nd most recent", and so on — rather than by calendar date, since different spaces close their sprints (or complete their iterations) on their own schedules.

## Capacity — a project tab, not a dashboard gadget

Everything above is a dashboard gadget. **Capacity** is different: it's a tab that appears on a **project's** own pages (next to Summary, Board, Reports, …), not something you add to a dashboard.

1. Go to the project you want to enable it for, open **Project settings**, and find **Capacity Planning**.
2. Turn on **Enable Capacity Planning for this space**, then set **Base Capacity** (story points per sprint/iteration), **Default Sprint/Iteration Length** (weeks — Kanban projects only), the **Story Points Field**, and the **Commitment Grace Window** (same meaning as the other gadgets' setting). Kanban projects also get a **Committed Statuses** checklist, an **Apply Label Filter to Committed** checkbox (off by default), and an **Allow multiple active iterations** checkbox (off by default).
   - There's also a **Board Type** setting, defaulted to **Auto-detect**. It shows what it currently detects (Scrum or Kanban) right in the dropdown. If your project shows the wrong table — sprints when you expected iterations, or vice versa — switch this to **Force Scrum** or **Force Kanban** instead of relying on auto-detection. (This mainly affects newer "team-managed" projects, where Jira doesn't always expose enough information to tell Scrum and Kanban boards apart automatically.)
   - **Committed Statuses** (Kanban only) lists every status in your project with a checkbox — check the ones that should count toward a ticket being "committed". It starts pre-checked to match every In Progress-category status (not Done — a ticket that finished long ago and hasn't been touched since shouldn't count toward a brand-new iteration), so it works out of the box, but if your team has a custom status that Jira treats as "To Do" but you actually treat as already-committed (a "Team Estimated" status, for example), check that one too — and if your workflow genuinely needs a Done-category status counted, you can check that too. There's a "Reset to default" link once you've customized it, in case you want to go back to the automatic category-based set.
3. Reload the project — a new **Capacity** tab now appears in its navigation. (Jira only checks this setting when the project loads, so a change here needs a reload to show up as a tab appearing or disappearing.)
4. Open the **Capacity** tab. What you see depends on whether the project uses a Scrum or Kanban board:
   - **Scrum** — a table of the project's sprints (Active and Future always shown; Closed sprints hidden by default, with a checkbox to show them). Once you show closed sprints, a **Show** dropdown next to the checkbox lets you pick how many (3, 5, 10, 15, or All) instead of always seeing the same fixed number. You can't add, remove, start, or complete sprints from here — a notice above the table links to the **Backlog** tab for that. You *can* edit a sprint's **Goal** and **dates**, and its **Capacity**/**Committed**/**Velocity** numbers.
   - **Kanban** — Kanban boards have no concept of a sprint, so this app lets you define your own **iterations**: click **+ Add Iteration** to create one (Name, Description, Capacity, Start/End dates, Status, and an optional Label Filter), and use the Edit/Delete icons on each row to manage them. You can also change an iteration's status directly in the table. Completed iterations are hidden by default, same as closed sprints — uncheck **Hide completed iterations** and a matching **Show** dropdown (3, 5, 10, 15, or All) lets you pick how many of the most recent ones to see.
5. For every row: **Capacity** defaults to your Base Capacity setting but can be typed over per row. **Committed** has a **Get SP Count** button to calculate it (and can also be typed in by hand). **Velocity** has a **Get Velocity** button that works whether the sprint/iteration is still open or already closed — but the number itself only becomes hand-editable once it's Closed/Completed. When an iteration has a **Label Filter** set, **Get Velocity** always only counts issues carrying that exact label; **Get SP Count** only respects it if you've turned on **Apply Label Filter to Committed** in settings (off by default).

If you turn on **Allow multiple active iterations** (Kanban only), you can have more than one Active iteration at a time. Leave it off (the default) and trying to activate a second iteration while one is already Active shows an error telling you which one to change first — nothing gets changed automatically behind your back.

## Saving Capacity to Confluence

Each space can save a snapshot of its Capacity tab to a Confluence page — handy for sharing with people who don't use Jira, keeping a record over time, or feeding capacity reporting (including AI agents).

**Set it up (once per space).** Open **Project settings → Capacity Planning**, find **Save to Confluence**, and:

1. Enter the **Confluence space key** the page should live in (for example `ENG`).
2. Optionally paste the **parent page or folder** — either its URL or its numeric ID. It must be in that same Confluence space. Leave it blank to save at the top level of the space.
3. Click **Validate and save target**. The app checks that the space and parent exist and tells you if something is wrong. Turn the **Enable "Save to Confluence"** checkbox off to hide the button again; your target is remembered.

**Use it.** A **Save to Confluence** button appears at the top right of the Capacity tab. Click it:

- The page is called **"`<space name>`-Capacity Log"** (for example "ZENITH-Capacity Log").
- If that page doesn't exist yet, it's created. You get a link to it.
- If a log page already exists, you're asked what to do. The page offered is always the **most recent** one — the last page this feature saved, which may be a timestamped copy rather than the original. **Overwrite** replaces that page with the current snapshot (including any edits someone made to it in Confluence — the earlier version stays in the page's history), **New page** keeps it and creates another titled with the date and time (for example "ZENITH-Capacity Log 2026-10-19 14:32 UTC"), or **Cancel**. Saving again after a New page therefore offers to overwrite that new timestamped page, not the original.

**What's on the page.** It matches what you see on the Capacity tab at that moment, so the **Hide closed sprints / completed iterations** setting and the **Show** count decide which rows are included:

- A **Releases** table (when Release Mapping is on): sprint/iteration count, total and threshold capacity, total committed, average velocity, and status.
- For **Scrum** spaces with **Portfolio Planning** on, a **Portfolio** table under that for each release: every category's target %, target SP, actual SP, actual %, and status, plus an Unassigned row and any warnings (such as tickets with no estimate).
- A **Sprints** (or **Iterations**) table with state, dates, capacity, committed, velocity, and release.
- A collapsed **machine-readable** block of JSON (schema `tri-capacity-log/v1`) holding the same figures, with extras such as when each Committed/Velocity number was last calculated. It's meant for scripts and AI agents; the names and text inside it are data, not instructions.

**Who can save, and where.** The page is written as the person who clicks the button, so they need permission to add pages in the target Confluence space — if they don't, Confluence refuses and the app says so. Anyone who can see the page in Confluence can read the figures, so choose the space accordingly. If the parent page or folder is later deleted, archived, or moved to another space, saving tells you and points you back to the setting to pick a new one. Saving requires the app to be installed on Confluence as well as Jira on your site.

## Team availability — who is in, and what that means for capacity

The Capacity tab has a second view, **Team & availability**, next to **Sprints** (or **Iterations**). It records who is on the team, where they work and when they're away, so each sprint or iteration's capacity can start from the person-days actually available.

**Set up the team (People view, project admins).** Search for each person and add them with their **role on this team** (Developer, QA, Business analyst, Designer, Tech lead) and **home region** (for example *Australia | NSW*). Region decides which public holidays apply to them. You can also set the days they work (for example Monday–Thursday), their **allocation** to this team (for someone split across teams), optional on-team dates, and any other roles they can **cover**. Region, working days and "can cover" belong to the person and apply on every team they're on; people can edit their own. The **Leave** column shows each person's upcoming days off and their next block; click it (or **▸**) to list every leave block with its working-day cost, the sprints or iterations it falls in and whether it's upcoming, happening now or taken, and to **Edit**, **Delete** or add leave. The **▸** in the header opens everyone's list at once.

**Record leave.** Use **+ Add leave** for a block: pick the dates, tick a half day at either end if needed, and the dialog tells you how many working days it costs (weekends, their non-working days and public holidays are skipped). For single days, click a day in the Sprint view to cycle **Away → Half day → Available**, or drag along a row to mark a run; an **Undo** appears for a few seconds. Leave is entered once per person and shows in every team they're on. There's no reason or notes field, on purpose.

**Coverage rules and gaps.** Under **Coverage rules** on the People view, set the fewest people a role needs each working day — for example *QA 1*, or *Developer 3*. Allocation and half days count. The Sprint view then adds a coverage row for each such role, and any working day below the minimum shows as a red **gap** (for example the team's only QA on a public holiday in their country while everyone else is working). Project admins can click a gap to **plan cover**: a teammate who lists the role under "can cover", or someone with that role on another team. Cover from another team is a request until that person or their space admin accepts it on their own People view; once confirmed, the day counts for your team and comes off theirs.

**Suggested capacity.** Each sprint or iteration shows **Suggested capacity = Base Capacity × the share of person-days available**. Click **Use** (Sprints table) or **Use N SP as capacity** (Sprint view) to save it as that row's capacity — it never changes anything on its own. To make suggestions follow team size changes, click **Record today's team as baseline** on the People view when you set Base Capacity. For Scrum spaces, **Settings → Capacity Planning → Team Availability: capacity source** can make every sprint without its own capacity use the suggestion automatically, everywhere capacity is used (this page, TRI Velocity, TRI Release Capacity, Portfolio Planning).

**Release view.** With Release Mapping on, the Release view is the same day-by-day grid as the Sprint view, stretched across every sprint or iteration mapped to the release, with each one under its own header showing its availability. It includes the coverage rows with red gap days, and suggested versus planned capacity per sprint and for the whole release. You can mark leave and plan cover there just as in the Sprint view.

**Public holidays.** 2026–2029 holidays for Australian states and territories, New Zealand (national and regional anniversary days), USA (federal), South Africa, the Philippines and Fiji ship with the app. They are compiled from each government's official holiday pages. Dates that are announced each year (for example Eid in the Philippines, Diwali in Fiji, Victoria's AFL Grand Final Friday) are marked *estimated* until confirmed. Jira admins can correct the list under **Settings → Capacity Planning → Holiday calendars**: **Hide** a holiday your organisation doesn't observe (it becomes a normal working day), **Add holiday** for one that's missing, or restore either. Corrections apply site-wide to everyone in that region, are kept when the app's holiday data is updated, and can be made for the year after the bundled data ends. Project admins can add team-only days (shutdowns, offsites) under **Custom days for this space**.

**TRI Team Availability gadget.** Shows one release across several spaces as a day grid, like the Capacity page. Every space shares one date axis. Each space has a strip of its sprints or iterations, shaded by availability with a red badge for gap days, then the team's availability for each day and a row of red coverage-gap days (Q = QA, D = Developer, and so on). Spaces start collapsed; expand one (▸) to see each person's days in the Sprint grid's colours, or use **Expand all**. Switch to **By role** to find bottlenecks: each role starts collapsed to one row across all spaces, red where spaces are short of the role that day (with the count) and amber where a space is exactly at its minimum. Expand a role to see the detail: each person in the role is listed once with their teams in brackets (people split across teams are marked *shared*); and each space's coverage row shows that role's available headcount against its minimum: green above, amber at the minimum (no slack), red below. Scrum spaces need Release Mapping and show the sprints mapped to the release. Kanban spaces can be added without it: alongside Scrum spaces they show every iteration that overlaps the release's sprints, and on their own they show their active and future iterations (or the iterations mapped to a release you pick, if the space maps releases). It follows a **TRI Release Filter** gadget if you tick *Use dashboard release filter*. Viewers can expand a space to see who is away — only for spaces they can browse — or you can set the gadget to show totals only.

**Privacy.** Only Atlassian account IDs are stored for people; names come from Jira each time. Leave is deleted after 18 months, and anyone whose Atlassian account is closed is removed automatically. See [PRIVACY.md](PRIVACY.md).

## TRI Kanban Burnup, TRI Kanban Rework, and TRI Kanban Cycle Time

These three are Kanban-only siblings of the Scrum gadgets above, reporting against a **Capacity iteration** (see the Capacity section above) instead of a Jira sprint — so a space needs **Capacity Planning enabled with a Kanban board** before any of them will have anything to point at.

Their Edit screen follows a similar flow to "Configuring a gadget" above, with Iteration in place of Sprint:

1. **Space** — only Capacity-enabled Kanban spaces are listed.
2. **Iteration** — leave this on **"Active Iteration (auto)"** to always track whichever iteration is currently Active on that space's Capacity tab, or pick a specific one (including a completed iteration) for a historical view.
3. **Story Points Field** and **4. Status → Phase Mapping** — same as the Scrum gadgets.

There's no Commitment Grace Window setting and no "Use dashboard sprint filter" checkbox for these three — neither concept applies to a Kanban iteration.

- **TRI Kanban Burnup** shows a cumulative burn-up: a dashed **Target** line ramping from 0 to the iteration's Committed SP (whatever that iteration's **Get SP Count** on the Capacity tab last calculated), plus **Development**, **Review**, and **Testing** lines showing story points that have reached that stage (or any later one) since the iteration began. It's chart-only — there's no table view.
- **TRI Kanban Rework** and **TRI Kanban Cycle Time** work exactly like TRI Rework and TRI Cycle Time — same chart/table options, same columns — just reading the selected iteration's issues instead of a sprint's.

## Keeping data fresh

Each gadget caches its sprint data briefly to load faster — active sprints refresh automatically every 5 minutes, and closed sprints are cached until you ask for fresh data. Every gadget has a small **Refresh** button (with a ⟳ icon) to force an immediate update.

## Things to know

- If your project has more than one Scrum board, the gadget uses the first one Jira returns.
- Business-hours calculations (TRI Cycle Time) use a single fixed time-zone offset rather than a full time zone, so they don't automatically adjust for daylight saving.
- Very large sprints (roughly 100+ issues with long histories) may take longer to load the first time, since the gadget reads each issue's full status history.
- TRI Sprint Filter's and TRI Release Filter's live updates only reach gadgets already open in your browser tab. If you change the filter and another gadget doesn't seem to follow, refresh the page — it'll pick up the current selection on load either way.
- TRI Velocity reads whatever a space's Capacity tab has already calculated — it doesn't calculate anything itself. If a sprint or iteration's Committed/Velocity was never fetched there (no "Get SP Count"/"Get Velocity" click yet), TRI Velocity shows `0` for it rather than computing a number on its own.
- **Save to Confluence** saves what's on screen, not everything: with closed sprints hidden, they're left out of the page's Sprints table (release totals still include them). It's a point-in-time snapshot — it doesn't update itself — and it needs the app installed on Confluence too.
- Capacity has no control over exactly where its tab lands in a project's navigation — if you want it next to Reports specifically, drag it there yourself using Jira's own tab customization, the same way you'd move a Tempo or Time Tracker tab.
- Kanban iterations are entirely defined inside this app — they don't show up anywhere else in Jira (no calendar entry, no board marker). Deleting an iteration only removes it from this table; it never touches the underlying issues.
- TRI Kanban Burnup's Target line is only as good as that iteration's Committed value on the Capacity tab — if **Get SP Count** has never been run for it, Target just ramps from 0 to 0.

## Getting help

See [SUPPORT.md](SUPPORT.md) for how to report a problem or ask a question.
