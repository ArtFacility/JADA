package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"net/http/httptest"
)

func reopen(t *testing.T, s *Store) *Store {
	t.Helper()
	n, err := openStore(s.dir)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// One file that can't be read must not keep the rest from opening, and nothing may be written over it.
func TestDamagedFilesAreLeftAlone(t *testing.T) {
	e := setup(t)
	var a, b, p Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"P","doc":{"version":1}}`, 201, &p)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"A"}`, 201, &a)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"B"}`, 201, &b)
	e.save(a.ID, 0, tabA, strings.Replace(drawing(nil), "own:p", p.ID, 1), 200, nil)
	e.do("POST", "/api/todos", `{"name":"Hat"}`, 201, nil)
	e.do("PUT", "/api/prefs/keys", `["b"]`, 200, nil)
	e.do("DELETE", "/api/items/"+p.ID, "", 200, nil)
	hurt := func(path string) {
		if err := os.WriteFile(path, []byte(`{"id":`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	hurt(e.s.path(a.ID, "item.json"))
	hurt(filepath.Join(e.s.dir, "todos.json"))
	hurt(filepath.Join(e.s.dir, "prefs.json"))
	_ = os.WriteFile(e.s.path(b.ID, ".part-00000000000000aa"), []byte("x"), 0o600)
	_ = os.WriteFile(e.s.path(b.ID, "files", ".new-1"), []byte("x"), 0o600)
	var raw map[string]json.RawMessage
	if e.do("GET", "/api/library", "", 200, &raw); string(raw["damaged"]) != "[]" {
		t.Fatalf("damaged is %s while everything is fine", raw["damaged"])
	}
	s2 := reopen(t, e.s)
	if s2.items[a.ID] != nil || s2.items[b.ID] == nil || len(s2.todos) != 0 || s2.prefs == nil {
		t.Fatal("not what could be read")
	}
	e2 := &env{t, s2, (&site{store: s2, ident: identity{mode: "labs"}}).handler()}
	var l struct{ Damaged []string }
	e2.do("GET", "/api/library", "", 200, &l)
	if len(l.Damaged) != 3 || l.Damaged[0] != a.ID {
		t.Fatal(l.Damaged)
	}
	e2.do("POST", "/api/todos", `{"name":"Scarf"}`, 201, nil)
	aside, _ := filepath.Glob(filepath.Join(e.s.dir, "todos.json.damaged-*"))
	if len(aside) != 1 {
		t.Fatal("the damaged list is not put aside")
	}
	if b, _ := os.ReadFile(aside[0]); string(b) != `{"id":` {
		t.Fatal("something was written over it")
	}
	for _, f := range []string{".part-00000000000000aa", "files/.new-1"} {
		if _, err := os.Stat(e.s.path(b.ID, f)); err == nil {
			t.Fatal(f, "is still there")
		}
	}
	s2.now = func() time.Time { return time.Now().Add(100 * 24 * time.Hour) }
	s2.sweep()
	if s2.items[p.ID] == nil {
		t.Fatal("the damaged drawing may still need this palette")
	}
}

func TestADamagedTileHeals(t *testing.T) {
	e := withToken(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Hat"}`, 201, &a)
	at := "/api/items/" + a.ID
	l := e.tiles(a.ID, 1, 2)
	e.save(a.ID, 0, tabA, drawing(map[string]string{"0,0": l[0], "1,0": l[1]}), 200, nil)
	e.do("PUT", at+"/ready", `{"on":true}`, 200, nil)
	good := e.do("GET", at+"/picture", "", 200, nil)
	_ = os.RemoveAll(e.s.path(a.ID, "thumbs"))
	other, wrong := tile(7)
	for name, b := range map[string][]byte{"empty": {}, "cut off": wrong[:9], "another tile": wrong} {
		if err := os.WriteFile(e.s.tilePath(a.ID, l[0]), b, 0o600); err != nil {
			t.Fatal(err)
		}
		var gone []string
		e.do("POST", at+"/tiles/missing", fmt.Sprintf(`[%q,%q]`, l[0], l[1]), 200, &gone)
		if len(gone) != 1 || gone[0] != l[0] {
			t.Fatal(name, gone)
		}
		if e.do("GET", at+"/picture", "", 200, nil) == good {
			t.Fatal(name, "the small picture has no hole")
		}
		if w := e.ask("GET", "/agent/pull/hat", ""); w.Code != 500 || !strings.Contains(w.Body.String(), "damaged") {
			t.Fatal(name, w.Code, w.Body)
		}
		if len(b) == 0 {
			e.do("POST", at+"/tiles", fmt.Sprintf(`[%q]`, l[0]), 404, nil)
		}
		e.tiles(a.ID, 1) // whoever still has it sends it again
		if e.do("POST", at+"/tiles/missing", fmt.Sprintf(`[%q]`, l[0]), 200, &gone); len(gone) != 0 {
			t.Fatal(name, "it did not heal")
		}
		if e.do("GET", at+"/picture", "", 200, nil) != good {
			t.Fatal(name, "the picture is not the old one")
		}
		_ = os.RemoveAll(e.s.path(a.ID, "thumbs"))
	}
	_ = other
}

