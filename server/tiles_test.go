package main

import (
	"bytes"
	"compress/zlib"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/png"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const tabA, tabB = "00000000000000aa", "00000000000000bb"

func tile(seed byte) (string, []byte) {
	t := bytes.Repeat([]byte{seed}, tileArea)
	h := sha256.Sum256(t)
	var b bytes.Buffer
	z := zlib.NewWriter(&b)
	_, _ = z.Write(t)
	_ = z.Close()
	return hex.EncodeToString(h[:]), b.Bytes()
}

func packed(sum string, b []byte) string {
	h, _ := hex.DecodeString(sum)
	return string(binary.BigEndian.AppendUint32(h, uint32(len(b)))) + string(b)
}

func drawing(cels map[string]string) string {
	c, _ := json.Marshal(cels)
	return fmt.Sprintf(`{"version":1,"w":300,"h":300,"layers":[{"id":"l","kind":"paint","pal":"own:p","cels":{"f":"c"}}],"frames":[{"id":"f","hold":1}],"cels":{"c":%s},"own":{"p":{"version":1,"slots":[{"n":1,"c":"#ff0000"},{"n":2,"c":"#00ff00"}]}}}`, c)
}

func (e *env) save(id string, rev int, tab, doc string, want int, out any) {
	e.t.Helper()
	e.do("PUT", "/api/items/"+id, fmt.Sprintf(`{"rev":%d,"tab":%q,"doc":%s}`, rev, tab, doc), want, out)
}

func (e *env) tiles(id string, seeds ...byte) []string {
	e.t.Helper()
	var l []string
	var b strings.Builder
	for _, s := range seeds {
		sum, p := tile(s)
		l = append(l, sum)
		b.WriteString(packed(sum, p))
	}
	e.do("PUT", "/api/items/"+id+"/tiles", b.String(), 200, nil)
	return l
}

func TestTilesAreChecked(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Hero"}`, 201, &a)
	at := "/api/items/" + a.ID
	one, p := tile(1)
	two, q := tile(2)
	e.save(a.ID, 0, tabA, drawing(map[string]string{"0,0": one}), 400, nil) // its tile is not here
	e.do("PUT", at+"/tiles", packed(two, p), 400, nil)                      // another content than the name says
	e.do("PUT", at+"/tiles", packed(one, p[:20]), 400, nil)                 // cut off
	e.do("PUT", at+"/tiles", packed(one, p)[:50], 400, nil)
	var bomb bytes.Buffer
	z := zlib.NewWriter(&bomb)
	for range 200 {
		_, _ = z.Write(make([]byte, 1<<20))
	}
	_ = z.Close()
	e.do("PUT", at+"/tiles", packed(one, bomb.Bytes()), 400, nil) // unpacks to 200 MB
	var l []string
	e.do("POST", at+"/tiles/missing", fmt.Sprintf(`[%q,%q]`, one, two), 200, &l)
	if len(l) != 2 {
		t.Fatal(l)
	}
	e.do("PUT", at+"/tiles", packed(one, p)+packed(two, q), 200, nil)
	if e.do("POST", at+"/tiles/missing", fmt.Sprintf(`[%q,%q]`, one, two), 200, &l); len(l) != 0 {
		t.Fatal(l)
	}
	if got := e.do("POST", at+"/tiles", fmt.Sprintf(`[%q,%q]`, two, one), 200, nil); got != packed(two, q)+packed(one, p) {
		t.Fatal("other tiles came back")
	}
	e.do("POST", at+"/tiles", `["../../item.json"]`, 400, nil)
	e.save(a.ID, 0, tabA, drawing(map[string]string{"0,0": one, "1,1": two}), 200, &a)
	if a.DocRev != 1 {
		t.Fatal(a)
	}
	e.save(a.ID, 1, tabA, drawing(map[string]string{"99,0": one}), 400, nil)
	e.save(a.ID, 1, tabA, `{"version":1}`, 400, nil)
	pic, err := png.Decode(strings.NewReader(e.do("GET", at+"/picture", "", 200, nil)))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, _, al := pic.At(5, 5).RGBA(); r != 0xffff || al != 0xffff || pic.Bounds().Dx() != 300 {
		t.Fatal("not the drawing")
	}
	if _, _, _, al := pic.At(280, 5).RGBA(); al != 0 {
		t.Fatal("paint where there is none")
	}
	var c Item
	e.do("POST", at+"/copy", `{"name":"Twin","project":"P"}`, 201, &c)
	if e.do("GET", "/api/items/"+c.ID+"/picture", "", 200, nil) != e.do("GET", at+"/picture", "", 200, nil) || c.DocRev != 1 {
		t.Fatal("the copy looks different")
	}
}

func TestLocks(t *testing.T) {
	e := setup(t)
	e.h = (&site{store: e.s, ident: identity{mode: "labs", copy: true}}).handler() // several people who may draw
	as := func(id, role string) []string {
		return []string{"X-Labs-User-Id", id, "X-Labs-User-Name", id, "X-Labs-User-Role", role}
	}
	me, anna := as("me", "owner"), as("anna", "member")
	clock := time.Now()
	e.s.now = func() time.Time { return clock }
	call := func(who []string, method, path, body string, want int) map[string]any {
		t.Helper()
		w := e.ask(method, path, body, who...)
		if w.Code != want {
			t.Fatalf("%s %s %s: %d, want %d: %s", who[1], path, body, w.Code, want, w.Body)
		}
		var v map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &v)
		return v
	}
	id := call(me, "POST", "/api/items", `{"kind":"drawing","name":"x"}`, 201)["id"].(string)
	at := "/api/items/" + id
	lock := func(who []string, tab string, more string, want int) {
		t.Helper()
		call(who, "POST", at+"/lock", fmt.Sprintf(`{"tab":%q%s}`, tab, more), want)
	}
	save := func(who []string, tab string, rev, want int) {
		t.Helper()
		call(who, "PUT", at, fmt.Sprintf(`{"rev":%d,"tab":%q,"doc":%s}`, rev, tab, drawing(nil)), want)
	}
	lock(me, tabA, "", 200)
	lock(me, tabB, "", 423) // the same person's second tab
	lock(anna, tabB, "", 423)
	save(anna, tabB, 0, 423)
	save(me, tabA, 0, 200)
	l := call(anna, "GET", "/api/library", "", 200)["locks"].(map[string]any)
	if l[id].(map[string]any)["name"] != "me" {
		t.Fatal(l)
	}
	if strings.Contains(fmt.Sprint(l), tabA) {
		t.Fatal("the name of the tab is nobody's business")
	}
	call(anna, "PUT", at, `{"name":"New name"}`, 423)
	call(me, "PUT", at, fmt.Sprintf(`{"name":"New name","tab":%q}`, tabB), 423)
	call(me, "PUT", at, fmt.Sprintf(`{"name":"New name","tab":%q}`, tabA), 200)
	call(anna, "PUT", at+"/ready", `{"on":true}`, 423)
	call(me, "PUT", at+"/ready", fmt.Sprintf(`{"on":true,"tab":%q}`, tabB), 423)
	call(me, "PUT", at+"/ready", fmt.Sprintf(`{"on":true,"tab":%q}`, tabA), 200)
	call(anna, "POST", at+"/versions", "", 423)
	call(me, "POST", at+"/versions", fmt.Sprintf(`{"tab":%q}`, tabB), 423)
	call(me, "POST", at+"/versions?tab="+tabB, "", 423)
	call(me, "POST", at+"/versions", fmt.Sprintf(`{"tab":%q}`, tabA), 200)
	call(me, "POST", at+"/versions?tab="+tabA, "", 200)
	call(me, "POST", at+"/versions", "", 200)
	call(anna, "DELETE", at, "", 423)
	call(me, "DELETE", at+"?tab="+tabB, "", 423)
	save(me, tabA, 1, 200)
	clock = clock.Add(110 * time.Second)
	lock(anna, tabB, "", 423)
	clock = clock.Add(11 * time.Second)
	lock(anna, tabB, "", 200) // two minutes without a sign of life
	save(me, tabA, 2, 423)    // asleep, back, and somebody else has it
	save(anna, tabB, 2, 200)
	call(anna, "POST", at+"/unlock", fmt.Sprintf(`{"tab":%q}`, tabB), 200)
	save(me, tabA, 2, 409) // free again, but changed by somebody else
	lock(me, tabA, "", 200)
	clock = clock.Add(time.Hour)
	save(me, tabA, 3, 200) // asleep and back, nobody changed it
	call(anna, "POST", at+"/unlock", fmt.Sprintf(`{"tab":%q,"force":true}`, tabB), 423)
	call(me, "POST", at+"/unlock", fmt.Sprintf(`{"tab":%q}`, tabB), 423)
	call(me, "POST", at+"/unlock", fmt.Sprintf(`{"tab":%q,"force":true}`, tabB), 200) // their own, from another tab
	lock(me, tabA, "", 423)                                                           // an ended lock is not renewed by itself
	save(me, tabA, 4, 423)
	lock(anna, tabB, "", 200)
	call(me, "POST", at+"/unlock", fmt.Sprintf(`{"tab":%q,"force":true}`, tabA), 200) // the owner ends anyone's
	save(anna, tabB, 4, 423)
	lock(me, tabA, `,"fresh":true`, 200)
	lock(me, "00000000000000cc", `,"before":"`+tabA+`"`, 200) // the same tab after a reload
	lock(me, tabA, "", 423)
	lock(me, "x", "", 400)
}

