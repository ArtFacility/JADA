package main

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
)

// The same cases as engine/palops.test.ts.
func TestPaletteChangesAgreeWithTheBrowser(t *testing.T) {
	b, err := os.ReadFile("../engine/fixtures/palette-ops.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Start json.RawMessage
		Cases []struct {
			Ops  []palOp
			Want json.RawMessage
		}
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	for i, c := range f.Cases {
		var got, want any
		if doc, _, err := changedPalette(f.Start, c.Ops); err == nil {
			_ = json.Unmarshal(doc, &got)
		}
		_ = json.Unmarshal(c.Want, &want)
		if !reflect.DeepEqual(got, want) {
			t.Errorf("case %d:\n got %v\nwant %v", i, got, want)
		}
	}
}

func TestPaletteTogether(t *testing.T) {
	e := setup(t)
	var p Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"P","doc":{"version":1,"later":"kept","slots":[{"n":1,"c":"#ff0000"},{"n":2,"c":"#00ff00"}],"next":3}}`, 201, &p)
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			e.ask("POST", "/api/items/"+p.ID+"/palette", `{"ops":[{"op":"add","c":"#0000ff"}]}`, ownerHeaders...)
		}()
	}
	wg.Wait()
	var r struct {
		Doc map[string]json.RawMessage
	}
	e.do("GET", "/api/items/"+p.ID, "", 200, &r)
	var d paletteDoc
	_ = json.Unmarshal(r.Doc["slots"], &d.Slots)
	seen := map[int]bool{}
	for _, s := range d.Slots {
		seen[s.N] = true
	}
	if len(d.Slots) != 22 || len(seen) != 22 || string(r.Doc["later"]) != `"kept"` {
		t.Fatalf("%d colours, %d numbers, %s", len(d.Slots), len(seen), r.Doc["later"])
	}
	e.do("POST", "/api/items/"+p.ID+"/palette", `{"ops":[{"op":"drop","n":1,"to":1}]}`, 400, nil)
}

func TestReadyFollowsTheColours(t *testing.T) {
	e := setup(t)
	var p, d Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"P","doc":{"version":1,"slots":[{"n":1,"c":"#ff0000"},{"n":2,"c":"#00ff00"}],"next":3}}`, 201, &p)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"D"}`, 201, &d)
	l := e.tiles(d.ID, 1)
	e.save(d.ID, 0, tabA, strings.Replace(drawing(map[string]string{"0,0": l[0]}), "own:p", p.ID, 1), 200, nil)
	e.do("PUT", "/api/items/"+d.ID+"/ready", `{"on":true}`, 200, nil)
	red, err := e.s.readyPNG(d.ID, "f", "", false)
	if err != nil {
		t.Fatal(err)
	}
	var u []Use
	if e.do("GET", "/api/items/"+p.ID+"/uses", "", 200, &u); fmt.Sprint(u) != fmt.Sprintf("[{%s [1]}]", d.ID) {
		t.Fatal(u)
	}
	e.do("POST", "/api/items/"+p.ID+"/palette", `{"ops":[{"op":"drop","n":1,"to":2}]}`, 200, nil)
	e.s.refreshReady(0)
	es, _ := os.ReadDir(e.s.path(d.ID, "out"))
	if len(es) != 1 {
		t.Fatalf("%d pictures", len(es))
	}
	if b, _ := os.ReadFile(e.s.path(d.ID, "out", es[0].Name())); string(b) == string(red) || len(b) == 0 {
		t.Fatal("the finished picture has the old colour")
	}
	if e.do("GET", "/api/items/"+p.ID+"/uses", "", 200, &u); fmt.Sprint(u) != fmt.Sprintf("[{%s [2]}]", d.ID) {
		t.Fatal(u)
	}
}
