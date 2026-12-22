// Package sharetoken makes the secrets behind links a client opens without an
// account: a shared invoice, a workout recap, a progress report.
package sharetoken

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
)

const tokenBytes = 32

// New mints an unguessable, URL-safe token. Only its Hash is ever stored, so
// the token itself exists once: in the link the trainer sends.
func New() (string, error) {
	buf := make([]byte, tokenBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate share token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// Hash derives the stored form of a token.
//
// A plain SHA-256 is right here for the same reason it is for refresh tokens:
// the input is 32 bytes of cryptographic randomness, not a human-chosen
// secret, so there is no dictionary to slow down.
func Hash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}