func TestReadyStaysAsItWas(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Hat"}`, 201, &a)
	e.do("PUT", "/api/items/"+a.ID+"/ready", `{"on":true}`, 400, nil)
	l := e.tiles(a.ID, 1, 2)
	e.save(a.ID, 0, tabA, drawing(map[string]string{"0,0": l[0]}), 200, &a)
	e.do("PUT", "/api/items/"+a.ID+"/ready", `{"on":true}`, 200, &a)
	was := e.do("GET", "/api/items/"+a.ID+"/picture?state=ready", "", 200, nil)
	e.save(a.ID, 1, tabA, drawing(map[string]string{"0,0": l[1]}), 200, &a)
	if a.Ready.DocRev != 1 || a.DocRev != 2 {
		t.Fatalf("%+v", a)
	}
	if e.do("GET", "/api/items/"+a.ID+"/picture?state=ready", "", 200, nil) != was || e.do("GET", "/api/items/"+a.ID+"/picture", "", 200, nil) == was {
		t.Fatal("ready follows the drawing")
	}
	var b Item // a fresh one: a field that is missing leaves the old value
	e.do("PUT", "/api/items/"+a.ID+"/ready", `{"on":false}`, 200, &b)
	if e.do("GET", "/api/items/"+a.ID+"/picture?state=ready", "", 404, nil); b.Ready != nil {
		t.Fatal(b)
	}
}

