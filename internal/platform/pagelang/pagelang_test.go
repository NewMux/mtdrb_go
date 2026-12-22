package pagelang

import (
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

var key = regexp.MustCompile(`(?:\{\{-? ?|\()(?:t|say) "([^"]+)"|\.T\("([^"]+)"`)

// A sentence with no Arabic is English on an Arabic page, and nothing else
// would say so.
func TestEverySentenceHasItsArabic(t *testing.T) {
	seen := 0
	for _, path := range []string{"../../shares/page.go", "../../shares/goaltitle.go", "../../billing/page.go"} {
		src, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range key.FindAllStringSubmatch(string(src), -1) {
			k := m[1] + m[2]
			seen++
			if arabic[k] == "" {
				t.Errorf("%s: no Arabic for %q", path, k)
			}
		}
	}
	if seen < 60 {
		t.Errorf("only %d sentences found; the pattern has stopped matching", seen)
	}
}

func TestArabicTakesTheSameArguments(t *testing.T) {
	verb := regexp.MustCompile(`%[sd]`)
	for en, ar := range arabic {
		if a, b := verb.FindAllString(en, -1), verb.FindAllString(ar, -1); strings.Join(a, "") != strings.Join(b, "") {
			t.Errorf("%q takes %v but %q takes %v", en, a, ar, b)
		}
	}
	for noun, forms := range nouns[English] {
		if len(nouns[Arabic][noun]) != 6 || len(forms) != 2 {
			t.Errorf("%s does not have every plural form", noun)
		}
	}
}

func TestCountsAndAsking(t *testing.T) {
	for n, want := range map[int]string{0: "لا مجموعات", 1: "مجموعة واحدة", 2: "مجموعتان", 10: "10 مجموعات", 11: "11 مجموعة", 100: "100 مجموعة", 1103: "1,103 مجموعات"} {
		if got := Arabic.Count(n, "sets"); got != want {
			t.Errorf("Count(%d) = %q, want %q", n, got, want)
		}
	}
	for header, want := range map[string]Lang{"ar-BH,ar;q=0.9,en;q=0.8": Arabic, "ar": Arabic, "en-GB,ar;q=0.5": English, "": English, "fr": English} {
		if got := Asked(header); got != want {
			t.Errorf("Asked(%q) = %s, want %s", header, got, want)
		}
	}
	if got := English.Day((*time.Time)(nil)); got != "" {
		t.Errorf("no day = %q", got)
	}
}

func TestNamesCannotBecomeMarkup(t *testing.T) {
	word := "100123456700003"
	if got := string(English.say("VAT number %s", &word)); got != "VAT number <bdi>100123456700003</bdi>" {
		t.Errorf("a word held by pointer = %s", got)
	}
	for _, l := range All {
		if got := string(l.say("For %s", "<script>")); strings.Contains(got, "<script>") || !strings.Contains(got, "<bdi>&lt;script&gt;</bdi>") {
			t.Errorf("say = %s", got)
		}
	}
}