func TestAFullLibrarySaysWhatToDo(t *testing.T) {
	e := withToken(t)
	was := maxTotal
	defer func() { maxTotal = was }()
	var a, b Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"A"}`, 201, &a)
	e.do("POST", "/api/items", `{"kind":"reference","name":"Photo"}`, 201, &b)
	e.put(b.ID, "p.png", strings.Repeat("x", 5000), 0, 5000, 200)
	e.tiles(a.ID, 1)
	maxTotal = e.s.used + 40
	used := e.s.used
	sum, p := tile(9)
	for range 3 {
		if w := e.ask("PUT", "/api/items/"+a.ID+"/tiles", packed(sum, p), ownerHeaders...); w.Code != 507 || !strings.Contains(w.Body.String(), "empty the bin") {
			t.Fatal(w.Code, w.Body)
		}
	}
	e.tiles(a.ID, 1) // what is there already needs no room
	n := len(e.s.items)
	e.agent("/agent/push?name=Big&as=reference", pic(strings.Repeat("r", 40), strings.Repeat("g", 40)), 507, nil)
	if len(e.s.items) != n {
		t.Fatal("an empty item is left behind")
	}
	if e.s.used != used {
		t.Fatalf("what did not come in is counted: %d, not %d", e.s.used, used)
	}
	e.do("DELETE", "/api/items/"+b.ID+"/forever", "", 400, nil)
	e.do("DELETE", "/api/items/"+b.ID, "", 200, nil)
	e.do("DELETE", "/api/items/"+b.ID+"/forever", "", 200, nil)
	e.do("GET", "/api/items/"+b.ID, "", 404, nil)
	e.do("PUT", "/api/items/"+a.ID+"/tiles", packed(sum, p), 200, nil)
	if off := measure(e.s.dir) - e.s.used; off < -4000 || off > 4000 {
		t.Fatal("the count is off by", off)
	}
	w := httptest.NewRecorder()
	if fail(w, &os.PathError{Op: "write", Path: "x", Err: syscall.ENOSPC}); w.Code != http.StatusInsufficientStorage || !strings.Contains(w.Body.String(), "disk of the server") {
		t.Fatal(w.Code, w.Body)
	}
}

func TestAPaletteInUseCannotBeErased(t *testing.T) {
	e := setup(t)
	var p, d Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"P","doc":{"version":1}}`, 201, &p)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"D"}`, 201, &d)
	e.save(d.ID, 0, tabA, strings.Replace(drawing(nil), "own:p", p.ID, 1), 200, nil)
	e.do("DELETE", "/api/items/"+p.ID, "", 200, nil)
	e.do("DELETE", "/api/items/"+p.ID+"/forever", "", 400, nil)
	e.do("DELETE", "/api/items/"+d.ID, "", 200, nil)
	e.do("DELETE", "/api/items/"+d.ID+"/forever", "", 200, nil)
	e.do("DELETE", "/api/items/"+p.ID+"/forever", "", 200, nil)
	if s2 := reopen(t, e.s); len(s2.items) != 0 {
		t.Fatal("something came back")
	}
}

func TestNames(t *testing.T) {
	b, err := os.ReadFile("../engine/fixtures/names.json")
	var l [][2]string
	if err != nil || json.Unmarshal(b, &l) != nil || len(l) < 10 {
		t.Fatal(err, len(l))
	}
	for _, c := range l {
		if got := slug(c[0]); got != c[1] {
			t.Errorf("%q: %q, not %q", c[0], got, c[1])
		}
	}
	e := setup(t)
	ids := map[string]string{}
	for _, n := range []string{"жаба", "рыба", "Hat", "h a t", "ha-t"} {
		var it Item
		e.do("POST", "/api/items", fmt.Sprintf(`{"kind":"reference","name":%q,"project":"Болото"}`, n), 201, &it)
		ids[n] = it.ID
	}
	for q, want := range map[string]string{"жаба": "жаба", "Болото/РЫБА": "рыба", "ha_t": "ha-t", "h a t": "h a t"} {
		if it, err := e.s.named(q, "", "reference"); err != nil || it.ID != ids[want] {
			t.Errorf("%q finds %q (%v)", q, it.Name, err)
		}
	}
	if _, err := e.s.named("змея", "", "reference"); err == nil {
		t.Error("a name nobody has finds something")
	}
	if _, err := e.s.named("жаба", "Лес", "reference"); err == nil {
		t.Error("another project")
	}
	e.do("POST", "/api/items", `{"kind":"reference","name":"x","project":"Night Market"}`, 201, nil)
	var seen []Item
	if e.do("GET", "/agent/list?project=night-market", "", 200, &seen); len(seen) != 1 {
		t.Error("a project is found by its short name, as for pull")
	}
}

func TestToDosFollowTheirProject(t *testing.T) {
	e := setup(t)
	e.do("POST", "/api/todos", `{"name":"Hat","project":"Night"}`, 201, nil)
	e.do("POST", "/api/todos", `{"name":"Cat","project":"Day"}`, 201, nil)
	e.do("POST", "/api/projects/rename", `{"from":"Night","to":"Dusk"}`, 200, nil)
	if s2 := reopen(t, e.s); s2.todos[0].Project != "Dusk" || s2.todos[1].Project != "Day" {
		t.Fatal(s2.todos[0].Project, s2.todos[1].Project)
	}
}

// What `jada pull --ui` builds a Theme from: the piece, what its frames were made from, and where something is drawn.
func TestASheetOfAPieceOfInterface(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Window"}`, 201, &a)
	l := e.tiles(a.ID, 1)
	doc := fmt.Sprintf(`{"version":1,"w":300,"h":280,"layers":[{"id":"l","kind":"paint","pal":"own:p","cels":{"f":"c","g":"d"}}],"frames":[{"id":"f","hold":1,"name":"normal"},{"id":"g","hold":1,"of":"f"},{"id":"h","hold":1,"name":"empty"}],
		"cels":{"c":{"0,0":%q},"d":{"1,0":%q}},"own":{"p":{"version":1,"slots":[{"n":1,"c":"#ff0000"}]}},"ui":{"kind":"window","cut":[1,2,3,4]},"out":{"scale":0.5,"smooth":false}}`, l[0], l[0])
	e.save(a.ID, 0, tabA, doc, 200, nil)
	e.do("PUT", "/api/items/"+a.ID+"/ready", `{"on":true}`, 200, nil)
	_, files := lines(t, e.do("GET", "/agent/pull/window?sheet=1", "", 200, nil))
	var s struct {
		Name   string
		Scale  float64
		UI     struct{ Kind string }
		Frames []cell
	}
	if err := json.Unmarshal(files["window.json"], &s); err != nil {
		t.Fatal(err)
	}
	if s.Name != "Window" || s.Scale != 0.5 || s.UI.Kind != "window" || len(s.Frames) != 3 {
		t.Fatalf("%+v", s)
	}
	f := s.Frames
	if f[0].Of != nil || f[0].Box == nil || *f[0].Box != [4]int{0, 0, 128, 128} {
		t.Errorf("%+v", f[0])
	}
	if f[1].Of == nil || *f[1].Of != 0 || f[1].Box == nil || *f[1].Box != [4]int{128, 0, 22, 128} {
		t.Errorf("%+v", f[1])
	}
	if f[2].Of != nil || f[2].Box != nil {
		t.Errorf("an empty frame has no box: %+v", f[2])
	}
}

// A damaged file of the drawing itself is said in words that help, and the versions still open.
func TestADamagedDrawingPointsToItsVersions(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"A"}`, 201, &a)
	e.save(a.ID, 0, tabA, drawing(nil), 200, nil)
	e.do("POST", "/api/items/"+a.ID+"/versions", "", 200, nil)
	if err := os.WriteFile(e.s.path(a.ID, "doc.json"), []byte(`{"version":`), 0o600); err != nil {
		t.Fatal(err)
	}
	var r struct{ Error string }
	e.do("GET", "/api/items/"+a.ID, "", 500, &r)
	if r.Error != errNoDoc.Error() {
		t.Fatal(r.Error)
	}
	var l []int64
	e.do("GET", "/api/items/"+a.ID+"/versions", "", 200, &l)
	if len(l) == 0 {
		t.Fatal("no versions")
	}
	e.do("GET", fmt.Sprintf("/api/items/%s/versions/%d", a.ID, l[0]), "", 200, nil)
}
