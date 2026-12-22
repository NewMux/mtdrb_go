//go:build integration

package api_test

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/auth"
	"github.com/NewMux/mtdrb_go/internal/media"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// uploaded asks for an upload address and puts a picture there, as a phone
// does, and returns the media id. The upload is not confirmed.
func (h *harness) uploaded(token, kind string, clientID any) string {
	h.t.Helper()
	out := h.must(http.StatusCreated, http.MethodPost, "/v1/media/uploads", token, map[string]any{
		"kind": kind, "content_type": "image/jpeg", "byte_size": 1000, "client_id": clientID,
	})
	id := out["object"].(map[string]any)["id"].(string)
	h.storage.stored[storageKey(out["upload_url"].(string))] = media.StoredObject{Size: 1000, ContentType: "image/jpeg"}
	return id
}

func storageKey(url string) string {
	return strings.TrimPrefix(strings.SplitN(url, "?", 2)[0], "https://storage.test/")
}

func (h *harness) client(token, name string) string {
	h.t.Helper()
	return h.must(http.StatusCreated, http.MethodPost, "/v1/clients", token, map[string]any{"full_name": name})["id"].(string)
}

// rows pulls everything from the start and returns one collection.
func (h *harness) rows(token, collection string) []map[string]any {
	h.t.Helper()
	var out []map[string]any
	cursor := ""
	for {
		page := h.must(http.StatusOK, http.MethodGet, "/v1/sync/pull?cursor="+cursor, token, nil)
		for _, raw := range page["changes"].([]any) {
			change := raw.(map[string]any)
			if change["collection"] != collection {
				continue
			}
			for _, r := range change["rows"].([]any) {
				out = append(out, r.(map[string]any))
			}
		}
		cursor = page["cursor"].(string)
		if page["has_more"] != true {
			return out
		}
	}
}

// trainerIn turns the practice's only user into a trainer who is not its
// owner, and signs them in again.
func (h *harness) trainerIn(s session) session {
	h.t.Helper()
	if _, err := testsupport.OpenOwner(h.t).Raw().Exec(context.Background(),
		`UPDATE users SET role = 'trainer' WHERE tenant_id = $1`, s.tenantID); err != nil {
		h.t.Fatal(err)
	}
	return h.refreshed(s)
}

func portalToken(t *testing.T, tenantID, clientID string) string {
	t.Helper()
	issuer := auth.NewTokenIssuer([]byte(strings.Repeat("k", 32)), time.Hour, time.Hour, clock.System{})
	tenant, badTenant := ids.Parse(tenantID)
	client, badClient := ids.Parse(clientID)
	token, err := issuer.IssueClientAccess(tenant, client)
	if err := errors.Join(badTenant, badClient, err); err != nil {
		t.Fatal(err)
	}
	return token
}

