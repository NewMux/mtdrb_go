// Package patch reads partial updates, where a field left out and a field
// sent as null mean different things.
//
// An edit to a client sends only the fields the trainer changed: a phone left
// out stays as it was, a phone sent as null is cleared. Go's encoding/json
// cannot tell those apart through pointers — null into a **string leaves the
// outer pointer nil, exactly as if the key were absent — so clearing a
// mistyped phone number used to do nothing at all. Field records whether its
// key was present, which is the whole difference.
package patch

import "encoding/json"

// Field is one optionally present, optionally null value of a patch.
type Field[T any] struct {
	// Set is true when the key was in the document, null or not.
	Set bool
	// Value is nil for an explicit null.
	Value *T
}

// UnmarshalJSON records presence. encoding/json calls it for a present key,
// including one whose value is null, and never for an absent one.
func (f *Field[T]) UnmarshalJSON(raw []byte) error {
	f.Set = true
	if string(raw) == "null" {
		f.Value = nil
		return nil
	}
	var v T
	if err := json.Unmarshal(raw, &v); err != nil {
		return err
	}
	f.Value = &v
	return nil
}

// Of is a field set to v, for callers building a patch in code.
func Of[T any](v T) Field[T] { return Field[T]{Set: true, Value: &v} }

// Null is a field explicitly cleared.
func Null[T any]() Field[T] { return Field[T]{Set: true} }

// Ptr is the double pointer the service layers take: nil leaves the field
// alone, a pointer to nil clears it, a pointer to a value replaces it.
func (f Field[T]) Ptr() **T {
	if !f.Set {
		return nil
	}
	v := f.Value
	return &v
}

// Present is the single pointer for a field that cannot be cleared: nil when
// absent or null, the value otherwise.
func (f Field[T]) Present() *T {
	if !f.Set {
		return nil
	}
	return f.Value
}
