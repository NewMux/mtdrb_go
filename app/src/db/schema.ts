/**
 * The local mirror of the server's schema.
 *
 * Only the tables a trainer needs on a gym floor with no signal are kept
 * locally. Reads always come from here, never from the network, which is what
 * makes the app usable in a basement — the sync engine's job is to keep this
 * honest in the background.
 *
 * Column names match the server's sync payload exactly, so a pulled row is
 * written without translation. Anything the server chooses not to send — an
 * encrypted medical note, a share token — simply has no column here.
 */

/** Tables the pull loop writes into, keyed by the collection name the server sends. */
export const SYNC_TABLES = [
  'tags',
  'clients',
  'biometric_entries',
  'progress_photos',
  'client_goals',
  'client_notes',
  'client_injuries',
  'parq_responses',
  'waivers',
  'waiver_signatures',
  'packages',
  'credit_transactions',
  'session_types',
  'sessions',
  'session_attendees',
  'invoices',
  'payments',
  'exercises',
  'programs',
  'program_assignments',
  'workout_sessions',
  'set_logs',
  'workout_exercises',
  'settings',
  'locations',
  'package_offers',
  'payment_methods',
  'expenses',
  'expense_categories',
  'recurring_invoices',
] as const;

export type SyncTable = (typeof SYNC_TABLES)[number];

/**
 * The schema every device started with — version 1.
 *
 * Frozen. A device that already has these tables will never run a changed
 * CREATE TABLE IF NOT EXISTS, so editing a statement here would silently fork
 * old devices from new ones. Changes go in UPGRADES instead.
 *
 * Deliberately loose about types: SQLite is dynamically typed anyway, and a
 * local schema that rejects a row the server considers valid would strand a
 * device. Money and loads stay integers, as they are everywhere else.
 */
