package sync

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/crm"
	"github.com/NewMux/mtdrb_go/internal/expenses"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
	"github.com/NewMux/mtdrb_go/internal/programming"
	"github.com/NewMux/mtdrb_go/internal/scheduling"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Push carries operations, not rows.
//
// This is the load-bearing decision of the whole sync design. A generic row
// upsert would be far less code: the client sends a session_attendees row with
// status 'completed', the server writes it, done. It would also be wrong.
// Marking attendance burns a credit and posts revenue; writing the row
// directly does neither, so the calendar would say the session happened while
// the books said nothing was earned and the client's balance never moved.
//
// So the outbox replays *intents* — "mark this attendance", "log this set",
// "record this payment" — and each dispatches to the same service the online
// path uses. The rules cannot be bypassed because there is no route around
// them.

// OperationType names an intent the outbox can replay.
type OperationType string

const (
	// The PRD's offline set: log workouts, mark attendance, record cash.
	OpMarkAttendance  OperationType = "attendance.mark"
	OpStartWorkout    OperationType = "workout.start"
	OpLogSet          OperationType = "workout.log_set"
	OpCompleteWorkout OperationType = "workout.complete"

	// Corrections on the floor. A swap and a note are separate intents on the
	// same slot, so neither, sent late, undoes the other.
	OpDeleteSet    OperationType = "workout.delete_set"
	OpSwapExercise OperationType = "workout.swap_exercise"
	OpNoteExercise OperationType = "workout.note_exercise"

	OpRecordPayment OperationType = "payment.record"
	// A payment entered in error is corrected with a reversing payment, never
	// deleted (ADR 0001), and that correction is as offline as the mistake.
	OpReversePayment OperationType = "payment.reverse"

	// An invoice that repeats is an arrangement, not a posting: saved whole
	// and last-write-wins, with stopping it kept apart so that an edit from a
	// device that has not heard it was stopped cannot start it again.
	OpSaveRecurring   OperationType = "recurring_invoice.save"
	OpPauseRecurring  OperationType = "recurring_invoice.pause"
	OpDeleteRecurring OperationType = "recurring_invoice.delete"

	// Money out, with the same rules: a strict intent under the id the device
	// minted, and a mistake is voided rather than edited.
	OpRecordExpense OperationType = "expense.record"
	OpVoidExpense   OperationType = "expense.void"

	// Cheap to support offline and routinely done on a gym floor.
	OpCreateClient     OperationType = "client.create"
	OpUpdateClient     OperationType = "client.update"
	OpRecordBiometrics OperationType = "biometrics.record"
	OpDeleteBiometrics OperationType = "biometrics.delete"

	// Intake, done on a gym floor: the PAR-Q, a doctor's clearance, the
	// practice's waiver and the client's signature on it. Each is a strict
	// intent under the id the device minted (ADR 0004), and a signature
	// snapshots the text it was given on the server, as online.
	OpSubmitParQ    OperationType = "parq.submit"
	OpClearParQ     OperationType = "parq.clear"
	OpPublishWaiver OperationType = "waiver.publish"
	OpSignWaiver    OperationType = "waiver.sign"

	// Tags. A tag is saved whole and last-write-wins; a client's tags are
	// replaced as a set, so a replay cannot stack them.
	OpSaveTag       OperationType = "tag.save"
	OpDeleteTag     OperationType = "tag.delete"
	OpSetClientTags OperationType = "client.set_tags"

	// Goals. A goal is saved whole and last-write-wins, like a programme;
	// its status moves separately, so an edit from a device that has not
	// heard the goal was achieved cannot quietly reopen it.
	OpSaveGoal      OperationType = "goal.save"
	OpSetGoalStatus OperationType = "goal.status"

	// Coach notes and the injury log, last-write-wins like goals (ADR 0004).
	// An injury's status moves separately, so a stale edit can neither
	// reopen a resolved injury nor close one that flared up again.
	OpSaveNote        OperationType = "note.save"
	OpDeleteNote      OperationType = "note.delete"
	OpSaveInjury      OperationType = "injury.save"
	OpSetInjuryStatus OperationType = "injury.status"

	// The calendar. Booking carries the session and attendee ids the device
	// minted, so a session booked offline can be marked offline. Each is a
	// strict intent, not last-write-wins: the overlap constraint decides
	// whether a slot is free, and a clash comes back as a conflict.
	OpBookSession       OperationType = "session.book"
	OpRescheduleSession OperationType = "session.reschedule"
	OpCancelSession     OperationType = "session.cancel"

	// What the practice sells and how it is paid, edited in settings. Each is
	// saved whole and last-write-wins, and archived rather than deleted.
	OpSaveSessionType      OperationType = "session_type.save"
	OpArchiveSessionType   OperationType = "session_type.archive"
	OpSavePaymentMethod    OperationType = "payment_method.save"
	OpArchivePaymentMethod OperationType = "payment_method.archive"

	// Programming. A programme is saved whole and last-write-wins (ADR 0004):
	// a plan is recoverable in a way money is not.
	OpSaveProgram   OperationType = "program.save"
	OpAssignProgram OperationType = "program.assign"
)