// Many random edits over days: after each one, every state that is kept can still be drawn, and in the end nothing else is left.
func TestOnlyNeededTilesStay(t *testing.T) {
	e := setup(t)
	clock := time.Now()
	e.s.now = func() time.Time { return clock }
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"x"}`, 201, &a)
	r := rand.New(rand.NewPCG(1, 2))
	cels := map[string]string{}
	for i := range 160 {
		clock = clock.Add(time.Duration(r.IntN(25)) * time.Minute)
		at := fmt.Sprintf("%d,%d", r.IntN(2), r.IntN(2))
		if r.IntN(5) == 0 {
			delete(cels, at)
		} else {
			cels[at] = e.tiles(a.ID, byte(1+r.IntN(250)))[0]
		}
		e.save(a.ID, i, tabA, drawing(cels), 200, &a)
		if r.IntN(12) == 0 {
			e.do("PUT", "/api/items/"+a.ID+"/ready", `{"on":true}`, 200, nil)
		}
		if i%8 == 0 {
			for _, f := range e.s.docs(a.ID) {
				b, err := os.ReadFile(f)
				if err != nil {
					continue
				}
				d, err := readDrawing(b)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = d.compose("f", "", e.s.source(a.ID)); err != nil {
					t.Fatalf("after edit %d %s can't be drawn: %v", i, f, err)
				}
			}
		}
	}
	clock = clock.Add(2 * time.Hour)
	e.s.tidyTiles(a.ID, true)
	need := map[string]bool{}
	for _, f := range e.s.docs(a.ID) {
		if b, err := os.ReadFile(f); err == nil {
			d, _ := readDrawing(b)
			for t := range d.tiles() {
				need[t] = true
			}
		}
	}
	es, _ := os.ReadDir(e.s.path(a.ID, "tiles"))
	if len(es) != len(need) || len(e.s.versions(a.ID)) != versionsKept {
		t.Fatalf("%d tiles for %d needed, %d versions", len(es), len(need), len(e.s.versions(a.ID)))
	}
	if n := measure(e.s.dir) - e.s.used; n < -200<<10 || n > 1<<20 {
		t.Fatalf("the count of used bytes is off by %d", n)
	}
	// A damaged state stops the clean-up instead of letting it take too much.
	_ = os.WriteFile(e.s.path(a.ID, "ready.json"), []byte("{"), 0o600)
	e.save(a.ID, a.DocRev, tabA, drawing(nil), 200, nil)
	clock = clock.Add(2 * time.Hour)
	e.s.tidyTiles(a.ID, true)
	if now, _ := os.ReadDir(e.s.path(a.ID, "tiles")); len(now) != len(es) {
		t.Fatal("cleaned up although one state could not be read")
	}
}

func TestAPaletteInUseStays(t *testing.T) {
	e := setup(t)
	var p, d Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"P","doc":{"version":1}}`, 201, &p)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"D"}`, 201, &d)
	e.save(d.ID, 0, tabA, strings.Replace(drawing(nil), "own:p", p.ID, 1), 200, nil)
	e.do("DELETE", "/api/items/"+p.ID, "", 200, nil)
	e.s.now = func() time.Time { return time.Now().Add(40 * 24 * time.Hour) }
	e.s.sweep()
	e.do("GET", "/api/items/"+p.ID, "", 200, nil)
	e.do("DELETE", "/api/items/"+d.ID, "", 200, nil)
	e.s.now = func() time.Time { return time.Now().Add(90 * 24 * time.Hour) }
	e.s.sweep()
	e.s.sweep()
	e.do("GET", "/api/items/"+p.ID, "", 404, nil)
}

func TestFullDisk(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"x"}`, 201, &a)
	e.s.used = maxTotal
	sum, b := tile(9)
	if w := e.ask("PUT", "/api/items/"+a.ID+"/tiles", packed(sum, b), ownerHeaders...); w.Code != http.StatusInsufficientStorage || !strings.Contains(w.Body.String(), "full") {
		t.Fatal(w.Code, w.Body)
	}
}

