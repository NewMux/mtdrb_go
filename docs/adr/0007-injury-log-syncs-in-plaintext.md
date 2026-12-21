# ADR 0007: The injury log syncs, structured and in plaintext

Status: Accepted
Date: 2026-12-21

## Context

Trainers need a client's injuries in front of them before and during a
session: "left knee, moderate, no deep squats or lunges". Before this
decision the only health record was the emergency medical notes field, which
ADR 0003 encrypts with pgcrypto and which no sync projection carries. A
trainer on a gym floor with no signal could not see it, and nothing could warn
them that today's programme loads an injured knee.

Injuries are health data, so putting them on devices is a decision, not a
default.

## Decision

Keep an injury log (`client_injuries`) whose fields are structured coaching
data, and sync it to the trainer's devices in plaintext like goals and notes:

- where: `body_area` from a fixed list, and `side`;
- how bad: `severity` 1 to 3;
- where it stands: `active`, `recovering` or `resolved`, with `onset_on` and
  `resolved_on`;
- what to avoid: movement patterns (`avoid_categories`, the exercise
  categories) and named exercises (`avoid_exercise_ids`);
- a short name (`title`, 120 characters) and coaching note (`description`,
  1000 characters).

The device uses these offline: red flags on the profile and the Today prep
card, and a warning in the logger when a prescribed exercise's pattern or the
exercise itself is on an active or recovering injury's avoid list. The server
returns the same warnings when a programme is assigned.

Diagnoses, medication and medical history stay in the encrypted emergency
medical notes, which still never leave the server (ADR 0003). The app asks for
them to be left out where the injury is entered, and the server holds the coaching note to 1000
characters so the log does not become a second, unencrypted medical record.

The log is trainer-private: its row-level security policy admits no portal
session, like coach notes.

## Consequences

Good:
- Session prep and the logger's warnings work with no signal, which is where
  trainers actually are.
- Warnings are computed from data, not by rereading free text, so they are
  consistent between the device and the server.

Costs:
- Injury records sit in the device's local database, protected by the
  device's own storage encryption and the app sandbox, not by column
  encryption. Signing out clears them with the rest of the account's local
  data (G4).
- A trainer can still type a diagnosis into the coaching note. The limit and
  the hint reduce this; they cannot prevent it.