// Operation is one queued intent from a client's outbox.
type Operation struct {
	// ID is minted by the client, so a replay is recognisable as the same
	// operation rather than a new one.
	ID   ids.ID          `json:"id"`
	Type OperationType   `json:"type"`
	Data json.RawMessage `json:"data"`
	// QueuedAt is when the device recorded it, used to apply a batch in the
	// order the trainer actually did things rather than the order they synced.
	QueuedAt time.Time `json:"queued_at"`
}

// OperationResult reports what became of one operation.
type OperationResult struct {
	ID      ids.ID          `json:"id"`
	Type    OperationType   `json:"type"`
	Status  string          `json:"status"` // applied | conflict | rejected
	Result  json.RawMessage `json:"result,omitempty"`
	Code    string          `json:"code,omitempty"`
	Message string          `json:"message,omitempty"`
}

// PushResult is the outcome of a batch.
type PushResult struct {
	Results []OperationResult `json:"results"`
	Applied int               `json:"applied"`
	// Conflicts are operations the server refused on business grounds — out of
	// credit, invoice already settled. The client surfaces these to the
	// trainer rather than resolving them, because a machine guessing at what
	// someone meant to do with money is worse than asking.
	Conflicts int `json:"conflicts"`
	Rejected  int `json:"rejected"`
	// Cursor is the opaque pull cursor as of this push, so a client can pull
	// its own writes back without an extra round trip.
	Cursor string `json:"cursor"`
}

// Dependencies are the services push dispatches into.
type Dependencies struct {
	CRM         *crm.Service
	Scheduling  *scheduling.Service
	Billing     *billing.Service
	Expenses    *expenses.Service
	Programming *programming.Service
}

// maxBatchSize bounds one push. A device that has been offline for a week
// syncs in several batches rather than one request the server must hold whole.
const maxBatchSize = 200

// Push applies a batch of queued operations.
//
// Each operation runs in its own savepoint. One client being out of credit
// must not discard the eleven other sessions the trainer logged that morning,
// and a failed operation must leave nothing behind.
//
// Ordering matters and is respected: operations apply in the order the device
// queued them, because "start workout" then "log set" is not the same as the
// reverse, and two attendance marks on one session resolve to the last thing
// the trainer actually decided.
func (s *Service) Push(ctx context.Context, tx pgx.Tx, tenantID ids.ID, deps Dependencies, ops []Operation, actor *ids.ID) (PushResult, error) {
	if len(ops) > maxBatchSize {
		return PushResult{}, errs.Invalid(errs.CodeValidation,
			"a push may carry at most %d operations, got %d", maxBatchSize, len(ops)).
			WithField("operations", "too many in one batch")
	}

	sorted := make([]Operation, len(ops))
	copy(sorted, ops)
	stableSortByQueuedAt(sorted)

	result := PushResult{Results: make([]OperationResult, 0, len(sorted))}

	for _, op := range sorted {
		if _, err := tx.Exec(ctx, "SAVEPOINT sync_op"); err != nil {
			return PushResult{}, errs.Internal(err, "open savepoint")
		}

		payload, err := s.applyOnce(ctx, tx, tenantID, deps, op, actor)
		if err == nil {
			if _, relErr := tx.Exec(ctx, "RELEASE SAVEPOINT sync_op"); relErr != nil {
				return PushResult{}, errs.Internal(relErr, "release savepoint")
			}
			result.Results = append(result.Results, OperationResult{
				ID: op.ID, Type: op.Type, Status: "applied", Result: payload,
			})
			result.Applied++
			continue
		}

		if _, rbErr := tx.Exec(ctx, "ROLLBACK TO SAVEPOINT sync_op"); rbErr != nil {
			return PushResult{}, errs.Internal(rbErr, "roll back savepoint")
		}

		// An internal failure is the server's problem, not the client's, so it
		// aborts the batch rather than being reported back as if the trainer
		// had done something wrong.
		kind := errs.KindOf(err)
		if kind == errs.KindInternal {
			return PushResult{}, err
		}

		status := "rejected"
		if kind == errs.KindConflict || kind == errs.KindUnprocessed {
			status = "conflict"
			result.Conflicts++
		} else {
			result.Rejected++
		}
		result.Results = append(result.Results, OperationResult{
			ID: op.ID, Type: op.Type, Status: status,
			Code: errs.CodeOf(err), Message: messageOf(err),
		})
	}

	cursor, err := s.Checkpoint(ctx, tx)
	if err != nil {
		return PushResult{}, err
	}
	result.Cursor = cursor.Encode()
	return result, nil
}