func TestAProgressPhotoIsFiledListedCorrectedAndDeleted(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@photos.test")
	dana, leo := h.client(s.access, "Dana"), h.client(s.access, "Leo")
	path := "/v1/clients/" + dana + "/photos"
	mediaID, photoID := h.uploaded(s.access, "progress_photo", dana), ids.New().String()
	photo := map[string]any{"id": photoID, "media_id": mediaID, "pose": "front", "taken_on": "2026-06-01"}

	// Filing it confirms the upload, and a retry files it once.
	h.must(http.StatusCreated, http.MethodPost, path, s.access, photo)
	h.must(http.StatusCreated, http.MethodPost, path, s.access, photo)
	got := h.rows(s.access, "progress_photos")
	if len(got) != 1 || got[0]["media_id"] != mediaID || got[0]["pose"] != "front" || got[0]["taken_on"] != "2026-06-01" {
		t.Fatalf("pulled %v", got)
	}

	// A mislabelled one is corrected, and only through its own client.
	h.must(http.StatusNotFound, http.MethodPatch, "/v1/clients/"+leo+"/photos/"+photoID, s.access, map[string]any{"pose": "back"})
	fixed := h.must(http.StatusOK, http.MethodPatch, path+"/"+photoID, s.access, map[string]any{"pose": "side"})
	if fixed["pose"] != "side" || fixed["taken_on"] != "2026-06-01" {
		t.Errorf("corrected photo = %v", fixed)
	}

	for name, body := range map[string]map[string]any{
		"an unknown pose":         {"id": ids.New(), "media_id": mediaID, "pose": "top", "taken_on": "2026-06-01"},
		"no day":                  {"id": ids.New(), "media_id": mediaID, "pose": "front"},
		"a day still to come":     {"id": ids.New(), "media_id": mediaID, "pose": "front", "taken_on": time.Now().AddDate(0, 0, 3).Format("2006-01-02")},
		"a receipt":               {"id": ids.New(), "media_id": h.uploaded(s.access, "receipt", nil), "pose": "front", "taken_on": "2026-06-01"},
		"another client's photo":  {"id": ids.New(), "media_id": h.uploaded(s.access, "progress_photo", leo), "pose": "front", "taken_on": "2026-06-01"},
		"no id from the device":   {"media_id": mediaID, "pose": "front", "taken_on": "2026-06-01"},
		"a photo of nobody named": {"id": ids.New(), "media_id": h.uploaded(s.access, "progress_photo", nil), "pose": "front", "taken_on": "2026-06-01"},
	} {
		if status, out := h.do(http.MethodPost, path, s.access, body); status != http.StatusBadRequest {
			t.Errorf("%s was answered %d %v, want 400", name, status, out)
		}
	}

	// Another practice reaches none of it.
	other := h.signupSession("kim@elsewhere.test")
	h.must(http.StatusNotFound, http.MethodPatch, path+"/"+photoID, other.access, map[string]any{"pose": "back"})
	h.must(http.StatusNotFound, http.MethodDelete, path+"/"+photoID, other.access, nil)
	h.must(http.StatusNotFound, http.MethodGet, "/v1/media/"+mediaID+"/download", other.access, nil)

	// Deleting takes the file as well, and devices hear about it.
	h.must(http.StatusNoContent, http.MethodDelete, path+"/"+photoID, s.access, nil)
	if !slices.ContainsFunc(h.storage.deleted, func(k string) bool { return strings.Contains(k, mediaID) }) {
		t.Errorf("the picture is still stored; removed %v", h.storage.deleted)
	}
	h.must(http.StatusNotFound, http.MethodGet, "/v1/media/"+mediaID+"/download", s.access, nil)
	if got := h.rows(s.access, "progress_photos"); len(got) != 1 || got[0]["deleted_at"] == nil {
		t.Errorf("the deletion did not reach devices: %v", got)
	}
}

// Photos are the practice's own record. A client with a portal session sees
// what they sent in, and not what the trainer keeps.
func TestProgressPhotosArePrivateToThePractice(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@photos.test")
	dana := h.client(s.access, "Dana")
	taken := h.uploaded(s.access, "progress_photo", dana)
	h.must(http.StatusCreated, http.MethodPost, "/v1/clients/"+dana+"/photos", s.access,
		map[string]any{"id": ids.New(), "media_id": taken, "pose": "front", "taken_on": "2026-06-01"})

	portal := portalToken(t, s.tenantID, dana)
	if got := h.rows(portal, "progress_photos"); len(got) != 0 {
		t.Errorf("a portal session pulled %v", got)
	}
	h.must(http.StatusNotFound, http.MethodGet, "/v1/media/"+taken+"/download", portal, nil)
	h.must(http.StatusNotFound, http.MethodDelete, "/v1/media/"+taken, portal, nil)
	if listed := h.must(http.StatusOK, http.MethodGet, "/v1/media/clients/"+dana, portal, nil); len(listed["objects"].([]any)) != 0 {
		t.Errorf("a portal session listed %v", listed)
	}

	own := h.uploaded(portal, "progress_photo", nil)
	h.must(http.StatusOK, http.MethodPost, "/v1/media/"+own+"/confirm", portal, nil)
	h.must(http.StatusOK, http.MethodGet, "/v1/media/"+own+"/download", portal, nil)
}

