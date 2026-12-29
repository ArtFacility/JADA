package main

import (
	"fmt"
	"testing"
	"time"
)

func TestVersions(t *testing.T) {
	e := setup(t)
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	e.s.now = func() time.Time { return now }
	var it Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"Marsh","doc":{"n":0}}`, 201, &it)
	save := func(n int, after time.Duration) {
		t.Helper()
		now = now.Add(after)
		e.do("PUT", "/api/items/"+it.ID, fmt.Sprintf(`{"rev":%d,"doc":{"n":%d}}`, it.Rev, n), 200, &it)
	}
	have := func() (l []int64) { t.Helper(); e.do("GET", "/api/items/"+it.ID+"/versions", "", 200, &l); return }
	save(1, time.Hour)
	first := have()
	if len(first) != 1 {
		t.Fatalf("the palette before the first change is kept: %v", first)
	}
	if got := e.do("GET", fmt.Sprintf("/api/items/%s/versions/%d", it.ID, first[0]), "", 200, nil); got != "{\"n\":0}\n" {
		t.Fatal(got)
	}
	save(2, time.Minute)
	save(3, time.Minute)
	if l := have(); len(l) != 1 {
		t.Fatalf("not one per save: %v", l)
	}
	save(4, 9*time.Minute)
	if l := have(); len(l) != 2 {
		t.Fatalf("one every ten minutes: %v", l)
	}
	var l []int64
	e.do("POST", "/api/items/"+it.ID+"/versions", "", 200, &l)
	e.do("POST", "/api/items/"+it.ID+"/versions", "", 200, &l)
	if len(l) != 3 {
		t.Fatalf("kept once when asked: %v", l)
	}
	for i := range 30 {
		save(10+i, time.Hour)
	}
	if l = have(); len(l) != versionsKept || l[0] == first[0] {
		t.Fatalf("the last %d stay: %v", versionsKept, l)
	}
	e.do("GET", "/api/items/"+it.ID+"/versions/5", "", 404, nil)
	e.do("GET", "/api/items/"+it.ID+"/versions/..%2f..%2fprefs", "", 404, nil)
}

func TestRenameProject(t *testing.T) {
	e := setup(t)
	var a, b, c Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"One","project":"Night","doc":{}}`, 201, &a)
	e.do("POST", "/api/items", `{"kind":"reference","name":"Two","project":"Night"}`, 201, &b)
	e.do("POST", "/api/items", `{"kind":"reference","name":"Three","project":"Day"}`, 201, &c)
	e.do("DELETE", "/api/items/"+b.ID, "", 200, nil)
	e.do("POST", "/api/projects/rename", `{"from":"Night","to":" "}`, 400, nil)
	var n struct{ Items int }
	e.do("POST", "/api/projects/rename", `{"from":"Night","to":"Night Market"}`, 200, &n)
	s2, err := openStore(e.s.dir)
	if err != nil {
		t.Fatal(err)
	}
	if n.Items != 2 || s2.items[a.ID].Project != "Night Market" || s2.items[b.ID].Project != "Night Market" || s2.items[c.ID].Project != "Day" {
		t.Fatalf("%+v", n)
	}
	e.do("PUT", "/api/items/"+a.ID, `{"rev":1,"doc":{}}`, 200, nil) // open elsewhere: still saves
}
