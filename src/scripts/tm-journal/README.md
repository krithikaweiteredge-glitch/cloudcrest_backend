# Trade mark journal import (prototype)

Loads marks advertised in IP India's weekly Trade Marks Journal into the `trademarks`
table, which backs `GET /api/trademarks/search?q=<proposed name>[&class=<1-45>]`.

1. **Download** a class-range PDF from <https://search.ipindia.gov.in/IPOJournal/Journal/Trademark>
   (each file is a form POST of `FileName` to `/IPOJournal/Journal/ViewJournal`; no login or CAPTCHA).
2. **Parse** (needs Python + `pip install -r src/scripts/tm-journal/requirements.txt`):
   `python src/scripts/tm-journal/parse_journal.py <journal.pdf> uploads/trademarks/<issue>_<classes>`
   Writes `records.jsonl` and the mark pictures. Typed word marks come out as text; stylised
   and logo marks are pictures.
3. **Picture marks** (optional): stylised and logo marks are pictures, so their words are not
   in the data. Typed word marks are fully searchable; for a picture mark you can supply
   `{ "<applicationNo>": "words in the mark" }` by hand. There is no automatic reader. Registered
   and pending marks come from TradeMarx instead (below).
4. **Load**: `npm run tm:load -- uploads/trademarks/<dir>/records.jsonl --marks <marks.json>`
   (re-runnable). Apply `drizzle/0006_trademarks.sql` first.

Coverage is partial by nature: advertised marks from the issues loaded only. The search
response reports its coverage and carries the disclaimer; do not present a clean result as
"no trade mark conflict". Confirm IP India's terms for reusing journal data before launch.

## TradeMarx (registered marks and live status)

The journal only has advertised marks. For registered marks of any age and their status, the
search can also ask TradeMarx's free API (https://trademarx.in/developers):
`GET /api/trademarks/search?q=<name>&class=<1-45>&deep=1`. Without `deep=1` it uses the journal
data only, so as-you-type searches never spend the key's quota.

- Set `TRADEMARX_API_KEY` in `.env` (and in the Tower container settings for production).
  Without it the search silently stays journal-only.
- Free tier is 200 requests a day; a deep check uses up to 3, answers are cached 24h in memory
  (lost on restart), and the client stops 10 short of the limit.
- Their terms ask for a visible attribution link on the registered domain. Not added yet.
- It is a third party's mirror of the IP India register: its status field is often blank and it
  can lag. Treat it as a second opinion, never the only check.

## Well-known marks (red in every class)

IP India publishes a dated consolidated list of well-known marks (about 345 entries). The search checks
every name against it, ignoring the business class, because a well-known mark is protected in all classes.

1. Download the newest "List of Well-Known Trade Marks" PDF from
   <https://www.ipindia.gov.in/trade-marks-publications-list-of-well-known-trade-marks>.
2. `python src/scripts/tm-journal/parse_well_known.py <list.pdf> <as-of YYYY-MM-DD> uploads/trademarks/well_known.jsonl`
3. `npx tsx src/scripts/tm-journal/tm-load-well-known.ts uploads/trademarks/well_known.jsonl`
   (replaces the whole list). Add `--sql out.sql` to write the INSERTs instead, for a server without Python.

About 45% of the entries print the mark as a logo picture, so there is no name to read; for those the owner's
name is stored and a name that shares the owner's distinctive word gets an amber caution, never a red.

## Business activities and NIC codes

The home page asks what the company will mainly do (or its NIC code) and maps it to Nice classes. The
mapping is the `trademark_activities` table, seeded by `drizzle/0008_well_known_and_activities.sql` and
edited by an admin in the console (Trade mark classes). A typed NIC code picks the activity whose NIC
prefix matches longest. Public: `GET /api/trademarks/activities`; admin: `/api/trademarks/admin/activities`.

