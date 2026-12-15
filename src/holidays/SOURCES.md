# Holiday data sources

`holidays.json` is maintained by hand. The dates come from official government publications.
Where a year isn't published yet, they come from the statutory rule that the same source states.
No third-party holiday dataset or package is used.

The file holds dates and official holiday names only. No text, tables or datasets from these
sites are copied. The sources are listed so the data can be checked and attributed. NSW, QLD and
some other Australian government sites publish under CC BY 4.0, and this list is that
attribution.

Last compiled: 15 December 2026 (data version `holidays-2026.1`, covering 2026–2029).

## Rules for what goes in the file

- **Weekdays only.** Saturdays and Sundays never change availability, because working-day
  patterns are Mon–Fri subsets.
- **Whole working days only.**
  - Left out: part-day holidays such as the Christmas Eve and New Year's Eve evening holidays
    in NT, QLD and SA.
  - Left out: holidays limited to part of a state or region, such as show days, the Brisbane
    Ekka, Tasmanian regional days and South Canterbury.
  - Left out: public-service-only days such as Easter Tuesday in Tasmania.
  - Left out: bank holidays that aren't public holidays, such as the NSW and ACT August bank
    holiday.
- **Flags:**
  - `s` marks an additional, substitute or observed day for a holiday that falls on a weekend.
  - `e` marks a date that is not yet officially set (proclaimed, gazetted or lunar). Admins
    should confirm these when the government announces them.
- **Admin corrections.** Jira admins can add a missed holiday or hide one that isn't observed:
  go to Capacity settings, then Holiday calendars. Those overrides are stored per site and are
  never overwritten by a data update.

## Sources by region

| Region | Official source | Years published | Other years |
|---|---|---|---|
| Australia – ACT | act.gov.au, *Public holidays, school terms and daylight saving* | 2026–2029 | — |
| Australia – NSW | nsw.gov.au, *NSW public holidays* (CC BY 4.0) | 2026–2027 | 2028–29 from the Public Holidays Act 2010 rules stated on that page |
| Australia – NT | nt.gov.au, *NT public and regional holidays* | 2026–2028 | 2029 from the Public Holidays Act 1981 day rules |
| Australia – QLD | qld.gov.au, *Public holidays* (CC BY 4.0) | 2026–2029 | — |
| Australia – SA | safework.sa.gov.au, *Public holidays* (Public Holidays Act 2023) | 2026–2028 | 2029 from the rules on that page |
| Australia – TAS | worksafe.tas.gov.au, *Public holidays* (Statutory Holidays Act 2000) | 2026–2029 | — |
| Australia – VIC | business.vic.gov.au, *Victorian public holidays 2026*, *2027* and *2028* | 2026–2028 | 2029 from the same rules. The Friday before the AFL Grand Final is confirmed for 2026 (25 September) and `e` from 2027, because it depends on the AFL fixture. |
| Australia – WA | wa.gov.au, *Public holidays in Western Australia* (including the changes from 2028) | 2026–2029 | Show Day is `e` until it is proclaimed |
| New Zealand | employment.govt.nz, *Public holidays and anniversary dates*; Holidays Act 2003 Mondayisation rules; legislation.govt.nz, Te Kāhui o Matariki Public Holiday Act 2022 (Matariki schedule) | 2026–2027 | 2028–29 from the Act rules and the anniversary-day conventions on employment.govt.nz |
| USA (federal) | opm.gov, *Federal holidays* | 2027–2029 | 2026 from the same OPM observance rule (Saturday → Friday, Sunday → Monday) |
| South Africa | gov.za, *Public holidays*; Public Holidays Act 36 of 1994 (Sunday → Monday) | 2026–2027 | 2028–29 from the Act |
| Philippines | Proclamation No. 1006 (3 September 2025) for 2026, with Proclamations No. 1189 (Eid'l Fitr, 20 March 2026) and No. 1264 (Eid'l Adha, 27 May 2026); Proclamation No. 1427 (8 September 2026) for 2027 | 2026–2027 | 2028–29: regular holidays and special days fixed by law (RA 9492, RA 9256, RA 10966). Days proclaimed each year (Chinese New Year, All Souls' Day, Christmas Eve) are `e`. Eid'l Fitr and Eid'l Adha are `e` from 2027, because they are proclaimed separately on the NCMF's advice. |
| Fiji | fiji.gov.fj, *Public Holidays* (lists 2024–2027) | 2026–2027 | 2028–29 follow the pattern of the 2024–2027 lists:<br>• Ratu Sir Lala Sukuna Day falls on the last Friday in May.<br>• Girmit Day (14 May) moves to make a long weekend.<br>• Prophet Mohammed's Birthday is observed on a Monday near the Islamic date: a Tuesday date moves to the previous Monday, Wednesday to Sunday to the next Monday.<br>• Fiji Day moves from a Sunday to the Monday.<br>All of these are `e` except Fiji Day. **Diwali 2028 (17 Oct) and 2029 (5 Nov)** are unconfirmed estimates from the Hindu lunar calendar until Fiji gazettes them. |

New Zealand regional anniversary days are mapped as follows:
- Auckland's day applies to Northland, Auckland, Waikato, Bay of Plenty and Gisborne.
- Wellington's day applies to Wellington and Manawatū-Whanganui.
- Nelson's day applies to Nelson and Tasman.
- Canterbury uses Christchurch Show Day.

Councils set the local observance, so admins should hide or add days where their office differs.

Estimated Islamic dates (Philippine Eid'l Fitr and Eid'l Adha, and the Islamic date behind
Fiji's Prophet's Birthday) and Philippine Chinese New Year dates come from the JavaScript runtime's
built-in Umm al-Qura and Chinese calendars (`Intl`). Fiji then moves its date to a Monday, as
described above. All of them are flagged `e` because each government sets the actual day.

NSW note: the official NSW table lists an additional Anzac Day holiday on Monday 27 April 2026
and Monday 26 April 2027 (Anzac Day on a Saturday and a Sunday). The page's FAQ says Anzac Day is "always recognised and observed on the
25 April". The data follows the table. Confirm this against the Public Holidays Act 2010 during
review.

## Updating the data

1. Before the last covered year ends, add the next year by hand from the sources above, and
   extend `years`.
2. Replace `e` dates with officially announced ones as they are published.
3. Bump `version`.
4. Run `npm test`. The data checks in `src/availability.test.js` cover the format, weekdays only,
   ordering and a set of dates confirmed from the official pages.
