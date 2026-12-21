package programming

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Contraindication is one prescription in a programme that loads something
// a client's current injury says to avoid: its movement pattern (a squat for
// an injured knee) or the exercise itself.
//
// It is a warning, never a refusal. The trainer may have cleared a lighter
// variation with the client's physio, or may be about to swap the exercise;
// what they must not do is not notice. The device works the same warning out
// offline from the synced injury log, so the logger can flag it between sets.
type Contraindication struct {
	PrescriptionID ids.ID `json:"prescription_id"`
	ExerciseID     ids.ID `json:"exercise_id"`
	ExerciseName   string `json:"exercise_name"`
	Category       string `json:"category"`
	DayID          ids.ID `json:"day_id"`
	DayName        string `json:"day_name"`
	InjuryID       ids.ID `json:"injury_id"`
	InjuryTitle    string `json:"injury_title"`
	BodyArea       string `json:"body_area"`
	Severity       int16  `json:"severity"`
	// Reason is "exercise" when the injury names this exercise, else
	// "pattern" when it rules out the exercise's movement pattern.
	Reason string `json:"reason"`
}

// Contraindications lists the prescriptions in a programme that a client's
// active or recovering injuries say to avoid, in programme order, the most
// severe injury first where one prescription meets several.
func (s *Service) Contraindications(ctx context.Context, tx pgx.Tx, programID, clientID ids.ID) ([]Contraindication, error) {
	rows, err := tx.Query(ctx, `
		SELECT pe.id, e.id, e.name, e.category::text, d.id, d.name,
		       i.id, i.title, i.body_area, i.severity,
		       CASE WHEN e.id = ANY(i.avoid_exercise_ids) THEN 'exercise' ELSE 'pattern' END
		  FROM program_blocks b
		  JOIN program_days d ON d.block_id = b.id
		  JOIN program_exercises pe ON pe.day_id = d.id
		  JOIN exercises e ON e.id = pe.exercise_id
		  JOIN client_injuries i
		    ON i.client_id = $2 AND i.deleted_at IS NULL AND i.status IN ('active', 'recovering')
		   AND (e.category::text = ANY(i.avoid_categories) OR e.id = ANY(i.avoid_exercise_ids))
		 WHERE b.program_id = $1
		 ORDER BY b.sort_order, d.sort_order, pe.sort_order, i.severity DESC, i.id`, programID, clientID)
	if err != nil {
		return nil, errs.Internal(err, "check contraindications")
	}
	defer rows.Close()
	out := []Contraindication{}
	for rows.Next() {
		var c Contraindication
		if err := rows.Scan(&c.PrescriptionID, &c.ExerciseID, &c.ExerciseName, &c.Category,
			&c.DayID, &c.DayName, &c.InjuryID, &c.InjuryTitle, &c.BodyArea, &c.Severity, &c.Reason); err != nil {
			return nil, errs.Internal(err, "scan contraindication")
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read contraindications")
	}
	return out, nil
}
