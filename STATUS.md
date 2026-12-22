# CoachPulse — Build Status

**Branch:** `claude/admiring-feynman-7q6z6k` · **Last updated:** 2026-12-22

This branch brings two lines of work together, and they went different ways.

- **origin/main** turned Phase 1 into a server ready to launch in the Gulf:
  settings, two-step sign-in, password reset by email, devices, rate limits,
  plan state, a worker, locations and a price list, onboarding and VAT
  fields, account deletion with a 30-day purge, privacy and terms pages,
  launch hardening and Docker. Its app grew a design system of its own (lime
  on charcoal, a desk sidebar, English and Arabic) on Expo SDK 57.
- **v2** (this branch) rebuilt the app in the iOS 27 idiom and added the
  coaching half: calendar booking, the programme builder, logger v2. It
  changed only a handful of server files, for the sync operations those
  screens need.

The merge takes **main's server whole and keeps the v2 app**. Honestly, that
leaves:

- **A server that is the union of both, and green.** Every main feature plus
  v2's five sync operations, the programme structure on pull and signup's
  session types. All Go test functions pass, unit and integration, the
  integration suite as the NOBYPASSRLS app role on a freshly migrated
  database.
- **An app that is the v2 redesign without main's app features.** Main's
  screens were built on its design system and could not come across. Their
  server endpoints are all here; apart from onboarding (now rebuilt, see
  "First-run onboarding" below), settings and account security (rebuilt,
  see "Settings and account" below) and the price list (rebuilt, see "The
  business side" below) and Arabic (see "Arabic and right to left" below) the
  app does not call them yet: locations and the recorded demo. Only
  main's logic modules came across, so those screens can be rebuilt on them
  in the iOS 27 idiom: `src/i18n/*` (English and Arabic dictionaries,
  plurals, formatting), `src/db/forget.ts`, `src/api/{schema.d,conformance,describe,account}.ts`,
  `src/features/{plan,catalog,devices,working-hours}.ts`, the API client's
  refresh-cookie transport, MFA, password reset and logout calls,
  `app.config.ts`, `eas.json` and the icons (re-rendered in the system blue).
- **The store blockers are closed in the app.** It deletes accounts, links
  the privacy policy and terms, and resets a forgotten password.
  [LAUNCH.md](LAUNCH.md) lists what is left before a submission.

| | |
|---|---|
| Server tests | 397 test functions, unit and integration, green (the live S3 test skips without a store) |
| Client tests | 534 offline (all of them again in New York and Dubai), plus 18 against a live server |
| Production Go | ~31,500 lines |
| Test Go | ~18,100 lines |
| Migrations | 30, each verified to roll back and reapply |
| Tables | 49, every one under forced row-level security |
| Client routes | 64, on Expo SDK 54 |

### What the merge leaves open

Each of these is scheduled; none is new, but the merge makes them matter.

1. ~~**A lapsed trial stops sync, silently.**~~ Fixed: one plan with no
   caps or gating, and the read-only lock is behind `PLAN_ENFORCEMENT`, off
   by default until the plan can be bought in the app (see "Single plan"
   below).
2. ~~**The app still formats every currency with two decimals.**~~ Fixed:
   money is in each currency's precision on the device too (see "App data
   correctness" below).
3. ~~**Device schema changes are bare `ALTER`s.**~~ Fixed: versioned device
   migrations, and the upgrade that adds `structure` re-pulls programmes.
4. ~~**The device ignores what it has no table for.**~~ Fixed: `settings`,
   `locations`, `package_offers` and `sessions.location_id` have tables and
   columns, and are re-pulled from the start once.
5. **`session.book` from the device carries no location.** The server
   accepts `location_id` on the REST route; the sync operation does not pass
   it yet.

---

## Insights, repeating invoices, VAT and the calendar feed (2026-12-22)

- **VAT on an invoice.** An invoice said only what the client pays, and all of
  it was posted as revenue. For a practice registered for VAT, net, rate and
  VAT are now frozen on each line and on the invoice when it is issued, with
  the VAT number, and the VAT goes to a liability account of its own: never
  revenue, never profit. One rule: prices include VAT, each line is split once
  and rounded half up, and the invoice is the sum of its lines. The app's
  invoice, the client's page and `invoices.csv` show it. Invoices already
  issued, and practices not registered, are exactly as they were. A practice
  that quotes "plus VAT" types its own price and the tax is added on selling.
- **The pages a client opens are in their language**: the invoice, the workout
  recap and the monthly report, in the client's language if one is picked on
  their profile, else the practice's, right to left in Arabic, with the figures
  and dates the app shows. Links already sent follow it. The one email there
  is, the password reset, already had Arabic.
- **Repeating invoices**: weekly or monthly, every 1 to 12, for sessions or
  plain coaching, arranged offline. The worker makes each at six in the
  practice's morning, and a date already due is made when the phone syncs. It
  waits as a draft to check unless told to issue itself, and Today says so.
  Pause, resume, end; a schedule moves in the same transaction that writes the
  invoice, so none is made twice. A draft's days to pay, and its pack's days to
  train, count from the day it is issued, however long it waited.
- **Insights** (Business → Insights): clients who have gone quiet, come less
  often, or are about to run out of sessions or time; who comes back month to
  month, average stay, no-shows and late cancellations, busiest hours. Worked
  out on the device, by the same definitions as `GET /v1/insights`. Money per
  client is "earned" only when the server's ledger says so; without signal it
  is "collected". Today's nudges and the roster filter use the same list, and
  how long is too long is a setting (Settings → Policies, 21 days at first).
- **Calendar feed** (Settings → Calendar Feed, owner): a private address for
  Apple, Google or Outlook, shown once, replaceable and revocable. It names
  nobody unless asked to.

Decisions taken without asking:

- Nothing is sent to a client automatically, not even an invoice that issues
  itself: the trainer sends the link.
- Dates missed while paused are not billed on resuming, and a start date long
  ago does not bill the past. The 31st becomes the last day of a short month.
- A client is at risk of falling away from three sessions in four weeks down
  by a third or more; below that a week off would look like a trend.
- "Quiet" moved from 14 days to 21, and is now the practice's to change.

Not here, on purpose: this is a VAT figure on an invoice, **not e-invoicing
under any country's rules**; ask an accountant what a practice must file. The
hosted privacy and terms pages stay in English: legal text needs a human
translator. The Arabic of the client pages should be read by a native speaker
before launch, and the feed has not been subscribed to from a real calendar
app, which needs a public address.

The app and the server are held to the same dates and definitions by shared
test cases and by the live run, which arranges an invoice offline, has the
server make it with its VAT, and compares every insight on both sides.

## Accessibility and resilience (2026-12-22)

Small targets, colours too pale to read as words, buttons a screen reader
could not name, and presses that failed without a word.

- **Targets**: every control is at least 44 pt, and 56 pt for steppers, effort
  and the rest timer in the logger, by enlarging what can be pressed rather
  than what is drawn. The seven days of the calendar strip are 41 pt wide on a
  390 pt screen (and 72 tall): seven and two arrows do not fit at 44.
- **Names**: a role and a name on every control, a set read as one line ("Set
  2, 80 kg × 8, done"), where a nudge leads, the day's sessions on the week
  strip. A button inside a pressable row is a neighbour of the row now, so
  VoiceOver can reach it (the share button on a completed workout).
- **Colour**: a hue has a shade for words and one for white text, each 4.5:1
  in light and dark. A marked calendar block carries a check or a cross as
  well as its colour, and a no-show is no longer drawn green.
- **Large text**: up to 130%, with nothing at a fixed height around it. One
  line that would lose the end of its word shrinks instead.
- **Reduce Motion**: sheets fade rather than spring.
- **A failure is always said**: `useAttempt` and `useAction` run what a press
  asked for, say why it failed on that screen, and free the button. No signal
  stays quiet, as before. The device's own database failing is its own
  sentence, not SQLite's.
- **A read that failed** used to look like an empty list or "not on this
  device". The screen says so and offers Try Again.
- **A crash is one screen's**: it can be tried again or left, and the rest of
  the app goes on. A sync or a launch that fails on the device's own storage
  no longer spins for ever.
- **Business Overview** says when the server answered but could not give the
  figures, with a way to ask again.
- **A dropped sale**, drafted and never issued, shows as Unfinished Sale on
  Business Overview and under every invoice filter, and as a nudge on Today,
  each leading to Issue Now or Delete Draft.
- **Fixed on the way**: "no session for 14 days" was a day out either side of
  UTC, because a workout's day was read as midnight in London.
- **Every header** gives its right button the inset its left one has.

`accessibility.test.ts` reads the source and fails on a control with no role
or name, a text field with no scale limit, a button inside a pressable row, a
header button without the inset or a tab without its own boundary;
`contrast.test.ts` measures the palette; `insights.test.ts` and
`messages.test.ts` cover what had no tests. CI runs the client's suite again
in New York and Dubai (`make app-test-zones`).

Decisions taken without asking: failures are said on the screen they happened
on, not in one place for the app, because a sheet sits above the app's root;
and the message stays until it is dismissed or the next try, because a coach
is often not looking when it appears.

Checked in the web demo at 390 px in light, dark and Arabic, with every target
measured, and once with the type 1.3 times its size. Not here: VoiceOver,
TalkBack and the system text size have not been tried on a real phone.

## Arabic and right to left (2026-12-22)

The app had an Arabic dictionary and a third of its screens used it. The rest
were written in English, dates came out in the phone's language whatever the
app was set to, and nothing turned round.

- **Everything the app says is in both languages**: every screen, sheet,
  empty state, error, accessibility label, nudge, reason for a suggested load,
  and the two iOS permission prompts. The server's refusals are said in Arabic
  by their code; English keeps the server's sentence, which names the figures.
- **Settings → Language and Appearance**: System, English, العربية, and the
  other language is one tap away on the welcome page. System takes the first
  of the phone's languages we have. Android and iOS also list both in their
  own per-app language settings.
- **The layout turns round**: `start`/`end` everywhere, back and onward
  chevrons mirrored, the calendar, charts and progress bars read from the
  right. On a phone the direction is fixed as the app starts, so changing it
  asks first and restarts; on the web it happens in place.
- **Figures.** Dates use the Gulf's month names and the Gregorian calendar;
  money, units (كغ، سم، د) and all six Arabic plural forms follow the
  language. Digits are 0–9, as prices and IBANs are written in the Gulf;
  fields accept ٠–٩. Ranges, signs, phone numbers and IBANs keep their order,
  and a line that opens with a Latin name still runs from the right.
- **The exercise library in Arabic** (`app/src/i18n/library.ts`): 66
  exercises, muscles, equipment and the starter templates. The data stays in
  English, because it is what the server seeds and history hangs on; only what
  is shown changes. Search finds an exercise by either name, with or without
  hamzas.
- **Messages to a client** are written in English or Arabic from the same
  sheet, starting in the app's language: the coach's language and the client's
  are not always the same.

Decisions taken without asking, as the owner asked:

- What a trainer typed is never translated. A copied template is written in
  the language on screen and is theirs from then on.
- A goal's title is the exception that proves it: "Lose 8 kg" is stored as
  text, but the app wrote it, so it is said in the language on screen (and, in
  a message, in the client's). It is recognised by writing it again from the
  goal's own numbers; a title the trainer worded is left alone.
- One word per idea: عميل، جلسة، حصة، باقة، رصيد، برنامج. A native-speaking
  coach should still read it through before launch.

`wording.test.ts` fails on English typed into a screen or a feature, on
`left`/`right` in a style, and on a date in the device's language;
`i18n.test.ts` on a key that is missing, still English, or short of a plural
form; `library.test.ts` on a library word with no Arabic. Nearly every screen
was walked in the web demo in Arabic at 390 px, most in light and dark.

The pages a client opens followed later (see "Insights, repeating invoices,
VAT and the calendar feed"); the hosted legal pages are in English. Neither the restart nor the mirrored layout
has been seen on a real iPhone or Android phone: only the web build runs here.

## Progress photos, measurements, the logo and erasing a client (2026-12-22)

The server had taken circumferences and photographs for months, and the app
could do neither: it asked for a waist once, at intake, and never showed it.

- **Measurements.** Weight, body fat, five standard places and any the trainer
  names ("left calf"), on any day. Each place has a chart and its change since
  the first reading. A mistake is corrected by replacing the reading, offline
  (`biometrics.delete`). Goals can aim at a trainer's own place, and the
  monthly report lists those that moved. The server now refuses an entry with
  nothing in it, a length over 3 m, and one place named twice.
- **Progress photos.** Front, side and back, two side by side with a slider for
  the two days, and what the scale and tape said around them. Taking one works
  with no signal: the picture waits in a queue of its own on the device, is
  sent when there is a connection, and is deleted from the device once
  storage has it. A refused one shows on the Sync screen. Changing or deleting
  a stored photo needs a connection, because deleting removes the file.
- **Private to the practice.** Photos are on no shared page, including the
  report. A portal session cannot list, open or delete them (row-level
  security, not a filter). Sync carries no addresses, and the device keeps no
  copy of a stored photo.
- **The logo.** Set by the owner in Practice Profile, printed on shared
  invoices, old ones too. The file it replaces is deleted.
- **Erase Client**, the owner's, online only, for a client who asks to be
  deleted. It removes the person: contact and medical details, files,
  measurements, training, notes, signatures, shared pages, drafts, and the
  words typed on their invoices, payments and attendance, including copies in
  the sync and idempotency records. Issued invoices, payments, packages and
  delivered sessions stay under "Erased client", and no ledger entry changes.
  It works with an unpaid invoice or unused sessions, because a privacy
  request cannot wait for them, and says so first. Other devices forget the
  client at their next sync. Records they had queued about the client are
  refused; a payment or an attendance mark is still taken, without its words.

Kept by an erasure, and said on the screen: package names, invoice lines,
reasons typed on corrections, saved places and group sessions' notes. The
demo shows drawings marked "Sample" in place of photos.

Not here: photos cannot be cropped or aligned, and a photo sent by a client
through the portal has no screen yet (there is no portal app).

## Share links: workout recap and monthly report (2026-12-22)

A client has no account, and what they could be sent was an invoice or a
paragraph of text. Now a trainer can send two pages: the recap of a workout
(sets, records, and their own notes only if asked for) and a month (sessions
attended, training, records, goals, measurements, a comment).

- **A page is a snapshot.** `share_links` holds what was on the page when it
  was sent, so a note typed later never reaches a client who already has the
  link. Figures in a report are as they stood at the end of that month.
- **Private by construction.** The payload is assembled field by field: a
  first name, never a surname, contact detail or anything medical. Notes are
  off unless asked for; measurements can be left out, and goals about them go
  too; a goal about coming back from an injury is never on the page. Only the token's hash is stored, and shared-page tokens, invoices'
  included, no longer reach the request log.
- **They close.** After 90 days (recap) or a year (report), when revoked, when
  sent again, or when the client, workout or practice is deleted. Revoking
  erases the stored copy and works on a lapsed plan. Housekeeping removes
  closed links after 30 days.
- **In the app**: Send to Client on the workout summary, a share button on each
  completed workout, and Monthly Report and Shared Links on the profile's
  Progress tab. The preview is built on the device, so it works offline; the
  link needs signal, and a recap can go out as plain text without it.
- **One scenario, two builders.** The server's page and the app's preview are
  both tested against `internal/shares/testdata/scenario.json`.

The workout summary compared a workout with every other one, later ones
included, so an old workout's records vanished once they were beaten. It now
compares with what came before.

The pages have been in the client's language since (see "Insights, repeating
invoices, VAT and the calendar feed"). Not here: photos are not
in the report (they are private to the practice), and there is no PDF of either page yet.

## The business side (2026-12-22)

The ledger could say what a practice earned and nothing asked it. There was
no way to write down rent, no invoice screen, and Sell a Package ignored the
price list.

- **Expenses.** Recorded offline (`expense.record`), voided rather than edited
  (`expense.void`), each posted to the ledger under its own category. A
  practice can add categories. A void posts the opposite entry and is
  idempotent. The receipt's photograph goes straight to object storage, so it
  is the one part that needs a signal; it can be added afterwards.
- **Reports**, from the ledger when the screen opens: profit and loss, cash by
  how it was paid, what is owed by how late it is, prepaid sessions still to
  deliver, six months of earned, spent and collected, and a check that the
  books balance. Month, quarter or year. Nothing is kept on the device: without
  a signal the screen says so instead of showing old figures.
- **Files** for an accountant: journal, invoices, payments, expenses and
  sessions as CSV for the period, through the share sheet. UTF-8 with a mark
  Excel needs for Arabic names; cells that a spreadsheet would run as a formula
  are defused.
- **Business tab**: Overview, Invoices, Payments, Expenses. An invoice shows
  its state, what was sold and every payment, and can be shared, paid, issued,
  voided or, as a draft, deleted. A payment still queued is shown as waiting;
  the invoice is never called paid before the server says so.
- **Price list** in Settings, and in Sell a Package: pick a pack, then Issue.
  Due date and expiry can be changed; "Paid now" queues a payment once the
  invoice exists. Offers sold by time (monthly, online coaching) are listed but
  not sold in the app yet: an invoice line there needs a period, not credits.
  A price quoted "plus VAT" is charged with the tax added when the practice is
  registered; the invoice still shows one figure, not a VAT line.

The demo works its reports out from its own rows, so they agree with the rest
of the demo. It has no ledger, so it shows no balance check and makes no files.

Found on the way and fixed: tapping Issue again after a dropped connection
used a new idempotency key and could sell the pack twice. A retry of the same
sale now carries the same keys.

**A new build is needed**: the camera, file and share modules are native.

## Logger: swaps, set edits and notes (2026-12-22)

The logger could add a set and nothing else. A set ticked by mistake stayed in
the client's history, a taken squat rack meant logging the leg press outside
the plan, and there was nowhere to write what happened.

- **Swap** (the exercise's menu, or the injury warning itself). The slot keeps
  its sets, reps and rest and says "Swapped from Back Squat"; the programme is
  not edited. The picker opens on the same movement pattern: exercises an
  injury rules out are marked and come last, then the same muscle, then what
  the client has done before. Searching covers the whole library. Sets done
  before the swap stay on the exercise they were done with and count towards
  the slot; rows never ticked go. The prescribed load is not carried to the
  other lift.
- **Next time**, the same swap is offered in one tap and never applied by
  itself: the rack may be free.
- **Sets.** Tapping a row opens load, reps, RPE, warm-up, tempo and a note in
  place. Deleting offers Undo. Rows and ticks are 56 points.
- **Notes** on a set, and on an exercise for this workout; the last one written
  on an exercise shows the next time it comes up. The summary lists them for
  the trainer and leaves them out of the message to the client.
- **Server.** `set_logs.deleted_at`, with the natural key (workout, exercise,
  index) covering live sets only, and `workout_exercises`, one row per slot
  that was swapped or noted. Three operations (`workout.delete_set`,
  `workout.swap_exercise`, `workout.note_exercise`), the same over REST, and a
  `workout_exercises` pull collection. Swap and note are separate intents, so a
  note sent late cannot undo a swap. A removed set stays removed when an older
  correction to it arrives; the set done again in its place is another row.

Found on the way and fixed:

| Bug | Cause |
|---|---|
| Ticking a set wiped its note, tempo, RIR and rest | The tick sent a whole set built from the four fields the screen had |
| *Repeat* replaced sets already done today with last week's, unticked, and lost their prescription | It numbered from 1 whatever was there, on the device and in `clone-previous` |
| A set could be logged into another practice's workout, given its id | The same foreign key; the workout and exercise are now looked up under row-level security |
| A set was refused for good when its prescription had been removed on another device | The foreign key failed the operation. The link is now dropped and the set kept |
| A set could name another client's, or another practice's, prescription | A foreign key looks past row-level security; the prescription must now be in the workout's own programme |
| A load such as 97.5 was cut to "97" or "9." between the stepper's buttons | Fixed type size in a phone's half width; the figure now shrinks to fit |

## Settings and account (2026-12-21)

Settings was one flat page of preferences. A trainer could not say how clients
pay them after set-up, change their password, or delete their account, and
signing out left the practice's clients on the phone.

- **Settings** (`app/app/settings/`) is grouped: the practice, this device, the
  account. *Practice Profile* (name, country, time zone by city, VAT, the
  currency until money is recorded in it), *Payment Details* (ways to pay, due
  days, a note), *Session Types* (length, size, credits, colour, stop offering
  and offer again), *Working Hours* (week start, two shifts a day, buffer),
  *Policies* (renewal threshold, no-shows, sessions without credit,
  cancellation policy). All of it reads and saves without signal: settings
  go through the set-up wizard's queue, types and payment methods through the
  outbox. Only the owner may change the practice; others see it read-only.
- **On invoices.** Issuing applies the practice's due days when none are given,
  and freezes the note and cancellation policy into the invoice with the
  payment details, so an invoice already sent never changes. An IBAN is
  checked by its check digits on the server too.
- **Payment methods are the owner's to change**, on REST and over sync:
  whoever can change the IBAN can redirect the money. Session types stay open
  to every trainer, and no portal session can push either.
- **The renewal threshold is one setting.** Today, the roster, the client and
  Business had 2 written into each; they all follow Policies now.
- **Account.** Name, email and password (the email needs the current
  password), two-step sign-in with a QR code and recovery codes, the devices
  list with sign-out for one or all others, the idle limit, forgot and reset
  password, and the code step at sign-in. These need the server and say so.
- **Signing out clears the device.** Anything unsent is sent first; if some of
  it cannot go, the trainer chooses to keep it here or discard it. A sync still
  running cannot write the practice back (`forgetWhenQuiet`).
- **The web build stays signed in over a reload**, from its httpOnly refresh
  cookie. Before, a reload ended the session and left the practice's data in
  the browser with nobody signed in to clear it.
- **Delete account** says what goes and when, takes the password and a last
  yes, then clears the device. The server's 30-day grace period applies.
- **Server.** Migration `20261026090000_practice_policies.sql`; operations
  `session_type.save`/`.archive` and `payment_method.save`/`.archive`; the
  `payment_methods` collection; device schema version 9.
- **A form row** lets its input give way, so labels no longer wrap and units no
  longer run off the card on the web.

The logo came later with progress photos, and the language with Arabic.

---

## Coach notes, injury log, tags and session prep (2026-12-21)

Coach notes were one text field the profile overwrote, so last week's "left
knee sore after lunges" vanished when this week's note was typed, and nothing
anywhere knew a client was injured. Notes are a dated timeline now, injuries
are structured records the logger warns from, tags have screens, and Today
shows what to know before the next client walks in.

- **Notes** (`app/app/client/note.tsx`, the profile's new *Notes* tab). A
  note is a plain note, a check-in or a session note; it is dated when it was
  written (offline included) and keeps that date when edited; it can be
  pinned to the top; a session note written from the workout summary is
  linked to that workout. The old single field stays as *Background*, for
  what does not date ("works nights"). The Overview shows the latest note.
- **Injury log** (`app/app/client/injury.tsx`). Where (sixteen body areas),
  side, severity (mild, moderate, severe), status (active, recovering,
  resolved), when it started and ended, and what to avoid: movement patterns
  (the exercise categories; picking an area ticks the usual ones, a knee
  squats and lunges) and named exercises. Status moves from the profile
  (recovering, resolved, flared up again); a stale edit can neither reopen a
  resolved injury nor close one. Current injuries are red or orange flags in
  the profile header and on Today's schedule cards.
- **Warnings, never blocks.** The logger flags every exercise a current
  injury rules out, by pattern or by name, in the exercise strip, with a
  banner on its card saying which injury and why, and in the exercise
  picker. Assign Program lists the flagged exercises before the plan is
  chosen, and the server returns the same contraindications on the
  assignment (`programming.Contraindications`), so both sides agree.
- **Tags** (`app/app/client/tags.tsx`). Chips under the client's name open
  the tag sheet: tick tags on and off (saved as the whole set), create one in
  place with a colour from the system palette, rename, recolour or delete. The roster
  has a tag manager button, the client's tags on each row and a second row of
  chips that filters by tag on top of the existing filters.
- **Session prep** on Today: for the next session, the client, the
  programmed day, their tags, current injuries with what to avoid, the
  latest note, the active goal and the last workout, with Start Workout and
  Open Profile. Other sessions show the same details when opened.
- **Server and sync** (`internal/crm/notes.go`, `internal/crm/injuries.go`,
  `internal/db/migrations/20261019090000_notes_and_injuries.sql`). Tables
  `client_notes` and `client_injuries`, both trainer-private (the policy
  admits no portal session), sequenced with the bump trigger, soft deleted.
  REST: `GET /v1/clients/{id}/notes`, `PUT`/`DELETE …/notes/{noteID}`,
  `GET …/injuries`, `PUT`/`DELETE …/injuries/{injuryID}`, `POST
  …/injuries/{injuryID}/status`. Push operations `note.save`,
  `note.delete`, `injury.save` (with `deleted`) and `injury.status`, under
  device-minted ids; a note is dated at the moment the device sent, else
  when it queued it, never past the server's clock, and its author is the
  trainer who pushed it. Pull collections `client_notes` and
  `client_injuries`. The device schema is v8, with a resync of both.
- **Health data on devices** ([ADR 0007](docs/adr/0007-injury-log-syncs-in-plaintext.md)).
  The injury fields sync in plaintext because session prep and the logger
  run without signal; the coaching note is held to 1000 characters and the
  form asks for diagnoses and history to be left out; the encrypted medical
  notes still never leave the server.
- **Tests.** `internal/sync/notes_injuries_integration_test.go`: notes
  written offline reach another device with the device's moment, edits and
  a final removal; refusals (empty, another client's workout, unknown kind,
  no id); an injury's sorted avoid lists, a stale edit not reopening it,
  resolving twice keeping the first day, a flare-up, a final removal;
  refusals; isolation from another practice and from a portal session; and
  the assignment's warnings by pattern and by name, gone once both heal.
  `app/src/__tests__/notes.test.ts`: what each action queues and shows,
  pinning, edits keeping their date, deletes holding, pulled rows, the
  contraindication rules, the logger's and Assign Program's warnings, tags
  and the roster filter, session prep and the demo. A live-server case
  pushes a note, an injury and a tag and a second device warns the same way.

Decisions taken without asking, as the owner asked:
- Injuries are structured and synced rather than free text kept on the
  server (ADR 0007): a warning in the logger needs data, and the logger works
  offline.
- A recovering injury still warns, because that is when loading it too soon
  sets it back; only resolved injuries stop warning.
- Warnings never block an exercise: a physio may have cleared a lighter
  variation, and the trainer decides.
- The suggested patterns per area are a starting point the trainer edits;
  the stored list is theirs.
- The old notes field is kept as *Background* rather than migrated into the
  timeline: it holds standing facts with no date, and splitting it into a
  dated note would invent a date.
- Tag colours are system palette names (blue, green, ...) rather than hex,
  so they follow light and dark mode.

---

## Intake, client edit and archive (2026-12-21)

Every client used to be flagged "No PAR-Q" and "Waiver unsigned" with no
screen that could clear either, and nothing but a name and the notes could
change once a client existed. Taking someone on is now a step flow that works
on a gym floor with no signal, and a client's details can be corrected.

- **Intake** (`app/app/client/new.tsx`). Six steps, each saved when Continue
  is tapped (locally and to the outbox in one transaction): contact (name,
  phone, email, date of birth typed day first in either script, emergency
  contact); a goal from the G6 picker; the PAR-Q, the server's seven
  questions, any yes flagging the client for a doctor's clearance, which can
  be recorded there and then; the waiver, read, agreed to, the name typed and
  a signature drawn with a finger; starting weight, body fat and five
  circumferences; then a first package, a programme (goal-suggested) or a
  booking. Only the name is required; every later step can be skipped. The
  profile's **Intake** card lists what is missing (Record Clearance, Record
  PAR-Q, Sign Waiver) and **Complete Intake** reopens the flow at the next
  missing step, skipping what is on file (`intakeProgress`,
  `app/src/features/intake.ts`). The PAR-Q and the waiver also have screens of
  their own from the profile (`app/app/client/parq.tsx`, `waiver.tsx`).
- **Waivers.** The practice's waiver documents are a sync collection now, so
  the device shows the exact text being signed. A practice with none starts
  from a template the trainer edits, published as it is first signed; a
  revision under the same title is the next version and retires the old one
  everywhere. The drawn signature travels as SVG path data (commands and
  numbers only, at most 32 KB, checked by the server and the column), so it
  needs no image upload and works offline; the server keeps the strokes, the
  text as signed and the address as evidence, and devices get only `drawn`.
  One signature per client and waiver: signed on two devices with no signal,
  the second is answered with the first and the device drops its copy.
- **Edit and archive** (`app/app/client/edit.tsx`). Name, phone, email,
  date of birth, emergency contact, status (active, paused, lead, archived),
  session rate and whether they may train on credit. Save sends only the
  fields that changed, and an emptied field clears it, so two devices editing
  different fields both keep their edit. Archived clients leave the roster
  (an *Archived* filter shows them), the nudges and the booking pickers, keep
  their history, and come back with Unarchive; paused clients stay on the
  roster without goal nudges.
- **Server and sync** (`internal/crm`, `internal/sync`,
  `internal/db/migrations/20261012090000_intake_sync.sql`). Push operations
  `parq.submit`, `parq.clear`, `waiver.publish`, `waiver.sign`, `tag.save`,
  `tag.delete` and `client.set_tags`, each a strict intent under the id the
  device minted, with the moment it happened (answered, cleared, signed)
  taken from the device, else the queued time, never later than the server's
  clock. `client.create` takes every field but the medical notes, and
  `client.update` (and `PATCH /v1/clients/{id}`) takes only what changed with
  null clearing a field: a new `patch.Field` type tells a null from an absent
  key, which the double pointers it replaces could not, so clearing a phone
  number used to do nothing (failing-first test,
  `internal/api/intake_integration_test.go`). Null for the name, status or
  notes still leaves them alone, because apps in the field send that. New
  pull collections `waivers` and `tags`; clients carry `tag_ids`, and tags
  are sequenced and soft deleted (a removed tag's name is free again).
  Waiver signatures gained the sequence-bump trigger every synced table has,
  so a pull can no longer skip one committed out of order. PAR-Q, signature
  and tag writes check the client and tag under row-level security, since
  a foreign key alone accepts another practice's id.
- **Medical text stays off devices** (ADR 0003). The PAR-Q pull sends the
  answers without their follow-up detail, and the offline operation carries
  yes or no only; details belong in the encrypted medical notes, set online.
- **Tests.** `internal/sync/intake_integration_test.go`: a whole intake
  offline in one batch reaching another device, resends converging, refusals
  leaving nothing, a second signature converging, a revised waiver retiring
  the old one, partial client edits from two devices, tags created, renamed,
  removed and refused, PAR-Q detail never leaving the server, and isolation
  from another practice. `app/src/__tests__/intake.test.ts`: the PAR-Q and
  its clearance, the signature path, waiver versions and signing, a pulled
  first signature replacing the device's, partial edits, archiving out of
  the roster, pickers and nudges, tags, intake progress, birth dates, and
  the demo. A live-server case takes a client through intake offline and a
  second device sees all of it.

Decisions taken without asking, as the owner asked:
- The typed name is the signature and the drawing adds weight, so a client
  who cannot draw (or a screen reader user) can still sign.
- A drawn signature is vector path data in the database, not an image in
  storage: it is a few kilobytes, it works without signal, and it is never
  sent back to devices.
- PAR-Q follow-up detail is not collected in the app at all; it is medical
  free text, and the only place for that is the encrypted notes.
- A PAR-Q waiting on clearance counts as done for intake (the client
  answered) and is flagged on its own.
- Archiving is a status, not removal: the books reference archived clients.
  Erasing one client for a privacy request is a separate, owner-only action
  (see "Progress photos, measurements, the logo and erasing a client").
- The app's tag screens come with notes and injuries (G8); the server, the
  sync collections and the device's mirror are ready for them.

---

## Client goals (2026-12-21)

What a client is working towards is a record now, not a "Goal:" line in the
coach notes, and their progress is drawn from the work itself.

- **Server.** `client_goals` (`internal/db/migrations/20261005090000_client_goals.sql`,
  `internal/crm/goals.go`): a kind (lose weight, build muscle, get stronger,
  endurance, mobility, rehab, general health, sport performance, custom), the
  measure it is judged by and so the unit of its values (body weight and a
  lift's estimated 1RM in grams, body fat in basis points as
  `biometric_entries` stores it, sessions a week, a circumference in mm at a
  site, seconds over a distance, or a custom unit), which way is better,
  baseline, target, start and target dates, status (active, achieved,
  abandoned) with `achieved_at`, and notes. Device-minted ids, forced RLS with
  the portal clause, `server_seq` with its bump trigger, soft delete.
  Progress is never stored; only measures nothing else records (a run time,
  a custom target) carry their latest value on the goal. A goal must be
  measurable to be saved: a lift goal names its lift, a waist goal its site,
  a run its distance, values sit in a believable range for their unit (a
  target typed in kilograms where grams belong is refused), and with both
  ends known the direction comes from them.
- **Sync and REST.** A `client_goals` pull collection; `goal.save` (the
  whole goal, last write wins, ADR 0004) and `goal.status` push operations.
  A save never changes the status, so an edit from a device that has not
  heard a goal was achieved cannot reopen it, and achieving twice keeps the
  first date. A goal is achieved at the moment the trainer marked it (sent by
  the device, else the operation's queued time), not when the phone found
  signal. Removal is final: a stale save never brings a removed goal back,
  and a removal applies even if the rest of the document no longer passes. `GET /v1/clients/{id}/goals`, `PUT` and `DELETE
  /v1/clients/{id}/goals/{goalID}`, `POST …/status`, all in the spec.
  Integration tests: offline create, edit, achieve and remove reaching a
  second device; every unmeasurable goal refused alone in its batch; another
  practice can neither give a client a goal, take over a goal id, change a
  goal's status nor pull one (`internal/sync/goals_integration_test.go`,
  `internal/api/goals_integration_test.go`).
- **App.** A goal picker of big cards, one per kind, then the inputs its
  measure needs (`app/app/client/goal.tsx`, `app/src/ui/goals.tsx`): the
  client's own logged lifts first for a strength goal, a site for a
  measurement, the distance and a mm:ss time for a run, deadlines of 4, 8 or
  12 weeks, 6 or 12 months. The title writes itself ("Lose 6 kg", "Back
  Squat 115 kg", "5 km under 27:30") until the trainer types one. The
  profile's Overview has a Goals section of cards with a progress bar, a mark
  where a straight line to the deadline says they should be, now-of-target,
  days left and the weekly change still needed when behind; tap for Mark as
  Achieved (then a congratulations message for WhatsApp or SMS), Update
  Latest Result, Edit, Abandon, Reopen and Delete. Past goals stay below as a
  record. Progress is read on the device (`app/src/features/goals.ts`): the
  latest weigh-in against the one before the goal began, the best Epley
  estimate on the lift before and since, training days a week (a booked
  session and a logged workout on one day count once) over the last four
  weeks. A goal within 10 points of the straight line is on track.
- **Where else goals show.** New Client offers the same cards and inputs
  instead of a free-text goal; the set-up wizard's first client picks a kind
  (its target is set later on the profile; a strength or endurance pick starts
  on sessions a week, sport performance on a custom measure, because one tap
  names no lift or distance and the server refuses those goals without one); Today nudges when a goal is
  reached (mark it and celebrate) and when one is behind with 14 days or
  less to go, or past its date; Assign Program suggests the starter programmes
  that suit the client's goals and copies one only when it is assigned; the
  body-weight trend is green in the direction their goal points, so gaining
  is progress for a client building muscle; the "Get Set Up" checklist ticks
  on a goal record. A new template, Engine Builder, serves endurance goals.
  The demo practice has goals in every state.
- **Tests**: `app/src/__tests__/goals.test.ts` (progress and pace, units and
  run times, the form and its titles, the offline write path and its
  operations, progress from weigh-ins, lifts and attendance, nudges, the
  checklist, template suggestions, the demo) and a live-server case where a
  second device draws the same progress.

Decisions taken without asking, as the owner asked: body fat is stored in
basis points, like the measurements it is compared with, rather than tenths of
a percent; a reached goal is suggested, never marked achieved automatically
(the progression rule: shown, not applied silently); a check-in history for
manually recorded measures waits for timed and distance sets in the logger,
which will feed endurance goals from the log the way lifts do.

---

## First-run onboarding (2026-12-21)

A new trainer no longer lands on an empty Today in UTC with invoice links
that carry no bank details.

- **Welcome.** Signed out, the app opens on three swipeable pages
  (programmes in minutes, never train for free by accident, look
  professional to clients) with page dots, Get Started and I Have an
  Account (`app/app/welcome.tsx`). A demo build (`EXPO_PUBLIC_DEMO=1`)
  opens there too and offers Explore with Sample Data instead, since it has
  no server to sign up with; signing out of the demo returns to it.
- **Sign-up is its own screen**, split from sign-in (`app/app/sign-up.tsx`):
  name, email and password with a strength hint (the server's 12-character
  minimum is the only hard rule), then the practice's name, with the terms
  and privacy links the server serves. It sends the device's zone and the
  country's currency, as before.
- **Practice set-up wizard** (`app/app/onboarding.tsx`), eight full-screen
  pages with Step N of 8, Back and Skip (all but the practice's name can be
  skipped): practice name, country, currency (until money is recorded) and
  time zone; VAT registration, TRN (checked per country), rate and whether
  prices include it; working hours per weekday; the first location; the
  first price-list offer; the bank details and note printed on invoices
  (IBAN checked with its mod-97 digits); kg or lb; and the first client.
  Finishing posts `/v1/settings/onboarded` and syncs. The root gate
  (`routeFor`, read fresh from the database on every change, in
  `app/src/features/onboarding.ts`) keeps an
  owner on it while their practice is not set up — known at once on the
  device that signed up, and from the mirrored `settings.onboarded_at`
  elsewhere — and Settings → Practice Set-Up opens it again.
- **Works offline after sign-up.** Each answer is queued on the device and
  sent at once with signal, otherwise by the next sync (`flushSetup`, run
  before every sync). Each answer is its own request, sent in order, and
  reaches the mirrored settings row immediately; the server's refusals (a TRN
  it will not take, a locked currency) are shown on the page they belong to,
  or after the page turns when an earlier page's queued answer is the one
  refused, and a refused settings answer puts the mirror back to the
  server's settings (`restoreMirror`). The
  first client is an ordinary offline `client.create`. The queue and the
  wizard's answers belong to the practice: `forgetPractice` clears them.
- **Retry-safe set-up endpoints.** `POST /v1/payment-methods`,
  `/v1/locations` and `/v1/package-offers` now take an `Idempotency-Key`
  like the invoice routes, so a queued request retried after a lost answer
  does not leave two IBANs or a refused duplicate place
  (`TestSetUpRequestsAreSafeToRetry`).
- **"Get Set Up" checklist on Today**: add a client, set a client's goal,
  assign a program, book a session, sell a package, share an invoice, with
  progress, each one tap from where it is done, hideable. It is computed from
  the local mirror; a goal is a goal record (or, for a client added before
  goals were records, a "Goal:" note), and a shared invoice is remembered by
  the device that shared it (the share token never reaches a device).
- **Tests**: `app/src/__tests__/onboarding.test.ts` (the gate, the queue
  online, offline, refused and retried, the checklist, IBAN, TRN and
  password checks) and the demo's seeded, already set-up practice.

Not in this slice: contact import for the first client.

---

## App data correctness (2026-12-21)

Each fix has a Jest test that failed before it, against real SQLite.

- **Versioned device migrations.** The device schema is main's frozen
  `BASE_SCHEMA` plus append-only `UPGRADES` (`app/src/db/schema.ts`,
  `migrate.ts`), stamped in `PRAGMA user_version` and run by the same code
  on the phone, in the web demo and in the tests. An upgrade names the
  collections its new columns need (`resync`), and the next pull sends
  `reset=` for them, so rows the device already holds are fetched again
  rather than waiting for each to change. Versions 2–4 are main's (settings;
  locations, the price list and `sessions.location_id`; VAT and
  `onboarded_at`), and now also re-pull the collections a v2 device had
  been dropping as unknown. Version 5 is v2's `programs.structure`: a v2
  device already has the column (its duplicate `ADD COLUMN` is passed over)
  and finally re-pulls the programmes it held with a null structure. It is
  numbered after main's so a device from either line upgrades. The resync
  request is cleared in the same transaction as the cursor that answered
  it; main cleared it on arrival, so a page that failed to apply lost it.
- **Money in the currency's precision.** `money()`, the new `moneyInput()`
  (the payment prefill) and `parseMoney(text, currency)` use the ISO
  exponent, held to the server's vectors: 12.500 KWD is 12500 fils, not 1250.
  Parsing is by digits, never a float, and a fraction finer than the currency
  has is refused rather than rounded.
- **Arabic keyboards.** Every number parser reads Arabic-Indic (٠–٩) and
  Persian (۰–۹) digits, the Arabic decimal separator ٫ and drops the
  thousands separator ٬ (`normaliseNumber`).
- **Local calendar days.** Workouts, weigh-ins, payments, assignment starts,
  the overdue cut-off, the week's workouts and the months of money collected
  were cut from `toISOString()`, the UTC day: in New York an evening workout
  landed on tomorrow, in Dubai a 02:00 weigh-in on yesterday. They use
  `localDay()` (`app/src/lib/day.ts`), and a stored day is read back with
  `parseDay()` rather than as UTC midnight. The tests run in America/New_York
  and Asia/Dubai through a Jest environment that sets the worker's zone
  (`app/src/__tests__/zones/`).
- **Sign-up sends the device's time zone** (the server defaulted every
  practice to UTC) and starts the currency from the device's country, the
  Gulf clock winning over a phone left on en-US (`app/src/lib/locale.ts`).
- **Try Again sends again.** The Sync screen re-queued a refused operation
  with its status left `rejected`, so it was never picked up. `outbox.retry`
  makes it pending at the end of the line, and re-queueing an id with new
  data does the same. The server keeps no memory of a refused operation, so
  the same id is safe.
- **Local data belongs to one practice.** The device records the tenant its
  mirror, outbox and cursor are for (`app/src/db/owner.ts`). Signing in to
  the same practice keeps everything; another practice (or data from before
  the device remembered an owner) gets a clean device and a pull from the
  start, so it never sees the last practice's clients, never pushes its
  queued work into the wrong books, and never resumes from a cursor that
  skips its own older rows. Unsent work is never dropped silently: sign-in
  says how many changes from which account would go, and ends the new
  session unless the trainer agrees; sign-up asks before the account is
  created, so agreeing does not repeat it. Signing out now also ends the server
  session (`POST /v1/session/logout`), and still keeps the device's data
  for the same practice.
- **Translations are wired.** The root layout provides main's i18n
  (`useT()`); the sign-in screen's new question was the first to use it. The
  rest followed ("Arabic and right to left" above).

---

## Money and sync defects (2026-12-21)

Each was reproduced by an integration test that failed before the fix
(`internal/sync/integrity_integration_test.go`,
`internal/billing/reversal_integration_test.go`, and one each in scheduling
and the dashboard). Migration `20261001090000_sync_integrity`.

- **A replayed operation is applied once.** A push whose acknowledgement was
  lost is resent by the outbox, and a partial `payment.record` used to record
  the payment again (40.00 paid twice on a 100.00 invoice); a replay of a
  settling payment came back as a conflict for a payment that had succeeded.
  `sync_applied_ops` now remembers every applied operation id with its result,
  claimed before the operation runs and in the same savepoint as its effects,
  and a replay is answered `applied` with the stored result. Refused
  operations are not remembered, so they can be retried. Housekeeping sweeps
  the memory after 30 days, as it does idempotency keys. `payment.record` also
  takes a device-minted payment `id` (REST too), so the same payment under a
  new operation id is still one payment.
- **A reversed payment no longer counts as paid.** The reversal row carries a
  positive amount, and the invoice's paid total and the overpayment check
  summed every row: pay 40.00, reverse it, and the invoice read 80.00 paid.
  Every paid sum (server and device) now excludes reversals and reversed
  payments. Reversing is reachable for the first time:
  `POST /v1/invoices/{id}/payments/{paymentID}/reverse` and the
  `payment.reverse` operation, and on the client's Billing tab (tap a payment).
- **Corrections reach devices.** `payments` and `parq_responses` had no
  `bump_sync_seq` trigger, so a reversal (`reversed_by`) and a medical
  clearance (`cleared_at`) never moved past a device's cursor. Both now have
  the trigger and `updated_at`. Clearance has a route:
  `POST /v1/clients/{id}/parq/{responseID}/clearance`.
- **The cursor never skips a row committed out of order.** `server_seq` is
  drawn when a row is written, not when its transaction commits, so a pull
  could pass a row from a long transaction (a 200-operation push, a worker
  run) that committed a moment later, and the device never received it.
  `bump_sync_seq` now has each writing transaction reserve a sequence number
  and hold a shared advisory lock on it until it ends; a pull reads the
  high-water mark, then the lowest reservation still held, and stops below
  it. Rows above wait for the next pull rather than being stepped over.
  `GET /v1/sync/checkpoint` and the push's cursor use the same watermark.
- **`program.save` removes only what the device removed.** It used to delete
  every block, day and prescription its document omitted, so a device holding
  a null structure wiped the programme on its first rename. The app now sends
  `removed_ids` (worked out from the structure it last held, accumulated
  across saves folded into one queued operation) and the server deletes
  exactly those, keeping anything else it holds. A folded save takes a fresh
  operation id (keeping its place in the queue), because the server answers
  an id it has already applied without applying it again: reusing it would
  drop an edit made while the first save was in flight. An older app's
  whole-document save still prunes, except that an empty document over a
  programme with blocks is a `stale_program` conflict.
- **Attendance on a cancelled session is refused** (`session_cancelled`); it
  used to burn a credit and post revenue for a session nobody delivered.
- **"Sessions left this week" uses the practice's week.** The window always
  ended on the coming Tuesday; it now ends where `week_start` says the week
  does (Sunday or Saturday across much of the Gulf).

Already fixed by the merge, and checked rather than redone: pack prices that
do not divide by their credits (`packages.value_minor`), signed upload size
and type with a check on confirm, and rate limits on sign-in and public links.

## Single plan (2026-12-21)

PLAN-v2 settled on one plan with no client limits or gating, and nothing can
be bought in the app yet. Main's server, though, put every practice on a
14-day trial and then refused every write, sync included, with only an
operator's `cmd/admin` as the way out, and it capped a Starter tier at 25
active clients and one location.

- **One plan.** Starter is gone (migration `20260930090000_single_plan`
  moves any practice on it to Pro and the column refuses it), and with it the
  client and location caps, the feature gating (`RequireFeature`,
  `CheckRoom`) and their error codes. `trial` and `pro` remain as states for
  a store subscription to write through `subscription.Provider`.
- **No lock without a way to pay.** `PLAN_ENFORCEMENT` (default off) decides
  whether a lapsed plan makes the account read-only. Off, the guard lets
  everything through and `GET /v1/subscription` reports `enforced: false`,
  `lapsed: false` and no trial countdown. On, behaviour is main's: reads
  work, writes answer `402 subscription_inactive`.
- **Nothing to buy in the app.** Main's plan screen with its "email us to
  change plan" prompt is not ported (App Store 3.1.1), its strings and the
  "Upgrade to add more" refusals are removed, and the app's `planState()`
  reports no lock or countdown unless told the server enforces.

## The merge (2026-12-21)

One merge commit, `git -c merge.directoryRenames=false merge origin/main`
(main had moved `(tabs)/` under `dashboard/`, which would otherwise have
carried v2's new tab files with it).

**Server.** Four files conflicted and three problems did not:

- `cmd/api/main.go`: main's. Wiring now lives in `internal/app/app.go`, which
  every binary and test uses.
- `internal/app/app.go` (not flagged): it still passed only the programme
  seeder to signup, so new practices would have had no session types to book.
  Billing and Scheduling are now built before Auth and signup gets
  `auth.LibrarySeeders{Programming, Scheduling}`, as v2's `main.go` did.
- `internal/scheduling/session.go`: the insert keeps v2's
  `ON CONFLICT (id) DO NOTHING` and re-read (a retried offline booking
  converges) and main's `location_id`.
- `internal/sync/pull.go`: main's sequenced `session_types` (it fixes v2's
  own open item: a type created after a device's first sync never reached it)
  with v2's `structure` projection on `programs`.
- `internal/api/api_integration_test.go`: main's harness (`app.New`), with
  v2's `TestSignupSeedsBookableSessionTypes`.
- Not flagged: main's catalog test and `cmd/demo` both created a "1-on-1"
  type, which signup now seeds and names are unique per practice. The test
  uses "PT hour"; the demo scenario books the seeded type. `go run ./cmd/demo`
  records end to end again.

**App.** v2's app is kept file for file; main's route files and design system
are not in the tree. `schema.d.ts` is regenerated from the merged spec (it now
lists v2's five sync operations), and `npm run api-types` is back for CI's
drift check. `expo-splash-screen` is added at its SDK 54 version for
`app.config.ts`'s plugin. Main's i18n, plan, device, working-hours and forget
tests run here; its migrate, catalog and demo tests come back with the modules
they test.

**Repository.** The 16 MB `migrate` binary v2 had committed is gone, and
`/migrate` (with the other binaries) is ignored.

---

## v2 — the coaching half, in the iOS 27 idiom (2026-10-19)

Plan and decisions: [docs/PLAN-v2.md](docs/PLAN-v2.md). Trainer-only, manual
payments, new design system. The offline engine, outbox and ledger rules are
unchanged; everything below sits on top of them.

**App.** Rebuilt on a design system that is the platform's own on iOS —
NativeTabs (the Liquid Glass tab bar), `expo-glass-effect`, SF Symbols via
`expo-symbols`, Apple's semantic palette in light and dark — with glass and
Ionicons fallbacks drawn to the same shapes on web and Android. Five tabs:
Today (nudges ranked money-first, schedule with each client's programmed day),
Calendar (week strip, hour-by-hour day, fortnight agenda, thumb-first booking
with clashes struck through, weekly repeats), Clients (filters; a contact-card
profile with Overview / Training / Progress / Billing and WhatsApp/SMS
templates), Programs (builder that saves as you type; nine starter templates),
Business (earned from the ledger kept apart from collected and owed). The
logger opens on the programmed day with planned sets as rows to tick, a
double-progression suggestion with its reason, plate maths, warm-up ramps, an
automatic rest timer and PR detection.

**Server.** Five new sync operations, each honouring device-minted ids:
`session.book` (session and attendee ids), `session.reschedule`,
`session.cancel` (idempotent), `program.save` (the whole programme, upserted by
id and pruned; logs against removed days survive with the reference cleared)
and `program.assign`. The `programs` pull row now carries its structure, and
every save touches the row so an edit deep inside reaches other devices.
Signup seeds three session types alongside the exercise library, so a new
trainer can book on day one.

| | |
|---|---|
| Client tests | 107 offline, plus 8 against a live server |
| Server | all integration packages green; 7 new sync integration tests, 1 API test |
| Lint | `golangci-lint` 0 issues; `go vet` clean with and without `integration` |

### The bug the live run caught, again

Driving the client's real engine against a running server found one more
wire-format mismatch neither suite could: Postgres renders a timestamptz as
`2026-10-20T07:00:00+00:00`, the device writes `…07:00:00.000Z`, and every
time-window query on the device compares them as text. `+` sorts before `.`,
so a session starting exactly on a window's edge fell outside it — and under a
non-UTC database session the ordering would be wrong outright. Pulled
instants are now normalised to one canonical form at the sync boundary
(`canonicalInstant` in `app/src/sync/engine.ts`), which fixes every comparison
at once.

Two other things the new tests caught: the plate calculator loaded 225 lb as
45 + 35 + 5 + 2.5 a side (grams rounding back to pounds a hair under a plate),
and the existing API tests created a "1-on-1" session type that signup now
seeds.

### Next

~~Financial reports screen~~ (done, see "The business side"); goals, injuries and tags in intake; ~~share links
for a workout recap and a monthly progress report~~ (done, see "Share links"). (The worker and sequenced
session types, listed here before, arrived with the merge.)

---

## origin/main since Phase 1 (September 20–25)

History of the line merged in. Its server work is all here. Its app items
(the design system and shell, Arabic, Expo SDK 57, the recorded demo, the
delete-account and legal screens, the crash screen) describe main's app,
which the merge did not keep; see the top of this file.

### Product (September 20–23)

Built on a separate branch and brought together here:

- **Foundations.** Pack revenue no longer strands a rounding remainder. The
  API contract is enforced: every route must be in `api/openapi.yaml`, and
  the client's wire types are generated from it. Money renders in its
  currency's precision.
- **Design system and shell.** Light and dark, English and Arabic
  (right-to-left), and one navigation that serves the gym floor and the desk.
- **The demo is recorded from the real API**, byte for byte reproducible,
  and replays in the browser with no server.
- **Settings and account security.** Two-step sign-in, recovery codes,
  password reset by email, the devices list, and rate limits. Plans are
  state only, and a lapsed account goes read-only.
- **The worker**, with a leader lock, idempotent claims, and pack expiry at
  each practice's midnight.
- **Locations and a price list; onboarding and VAT** for the Gulf states.
- **Expo SDK 57**, merged in from its own branch.

### Launch preparation (September 25)

- **Configuration refuses to launch like a laptop.** `APP_ENV` must be set.
  Production refuses:
  - the example keys, or one key used for both jobs;
  - a database connection without enforced TLS;
  - localhost URLs;
  - plaintext mail;
  - missing legal details.
- **Media.** Upload URLs sign content type and length. Confirming an upload
  checks the real store. The API never creates a bucket in production, and
  refuses a public one. The presigner has run against a live S3 server.
- **Server hardening.**
  - The client address comes from the right-most proxy hop.
  - Public invoice links are rate limited.
  - HSTS is on.
  - Postgres enforces `statement_timeout`.
  - SMTP requires TLS.
  - Housekeeping deletes expired sessions and keys.
  - Error-level logs can go to Sentry, redacted.
- **Account deletion**, which both stores require. It deactivates at once,
  and after 30 days the worker purges every row and file. This is the one
  narrow exception to the append-only ledger, and the app role cannot use it.
- **Privacy policy and terms** at `/legal/privacy` and `/legal/terms`.
- **Docker deployment.** One server image, migrations before every start,
  and Caddy for TLS on one origin. It works with managed Postgres and S3/R2,
  or on a single box. CI builds the images and publishes on release tags.
- **The app for the stores.**
  - A delete-account screen, which also clears the device.
  - Links to the legal pages.
  - Unbuilt modules hidden, and the plan screen no longer sells them.
  - Icons and a splash screen.
  - `eas.json`, and a production build that refuses a missing or
    non-https API URL.
  - A crash screen instead of a white page.

### What launch preparation found

| Found | What would have happened |
|---|---|
| Every SECURITY DEFINER function belonged to the migrating role, and every table forces RLS on its owner. Only a superuser reads past that, and dev and CI migrated as one | On any managed Postgres, **nobody could sign in**: sign-in, refresh, password reset and shared invoices all failed. Found by migrating as an ordinary owner; seven API tests failed. The functions now belong to a `NOLOGIN` definer role, and CI migrates like production |
| The development role script granted default privileges for the role named `postgres` | A managed database's owner is rarely called that, so the app role would have had no rights at all |
| Presigned uploads signed neither type nor size | Any client could put an HTML page, or a gigabyte, at a key served as a progress photo |
| `EnsureBucket` created missing buckets, and never checked the policy its comment promised to | A typo in the bucket name would have created an empty second bucket. A public bucket would have started without complaint |
| `TRUST_PROXY` believed the left-most `X-Forwarded-For` | Behind a proxy, a guesser picks a fresh address for every sign-in attempt. Waiver signatures recorded the proxy's own address |
| STARTTLS only "when offered" | Anyone on the path strips the offer and reads reset links in the clear |
| An unset `APP_ENV` meant development | Forgetting one variable switched every production check off |
| The `.env.example` keys pass the 32-byte check | A server signing tokens with a key published in the repository |
| Caddy would not start with an empty ACME email | The first production deploy fails at the proxy |
| `minio/minio` no longer pulls | `make up` was broken for anyone without a cached image. Development and single-box installs now use SeaweedFS |
| A release build with no API URL falls back to `http://localhost` | The store build looks permanently offline on every phone |
| Nothing ever deleted expired refresh tokens, reset links or idempotency keys | Tables on the sign-in path grow for ever |

---

## Phase 1, as built (September 18–19)

### M0 — Foundation

Go 1.24 + chi + Postgres 16. Structured errors with stable machine codes the
client branches on, a logger that redacts medical notes and payment details
by key, UUIDv7 ids so offline rows keep identity, and a `money` type that is
integer minor units and refuses cross-currency arithmetic. Six ADRs in
[`docs/adr/`](docs/adr/) record the decisions that constrain everything after.

### M1 — Tenancy & authentication

Tenant isolation is enforced in Postgres, not Go. Every table carries
`tenant_id` with a row-level security policy, and the API connects as a role
that is **neither superuser nor `BYPASSRLS`** — so a handler that forgets to
scope gets zero rows rather than another trainer's clients.

Two bootstrapping problems were solved by tightening rather than loosening:
signup binds its transaction to the tenant it is about to create; login and
refresh resolve an email or token hash through narrow `SECURITY DEFINER`
functions with pinned `search_path`, rather than granting the app role a
blanket read.

Refresh tokens rotate and are tracked as a family — replaying a spent token
revokes the whole chain.

### M2 — Double-entry ledger

The module the product is built around. Prepaid packs credit **Deferred
Revenue**, a liability; revenue is recognised one session at a time, when the
training is actually delivered. Receiving money moves it between assets — it
does not earn it.

Guarantees live in the database because a rule in application code is one
forgotten call site from a corrupt ledger:

- A deferred constraint trigger asserts debits equal credits per entry at
  commit. A one-cent imbalance is physically rejected.
- Entries are append-only. Corrections are reversing entries carrying the
  original's date.

Verified by property tests over randomised sequences of sell / collect /
deliver / expense / undo.

### M3 — CRM, intake and private media

Client records, custom tags, PAR-Q, versioned waivers, biometrics, progress
photos. Medical notes are pgcrypto-encrypted and excluded from ordinary
profile fetches; a wrong key fails loudly rather than returning an empty field
that reads as "no conditions".

Client-to-client isolation is structural: policies narrow to the caller's own
row when a portal client id is bound, and show the whole roster when it isn't.

Media bytes never pass through the API — presigned URLs are minted only after
the row is read under RLS, so authorisation happens before the URL exists.

### M4 — Credits, scheduling and attendance · **Journey A**

Mark a session Completed → the credit burns → `DR Deferred / CR Training
Revenue` → the balance hits zero → the refusal on the next session carries
`remaining: 0, required: 1` so the app can offer a renewal.

Attendance lives on the **attendee**, not the session: in a semi-private slot
one client can complete while another no-shows, each with its own credit and
revenue consequence.

Double-booking is refused by a Postgres exclusion constraint over a buffered
time range, so two devices syncing offline bookings cannot both win. With a
15-minute buffer, 10:10 after a 09:00–10:00 session is refused and 10:15 is
accepted.

### M5 — Invoices, payments and sharing · **Journey B**

Issue → share a link over WhatsApp carrying the trainer's IBAN → client pays
off-platform → *Mark as Paid* → `settled`, receivables zero, 10 credits
available.

- **Gap-free invoice numbers**, required by tax law across much of the EU. A
  counter row taken `FOR UPDATE`, not a sequence — sequences are
  non-transactional, so a rolled-back issue would leave a hole.
- **Overdue is derived**, not stored. A stored flag needs a nightly job to
  stay truthful.
- The share link was the first unauthenticated surface: 32 random bytes, only
  the hash stored, revocable, with a payload assembled field by field so a
  field added later cannot leak by default.
- **Idempotency** finally uses the table that had sat unused since M0.

### M6 — Programming and the floor logger

Prescription and performance are kept as **separate facts** — collapsing them
would destroy the one thing progression tracking exists to show.

Sixty-six exercises seeded per tenant at signup, organised by movement
pattern rather than muscle, because that is how a coach checks a session is
balanced. Mesocycles hold blocks hold days hold prescriptions; a four-week
block repeats its days rather than storing twenty-eight copies.

Gym-floor behaviour:

- Logging a set upserts on (workout, exercise, set index), so a corrected
  typo does not create a second set three and an outbox replay converges.
- The PRD's single-tap cloning writes last session's numbers as
  **logged-but-not-completed** — prefilled numbers that silently counted as
  performed would put lifts in a client's history that never happened.
- Cloning skips warm-ups; progression counts working sets only, so a deload
  cannot read as a personal best.

### M7 — The sync engine and the app

**Server side.** Pull mirrors rows into local SQLite; **push carries
operations, not rows.**

That asymmetry is the load-bearing decision. A generic row upsert would be far
less code — the client sends an attendance row with status `completed`, the
server writes it — and it would be wrong. Marking attendance burns a credit and
posts revenue; writing the row directly does neither, so the calendar would say
the session happened while the books said nothing was earned. So the outbox
replays *intents*, each dispatching to the same service the online path uses.
There is no route around the rules.

Covered by a test that drains a morning of offline work — attendance, a
workout, cash in an envelope, a measurement — and then asserts the credit
burned, the revenue posted, the invoice settled and the trial balance still
balances.

Per-collection cursors behind an opaque token. A conflict is reported per
operation with the request still `200`, because a blanket failure would have
the outbox retry the eleven operations that succeeded.

**Client side.** Expo + expo-router, TypeScript strict, over a local SQLite
mirror. Every read hits the device; nothing on a gym floor waits for a network.

- **Today** — the roster, with the outcome buttons opening in place rather than
  pushing a screen. Journey A's hinge lives here: completing a session for a
  client at zero credits offers the renewal or an explicit overdraft, decided
  before the client leaves.
- **The floor logger** — one exercise at a time, numbers large enough to read
  at arm's length. *Repeat last session* clones last week's working sets as
  **logged but not completed**: greyed, waiting for a tap. Warm-ups are not
  cloned.
- **Clients** — searchable roster, profile with credits, receivables,
  measurements and recent volume.
- **Money** — Journey B's second half. The chase list, and two taps to record
  what arrived and how.
- **Sell a package** — Journey B's first half, and the one screen that is
  deliberately **online-only**: a gap-free invoice number comes from a counter
  the server holds under a row lock, and two devices issuing offline would both
  mint `2026-014`. The screen says so before the trainer starts typing. It ends
  by handing them a share link for WhatsApp.
- **Sync** — what is waiting and what was refused, in plain words, with the
  choice to send again or let it go.

Two rules the client keeps everywhere:

- **Optimistic about what the trainer chose, never about what the server
  owns.** An attendance mark shows instantly; the credit balance does not move,
  because which pack it comes from and what revenue it recognises are the
  server's decisions. A payment is recorded; the invoice is *not* marked
  settled, because whether it settles depends on what else has been paid and on
  the server's refusal to accept an overpayment.
- **A refused operation stops being retried and starts being shown.** Silently
  parking it leaves the trainer believing a session was marked when it was not.

The local write and the queued operation are one transaction, so a set can
never exist on the device without an operation to carry it — verified by a test
that fails the enqueue and asserts the set rolled back with it.

**Offline-minted ids are honoured by the server.** A device with no signal
queues `workout.start` and the sets logged against it in one batch, all
referencing the id the device chose. The server keeps that id, because there is
no way for an outbox to rewrite a queued operation's foreign keys from an
earlier operation's result — and because a server-minted id would bring the
same client back from the next pull as a second person. UUIDv7 on both sides is
what makes this safe to do.

Supplied ids are inserted `ON CONFLICT (id) DO NOTHING` and then re-read under
RLS, so a retried push converges instead of failing on a primary key, and an id
belonging to another tenant is refused rather than silently reported as
created.

---

### Bugs the tests caught in Phase 1

Worth recording, because each was a real defect in shipped-looking code:

| Milestone | Bug |
|---|---|
| M2 | An account whose only entries fell after the report date returned *no row* instead of a zero balance |
| M3 | `LatestParQ` ordered only by timestamp — ambiguous when offline rows sync together |
| M4 | A pack could exist without its matching liability, driving Deferred Revenue negative and **overstating profit** |
| M4 | Overdraft could not draw against an exhausted pack, so the first overdrawn session was wrongly refused |
| M4 | An overdrawn balance displayed `0` instead of `−1`, hiding the debt |
| M5 | Idempotent replays stored as `jsonb` came back with keys reordered, so a replay was not byte-identical |
| M7 | A single global sync cursor advanced past rows in other collections — data would have **silently never synced** |
| M7 | `withTransactionAsync` resolves to `void`, so the driver's `transaction()` returned undefined where callers expected a value |

#### The five the live run caught

Running the client against a real server for the first time found these. Every
one had passed both suites, because each side's tests asserted a wire format
that side had invented — the Go tests marshalled Go values, the TypeScript
tests asserted the JSON the client happened to send, and neither checked
`api/openapi.yaml`. Five of six offline operations were refused on the first
real push.

| Defect | Why it survived until now |
|---|---|
| The API published `format: date` but decoded into `time.Time`, which accepts only RFC 3339 — so every date a conforming client sent was rejected | The Go tests passed `time.Time` values, which marshal as timestamps. No test ever sent the format the spec promises |
| Offline-minted ids were discarded for workouts, clients, sets and measurements, so sets pushed in the same batch referenced a workout the server had never heard of | The integration test pushed **twice**, reading the server's id out of the first response — shaped around the flaw instead of exposing it. A real outbox drains in one batch |
| Sets came back from a pull under a different id and appeared **twice** on the floor logger, for ever | The server upserts sets on their natural key, so the server was consistent; only the device accumulated the duplicates |
| Selling a ten-session pack granted **100 credits**, and set revenue recognition to a tenth of the real price — so Deferred Revenue would never drain | `package_credits` is credits *per unit* and multiplies with quantity. The client test asserted the shape the client sent rather than what the server does with it |
| The web build could not make **a single network request**: `ApiClient` held `fetch` in a field and called it as a method, which a browser rejects as an illegal invocation | Every client test injects a `fetchImpl` stub, so the default path was never taken; the live test runs in Node, whose `fetch` does not care about its receiver. Only a real browser fails — and it surfaced as "No connection", so the app just looked permanently offline |

The credits one matters most: it corrupts the ledger, quietly, which is the
single thing this product exists to get right.

Driving the real UI in a browser also showed `synchronise` pulling *before*
pushing and then stopping — so a recorded payment left the invoice looking
unpaid until the next interval, up to 45 seconds later. It now pulls again
when a push changed something, because that is when the server decides
anything.

Two design self-corrections mid-build: `MarkDay` originally skipped
out-of-credit clients silently (a trainer would believe it worked); the credit
service originally had a broken `LinkJournalEntry` that could never execute,
replaced by a plan/apply split so the journal link is written at insert.

---

## What should be done next

In order. The product decisions they follow are in
[docs/PLAN-v2.md](docs/PLAN-v2.md).

1. ~~**Single plan, no read-only lock**~~ done.
2. **Server money and sync defects**: a replayed `payment.record`, reversed
   payments counted as paid, collections missing their sequence bump, the
   cursor and rows committed out of order, `program.save` pruning blocks a
   device never saw.
3. ~~**App data correctness**~~ done.
4. ~~**Onboarding**~~ done: welcome, sign-up, the set-up wizard and the
   checklist on Today.
5. ~~**Client goals**~~ done: goal records with progress from the log,
   measurements and attendance, nudges and goal-aware programme suggestions.
6. ~~**Intake**~~ done: PAR-Q with clearance, waiver with a drawn
   signature, starting measurements, client edit and archive.
7. ~~**Coach notes, injuries and tags**~~ done, with session prep.
8. ~~**Settings and account**~~ done: practice, payment details, session
   types, working hours, policies, password, two-step, devices, delete
   account, legal links, forgot password.
9. ~~**Logger**~~ done: swap exercise, edit and delete sets, notes.
10. ~~**Business**~~ done: reports, expenses, invoices, CSV, the price list in
    Sell a Package.
11. ~~**Share links**~~ done: a workout recap and a monthly progress report.
12. ~~**Progress photos and measurements**~~ done, with the invoice logo and
    erasing a client.
13. ~~**Arabic and right to left**~~ done across the app and the pages a
    client opens. The hosted legal pages need a human translator.
14. ~~**Accessibility and resilience**~~ done on the web build and in the
    source. Still to do on a phone: a pass with VoiceOver and TalkBack.
15. ~~**Retention insights, an ICS feed, recurring invoices**~~ done, with VAT
    on invoices.

Carried over from main: a payment provider (an App Store subscription, never
a link to buy outside it), data export, sweeping abandoned uploads, rate
limits across instances, crash reporting in the app, dates sent as
timestamps where the spec says `date`, PDF invoices
([ADR 0006](docs/adr/0006-invoice-pdf-rendering.md)).

---

## Running it

[RUNNING.md](RUNNING.md) for development, [LAUNCH.md](LAUNCH.md) for
production.

```bash
make verify              # Go: format, vet, lint, unit tests
make test-integration    # RLS, ledger, journeys, deletion, jobs (needs Postgres)
make app-verify          # client: typecheck, tests, bundle every route
```

Two integration runs are worth knowing about. The first is the live S3
test, which is skipped unless a store is given:

```bash
STORAGE_TEST_ENDPOINT=localhost:9000 STORAGE_TEST_ACCESS_KEY=minioadmin \
STORAGE_TEST_SECRET_KEY=minioadmin go test ./internal/media -run RealStore
```

The second is the suite against a database set up like production: an
owner that is not a superuser, and the app role from
`deploy/provision.sql`. CI does this on every push.

Start with [ADR 0001 (ledger)](docs/adr/0001-double-entry-ledger.md) and
[ADR 0002 (tenant isolation)](docs/adr/0002-tenant-isolation-via-rls.md).
