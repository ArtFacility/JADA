package main

import (
	"archive/tar"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type env struct {
	t *testing.T
	s *Store
	h http.Handler
}

var ownerHeaders = []string{"X-Labs-User-Id", "owner", "X-Labs-User-Name", "Owner", "X-Labs-User-Role", "owner"}

func setup(t *testing.T) *env {
	s, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &env{t, s, (&site{store: s, ident: identity{mode: "labs"}}).handler()}
}

func (e *env) ask(method, path, body string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Add(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, r)
	return w
}

func (e *env) do(method, path, body string, want int, out any) string {
	e.t.Helper()
	w := e.ask(method, path, body, ownerHeaders...)
	if w.Code != want {
		e.t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body)
	}
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			e.t.Fatal(err)
		}
	}
	return w.Body.String()
}

func (e *env) put(id, name, data string, off, total, want int) {
	e.t.Helper()
	e.do("PUT", fmt.Sprintf("/api/items/%s/files/%s?offset=%d&total=%d&key=00000000000000aa", id, name, off, total), data, want, nil)
}

func TestSaveConflictAndReload(t *testing.T) {
	e := setup(t)
	var a, b Item
	e.do("POST", "/api/items", `{"kind":"palette","name":" Marsh ","tags":["Dark","dark",""],"doc":{"n":1}}`, 201, &a)
	if a.Name != "Marsh" || len(a.Tags) != 1 || a.Rev != 1 {
		t.Fatalf("%+v", a)
	}
	e.do("PUT", "/api/items/"+a.ID, `{"rev":1,"doc":{"n":2}}`, 200, &b)
	e.do("PUT", "/api/items/"+a.ID, `{"rev":1,"doc":{"n":3}}`, 409, nil)
	e.do("PUT", "/api/items/"+a.ID, `{"rev":2,"name":"  "}`, 400, nil)
	s2, err := openStore(e.s.dir)
	if err != nil {
		t.Fatal(err)
	}
	it, doc, err := s2.get(a.ID)
	if err != nil || it.Rev != 2 || string(doc) != `{"n":2}` {
		t.Fatalf("%v %+v %s", err, it, doc)
	}
	e.do("POST", "/api/items", `{"kind":"virus","name":"x"}`, 400, nil)
	e.do("GET", "/api/items/ffffffffffffffff", "", 404, nil)
}

func TestUploadInParts(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"reference","name":"Sketch","project":"Menaces","tags":["wet"]}`, 201, &a)
	e.put(a.ID, "s_1.png", "hello ", 0, 11, 200)
	e.do("GET", "/api/items/"+a.ID+"/files/s_1.png", "", 404, nil)
	e.put(a.ID, "s_1.png", "world", 8, 11, 400)
	e.put(a.ID, "s_1.png", "hello ", 0, 11, 200) // a repeated part
	e.put(a.ID, "s_1.png", "world", 6, 11, 200)
	if got := e.do("GET", "/api/items/"+a.ID+"/files/s_1.png", "", 200, nil); got != "hello world" {
		t.Fatal(got)
	}
	e.put(a.ID, "s_2.png", "x", 0, 1, 200)
	e.do("PUT", "/api/items/"+a.ID, `{"rev":1,"files":["s_2.png"]}`, 200, &a)
	if len(a.Files) != 1 {
		t.Fatal(a.Files)
	}
	for _, n := range []string{"..%2F..%2Fx.png", "x.html", "..png", "a%5Cb.png", "item.json"} {
		e.put(a.ID, n, "x", 0, 1, 400)
		e.do("GET", "/api/items/"+a.ID+"/files/"+n, "", 404, nil)
	}
	e.do("PUT", "/api/items/"+a.ID+"/files/a.png?offset=0&total=1&key=../../x", "x", 400, nil)
}

func TestBin(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"Old"}`, 201, &a)
	e.do("DELETE", "/api/items/"+a.ID, "", 200, nil)
	e.do("PUT", "/api/items/"+a.ID, `{"rev":1}`, 404, nil)
	e.do("POST", "/api/items/"+a.ID+"/restore", "", 200, nil)
	e.do("DELETE", "/api/items/"+a.ID, "", 200, nil)
	e.s.sweep()
	e.do("GET", "/api/items/"+a.ID, "", 200, nil)
	e.s.now = func() time.Time { return time.Now().Add(31 * 24 * time.Hour) }
	e.s.sweep()
	e.do("GET", "/api/items/"+a.ID, "", 404, nil)
}