export const BASE_SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS clients (
     id TEXT PRIMARY KEY NOT NULL,
     full_name TEXT NOT NULL,
     email TEXT, phone TEXT, date_of_birth TEXT,
     status TEXT NOT NULL DEFAULT 'active',
     emergency_contact_name TEXT, emergency_contact_phone TEXT,
     allow_overdraft INTEGER, default_rate_minor INTEGER,
     notes TEXT NOT NULL DEFAULT '',
     created_at TEXT, updated_at TEXT, deleted_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS clients_name_idx ON clients (full_name)`,

  `CREATE TABLE IF NOT EXISTS biometric_entries (
     id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
     measured_on TEXT NOT NULL, weight_grams INTEGER, body_fat_bp INTEGER,
     circumferences TEXT, notes TEXT NOT NULL DEFAULT '',
     created_at TEXT, updated_at TEXT, deleted_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS biometrics_client_idx ON biometric_entries (client_id, measured_on DESC)`,

  `CREATE TABLE IF NOT EXISTS parq_responses (
     id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
     answers TEXT, requires_clearance INTEGER, cleared_at TEXT, completed_at TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS waiver_signatures (
     id TEXT PRIMARY KEY NOT NULL, waiver_id TEXT, client_id TEXT NOT NULL,
     signed_name TEXT, signed_at TEXT, signature_media_id TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS packages (
     id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL, invoice_id TEXT,
     name TEXT, credits_total INTEGER, credits_remaining INTEGER,
     unit_price_minor INTEGER, currency TEXT, purchased_on TEXT,
     expires_at TEXT, status TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS packages_client_idx ON packages (client_id, status)`,

  `CREATE TABLE IF NOT EXISTS credit_transactions (
     id TEXT PRIMARY KEY NOT NULL, package_id TEXT, client_id TEXT,
     delta INTEGER, reason TEXT, session_attendee_id TEXT,
     journal_entry_id TEXT, memo TEXT, created_at TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS session_types (
     id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
     duration_minutes INTEGER, capacity INTEGER, credit_cost INTEGER,
     colour TEXT, archived_at TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY NOT NULL, session_type_id TEXT, series_id TEXT,
     starts_at TEXT NOT NULL, ends_at TEXT, status TEXT,
     location TEXT, notes TEXT, created_at TEXT, updated_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_calendar_idx ON sessions (starts_at)`,

  `CREATE TABLE IF NOT EXISTS session_attendees (
     id TEXT PRIMARY KEY NOT NULL, session_id TEXT NOT NULL, client_id TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'scheduled', credits_charged INTEGER DEFAULT 0,
     marked_at TEXT, notes TEXT, created_at TEXT, updated_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS attendees_session_idx ON session_attendees (session_id)`,

  `CREATE TABLE IF NOT EXISTS invoices (
     id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL, number TEXT,
     status TEXT, currency TEXT, total_minor INTEGER,
     issue_date TEXT, due_date TEXT, notes TEXT,
     payment_instructions_snapshot TEXT,
     issued_at TEXT, settled_at TEXT, voided_at TEXT,
     created_at TEXT, updated_at TEXT, deleted_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS invoices_client_idx ON invoices (client_id)`,

  `CREATE TABLE IF NOT EXISTS payments (
     id TEXT PRIMARY KEY NOT NULL, invoice_id TEXT NOT NULL, client_id TEXT,
     amount_minor INTEGER, currency TEXT, instrument TEXT, received_on TEXT,
     reference TEXT, notes TEXT, journal_entry_id TEXT,
     reversed_by TEXT, reverses_id TEXT, created_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS payments_invoice_idx ON payments (invoice_id)`,

  `CREATE TABLE IF NOT EXISTS exercises (
     id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, category TEXT,
     primary_muscle TEXT, equipment TEXT, instructions TEXT,
     video_url TEXT, demo_media_id TEXT, is_custom INTEGER, archived_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS exercises_name_idx ON exercises (name)`,

  `CREATE TABLE IF NOT EXISTS programs (
     id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, description TEXT,
     is_template INTEGER, archived_at TEXT, created_at TEXT, updated_at TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS program_assignments (
     id TEXT PRIMARY KEY NOT NULL, program_id TEXT, client_id TEXT,
     starts_on TEXT, ends_on TEXT, status TEXT, notes TEXT,
     created_at TEXT, updated_at TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS workout_sessions (
     id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL, assignment_id TEXT,
     day_id TEXT, session_id TEXT, week_number INTEGER,
     performed_on TEXT, status TEXT, notes TEXT,
     created_at TEXT, updated_at TEXT, deleted_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS workouts_client_idx ON workout_sessions (client_id, performed_on DESC)`,

  `CREATE TABLE IF NOT EXISTS set_logs (
     id TEXT PRIMARY KEY NOT NULL, workout_session_id TEXT NOT NULL,
     exercise_id TEXT NOT NULL, program_exercise_id TEXT,
     set_index INTEGER NOT NULL, reps INTEGER, load_grams INTEGER,
     rpe_tenths INTEGER, rir INTEGER, rest_seconds INTEGER, tempo TEXT,
     is_warmup INTEGER DEFAULT 0, completed INTEGER DEFAULT 1,
     notes TEXT, form_check_media_id TEXT, created_at TEXT, updated_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS set_logs_workout_idx ON set_logs (workout_session_id)`,
  `CREATE INDEX IF NOT EXISTS set_logs_history_idx ON set_logs (exercise_id)`,

  /**
   * The outbox.
   *
   * Every write the trainer makes lands here first and is applied to the local
   * tables optimistically, so the UI responds at once whether or not there is
   * signal. The engine drains it in queued order.
   *
   * `status` is not a nicety: an operation the server refused must stop being
   * retried and start being shown to the trainer, or the queue jams behind it
   * forever.
   */
  `CREATE TABLE IF NOT EXISTS outbox (
     id TEXT PRIMARY KEY NOT NULL,
     type TEXT NOT NULL,
     data TEXT NOT NULL,
     queued_at TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending',
     attempts INTEGER NOT NULL DEFAULT 0,
     last_attempt_at TEXT,
     error_code TEXT,
     error_message TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox (status, queued_at)`,

  /** Key/value for the sync cursor and similar device-local state. */
  `CREATE TABLE IF NOT EXISTS meta (
     key TEXT PRIMARY KEY NOT NULL,
     value TEXT NOT NULL
   )`,

];

/**
 * One step forward from the frozen base.
 *
 * `resync` names the collections whose rows are already on the device without
 * the columns this step adds. Pull drops columns a device does not know, and
 * the device's cursor is already past those rows, so without a resync the new
 * fields would reach a device only when each row next changed — possibly
 * never. The server restarts just those collections on the next pull.
 */
export interface SchemaUpgrade {
  version: number;
  statements: string[];
  resync?: SyncTable[];
}

/** Every step after version 1, in order. Append only. */
export const UPGRADES: SchemaUpgrade[] = [
  {
    // The practice's own row: the week the calendar draws, the hours a
    // booking must fit, and the plan state that decides whether the outbox
    // may send. One row, keyed by the tenant id.
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS settings (
         id TEXT PRIMARY KEY NOT NULL,
         business_name TEXT, currency TEXT, timezone TEXT, country TEXT,
         language TEXT, document_language TEXT, digits TEXT,
         week_start INTEGER, working_hours TEXT,
         session_timeout_days INTEGER, buffer_minutes INTEGER,
         allow_overdraft INTEGER, no_show_is_billable INTEGER, low_balance_threshold INTEGER,
         plan TEXT, plan_status TEXT, trial_ends_at TEXT, plan_renews_on TEXT,
         cancel_at_period_end INTEGER, updated_at TEXT
       )`,
    ],
    // A device from before this table still pulled the collection — and
    // dropped every row as unknown while its cursor moved past them.
    resync: ['settings'],
  },
  {
    // Where the practice works and what it sells. Sessions gain the place
    // they were booked at; the device already holds its sessions without
    // the column, so they are pulled again.
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS locations (
         id TEXT PRIMARY KEY NOT NULL,
         name TEXT NOT NULL, kind TEXT, address TEXT, region TEXT, colour TEXT,
         is_primary INTEGER, archived_at TEXT, updated_at TEXT
       )`,
      `CREATE TABLE IF NOT EXISTS package_offers (
         id TEXT PRIMARY KEY NOT NULL,
         name TEXT NOT NULL, description TEXT, kind TEXT, credits INTEGER,
         price_minor INTEGER, currency TEXT, price_includes_vat INTEGER,
         validity_days INTEGER, cycle TEXT, session_type_id TEXT,
         sort_order INTEGER, archived_at TEXT, updated_at TEXT
       )`,
      `ALTER TABLE sessions ADD COLUMN location_id TEXT`,
    ],
    resync: ['sessions', 'locations', 'package_offers'],
  },
  {
    // The practice's VAT registration, and whether its owner has been
    // through onboarding — the gate that decides whether a new account
    // lands on the setup wizard or on Today.
    version: 4,
    statements: [
      `ALTER TABLE settings ADD COLUMN vat_registered INTEGER`,
      `ALTER TABLE settings ADD COLUMN trn TEXT`,
      `ALTER TABLE settings ADD COLUMN vat_rate_bp INTEGER`,
      `ALTER TABLE settings ADD COLUMN prices_include_vat INTEGER`,
      `ALTER TABLE settings ADD COLUMN onboarded_at TEXT`,
    ],
    resync: ['settings'],
  },
  {
    // A programme's blocks, days and prescriptions, as one JSON document.
    //
    // The server sends the structure as an aggregate on the programme row
    // rather than as three more collections: a block edited in isolation is
    // not a thing a trainer does, and the builder saves the whole programme
    // at once.
    //
    // Before versioning, the redesigned app added this column with a bare
    // ALTER on every launch, and never pulled programmes again: a device
    // that synced them first kept a null structure, read it as "no blocks",
    // and the next edit saved an empty programme over the server's. Such a
    // device already has the column (migrate() lets that ADD COLUMN pass),
    // and the resync is what finally fills it in.
    version: 5,
    statements: [
      `ALTER TABLE programs ADD COLUMN structure TEXT`,
      `CREATE INDEX IF NOT EXISTS assignments_client_idx ON program_assignments (client_id, status)`,
      `CREATE INDEX IF NOT EXISTS attendees_client_idx ON session_attendees (client_id)`,
    ],
    resync: ['programs'],
  },
  {
    // What each client is working towards. Values are integers in the
    // metric's unit (grams, basis points, millimetres, seconds, sessions),
    // as on the server; progress is worked out on read (features/goals.ts).
    //
    // A device on an older app pulled this collection before it had the
    // table, dropped every row and moved its cursor past them.
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS client_goals (
         id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
         kind TEXT NOT NULL, metric TEXT NOT NULL, direction TEXT NOT NULL,
         title TEXT NOT NULL, exercise_id TEXT, site TEXT, distance_metres INTEGER,
         custom_unit TEXT NOT NULL DEFAULT '',
         baseline_value INTEGER, target_value INTEGER, current_value INTEGER, current_on TEXT,
         starts_on TEXT NOT NULL, target_date TEXT,
         status TEXT NOT NULL DEFAULT 'active', achieved_at TEXT,
         notes TEXT NOT NULL DEFAULT '',
         created_at TEXT, updated_at TEXT, deleted_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS client_goals_client_idx ON client_goals (client_id, status)`,
    ],
    resync: ['client_goals'],
  },
  {
    // Intake on a gym floor. The practice's waiver documents (a device shows
    // the text the client signs, so it needs it), whether a signature was
    // drawn, when a PAR-Q last changed, and the practice's tags with each
    // client's tag ids on its own row.
    //
    // Clients, signatures and PAR-Qs are already on the device without the
    // new columns, and an older app dropped every waiver and tag it was sent.
    version: 7,
    statements: [
      `CREATE TABLE IF NOT EXISTS waivers (
         id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
         version INTEGER NOT NULL DEFAULT 1, is_active INTEGER NOT NULL DEFAULT 1,
         created_at TEXT, updated_at TEXT
       )`,
      `CREATE TABLE IF NOT EXISTS tags (
         id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, colour TEXT,
         created_at TEXT, updated_at TEXT, deleted_at TEXT
       )`,
      `ALTER TABLE clients ADD COLUMN tag_ids TEXT`,
      `ALTER TABLE waiver_signatures ADD COLUMN drawn INTEGER`,
      `ALTER TABLE parq_responses ADD COLUMN updated_at TEXT`,
      `CREATE INDEX IF NOT EXISTS parq_client_idx ON parq_responses (client_id, completed_at DESC)`,
      `CREATE INDEX IF NOT EXISTS signatures_client_idx ON waiver_signatures (client_id)`,
    ],
    resync: ['clients', 'parq_responses', 'waivers', 'waiver_signatures', 'tags'],
  },
  {
    // The coach's timeline of notes and the injury log. Injuries are
    // structured (area, side, severity, status, what to avoid) so the
    // logger can warn offline; the avoid lists arrive as JSON arrays and are
    // kept as JSON text (ADR 0007).
    //
    // An older app pulled both collections before it had the tables, dropped
    // every row and moved its cursor past them.
    version: 8,
    statements: [
      `CREATE TABLE IF NOT EXISTS client_notes (
         id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
         kind TEXT NOT NULL DEFAULT 'note', body TEXT NOT NULL,
         pinned INTEGER NOT NULL DEFAULT 0, session_id TEXT, workout_id TEXT, author_id TEXT,
         noted_at TEXT NOT NULL, created_at TEXT, updated_at TEXT, deleted_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS client_notes_client_idx ON client_notes (client_id, noted_at DESC)`,
      `CREATE TABLE IF NOT EXISTS client_injuries (
         id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
         body_area TEXT NOT NULL, side TEXT NOT NULL DEFAULT 'none',
         title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
         severity INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active',
         avoid_categories TEXT, avoid_exercise_ids TEXT,
         onset_on TEXT, resolved_on TEXT,
         created_at TEXT, updated_at TEXT, deleted_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS client_injuries_client_idx ON client_injuries (client_id, status)`,
    ],
    resync: ['client_notes', 'client_injuries'],
  },
  {
    // What the practice says about paying and cancelling, and how clients pay
    // it: the settings screens edit both offline, so the device holds them.
    version: 9,
    statements: [
      `ALTER TABLE settings ADD COLUMN invoice_due_days INTEGER`,
      `ALTER TABLE settings ADD COLUMN invoice_note TEXT`,
      `ALTER TABLE settings ADD COLUMN cancellation_policy TEXT`,
      `CREATE TABLE IF NOT EXISTS payment_methods (
         id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL,
         details TEXT, instructions TEXT, is_default INTEGER NOT NULL DEFAULT 0,
         sort_order INTEGER NOT NULL DEFAULT 0, archived_at TEXT, updated_at TEXT
       )`,
    ],
    resync: ['settings', 'payment_methods'],
  },
  {
    // What happened to one place in a workout besides its sets: an exercise
    // swapped for another, and the note about it (features/logger.ts).
    //
    // Sets are pulled again because an older app did not know a set could be
    // removed: it kept every one it was told had gone.
    version: 10,
    statements: [
      `CREATE TABLE IF NOT EXISTS workout_exercises (
         id TEXT PRIMARY KEY NOT NULL, workout_session_id TEXT NOT NULL,
         slot_id TEXT NOT NULL, exercise_id TEXT NOT NULL,
         swapped_from_exercise_id TEXT, notes TEXT NOT NULL DEFAULT '',
         created_at TEXT, updated_at TEXT
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS workout_exercises_slot_idx ON workout_exercises (workout_session_id, slot_id)`,
      `CREATE INDEX IF NOT EXISTS workout_exercises_exercise_idx ON workout_exercises (exercise_id)`,
    ],
    resync: ['workout_exercises', 'set_logs'],
  },
  {
    // What the practice spends, written down where it is spent: the car park,
    // the kit shop. The categories are the server's expense accounts, by name.
    version: 11,
    statements: [
      `CREATE TABLE IF NOT EXISTS expenses (
         id TEXT PRIMARY KEY NOT NULL, spent_on TEXT NOT NULL,
         amount_minor INTEGER NOT NULL, currency TEXT, category TEXT NOT NULL,
         instrument TEXT, vendor TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
         receipt_media_id TEXT, voided_at TEXT, void_reason TEXT,
         created_at TEXT, updated_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS expenses_spent_idx ON expenses (spent_on)`,
      `CREATE TABLE IF NOT EXISTS expense_categories (
         id TEXT PRIMARY KEY NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
         is_system INTEGER NOT NULL DEFAULT 0, archived_at TEXT
       )`,
    ],
    resync: ['expenses', 'expense_categories'],
  },
  {
    // Progress photos: the synced rows, which hold no picture and no address,
    // and this device's own queue of pictures still to upload
    // (features/photos.ts). The queue is not a sync table: nothing is ever
    // pulled into it.
    //
    // Clients are pulled again because an older app, told a client had been
    // erased, hid them and kept everything it held about them (db/forget.ts).
    version: 12,
    statements: [
      `CREATE TABLE IF NOT EXISTS progress_photos (
         id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
         media_id TEXT NOT NULL, pose TEXT NOT NULL, taken_on TEXT NOT NULL,
         created_at TEXT, updated_at TEXT, deleted_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS progress_photos_client_idx ON progress_photos (client_id, taken_on)`,
      `CREATE TABLE IF NOT EXISTS photo_queue (
         id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
         pose TEXT NOT NULL, taken_on TEXT NOT NULL,
         file TEXT NOT NULL, content_type TEXT NOT NULL,
         media_id TEXT, problem TEXT, created_at TEXT NOT NULL
       )`,
      `ALTER TABLE settings ADD COLUMN logo_media_id TEXT`,
    ],
    resync: ['progress_photos', 'settings', 'clients'],
  },
  {
    // The VAT frozen on each invoice, invoices that repeat (their lines are
    // JSON text, as on the server), the language a client reads, and how long
    // without training makes one inactive.
    version: 13,
    statements: [
      `ALTER TABLE invoices ADD COLUMN net_minor INTEGER`,
      `ALTER TABLE invoices ADD COLUMN vat_minor INTEGER`,
      `ALTER TABLE invoices ADD COLUMN vat_rate_bp INTEGER`,
      `ALTER TABLE invoices ADD COLUMN vat_number TEXT`,
      `ALTER TABLE invoices ADD COLUMN recurring_invoice_id TEXT`,
      `ALTER TABLE clients ADD COLUMN language TEXT`,
      `ALTER TABLE settings ADD COLUMN inactive_after_days INTEGER`,
      `CREATE TABLE IF NOT EXISTS recurring_invoices (
         id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL,
         currency TEXT, lines TEXT NOT NULL, notes TEXT,
         cadence TEXT NOT NULL, every INTEGER NOT NULL DEFAULT 1,
         starts_on TEXT NOT NULL, ends_on TEXT, next_run_on TEXT, last_run_on TEXT,
         auto_issue INTEGER NOT NULL DEFAULT 0, due_days INTEGER, payment_method_id TEXT,
         paused_at TEXT, problem TEXT,
         created_at TEXT, updated_at TEXT, deleted_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS recurring_client_idx ON recurring_invoices (client_id)`,
    ],
    resync: ['invoices', 'clients', 'settings', 'recurring_invoices'],
  },
];

/** The version a device is at once every upgrade has run. */
export const SCHEMA_VERSION = UPGRADES.reduce((v, u) => Math.max(v, u.version), 1);
