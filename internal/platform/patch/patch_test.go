package patch_test

import (
	"encoding/json"
	"testing"

	"github.com/NewMux/mtdrb_go/internal/platform/patch"
)

func TestFieldTellsAbsentFromNull(t *testing.T) {
	var doc struct {
		Phone patch.Field[string] `json:"phone"`
		Email patch.Field[string] `json:"email"`
		Rate  patch.Field[int64]  `json:"rate"`
	}
	if err := json.Unmarshal([]byte(`{"phone": null, "rate": 4500}`), &doc); err != nil {
		t.Fatal(err)
	}
	if !doc.Phone.Set || doc.Phone.Value != nil {
		t.Errorf("an explicit null should be set and empty: %+v", doc.Phone)
	}
	if doc.Email.Set || doc.Email.Ptr() != nil {
		t.Errorf("an absent key should be unset: %+v", doc.Email)
	}
	if pp := doc.Phone.Ptr(); pp == nil || *pp != nil {
		t.Errorf("a null should become a pointer to nil")
	}
	if pp := doc.Rate.Ptr(); pp == nil || *pp == nil || **pp != 4500 {
		t.Errorf("a value should become a pointer to it")
	}
	if p := doc.Rate.Present(); p == nil || *p != 4500 {
		t.Errorf("Present should give the value")
	}
}

func TestFieldRefusesTheWrongType(t *testing.T) {
	var doc struct {
		Rate patch.Field[int64] `json:"rate"`
	}
	if err := json.Unmarshal([]byte(`{"rate": "lots"}`), &doc); err == nil {
		t.Error("a string should not decode into an integer field")
	}
}

func TestBuilders(t *testing.T) {
	if f := patch.Of("x"); !f.Set || *f.Value != "x" {
		t.Error("Of")
	}
	if f := patch.Null[string](); !f.Set || f.Value != nil {
		t.Error("Null")
	}
}