func TestAgentList(t *testing.T) {
	e := setup(t)
	var a, b Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"Splat","project":"Menaces","tags":["wet"]}`, 201, &a)
	e.do("POST", "/api/items", `{"kind":"reference","name":"Photo","project":"Other"}`, 201, &b)
	var l []Item
	for q, n := range map[string]int{"": 2, "?project=menaces": 1, "?project=none": 0, "?tag=wet": 1, "?tag=dry": 0, "?q=spl": 1, "?kind=reference": 1} {
		if e.do("GET", "/agent/list"+q, "", 200, &l); len(l) != n {
			t.Fatalf("%s: %d", q, len(l))
		}
	}
	e.do("DELETE", "/api/items/"+a.ID, "", 200, nil)
	if e.do("GET", "/agent/list", "", 200, &l); len(l) != 1 {
		t.Fatal("the bin is not for agents")
	}
	e.do("DELETE", "/agent/list", "", 405, nil)
}

func TestOtherSitesCannotWrite(t *testing.T) {
	e := setup(t)
	h := append(append([]string{}, ownerHeaders...), "Sec-Fetch-Site", "cross-site")
	if w := e.ask("POST", "/api/items", `{"kind":"palette","name":"x"}`, h...); w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestBackup(t *testing.T) {
	e := setup(t)
	e.do("POST", "/api/items", `{"kind":"palette","name":"x","doc":{}}`, 201, nil)
	r, n := tar.NewReader(bytes.NewReader([]byte(e.do("GET", "/agent/backup", "", 200, nil)))), 0
	for {
		_, err := r.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		n++
	}
	if n != 2 {
		t.Fatal(n)
	}
}

func TestPrefs(t *testing.T) {
	e := setup(t)
	e.do("PUT", "/api/prefs/keys", `["b"]`, 200, nil)
	e.do("PUT", "/api/prefs/recent", `[]`, 200, nil)
	e.do("PUT", "/api/prefs/..%2Fx", `[]`, 400, nil)
	e.do("PUT", "/api/prefs/keys", `["`, 400, nil)
	e.do("PUT", "/api/prefs/keys", `"`+strings.Repeat("x", 70<<10)+`"`, 400, nil)
	s2, err := openStore(e.s.dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(s2.prefs) != 2 || string(s2.prefs["keys"]) != `["b"]` {
		t.Fatalf("%s", s2.prefs)
	}
}

func TestTheManifestNamesThePort(t *testing.T) {
	f := filepath.Join(t.TempDir(), "experiment.yaml")
	if a := manifestAddr(f); a != defaultAddr {
		t.Fatalf("without a manifest: %s", a)
	}
	for text, want := range map[string]string{
		"title: JADA\nbackend: 127.0.0.1:8111\nbackend_paths: [/api/]\n": "127.0.0.1:8111",
		"title: JADA\r\nbackend: 127.0.0.1:8112\r\n":                     "127.0.0.1:8112",
		"backend: 0.0.0.0:8111\n":                                        defaultAddr, // never open to the network
	} {
		if err := os.WriteFile(f, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if a := manifestAddr(f); a != want {
			t.Errorf("%q: %s", text, a)
		}
	}
}

func TestEraseAndRenameTodos(t *testing.T) {
	e := setup(t)
	var pal, draw, ref Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"Shared","project":"P","doc":{"version":1}}`, 201, &pal)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Hero","project":"P"}`, 201, &draw)
	e.do("PUT", "/api/items/"+draw.ID, fmt.Sprintf(`{"rev":0,"tab":%q,"doc":{"version":1,"w":8,"h":8,"mode":"draw","fps":12,"frames":[{"id":"f1","hold":1}],"layers":[{"id":"l1","name":"L1","kind":"paint","pal":%q,"cels":{}}],"cels":{}}}`, tabA, pal.ID), 200, &draw)
	e.do("POST", "/api/items", `{"kind":"reference","name":"Ref","project":"P"}`, 201, &ref)

	e.do("POST", "/api/todos", `{"project":"P","name":"One"}`, 201, nil)
	var rn struct{ Items int }
	e.do("POST", "/api/projects/rename", `{"from":"P","to":"Q"}`, 200, &rn)
	if rn.Items != 3 {
		t.Fatalf("rename items: got %d, want 3", rn.Items)
	}
	if tl := e.s.todoList("Q"); len(tl) != 1 || tl[0].Name != "One" {
		t.Fatalf("rename todos: %+v", tl)
	}

	// Refuses non-binned item
	e.do("DELETE", "/api/items/"+ref.ID+"/forever", "", 400, nil)
	// Bin palette while drawing still uses it -> erase refuses
	e.do("DELETE", "/api/items/"+pal.ID, "", 200, nil)
	e.do("DELETE", "/api/items/"+pal.ID+"/forever", "", 400, nil)

	// Bin and erase drawing -> frees used bytes, then palette can be erased too
	before := e.s.used
	e.do("DELETE", "/api/items/"+draw.ID, "", 200, nil)
	e.do("DELETE", "/api/items/"+draw.ID+"/forever", "", 200, nil)
	if e.s.used >= before {
		t.Fatalf("used did not decrease after erase: before=%d after=%d", before, e.s.used)
	}
	e.do("DELETE", "/api/items/"+pal.ID+"/forever", "", 200, nil)
	e.do("GET", "/api/items/"+pal.ID, "", 404, nil)
}
