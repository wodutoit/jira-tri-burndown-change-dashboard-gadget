#!/usr/bin/env node
// Generates src/holidays/holidays.json — the bundled public-holiday data used by
// Team Availability. Developer-run only (never at runtime): the app makes no
// outside calls for holidays. Run `npm run build-holidays`, then CHECK THE
// OUTPUT BY HAND against official sources before committing (see
// docs/TEAM-AVAILABILITY-PLAN.md, "Holidays data").
//
// Source: the date-holidays package (dev dependency, pinned). Its holiday data
// is licensed CC-BY-SA-4.0, so the generated file carries that licence and an
// attribution notice (src/holidays/NOTICE.md).
//
// Rules applied here:
//  - Only days that remove a working day are kept: type "public" everywhere,
//    plus type "optional" for the Philippines (its special non-working days
//    come through as "optional").
//  - Saturdays and Sundays are dropped — they never change availability (the
//    app's working-day patterns are Mon–Fri subsets). Weekday substitute days
//    are kept and flagged.
//  - Lunar/proclaimed holidays are flagged "estimated" until an admin confirms
//    them with an in-app override.
const fs = require('fs');
const path = require('path');
const Holidays = require('date-holidays');

const YEARS = [2027, 2028, 2029];
const DATA_VERSION = 'holidays-2027.1';

// region code -> [country, state|null, label]
const REGIONS = [
  ['AU-ACT', 'AU', 'ACT', 'Australia | ACT'],
  ['AU-NSW', 'AU', 'NSW', 'Australia | NSW'],
  ['AU-NT', 'AU', 'NT', 'Australia | NT'],
  ['AU-QLD', 'AU', 'QLD', 'Australia | QLD'],
  ['AU-SA', 'AU', 'SA', 'Australia | SA'],
  ['AU-TAS', 'AU', 'TAS', 'Australia | TAS'],
  ['AU-VIC', 'AU', 'VIC', 'Australia | VIC'],
  ['AU-WA', 'AU', 'WA', 'Australia | WA'],
  ['NZ', 'NZ', null, 'New Zealand | National only'],
  ['NZ-AUK', 'NZ', 'AUK', 'New Zealand | Auckland'],
  ['NZ-BOP', 'NZ', 'BOP', 'New Zealand | Bay of Plenty'],
  ['NZ-CAN', 'NZ', 'CAN', 'New Zealand | Canterbury'],
  ['NZ-CIT', 'NZ', 'CIT', 'New Zealand | Chatham Islands'],
  ['NZ-GIS', 'NZ', 'GIS', 'New Zealand | Gisborne'],
  ['NZ-HKB', 'NZ', 'HKB', "New Zealand | Hawke's Bay"],
  ['NZ-MBH', 'NZ', 'MBH', 'New Zealand | Marlborough'],
  ['NZ-MWT', 'NZ', 'MWT', 'New Zealand | Manawatū-Whanganui'],
  ['NZ-NSN', 'NZ', 'NSN', 'New Zealand | Nelson'],
  ['NZ-NTL', 'NZ', 'NTL', 'New Zealand | Northland'],
  ['NZ-OTA', 'NZ', 'OTA', 'New Zealand | Otago'],
  ['NZ-STL', 'NZ', 'STL', 'New Zealand | Southland'],
  ['NZ-TAS', 'NZ', 'TAS', 'New Zealand | Tasman'],
  ['NZ-TKI', 'NZ', 'TKI', 'New Zealand | Taranaki'],
  ['NZ-WKO', 'NZ', 'WKO', 'New Zealand | Waikato'],
  ['NZ-WGN', 'NZ', 'WGN', 'New Zealand | Wellington'],
  ['NZ-WTC', 'NZ', 'WTC', 'New Zealand | Westland'],
  ['US', 'US', null, 'USA | Federal'],
  ['ZA', 'ZA', null, 'South Africa'],
  ['PH', 'PH', null, 'Philippines'],
  ['FJ', 'FJ', null, 'Fiji'],
];

const ESTIMATED = /eid|ramadan|sacrifice|muhammad|mawlid|prophet|diwali|deepavali|islamic|hijri|isra|ashura/i;

function dow(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const days = {};
for (const [code, country, state, label] of REGIONS) {
  const hd = state ? new Holidays(country, state) : new Holidays(country);
  const keepTypes = country === 'PH' ? new Set(['public', 'optional']) : new Set(['public']);
  const seen = new Map();
  for (const year of YEARS) {
    for (const h of hd.getHolidays(year)) {
      if (!keepTypes.has(h.type)) continue;
      const date = String(h.date).slice(0, 10);
      const wd = dow(date);
      if (wd === 0 || wd === 6) continue;
      let flags = '';
      if (h.substitute) flags += 's';
      if (ESTIMATED.test(h.name)) flags += 'e';
      const prev = seen.get(date);
      // Two holidays on one date: keep both names, one entry.
      seen.set(date, prev ? [date, `${prev[1]} / ${h.name}`, prev[2] + flags] : [date, h.name, flags]);
    }
  }
  days[code] = [...seen.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(e => (e[2] ? e : [e[0], e[1]]));
  if (!days[code].length) console.warn(`No holidays generated for ${code} (${label})`);
}

const out = {
  version: DATA_VERSION,
  generatedAt: new Date().toISOString().slice(0, 10),
  years: YEARS,
  source: `date-holidays ${require('date-holidays/package.json').version} (holiday data CC-BY-SA-4.0)`,
  regions: REGIONS.map(([code, country, , label]) => ({ code, country, label })),
  // [date, name, flags?] — flags: s = substitute/observed day, e = estimated (awaiting proclamation)
  days,
};

const target = path.join(__dirname, '..', 'src', 'holidays', 'holidays.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(out) + '\n');
const count = Object.values(days).reduce((a, l) => a + l.length, 0);
console.log(`Wrote ${target}: ${REGIONS.length} regions, ${count} weekday holidays, ${fs.statSync(target).size} bytes.`);