func TestLocksPersistAndPrune(t *testing.T) {
	e := setup(t)
	e.h = (&site{store: e.s, ident: identity{mode: "labs", copy: true}}).handler()
	as := func(id, role string) []string {
		return []string{"X-Labs-User-Id", id, "X-Labs-User-Name", id, "X-Labs-User-Role", role}
	}
	me, anna := as("me", "owner"), as("anna", "owner")
	clock := time.Now()
	e.s.now = func() time.Time { return clock }

	var d Item
	w := e.ask("POST", "/api/items", `{"kind":"drawing","name":"LockPersist"}`, me...)
	if w.Code != 201 {
		t.Fatal(w.Code, w.Body.String())
	}
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	at := "/api/items/" + d.ID
	locksPath := filepath.Join(e.s.dir, "locks.json")

	// Acquiring a lock writes locks.json.
	if w := e.ask("POST", at+"/lock", fmt.Sprintf(`{"tab":%q}`, tabA), me...); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := os.Stat(locksPath); err != nil {
		t.Fatalf("locks.json should exist after lock: %v", err)
	}

	// Routine same-tab heartbeat within lockFor must not rewrite locks.json.
	if err := os.Remove(locksPath); err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(20 * time.Second)
	if w := e.ask("POST", at+"/lock", fmt.Sprintf(`{"tab":%q}`, tabA), me...); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := os.Stat(locksPath); !os.IsNotExist(err) {
		t.Fatalf("routine heartbeat should not rewrite locks.json, err=%v", err)
	}

	// Force-unlock records an ended entry and writes locks.json.
	if w := e.ask("POST", at+"/unlock", fmt.Sprintf(`{"tab":%q,"force":true}`, tabB), anna...); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := os.Stat(locksPath); err != nil {
		t.Fatalf("locks.json should exist after force unlock: %v", err)
	}

	// Restarting preserves the ended entry so tabA is still rejected without fresh:true.
	s2, err := openStore(e.s.dir)
	if err != nil {
		t.Fatal(err)
	}
	s2.now = func() time.Time { return clock }
	h2 := (&site{store: s2, ident: identity{mode: "labs", copy: true}}).handler()
	req := func(who []string, method, path, body string, want int) {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		for i := 0; i+1 < len(who); i += 2 {
			r.Header.Add(who[i], who[i+1])
		}
		rec := httptest.NewRecorder()
		h2.ServeHTTP(rec, r)
		if rec.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, rec.Code, want, rec.Body.String())
		}
	}
	req(me, "POST", at+"/lock", fmt.Sprintf(`{"tab":%q}`, tabA), 423)

	// After max(2*lockFor, 5*time.Minute), ended entry is pruned so tabA can acquire without fresh.
	clock = clock.Add(6 * time.Minute)
	req(me, "POST", at+"/lock", fmt.Sprintf(`{"tab":%q}`, tabA), 200)

	// Restart preserves active lock and prevents anna from binning or touching it.
	s3, err := openStore(e.s.dir)
	if err != nil {
		t.Fatal(err)
	}
	s3.now = func() time.Time { return clock }
	h3 := (&site{store: s3, ident: identity{mode: "labs", copy: true}}).handler()
	r := httptest.NewRequest("DELETE", at, nil)
	for i := 0; i+1 < len(anna); i += 2 {
		r.Header.Add(anna[i], anna[i+1])
	}
	rec := httptest.NewRecorder()
	h3.ServeHTTP(rec, r)
	if rec.Code != 423 {
		t.Fatalf("anna delete while locked: got %d, want 423: %s", rec.Code, rec.Body.String())
	}

	// Owner in locked tab can bin it, which clears the active lock tab.
	r = httptest.NewRequest("DELETE", at+"?tab="+tabA, nil)
	for i := 0; i+1 < len(me); i += 2 {
		r.Header.Add(me[i], me[i+1])
	}
	rec = httptest.NewRecorder()
	h3.ServeHTTP(rec, r)
	if rec.Code != 200 {
		t.Fatalf("me delete with active tab: got %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if s3.lockOf(d.ID) != nil {
		t.Fatal("binning should clear active lock")
	}
}

