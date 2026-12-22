package sharetoken

import (
	"bytes"
	"net/url"
	"testing"
)

func TestTokensAreUniqueURLSafeAndHashed(t *testing.T) {
	seen := map[string]bool{}
	for range 100 {
		token, err := New()
		if err != nil {
			t.Fatal(err)
		}
		if len(token) != 43 || url.PathEscape(token) != token {
			t.Fatalf("token %q is not 32 bytes of URL-safe text", token)
		}
		if seen[token] {
			t.Fatalf("token %q came up twice", token)
		}
		seen[token] = true
		if h := Hash(token); len(h) != 32 || bytes.Contains(h, []byte(token)) || !bytes.Equal(h, Hash(token)) {
			t.Fatalf("hash of %q is not a stable digest", token)
		}
	}
}