func TestTheLogoIsPrintedOnSharedInvoices(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@logo.test")
	_, token := h.issueSharedInvoice(s.access)
	page := func() string {
		resp, body := h.doRaw(http.MethodGet, "/public/invoices/"+token, "", nil, nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("invoice page = %d", resp.StatusCode)
		}
		return body
	}
	if strings.Contains(page(), "<img") {
		t.Fatal("an invoice shows a logo the practice does not have")
	}

	first := h.uploaded(s.access, "logo", nil)
	h.must(http.StatusBadRequest, http.MethodPut, "/v1/settings/logo", s.access, map[string]any{"media_id": h.uploaded(s.access, "receipt", nil)})
	h.must(http.StatusOK, http.MethodPut, "/v1/settings/logo", s.access, map[string]any{"media_id": first})
	if got := page(); !strings.Contains(got, `<img class="logo" src="https://storage.test/`+s.tenantID+"/logo/"+first) {
		t.Errorf("the invoice does not show the logo:\n%s", got)
	}
	if got := h.must(http.StatusOK, http.MethodGet, "/v1/settings", s.access, nil); got["logo_media_id"] != first {
		t.Errorf("settings say %v", got["logo_media_id"])
	}
	if got := h.rows(s.access, "settings"); got[0]["logo_media_id"] != first {
		t.Errorf("devices are told %v", got[0]["logo_media_id"])
	}
	// Not through the general door: the setting would point at nothing.
	h.must(http.StatusBadRequest, http.MethodDelete, "/v1/media/"+first, s.access, nil)

	// A new one replaces the old file.
	second := h.uploaded(s.access, "logo", nil)
	h.must(http.StatusOK, http.MethodPut, "/v1/settings/logo", s.access, map[string]any{"media_id": second})
	if len(h.storage.deleted) != 1 || !strings.Contains(h.storage.deleted[0], first) {
		t.Errorf("removed %v, want the first logo", h.storage.deleted)
	}

	// It is the owner's to change, and another practice's file is not theirs.
	trainer := h.trainerIn(s)
	h.must(http.StatusForbidden, http.MethodPut, "/v1/settings/logo", trainer.access, map[string]any{"media_id": nil})
	h.must(http.StatusForbidden, http.MethodPost, "/v1/media/uploads", trainer.access,
		map[string]any{"kind": "logo", "content_type": "image/png", "byte_size": 100})
	other := h.signupSession("kim@elsewhere.test")
	h.must(http.StatusNotFound, http.MethodPut, "/v1/settings/logo", other.access, map[string]any{"media_id": second})
	h.must(http.StatusOK, http.MethodPut, "/v1/settings/logo", other.access, map[string]any{"media_id": nil})
	if !strings.Contains(page(), second) {
		t.Error("another practice changed the logo")
	}
}

func TestMeasurementsAreCheckedAndRemoved(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@tape.test")
	dana, leo := h.client(s.access, "Dana"), h.client(s.access, "Leo")
	path := "/v1/clients/" + dana + "/biometrics"

	entry := h.must(http.StatusCreated, http.MethodPost, path, s.access, map[string]any{
		"measured_on": "2026-06-01", "circumferences": map[string]int{"waist": 902, " Left   Calf ": 381}})
	sites := entry["circumferences"].(map[string]any)
	if sites["left calf"] != float64(381) || sites["waist"] != float64(902) || len(sites) != 2 {
		t.Errorf("stored %v", sites)
	}
	for name, sites := range map[string]map[string]int{
		"nothing":         {},
		"no name":         {"  ": 300},
		"a long name":     {strings.Repeat("x", 41): 300},
		"zero":            {"waist": 0},
		"four metres":     {"waist": 4000},
		"one place twice": {"Neck": 300, "neck": 310},
	} {
		if status, out := h.do(http.MethodPost, path, s.access, map[string]any{"circumferences": sites}); status != http.StatusBadRequest {
			t.Errorf("%s was answered %d %v, want 400", name, status, out)
		}
	}

	id := entry["id"].(string)
	h.must(http.StatusNotFound, http.MethodDelete, "/v1/clients/"+leo+"/biometrics/"+id, s.access, nil)
	h.must(http.StatusNoContent, http.MethodDelete, path+"/"+id, s.access, nil)
	h.must(http.StatusNoContent, http.MethodDelete, path+"/"+id, s.access, nil)
	if left := h.must(http.StatusOK, http.MethodGet, path, s.access, nil)["entries"].([]any); len(left) != 0 {
		t.Errorf("still listed: %v", left)
	}
}