// applyOnce applies an operation the first time its id is seen, and answers
// a replay with the result the first application returned.
//
// The outbox resends a batch whose acknowledgement it never received, and
// the server cannot tell that from a new batch except by the operation ids.
// Converging is not enough for an intent: a replayed payment.record used to
// record the payment again, a replayed attendance.mark could re-mark a status
// the trainer has since changed, and a replayed client.update could put back
// a name edited since. So each applied operation is remembered with its
// result (sync_applied_ops), in the same savepoint as its effects: an
// operation that fails leaves no memory behind and can be retried.
//
// The memory row is claimed before the operation runs. A second push of the
// same operation, arriving while the first is still in flight, waits on that
// row and then reads the first one's answer, rather than both applying it.
func (s *Service) applyOnce(ctx context.Context, tx pgx.Tx, tenantID ids.ID, deps Dependencies, op Operation, actor *ids.ID) (json.RawMessage, error) {
	if op.ID == ids.Nil {
		return nil, errs.Invalid(errs.CodeValidation, "operation %s has no id", op.Type).
			WithField("id", "is required, so that a replay is recognised")
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO sync_applied_ops (tenant_id, op_id, op_type) VALUES ($1, $2, $3)
		ON CONFLICT (tenant_id, op_id) DO NOTHING`, tenantID, op.ID, string(op.Type))
	if err != nil {
		return nil, errs.Internal(err, "claim sync operation")
	}
	if tag.RowsAffected() == 0 {
		var storedType string
		var stored []byte
		if err := tx.QueryRow(ctx,
			`SELECT op_type, result FROM sync_applied_ops WHERE op_id = $1`, op.ID,
		).Scan(&storedType, &stored); err != nil {
			return nil, errs.Internal(err, "read applied sync operation")
		}
		if storedType != string(op.Type) {
			return nil, errs.Invalid(errs.CodeOperationIDReused,
				"operation id %s was already used for a %s operation", op.ID, storedType).
				WithField("id", "must be new for each operation")
		}
		return json.RawMessage(stored), nil
	}

	payload, err := s.apply(ctx, tx, tenantID, deps, op, actor)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx,
		`UPDATE sync_applied_ops SET result = $2 WHERE op_id = $1`, op.ID, []byte(payload)); err != nil {
		return nil, errs.Internal(err, "remember sync operation")
	}
	return payload, nil
}

// errNeedsID refuses a document saved without the id its device minted.
func errNeedsID(what string) error {
	return errs.Invalid(errs.CodeValidation, "%s needs the id the device minted", what).
		WithField("id", "is required")
}

// ownerOnly holds the outbox to the rule the endpoints keep: only the owner
// changes where the practice's money goes. A call with no principal is the
// server's own.
func ownerOnly(ctx context.Context) error {
	if _, ok := tenancy.FromContext(ctx); !ok {
		return nil
	}
	_, err := tenancy.RequireOwner(ctx)
	return err
}

// trainerOnly keeps a portal session, which may sync, away from what the
// practice sells.
func trainerOnly(ctx context.Context) error {
	if _, ok := tenancy.FromContext(ctx); !ok {
		return nil
	}
	_, err := tenancy.RequireTrainer(ctx)
	return err
}

// apply dispatches one operation to the service that owns it.
func (s *Service) apply(ctx context.Context, tx pgx.Tx, tenantID ids.ID, deps Dependencies, op Operation, actor *ids.ID) (json.RawMessage, error) {
	switch op.Type {

	case OpMarkAttendance:
		var in struct {
			AttendeeID     ids.ID                      `json:"attendee_id"`
			Status         scheduling.AttendanceStatus `json:"status"`
			Notes          string                      `json:"notes"`
			AllowOverdraft bool                        `json:"allow_overdraft"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Scheduling.Mark(ctx, tx, tenantID, scheduling.MarkInput{
			AttendeeID: in.AttendeeID, Status: in.Status, Notes: in.Notes,
			MarkedBy: actor, AllowOverdraft: in.AllowOverdraft,
		})
		return encode(out, err)

	case OpStartWorkout:
		var in struct {
			ID           *ids.ID     `json:"id"`
			ClientID     ids.ID      `json:"client_id"`
			AssignmentID *ids.ID     `json:"assignment_id"`
			DayID        *ids.ID     `json:"day_id"`
			SessionID    *ids.ID     `json:"session_id"`
			WeekNumber   int         `json:"week_number"`
			PerformedOn  *dates.Date `json:"performed_on"`
			Notes        string      `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		start := programming.StartWorkoutInput{
			ID: in.ID, ClientID: in.ClientID, AssignmentID: in.AssignmentID, DayID: in.DayID,
			SessionID: in.SessionID, WeekNumber: in.WeekNumber, Notes: in.Notes,
		}
		start.PerformedOn = in.PerformedOn.OrElse(time.Time{})
		out, err := deps.Programming.StartWorkout(ctx, tx, tenantID, start)
		return encode(out, err)

	case OpLogSet:
		var in struct {
			ID                *ids.ID `json:"id"`
			WorkoutID         ids.ID  `json:"workout_id"`
			ExerciseID        ids.ID  `json:"exercise_id"`
			ProgramExerciseID *ids.ID `json:"program_exercise_id"`
			SetIndex          int     `json:"set_index"`
			Reps              *int    `json:"reps"`
			LoadGrams         *int    `json:"load_grams"`
			RPETenths         *int    `json:"rpe_tenths"`
			RIR               *int    `json:"rir"`
			RestSeconds       *int    `json:"rest_seconds"`
			Tempo             string  `json:"tempo"`
			IsWarmup          bool    `json:"is_warmup"`
			Completed         *bool   `json:"completed"`
			Notes             string  `json:"notes"`
			FormCheckMediaID  *ids.ID `json:"form_check_media_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		// LogSet upserts on (workout, exercise, set index), so replaying this
		// converges on the same set rather than stacking duplicates.
		out, err := deps.Programming.LogSet(ctx, tx, tenantID, programming.LogSetInput{
			ID: in.ID, WorkoutID: in.WorkoutID, ExerciseID: in.ExerciseID,
			ProgramExerciseID: in.ProgramExerciseID, SetIndex: in.SetIndex,
			Reps: in.Reps, LoadGrams: in.LoadGrams, RPETenths: in.RPETenths,
			RIR: in.RIR, RestSeconds: in.RestSeconds, Tempo: in.Tempo,
			IsWarmup: in.IsWarmup, Completed: in.Completed, Notes: in.Notes,
			FormCheckMediaID: in.FormCheckMediaID,
		})
		return encode(out, err)

	case OpDeleteSet:
		var in struct {
			ID         ids.ID `json:"id"`
			WorkoutID  ids.ID `json:"workout_id"`
			ExerciseID ids.ID `json:"exercise_id"`
			SetIndex   int    `json:"set_index"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		removed, err := deps.Programming.DeleteSet(ctx, tx, programming.DeleteSetInput{
			SetID: in.ID, WorkoutID: in.WorkoutID, ExerciseID: in.ExerciseID, SetIndex: in.SetIndex,
		})
		return encode(map[string]any{"set_id": in.ID, "deleted": removed}, err)

	case OpSwapExercise:
		var in struct {
			ID                    *ids.ID `json:"id"`
			WorkoutID             ids.ID  `json:"workout_id"`
			SlotID                ids.ID  `json:"slot_id"`
			ExerciseID            ids.ID  `json:"exercise_id"`
			SwappedFromExerciseID *ids.ID `json:"swapped_from_exercise_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Programming.SwapExercise(ctx, tx, tenantID, programming.SwapExerciseInput{
			ID: in.ID, WorkoutID: in.WorkoutID, SlotID: in.SlotID,
			ExerciseID: in.ExerciseID, SwappedFromID: in.SwappedFromExerciseID,
		})
		return encode(out, err)

	case OpNoteExercise:
		var in struct {
			ID         *ids.ID `json:"id"`
			WorkoutID  ids.ID  `json:"workout_id"`
			SlotID     ids.ID  `json:"slot_id"`
			ExerciseID ids.ID  `json:"exercise_id"`
			Notes      string  `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Programming.NoteExercise(ctx, tx, tenantID, programming.NoteExerciseInput{
			ID: in.ID, WorkoutID: in.WorkoutID, SlotID: in.SlotID, ExerciseID: in.ExerciseID, Notes: in.Notes,
		})
		return encode(out, err)

	case OpCompleteWorkout:
		var in struct {
			WorkoutID ids.ID `json:"workout_id"`
			Notes     string `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Programming.CompleteWorkout(ctx, tx, in.WorkoutID, in.Notes)
		return encode(out, err)

	case OpRecordPayment:
		var in struct {
			ID          *ids.ID           `json:"id"`
			InvoiceID   ids.ID            `json:"invoice_id"`
			AmountMinor int64             `json:"amount_minor"`
			Currency    string            `json:"currency"`
			Instrument  ledger.Instrument `json:"instrument"`
			ReceivedOn  *dates.Date       `json:"received_on"`
			Reference   string            `json:"reference"`
			Notes       string            `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		// Cash recorded in a basement is the case ADR 0004 is about. It is
		// never last-write-wins: an invoice already settled by another device
		// comes back as a conflict for the trainer to look at.
		pay := billing.RecordPaymentInput{
			ID:         in.ID,
			InvoiceID:  in.InvoiceID,
			Amount:     money.New(in.AmountMinor, in.Currency),
			Instrument: in.Instrument, Reference: in.Reference,
			Notes: in.Notes, RecordedBy: actor,
		}
		pay.ReceivedOn = in.ReceivedOn.OrElse(time.Time{})
		out, err := deps.Billing.RecordPayment(ctx, tx, tenantID, pay)
		return encode(out, err)

	case OpReversePayment:
		var in struct {
			ID        *ids.ID `json:"id"`
			PaymentID ids.ID  `json:"payment_id"`
			Reason    string  `json:"reason"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Billing.ReversePayment(ctx, tx, tenantID, billing.ReversePaymentInput{
			ID: in.ID, PaymentID: in.PaymentID, Reason: in.Reason, By: actor,
		})
		return encode(out, err)

	case OpRecordExpense:
		var in expenses.RecordRequest
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == nil || *in.ID == ids.Nil {
			return nil, errNeedsID("an expense")
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		// Defaulting to the server's today would date it when the phone next
		// found signal, perhaps in another month.
		if in.SpentOn == nil || in.SpentOn.IsZero() {
			return nil, errs.Invalid(errs.CodeValidation, "an expense queued on a device needs its date").
				WithField("spent_on", "is required")
		}
		out, err := deps.Expenses.Record(ctx, tx, tenantID, in.ToInput(actor))
		return encode(out, err)

	case OpVoidExpense:
		var in struct {
			ExpenseID ids.ID `json:"expense_id"`
			Reason    string `json:"reason"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		out, err := deps.Expenses.Void(ctx, tx, in.ExpenseID, in.Reason, actor)
		return encode(out, err)

	case OpSaveRecurring:
		var in billing.RecurringRequest
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == nil || *in.ID == ids.Nil {
			return nil, errNeedsID("a repeating invoice")
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		out, err := deps.Billing.SaveRecurring(ctx, tx, tenantID, actor, in.Input())
		return encode(out, err)

	case OpPauseRecurring:
		var in struct {
			ID     ids.ID `json:"id"`
			Paused bool   `json:"paused"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		out, err := deps.Billing.PauseRecurring(ctx, tx, tenantID, in.ID, in.Paused)
		return encode(out, err)

	case OpDeleteRecurring:
		var in struct {
			ID ids.ID `json:"id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		if err := deps.Billing.DeleteRecurring(ctx, tx, in.ID); err != nil {
			return nil, err
		}
		return encode(map[string]any{"id": in.ID, "deleted": true}, nil)

	case OpCreateClient:
		var in struct {
			ID                    *ids.ID     `json:"id"`
			FullName              string      `json:"full_name"`
			Email                 *string     `json:"email"`
			Phone                 *string     `json:"phone"`
			DateOfBirth           *dates.Date `json:"date_of_birth"`
			Status                crm.Status  `json:"status"`
			EmergencyContactName  *string     `json:"emergency_contact_name"`
			EmergencyContactPhone *string     `json:"emergency_contact_phone"`
			AllowOverdraft        *bool       `json:"allow_overdraft"`
			DefaultRateMinor      *int64      `json:"default_rate_minor"`
			Language              *string     `json:"language"`
			Notes                 string      `json:"notes"`
			TagIDs                []ids.ID    `json:"tag_ids"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.CRM.Create(ctx, tx, tenantID, crm.CreateInput{
			ID: in.ID, FullName: in.FullName, Email: in.Email, Phone: in.Phone,
			DateOfBirth: in.DateOfBirth.TimePtr(), Status: in.Status,
			EmergencyContactName: in.EmergencyContactName, EmergencyContactPhone: in.EmergencyContactPhone,
			AllowOverdraft: in.AllowOverdraft, DefaultRateMinor: in.DefaultRateMinor, Language: in.Language,
			Notes: in.Notes, TagIDs: in.TagIDs,
		})
		return encode(out, err)

	case OpUpdateClient:
		var in struct {
			ClientID ids.ID `json:"client_id"`
			crm.ClientPatch
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		// Profile edits are the one place ADR 0004's last-write-wins applies:
		// losing a redundant note is acceptable, blocking the trainer is not.
		// Only the fields the device sent change, so two devices editing
		// different fields both keep their edit; null clears a field. Archiving
		// and pausing are edits of the status.
		out, err := deps.CRM.Update(ctx, tx, in.ClientID, in.Input())
		return encode(out, err)

	case OpSubmitParQ:
		var in struct {
			ID       ids.ID `json:"id"`
			ClientID ids.ID `json:"client_id"`
			// Answers carry yes or no only. A PAR-Q's follow-up detail is
			// medical free text, which never travels through sync (ADR 0003):
			// it belongs in the encrypted medical notes, set online.
			Answers []struct {
				Question crm.ParQQuestion `json:"question"`
				Yes      bool             `json:"yes"`
			} `json:"answers"`
			CompletedAt *time.Time `json:"completed_at"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "a PAR-Q needs the id the device minted").
				WithField("id", "is required")
		}
		answers := make([]crm.ParQAnswer, 0, len(in.Answers))
		for _, a := range in.Answers {
			answers = append(answers, crm.ParQAnswer{Question: a.Question, Yes: a.Yes})
		}
		completedAt := in.CompletedAt
		if completedAt == nil && !op.QueuedAt.IsZero() {
			queued := op.QueuedAt
			completedAt = &queued
		}
		id := in.ID
		out, err := deps.CRM.RecordParQ(ctx, tx, tenantID, crm.ParQInput{
			ID: &id, ClientID: in.ClientID, Answers: answers, CompletedAt: completedAt,
		})
		return encode(out, err)

	case OpClearParQ:
		var in struct {
			ResponseID ids.ID     `json:"response_id"`
			ClientID   ids.ID     `json:"client_id"`
			ClearedAt  *time.Time `json:"cleared_at"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		at := in.ClearedAt
		if at == nil && !op.QueuedAt.IsZero() {
			queued := op.QueuedAt
			at = &queued
		}
		out, err := deps.CRM.RecordMedicalClearance(ctx, tx, in.ClientID, in.ResponseID, at)
		return encode(out, err)

	case OpPublishWaiver:
		var in struct {
			ID    ids.ID `json:"id"`
			Title string `json:"title"`
			Body  string `json:"body"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "a waiver needs the id the device minted").
				WithField("id", "is required")
		}
		out, err := deps.CRM.PublishWaiver(ctx, tx, tenantID, &in.ID, in.Title, in.Body)
		return encode(out, err)

	case OpSignWaiver:
		var in struct {
			ID           ids.ID     `json:"id"`
			WaiverID     ids.ID     `json:"waiver_id"`
			ClientID     ids.ID     `json:"client_id"`
			SignedName   string     `json:"signed_name"`
			SignatureSVG *string    `json:"signature_svg"`
			SignedAt     *time.Time `json:"signed_at"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "a signature needs the id the device minted").
				WithField("id", "is required")
		}
		at := in.SignedAt
		if at == nil && !op.QueuedAt.IsZero() {
			queued := op.QueuedAt
			at = &queued
		}
		id := in.ID
		// No address is recorded: the push comes from wherever the device
		// found signal, not from where the client signed.
		out, err := deps.CRM.Sign(ctx, tx, tenantID, crm.SignInput{
			ID: &id, WaiverID: in.WaiverID, ClientID: in.ClientID,
			SignedName: in.SignedName, SVG: in.SignatureSVG, SignedAt: at,
		})
		if errs.CodeOf(err) == "already_signed" {
			// Signed on another device first. The trainer's intent — this
			// client has signed this waiver — holds, so the first signature
			// is the answer, and the device drops its own copy on the next
			// pull (one signature per client and waiver).
			return encode(deps.CRM.SignatureOf(ctx, tx, in.ClientID, in.WaiverID))
		}
		return encode(out, err)

	case OpSaveTag:
		var in struct {
			ID     ids.ID  `json:"id"`
			Name   string  `json:"name"`
			Colour *string `json:"colour"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "a tag needs the id the device minted").
				WithField("id", "is required")
		}
		out, err := deps.CRM.SaveTag(ctx, tx, tenantID, &in.ID, in.Name, in.Colour)
		return encode(out, err)

	case OpDeleteTag:
		var in struct {
			TagID ids.ID `json:"tag_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := deps.CRM.RemoveTag(ctx, tx, in.TagID); err != nil {
			return nil, err
		}
		return encode(map[string]any{"id": in.TagID, "deleted": true}, nil)

	case OpSetClientTags:
		var in struct {
			ClientID ids.ID   `json:"client_id"`
			TagIDs   []ids.ID `json:"tag_ids"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := deps.CRM.SetTags(ctx, tx, tenantID, in.ClientID, in.TagIDs); err != nil {
			return nil, err
		}
		out, err := deps.CRM.Get(ctx, tx, in.ClientID)
		return encode(out, err)

	case OpRecordBiometrics:
		var in struct {
			ID             *ids.ID          `json:"id"`
			ClientID       ids.ID           `json:"client_id"`
			MeasuredOn     *dates.Date      `json:"measured_on"`
			WeightGrams    *int32           `json:"weight_grams"`
			BodyFatBP      *int32           `json:"body_fat_bp"`
			Circumferences map[string]int32 `json:"circumferences"`
			Notes          string           `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		bio := crm.BiometricInput{
			ID: in.ID, ClientID: in.ClientID, WeightGrams: in.WeightGrams,
			BodyFatBP: in.BodyFatBP, Circumferences: in.Circumferences, Notes: in.Notes,
		}
		bio.MeasuredOn = in.MeasuredOn.OrElse(time.Time{})
		out, err := deps.CRM.RecordBiometrics(ctx, tx, tenantID, bio)
		return encode(out, err)

	case OpDeleteBiometrics:
		var in struct {
			ID       ids.ID `json:"id"`
			ClientID ids.ID `json:"client_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		if err := deps.CRM.DeleteBiometrics(ctx, tx, in.ClientID, in.ID); err != nil {
			return nil, err
		}
		return encode(map[string]any{"id": in.ID, "deleted": true}, nil)

	case OpSaveGoal:
		var in crm.GoalPayload
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "a goal needs the id the device minted").
				WithField("id", "is required")
		}
		out, err := deps.CRM.SaveGoal(ctx, tx, tenantID, in.Input())
		return encode(out, err)

	case OpSetGoalStatus:
		var in struct {
			GoalID     ids.ID         `json:"goal_id"`
			Status     crm.GoalStatus `json:"status"`
			AchievedAt *time.Time     `json:"achieved_at"`
			AchievedOn *dates.Date    `json:"achieved_on"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		// When the trainer marked it, not when the device found signal: the
		// moment the device sent, else the day it named, else when it queued
		// the operation.
		at := in.AchievedAt
		if at == nil {
			at = in.AchievedOn.TimePtr()
		}
		if at == nil && !op.QueuedAt.IsZero() {
			queued := op.QueuedAt
			at = &queued
		}
		out, err := deps.CRM.SetGoalStatus(ctx, tx, in.GoalID, in.Status, at)
		return encode(out, err)

	case OpSaveNote:
		var in crm.NotePayload
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "a note needs the id the device minted").
				WithField("id", "is required")
		}
		// Written when the trainer wrote it, not when the device found
		// signal: the moment it sent, else when it queued the operation.
		note := in.Input(actor)
		note.QueuedAt = op.QueuedAt
		out, err := deps.CRM.SaveNote(ctx, tx, tenantID, note)
		return encode(out, err)

	case OpDeleteNote:
		var in struct {
			NoteID ids.ID `json:"note_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.CRM.DeleteNote(ctx, tx, in.NoteID)
		return encode(out, err)

	case OpSaveInjury:
		var in crm.InjuryPayload
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errs.Invalid(errs.CodeValidation, "an injury needs the id the device minted").
				WithField("id", "is required")
		}
		out, err := deps.CRM.SaveInjury(ctx, tx, tenantID, in.Input())
		return encode(out, err)

	case OpSetInjuryStatus:
		var in struct {
			InjuryID   ids.ID           `json:"injury_id"`
			Status     crm.InjuryStatus `json:"status"`
			ResolvedOn *dates.Date      `json:"resolved_on"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		// The day the trainer named, else the day the device queued it.
		on := in.ResolvedOn.TimePtr()
		if on == nil && !op.QueuedAt.IsZero() {
			queued := op.QueuedAt
			on = &queued
		}
		out, err := deps.CRM.SetInjuryStatus(ctx, tx, in.InjuryID, in.Status, on)
		return encode(out, err)

	case OpBookSession:
		var in struct {
			ID            *ids.ID   `json:"id"`
			SessionTypeID ids.ID    `json:"session_type_id"`
			StartsAt      time.Time `json:"starts_at"`
			ClientIDs     []ids.ID  `json:"client_ids"`
			AttendeeIDs   []ids.ID  `json:"attendee_ids"`
			Location      string    `json:"location"`
			Notes         string    `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Scheduling.Book(ctx, tx, tenantID, scheduling.BookInput{
			ID: in.ID, AttendeeIDs: in.AttendeeIDs, SessionTypeID: in.SessionTypeID,
			StartsAt: in.StartsAt, ClientIDs: in.ClientIDs, Location: in.Location, Notes: in.Notes,
		})
		return encode(out, err)

	case OpRescheduleSession:
		var in struct {
			SessionID ids.ID    `json:"session_id"`
			StartsAt  time.Time `json:"starts_at"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Scheduling.Reschedule(ctx, tx, tenantID, in.SessionID, in.StartsAt)
		return encode(out, err)

	case OpCancelSession:
		var in struct {
			SessionID ids.ID `json:"session_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := deps.Scheduling.Cancel(ctx, tx, in.SessionID); err != nil {
			// Already cancelled is what the trainer wanted; a replay of the
			// same cancel must not come back as a refusal.
			if errs.KindOf(err) == errs.KindNotFound {
				if current, getErr := deps.Scheduling.Get(ctx, tx, in.SessionID); getErr == nil && current.Status == scheduling.StatusCancelled {
					return encode(current, nil)
				}
			}
			return nil, err
		}
		out, err := deps.Scheduling.Get(ctx, tx, in.SessionID)
		return encode(out, err)

	case OpSaveSessionType:
		var in struct {
			ID              ids.ID  `json:"id"`
			Name            string  `json:"name"`
			DurationMinutes int     `json:"duration_minutes"`
			Capacity        int     `json:"capacity"`
			CreditCost      int     `json:"credit_cost"`
			Colour          *string `json:"colour"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errNeedsID("a session type")
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		out, err := deps.Scheduling.SaveSessionType(ctx, tx, tenantID, &in.ID, scheduling.CreateSessionTypeInput{
			Name: in.Name, DurationMinutes: in.DurationMinutes, Capacity: in.Capacity,
			CreditCost: in.CreditCost, Colour: in.Colour,
		})
		return encode(out, err)

	case OpArchiveSessionType:
		var in struct {
			SessionTypeID ids.ID `json:"session_type_id"`
			Archived      bool   `json:"archived"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := trainerOnly(ctx); err != nil {
			return nil, err
		}
		out, err := deps.Scheduling.ArchiveSessionType(ctx, tx, in.SessionTypeID, in.Archived)
		return encode(out, err)

	case OpSavePaymentMethod:
		var in struct {
			ID           ids.ID                `json:"id"`
			Kind         billing.MethodKind    `json:"kind"`
			Label        string                `json:"label"`
			Details      billing.MethodDetails `json:"details"`
			Instructions string                `json:"instructions"`
			IsDefault    bool                  `json:"is_default"`
			SortOrder    int                   `json:"sort_order"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if in.ID == ids.Nil {
			return nil, errNeedsID("a payment method")
		}
		if err := ownerOnly(ctx); err != nil {
			return nil, err
		}
		out, err := deps.Billing.SavePaymentMethod(ctx, tx, tenantID, &in.ID, billing.CreateMethodInput{
			Kind: in.Kind, Label: in.Label, Details: in.Details, Instructions: in.Instructions,
			IsDefault: in.IsDefault, SortOrder: in.SortOrder,
		})
		return encode(out, err)

	case OpArchivePaymentMethod:
		var in struct {
			PaymentMethodID ids.ID `json:"payment_method_id"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		if err := ownerOnly(ctx); err != nil {
			return nil, err
		}
		if err := deps.Billing.RemovePaymentMethod(ctx, tx, in.PaymentMethodID); err != nil {
			return nil, err
		}
		return encode(map[string]any{"id": in.PaymentMethodID, "archived": true}, nil)

	case OpSaveProgram:
		var in programPayload
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		out, err := deps.Programming.SaveProgram(ctx, tx, tenantID, in.toInput())
		return encode(out, err)

	case OpAssignProgram:
		var in struct {
			ID        *ids.ID     `json:"id"`
			ProgramID ids.ID      `json:"program_id"`
			ClientID  ids.ID      `json:"client_id"`
			StartsOn  *dates.Date `json:"starts_on"`
			EndsOn    *dates.Date `json:"ends_on"`
			Notes     string      `json:"notes"`
		}
		if err := decode(op, &in); err != nil {
			return nil, err
		}
		assign := programming.AssignInput{
			ID: in.ID, ProgramID: in.ProgramID, ClientID: in.ClientID,
			EndsOn: in.EndsOn.TimePtr(), Notes: in.Notes,
		}
		assign.StartsOn = in.StartsOn.OrElse(time.Time{})
		out, err := deps.Programming.Assign(ctx, tx, tenantID, assign)
		return encode(out, err)

	default:
		return nil, errs.Invalid(errs.CodeValidation,
			"unknown sync operation %q", op.Type).
			WithField("type", "is not an operation this server knows how to apply")
	}
}

func decode(op Operation, dst any) error {
	if len(op.Data) == 0 {
		return errs.Invalid(errs.CodeValidation, "operation %s carries no data", op.Type)
	}
	if err := json.Unmarshal(op.Data, dst); err != nil {
		return errs.Invalid(errs.CodeValidation,
			"operation %s has a malformed payload: %s", op.Type, err.Error())
	}
	return nil
}

func encode(out any, err error) (json.RawMessage, error) {
	if err != nil {
		return nil, err
	}
	raw, marshalErr := json.Marshal(out)
	if marshalErr != nil {
		return nil, errs.Internal(marshalErr, "encode operation result")
	}
	return raw, nil
}

// messageOf extracts the caller-facing message, so a conflict tells the
// trainer what actually went wrong rather than "operation failed".
func messageOf(err error) string {
	var appErr *errs.Error
	if errors.As(err, &appErr) {
		return appErr.Message
	}
	return err.Error()
}

// stableSortByQueuedAt orders a batch the way the device recorded it.
//
// Stable, so operations queued in the same millisecond keep the order the
// client sent them: "start workout" then "log set" must not be reversed by a
// tie in the timestamp.
func stableSortByQueuedAt(ops []Operation) {
	for i := 1; i < len(ops); i++ {
		for j := i; j > 0 && ops[j].QueuedAt.Before(ops[j-1].QueuedAt); j-- {
			ops[j], ops[j-1] = ops[j-1], ops[j]
		}
	}
}

// programPayload is a programme document as the device sends it — the same
// shape as the programme JSON the server returns, so what the builder writes
// and what a pull brings back are one format.
type programPayload struct {
	ID          ids.ID `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	IsTemplate  bool   `json:"is_template"`
	Archived    bool   `json:"archived"`
	// RemovedIDs is absent from older apps, which send the whole document
	// and expect what it omits to be deleted. See SaveProgramInput.Removed.
	RemovedIDs *[]ids.ID `json:"removed_ids"`
	Blocks     []struct {
		ID        ids.ID `json:"id"`
		Name      string `json:"name"`
		Weeks     int    `json:"weeks"`
		SortOrder int    `json:"sort_order"`
		Notes     string `json:"notes"`
		Days      []struct {
			ID            ids.ID `json:"id"`
			Name          string `json:"name"`
			SortOrder     int    `json:"sort_order"`
			Notes         string `json:"notes"`
			Prescriptions []struct {
				ID              ids.ID `json:"id"`
				ExerciseID      ids.ID `json:"exercise_id"`
				SortOrder       int    `json:"sort_order"`
				TargetSets      int    `json:"target_sets"`
				TargetRepsMin   *int   `json:"target_reps_min"`
				TargetRepsMax   *int   `json:"target_reps_max"`
				TargetLoadGrams *int   `json:"target_load_grams"`
				TargetRPETenths *int   `json:"target_rpe_tenths"`
				TargetRIR       *int   `json:"target_rir"`
				RestSeconds     *int   `json:"rest_seconds"`
				Tempo           string `json:"tempo"`
				SupersetGroup   string `json:"superset_group"`
				Notes           string `json:"notes"`
			} `json:"prescriptions"`
		} `json:"days"`
	} `json:"blocks"`
}

func (p programPayload) toInput() programming.SaveProgramInput {
	in := programming.SaveProgramInput{
		ID: p.ID, Name: p.Name, Description: p.Description,
		IsTemplate: p.IsTemplate, Archived: p.Archived, Removed: p.RemovedIDs,
		Blocks: make([]programming.SaveBlockInput, 0, len(p.Blocks)),
	}
	for _, b := range p.Blocks {
		block := programming.SaveBlockInput{
			ID: b.ID, Name: b.Name, Weeks: b.Weeks, SortOrder: b.SortOrder, Notes: b.Notes,
			Days: make([]programming.SaveDayInput, 0, len(b.Days)),
		}
		for _, d := range b.Days {
			day := programming.SaveDayInput{
				ID: d.ID, Name: d.Name, SortOrder: d.SortOrder, Notes: d.Notes,
				Prescriptions: make([]programming.SavePrescriptionInput, 0, len(d.Prescriptions)),
			}
			for _, rx := range d.Prescriptions {
				day.Prescriptions = append(day.Prescriptions, programming.SavePrescriptionInput{
					ID: rx.ID, ExerciseID: rx.ExerciseID, SortOrder: rx.SortOrder,
					TargetSets: rx.TargetSets, TargetRepsMin: rx.TargetRepsMin,
					TargetRepsMax: rx.TargetRepsMax, TargetLoadGrams: rx.TargetLoadGrams,
					TargetRPETenths: rx.TargetRPETenths, TargetRIR: rx.TargetRIR,
					RestSeconds: rx.RestSeconds, Tempo: rx.Tempo,
					SupersetGroup: rx.SupersetGroup, Notes: rx.Notes,
				})
			}
			block.Days = append(block.Days, day)
		}
		in.Blocks = append(in.Blocks, block)
	}
	return in
}