func TestQuotaAccounting(t *testing.T) {
	e := setup(t)
	was := maxTotal
	defer func() { maxTotal = was }()
	clock := time.Now()
	e.s.now = func() time.Time { return clock }

	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Quota"}`, 201, &a)
	l := e.tiles(a.ID, 1, 2)
	e.save(a.ID, 0, tabA, drawing(map[string]string{"0,0": l[0]}), 200, &a)
	e.do("PUT", "/api/items/"+a.ID+"/ready", `{"on":true}`, 200, &a)

	// When library is full, thumb and readyPNG still return bytes without failing with errFull,
	// and do not write cache PNGs to disk.
	maxTotal = e.s.used
	if pic := e.do("GET", "/api/items/"+a.ID+"/picture", "", 200, nil); len(pic) == 0 {
		t.Fatal("thumb returned empty")
	}
	if th, _ := os.ReadDir(e.s.path(a.ID, "thumbs")); len(th) != 0 {
		t.Fatalf("thumb wrote cache when full: %v", th)
	}
	if _, err := e.s.readyPNG(a.ID, "f", "", false); err != nil {
		t.Fatalf("readyPNG failed when full: %v", err)
	}
	if out, _ := os.ReadDir(e.s.path(a.ID, "out")); len(out) != 0 {
		t.Fatalf("readyPNG wrote cache when full: %v", out)
	}

	// keepNow fails with 507 when full.
	e.do("POST", "/api/items/"+a.ID+"/versions", "", 507, nil)

	// Give ample room and verify version pruning subtracts removed size accurately.
	maxTotal = was
	for i := 1; i <= versionsKept+3; i++ {
		clock = clock.Add(15 * time.Minute)
		e.save(a.ID, i, tabA, drawing(map[string]string{"0,0": l[i%2]}), 200, &a)
	}
	if vs := e.s.versions(a.ID); len(vs) != versionsKept {
		t.Fatalf("got %d versions, want %d", len(vs), versionsKept)
	}
	if off := measure(e.s.dir) - e.s.used; off < -4096 || off > 4096 {
		t.Fatalf("used bytes drifted after version pruning: off=%d", off)
	}
}
