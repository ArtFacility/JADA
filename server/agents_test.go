package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

const secret = "a token for the tests"

func withToken(t *testing.T) *env {
	e := setup(t)
	h := sha256.Sum256([]byte(secret))
	e.h = (&site{store: e.s, ident: identity{mode: "labs"}, token: hex.EncodeToString(h[:])}).handler()
	return e
}

func (e *env) agent(path, body string, want int, out any) string {
	e.t.Helper()
	w := e.ask("POST", path, body, "Authorization", "Bearer "+secret)
	if w.Code != want {
		e.t.Fatalf("%s: got %d, want %d: %s", path, w.Code, want, w.Body)
	}
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			e.t.Fatal(err)
		}
	}
	return w.Body.String()
}

// pic paints a picture from rows of letters: r red, g green, b blue, x black, h half clear, dots clear.
func pic(rows ...string) string {
	p := image.NewNRGBA(image.Rect(0, 0, len(rows[0]), len(rows)))
	for y, r := range rows {
		for x, c := range r {
			p.SetNRGBA(x, y, map[rune]color.NRGBA{'r': {255, 0, 0, 255}, 'g': {0, 255, 0, 255}, 'b': {0, 0, 255, 255}, 'x': {0, 0, 0, 255}, 'h': {255, 0, 0, 128}}[c])
		}
	}
	var b bytes.Buffer
	_ = png.Encode(&b, p)
	return b.String()
}

type line struct {
	File, Sum, Data, ID, Kind string
	End                       int
}

func lines(t *testing.T, s string) (head line, files map[string][]byte) {
	t.Helper()
	files = map[string][]byte{}
	d := json.NewDecoder(strings.NewReader(s))
	if err := d.Decode(&head); err != nil {
		t.Fatal(err)
	}
	for {
		var l line
		if err := d.Decode(&l); err != nil {
			t.Fatal("the last line is missing")
		}
		if l.End > 0 {
			if l.End != len(files) {
				t.Fatalf("%d files, not %d", len(files), l.End)
			}
			return
		}
		b, _ := base64.StdEncoding.DecodeString(l.Data)
		if h := sha256.Sum256(b); hex.EncodeToString(h[:]) != l.Sum {
			t.Fatal("wrong checksum")
		}
		files[l.File] = b
	}
}

func pixels(t *testing.T, b []byte) string {
	t.Helper()
	p, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	var o strings.Builder
	for y := range p.Bounds().Dy() {
		if y > 0 {
			o.WriteByte('/')
		}
		for x := range p.Bounds().Dx() {
			c := color.NRGBAModel.Convert(p.At(x, y)).(color.NRGBA)
			o.WriteByte(map[color.NRGBA]byte{{255, 0, 0, 255}: 'r', {0, 255, 0, 255}: 'g', {0, 0, 255, 255}: 'b', {}: '.'}[c])
		}
	}
	return o.String()
}

const twoColours = `{"version":1,"slots":[{"n":3,"c":"#ff0000","name":"brick"},{"n":5,"c":"#00ff00"}],"ramps":[],"variants":[{"id":"v","name":"Night","over":{"3":"#0000ff"}}],"gone":{}}`

func (e *env) pal(project string) Item {
	var p Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"Hero colours","project":"`+project+`","doc":`+twoColours+`}`, 201, &p)
	return p
}

func TestOnlyTheTokenMayHandIn(t *testing.T) {
	e := withToken(t)
	q := "/agent/push?name=Hat&project=Menaces"
	for _, h := range [][]string{nil, {"Authorization", "Bearer wrong"}, {"Authorization", secret}, {"Authorization", "Bearer "}, {"X-Lab-User", "owner"}} {
		for _, p := range []string{q, "/agent/todos"} {
			if w := e.ask("POST", p, pic("r"), h...); w.Code != 401 {
				t.Fatalf("%v %s: %d", h, p, w.Code)
			}
		}
	}
	if l := e.s.list(func(*Item) bool { return true }); len(l) != 0 {
		t.Fatal("something came in without the token")
	}
	e.agent(q, pic("r"), 201, nil)
	e.do("GET", "/agent/list", "", 200, nil) // reading needs none
	bare := setup(t)
	if w := bare.ask("POST", q, pic("r"), "Authorization", "Bearer "); w.Code != 403 {
		t.Fatalf("a server without a checksum took something: %d", w.Code)
	}
}

func TestAgentsCannotChangeWhatIsThere(t *testing.T) {
	e := withToken(t)
	p := e.pal("Menaces")
	var d Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Hat","project":"Menaces"}`, 201, &d)
	sums := e.tiles(d.ID, 1)
	e.save(d.ID, 0, tabA, drawing(map[string]string{"0,0": sums[0]}), 200, nil)
	var todo Todo
	e.do("POST", "/api/todos", `{"name":"Mine"}`, 201, &todo)
	all := func() string {
		b := ""
		for _, f := range []string{"items/" + d.ID + "/doc.json", "items/" + d.ID + "/item.json", "items/" + p.ID + "/doc.json", "items/" + p.ID + "/item.json", "todos.json"} {
			x, err := os.ReadFile(e.s.dir + "/" + f)
			if err != nil {
				t.Fatal(err)
			}
			b += string(x)
		}
		return b
	}
	was := all()
	for _, m := range []string{"PUT", "DELETE", "PATCH", "POST"} {
		for _, path := range []string{"list", "pull/" + d.ID, "palette/" + p.ID, "todos/" + todo.ID, "push/" + d.ID, "backup", "items/" + d.ID, "todos", "push"} {
			if m == "POST" && (path == "todos" || path == "push") {
				continue
			}
			if w := e.ask(m, "/agent/"+path, `{"name":"Taken"}`, "Authorization", "Bearer "+secret); w.Code < 400 || w.Code >= 500 {
				t.Fatalf("%s %s: %d", m, path, w.Code)
			}
		}
	}
	e.agent("/agent/push?name=Hat&project=Menaces&id="+d.ID, pic("r"), 201, nil) // the same name: another item
	e.agent("/agent/todos", `{"from":"bot","list":[{"id":"`+todo.ID+`","name":"Mine","status":"done","reply":"yes","person":"me","items":["`+d.ID+`"]}]}`, 201, nil)
	l := e.s.todoList("")
	if len(l) != 2 || l[1].Status != "open" || l[1].Reply != "" || l[1].Person != "" || len(l[1].Items) != 0 || l[1].From != "bot" {
		t.Fatalf("%+v", l)
	}
	if now := all(); now[:strings.Index(now, `"Mine"`)] != was[:strings.Index(was, `"Mine"`)] {
		t.Fatal("something of the user's changed")
	}
}

func TestPushedPicturesAreChecked(t *testing.T) {
	e := withToken(t)
	pal := e.pal("Menaces")
	var got pushed
	e.agent("/agent/push?name=Hat&project=Menaces&from=bot", pic("r.g", ".r."), 201, &got)
	if got.Item.Kind != "drawing" || got.Item.By != "agent bot" || got.Item.DocRev != 1 {
		t.Fatalf("%+v", got)
	}
	e.do("PUT", "/api/items/"+got.Item.ID+"/ready", `{"on":true}`, 200, nil)
	_, f := lines(t, e.do("GET", "/agent/pull/Menaces/Hat", "", 200, nil))
	if p := pixels(t, f["hat.png"]); p != "r.g/.r." {
		t.Fatal(p)
	}
	if _, f = lines(t, e.do("GET", "/agent/pull/hat?variant=night", "", 200, nil)); pixels(t, f["hat_night.png"]) != "b.g/.b." {
		t.Fatal("the variant has other colours")
	}
	e.do("GET", "/agent/pull/hat?variant=noon", "", 400, nil)
	for what, q := range map[string]struct{ pic, query, says string }{
		"another colour": {pic("rx"), "", "#000000"}, "half clear": {pic("rh"), "", "half clear"}, "another project": {pic("r"), "&project=Other", "no palette"},
	} {
		if q.query == "" {
			q.query = "&project=Menaces"
		}
		if e.agent("/agent/push?name=X"+q.query, q.pic, 201, &got); got.Item.Kind != "reference" || !strings.Contains(got.Note, q.says) {
			t.Fatalf("%s: %+v", what, got)
		}
		e.agent("/agent/push?name=X&as=drawing"+q.query, q.pic, 400, nil)
	}
	if e.agent("/agent/push?name=Y&project=Menaces&as=reference", pic("r"), 201, &got); got.Item.Kind != "reference" {
		t.Fatal("asked for a reference")
	}
	if e.agent("/agent/push?name=Y&project=Other&palette="+pal.ID, pic("r"), 201, &got); got.Item.Kind != "drawing" {
		t.Fatal("a palette by its id")
	}
	n := len(e.s.list(func(*Item) bool { return true }))
	good := pic(strings.Repeat("r", 40), strings.Repeat("g", 40))
	var wide bytes.Buffer
	_ = png.Encode(&wide, image.NewGray(image.Rect(0, 0, 5000, 2)))
	for what, b := range map[string]string{"text": "<svg/>", "empty": "", "cut": good[:len(good)-20], "wide": wide.String(), "jpeg": "\xff\xd8\xff\xe0"} {
		if w := e.ask("POST", "/agent/push?name=Bad&project=Menaces", b, "Authorization", "Bearer "+secret); w.Code != 400 {
			t.Fatalf("%s: %d %s", what, w.Code, w.Body)
		}
	}
	e.agent("/agent/push?name=&project=Menaces", pic("r"), 400, nil)
	e.agent("/agent/push?name=A&as=palette", pic("r"), 400, nil)
	if m := len(e.s.list(func(*Item) bool { return true })); m != n {
		t.Fatal("a refused picture left something behind")
	}
}

func TestSuggestionsWait(t *testing.T) {
	e := withToken(t)
	e.pal("Menaces")
	var hat, sug pushed
	e.agent("/agent/push?name=Hat&project=Menaces", pic("rr", "rr"), 201, &hat)
	id := hat.Item.ID
	_, was, _ := e.s.get(id)
	e.agent("/agent/push?version-of=Menaces/hat&from=bot&note=greener", pic("rg", "gr"), 201, &sug)
	_, now, _ := e.s.get(id)
	if string(was) != string(now) || sug.Offer == nil || sug.Item.DocRev != 1 {
		t.Fatal("a suggestion changed the drawing")
	}
	var doc Drawing
	at := "/api/items/" + id + "/offers/" + sug.Offer.ID
	e.do("GET", at, "", 200, &doc)
	e.do("GET", "/api/items/"+id+"/picture?state=offer-"+sug.Offer.ID, "", 200, nil)
	if len(doc.tiles()) != 1 {
		t.Fatalf("%+v", doc)
	}
	e.s.tidyTiles(id, true)
	for s := range doc.tiles() {
		if _, err := os.Stat(e.s.tilePath(id, s)); err != nil {
			t.Fatal("the tiles of a suggestion must stay")
		}
	}
	e.agent("/agent/push?version-of=hat", pic("rx"), 400, nil)
	e.agent("/agent/push?version-of=nothing", pic("r"), 400, nil)
	e.agent("/agent/push?version-of=hat&frame=side", pic("r"), 400, nil)
	e.do("POST", at, `{"take":false,"reply":"Too green"}`, 200, nil)
	e.do("POST", at, `{"take":true}`, 404, nil) // answered once
	e.do("GET", at, "", 404, nil)
	var l []Seen
	if e.do("GET", "/agent/list?q=hat", "", 200, &l); l[0].Offers[0].Reply != "Too green" || l[0].Offers[0].Status != "refused" {
		t.Fatalf("%+v", l)
	}
	for range maxWaiting {
		e.agent("/agent/push?version-of=hat", pic("g"), 201, nil)
	}
	e.agent("/agent/push?version-of=hat", pic("g"), 400, nil)
}

func TestPullNamedFramesAndSheets(t *testing.T) {
	e := withToken(t)
	var d Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Beanie","project":"Menaces"}`, 201, &d)
	s := e.tiles(d.ID, 1, 2)
	doc := func(names ...string) string {
		f, c := []string{}, []string{}
		for i, n := range names {
			f = append(f, `{"id":"f`+string(rune('0'+i))+`","hold":`+string(rune('1'+i))+`,"name":"`+n+`"}`)
			c = append(c, `"f`+string(rune('0'+i))+`":"c`+string(rune('0'+i%2))+`"`)
		}
		return `{"version":1,"w":4,"h":2,"fps":10,"layers":[{"id":"l","kind":"paint","pal":"own:p","cels":{` + strings.Join(c, ",") + `}}],"frames":[` + strings.Join(f, ",") +
			`],"clips":[{"id":"k","name":"walk","from":"f0","to":"f1","fps":5,"loop":"pingpong"}],"cels":{"c0":{"0,0":"` + s[0] + `"},"c1":{"0,0":"` + s[1] + `"}},"own":{"p":{"version":1,"slots":[{"n":1,"c":"#ff0000","name":"brick"},{"n":2,"c":"#00ff00"}]}}}`
	}
	e.save(d.ID, 0, tabA, doc("front", "Side view", ""), 200, nil)
	if w := e.ask("GET", "/agent/pull/beanie", ""); w.Code != 400 || !strings.Contains(w.Body.String(), "not marked ready") {
		t.Fatal(w.Code, w.Body)
	}
	ready := func() { e.do("PUT", "/api/items/"+d.ID+"/ready", `{"on":true}`, 200, nil) }
	ready()
	_, f := lines(t, e.do("GET", "/agent/pull/Menaces/beanie", "", 200, nil))
	if len(f) != 2 || pixels(t, f["beanie_front.png"]) != "rrrr/rrrr" || pixels(t, f["beanie_side_view.png"]) != "gggg/gggg" {
		t.Fatalf("%d files", len(f))
	}
	_, f = lines(t, e.do("GET", "/agent/pull/"+d.ID+"?sheet=1", "", 200, nil))
	var sheet struct {
		Image  string
		W, H   int
		Frames []cell
		Clips  []span
		Pivot  [2]float64
	}
	if err := json.Unmarshal(f["beanie.json"], &sheet); err != nil {
		t.Fatal(err)
	}
	if sheet.Image != "beanie.png" || len(sheet.Frames) != 3 || sheet.Frames[2] != (cell{"3", 0, 3, 4, 2, 3, 300, nil, nil}) || sheet.Frames[0].MS != 200 || sheet.Clips[0] != (span{"walk", 0, 1, 5, "pingpong"}) {
		t.Fatalf("%+v", sheet)
	}
	if p := pixels(t, f["beanie.png"]); !strings.HasPrefix(p, "rrrr.gggg/rrrr.gggg/........./rrrr") {
		t.Fatal(p)
	}
	e.save(d.ID, 1, tabA, doc("", "", ""), 200, nil)
	if _, f = lines(t, e.do("GET", "/agent/pull/beanie", "", 200, nil)); f["beanie_front.png"] == nil {
		t.Fatal("agents get what was marked, not what came later")
	}
	ready()
	if _, f = lines(t, e.do("GET", "/agent/pull/beanie", "", 200, nil)); len(f) != 3 || f["beanie_03.png"] == nil {
		t.Fatalf("%d files", len(f))
	}
	var b []book
	if e.do("GET", "/agent/palette/Menaces/beanie", "", 200, &b); b[0].Colours[0] != (named{1, "#ff0000", "brick", false}) {
		t.Fatalf("%+v", b)
	}
	e.do("GET", "/agent/pull/none", "", 400, nil)
	var r pushed
	e.agent("/agent/push?name=Photo&as=reference", pic("x"), 201, &r)
	if _, f = lines(t, e.do("GET", "/agent/pull/photo", "", 200, nil)); string(f["photo.png"]) != pic("x") {
		t.Fatal("a reference comes back as it was")
	}
}

func TestTodos(t *testing.T) {
	e := withToken(t)
	p := e.pal("Menaces")
	list := `{"from":"bot","list":[{"project":"Menaces","name":"Beanie","kind":"drawing","priority":1,"w":48,"h":36,"palette":"hero colours","frames":["front","side","back"],"note":"three views"},{"project":"Menaces","name":"Brick wall","kind":"texture"}]}`
	var l []Todo
	e.agent("/agent/todos", list, 201, &l)
	if len(l) != 2 || l[0].Palette != p.ID || l[0].W != 48 || len(l[0].Frames) != 3 || l[0].Status != "open" {
		t.Fatalf("%+v", l)
	}
	for _, bad := range []string{`{"name":"a"},{"name":""}`, `{"name":"a"},{"name":"b","kind":"poem"}`, `{"name":"a","palette":"nope"}`, `{"name":"a","w":9999}`, `{"name":"a","frames":["../x"]}`, `{"name":"a","refs":["nope"]}`, ``} {
		e.agent("/agent/todos", `{"list":[`+bad+`]}`, 400, nil)
	}
	if len(e.s.todoList("")) != 2 {
		t.Fatal("all or none")
	}
	draw := func(name string) string {
		var d Item
		e.do("POST", "/api/items", `{"kind":"drawing","name":"`+name+`","project":"Menaces"}`, 201, &d)
		e.save(d.ID, 0, tabA, drawing(map[string]string{}), 200, nil)
		return d.ID
	}
	a, b := draw("Front"), draw("Back")
	at := "/api/todos/" + l[0].ID
	state := func(want string) {
		t.Helper()
		if got := e.s.todoList("menaces")[0].Status; got != want {
			t.Fatalf("%s, not %s", got, want)
		}
	}
	e.do("PUT", at, `{"items":["`+a+`","`+b+`"]}`, 200, nil)
	state("doing")
	e.do("PUT", "/api/items/"+a+"/ready", `{"on":true}`, 200, nil)
	state("doing")
	e.do("PUT", "/api/items/"+b+"/ready", `{"on":true}`, 200, nil)
	state("look")
	e.do("PUT", at, `{"reply":"Take the front one","status":"done"}`, 200, nil)
	s2, err := openStore(e.s.dir)
	if err != nil || s2.todoList("")[0].Reply != "Take the front one" {
		t.Fatal("not on disk", err)
	}
	var seen []struct {
		Todo
		Drawings []struct {
			Name  string
			Ready bool
		}
	}
	if e.do("GET", "/agent/todos?project=menaces", "", 200, &seen); seen[0].Status != "done" || seen[0].Reply == "" || len(seen[0].Drawings) != 2 || !seen[0].Drawings[0].Ready || seen[0].Drawings[0].Name != "Menaces/Front" {
		t.Fatalf("%+v", seen)
	}
	e.do("PUT", at, `{"items":["ffffffffffffffff"]}`, 400, nil)
	e.do("PUT", at, `{"status":"lost"}`, 400, nil)
	e.do("DELETE", at, "", 200, nil)
	e.do("DELETE", at, "", 404, nil)
}

// testdata/stage7 is what the browser test of stage 7 left on disk. Never regenerate it.
func TestTheFilesOfStage7StillOpen(t *testing.T) {
	dir := t.TempDir()
	b, err := os.ReadFile("testdata/stage7/todos.json")
	if err != nil {
		t.Fatal(err)
	}
	it, _ := os.ReadFile("testdata/stage7/item.json")
	var i Item
	if json.Unmarshal(it, &i) != nil {
		t.Fatal("the item is unreadable")
	}
	_ = os.MkdirAll(dir+"/items/"+i.ID, 0o750)
	_ = os.WriteFile(dir+"/items/"+i.ID+"/item.json", it, 0o640)
	_ = os.WriteFile(dir+"/todos.json", b, 0o640)
	s, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	l := s.todoList("")
	if len(l) != 3 || l[0].Name != "Beanie" || l[0].Status != "look" || l[0].W != 300 || strings.Join(l[0].Frames, ",") != "front,side" || l[0].From != "hatbot" || l[2].Reply != "Use the first one" || l[2].Person != "Ola" || len(l[2].Refs) != 1 {
		t.Fatalf("%+v", l)
	}
	if i = *s.items[i.ID]; len(i.Offers) != 2 || i.Offers[0].Status != "taken" || i.Offers[1].Reply != "Too small" || i.By != "agent hatbot" {
		t.Fatalf("%+v", i)
	}
}

// A drawing with a painting and heights: the games get both. The small picture is the painting.
func TestPullPaintingAndHeights(t *testing.T) {
	e := withToken(t)
	var d Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Moss","project":"Menaces"}`, 201, &d)
	s := e.tiles(d.ID, 1, 2)
	doc := func(paint, high string, frames ...string) string {
		f, both := []string{}, []string{}
		for i, n := range frames {
			f = append(f, fmt.Sprintf(`{"id":"f%d","hold":1,"name":%q}`, i, n))
			both = append(both, fmt.Sprintf(`"f%d":"X"`, i))
		}
		cels := strings.Join(both, ",")
		layers := []string{}
		if paint != "" {
			layers = append(layers, `{"id":"l","kind":"paint","pal":"own:p","cels":{`+strings.ReplaceAll(cels, "X", paint)+`}}`)
		}
		if high != "" {
			layers = append(layers, `{"id":"h","kind":"paint","pal":"own:g","cels":{`+strings.ReplaceAll(cels, "X", high)+`}}`)
		}
		return `{"version":1,"w":4,"h":2,"fps":10,"layers":[` + strings.Join(layers, ",") + `],"frames":[` + strings.Join(f, ",") + `],"cels":{"c0":{"0,0":"` + s[0] + `"},"c1":{"0,0":"` + s[1] + `"},"none":{}},
			"own":{"p":{"version":1,"slots":[{"n":1,"c":"#ff0000"}],"variants":[{"id":"n","name":"Night","over":{"1":"#0000ff"}}]},"g":{"version":1,"height":true,"slots":[{"n":2,"c":"#808080"}]}}}`
	}
	rev := 0
	pull := func(doc, query string) map[string][]byte {
		t.Helper()
		e.save(d.ID, rev, tabA, doc, 200, nil)
		rev++
		e.do("PUT", "/api/items/"+d.ID+"/ready", `{"on":true}`, 200, nil)
		_, f := lines(t, e.do("GET", "/agent/pull/moss"+query, "", 200, nil))
		return f
	}
	names := func(f map[string][]byte) string { return strings.Join(slices.Sorted(maps.Keys(f)), " ") }
	grey := func(b []byte) bool {
		p, err := png.Decode(bytes.NewReader(b))
		_, ok := p.(*image.Gray)
		return err == nil && ok
	}
	f := pull(doc("c0", "c1", ""), "")
	if names(f) != "moss.png moss_height.png" || pixels(t, f["moss.png"]) != "rrrr/rrrr" || grey(f["moss.png"]) || !grey(f["moss_height.png"]) {
		t.Fatal(names(f), pixels(t, f["moss.png"]))
	}
	var l []struct{ Frames []string }
	if e.do("GET", "/agent/list?q=moss", "", 200, &l); strings.Join(l[0].Frames, " ") != "moss moss_height" {
		t.Fatal(l)
	}
	if b := []byte(e.do("GET", "/api/items/"+d.ID+"/picture", "", 200, nil)); pixels(t, b) != "rrrr/rrrr" {
		t.Fatal("the small picture is the painting")
	}
	for _, c := range []struct{ paint, high, frames, query, want string }{
		{"c0", "c1", "front,side", "", "moss_front.png moss_front_height.png moss_side.png moss_side_height.png"},
		{"c0", "c1", "a,a height", "", "moss_a.png moss_a_height.png moss_a_height_2.png moss_a_height_height.png"},
		{"c0", "c1", "", "?variant=night", "moss_height.png moss_night.png"},
		{"c0", "c1", ",", "?sheet=1", "moss.json moss.png moss_height.png"},
		{"none", "c1", "", "", "moss_height.png"}, // nothing is painted yet
		{"none", "c1", "", "?sheet=1", "moss_height.json moss_height.png"},
		{"c0", "none", "", "", "moss.png"},
		{"", "c1", "", "", "moss.png"}, // made as a height map, as before there were parts
		{"", "c1", "", "?sheet=1", "moss.json moss.png"},
	} {
		if got := names(pull(doc(c.paint, c.high, strings.Split(c.frames, ",")...), c.query)); got != c.want {
			t.Errorf("%+v: %s", c, got)
		}
	}
	if f = pull(doc("", "c1", ""), ""); !grey(f["moss.png"]) {
		t.Fatal("a height map alone is grey")
	}
	f = pull(doc("c0", "c1", "", ""), "?sheet=1")
	var sheet struct{ Image, Height string }
	if err := json.Unmarshal(f["moss.json"], &sheet); err != nil || sheet.Image != "moss.png" || sheet.Height != "moss_height.png" || !grey(f["moss_height.png"]) || len(pixels(t, f["moss.png"])) != len(pixels(t, f["moss_height.png"])) {
		t.Fatal(err, sheet)
	}
}

func TestAgentListStamp(t *testing.T) {
	e := withToken(t)
	p1 := e.pal("P")
	p2 := e.pal("P")
	var d1, d2 Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Hero","project":"P"}`, 201, &d1)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"Villain","project":"P"}`, 201, &d2)
	doc := func(palID string, fps int) string {
		return fmt.Sprintf(`{"version":1,"w":2,"h":2,"fps":%d,"layers":[{"id":"l","kind":"paint","pal":%q,"cels":{"f0":"c0"}}],"frames":[{"id":"f0","hold":1}],"cels":{"c0":{}}}`, fps, palID)
	}
	e.save(d1.ID, 0, tabA, doc(p1.ID, 10), 200, nil)
	e.save(d2.ID, 0, tabA, doc(p2.ID, 10), 200, nil)

	stampOf := func(id string) string {
		t.Helper()
		var l []Seen
		e.do("GET", "/agent/list?q="+id, "", 200, &l)
		if len(l) != 1 {
			t.Fatalf("expected 1 item for %s, got %d", id, len(l))
		}
		return l[0].Stamp
	}

	if got := stampOf(d1.ID); got != "" {
		t.Fatalf("unfinished item got stamp %q", got)
	}
	e.do("PUT", "/api/items/"+d1.ID+"/ready", `{"on":true}`, 200, nil)
	e.do("PUT", "/api/items/"+d2.ID+"/ready", `{"on":true}`, 200, nil)
	s1 := stampOf(d1.ID)
	s2 := stampOf(d2.ID)
	if len(s1) != 16 || len(s2) != 16 {
		t.Fatalf("expected 16-char stamps, got %q and %q", s1, s2)
	}

	e.do("POST", "/api/items/"+p1.ID+"/palette", `{"ops":[{"op":"set","n":3,"c":"#00ff00"}]}`, 200, nil)
	s1Pal := stampOf(d1.ID)
	if s1Pal == s1 {
		t.Fatal("changing shared palette did not change stamp of drawing using it")
	}
	if stampOf(d2.ID) != s2 {
		t.Fatal("changing unrelated palette changed stamp of other drawing")
	}

	e.do("PUT", "/api/items/"+d1.ID+"/ready", `{"on":true}`, 200, nil)
	if stampOf(d1.ID) != s1Pal {
		t.Fatal("marking ready again without changes altered stamp")
	}

	e.save(d1.ID, 1, tabA, doc(p1.ID, 12), 200, nil)
	e.do("PUT", "/api/items/"+d1.ID+"/ready", `{"on":true}`, 200, nil)
	s1Doc := stampOf(d1.ID)
	if s1Doc == s1Pal {
		t.Fatal("editing drawing and marking ready did not change stamp")
	}

	e.do("PUT", "/api/items/"+d1.ID, `{"name":"Hero Updated","tab":"`+tabA+`"}`, 200, nil)
	s1Name := stampOf(d1.ID)
	if s1Name == s1Doc {
		t.Fatal("renaming drawing did not change stamp")
	}

	e.do("PUT", "/api/items/"+d1.ID, `{"tags":["sprite","boss"],"tab":"`+tabA+`"}`, 200, nil)
	if stampOf(d1.ID) != s1Name {
		t.Fatal("tagging drawing altered stamp")
	}

	e.do("PUT", "/api/items/"+d1.ID+"/ready", `{"on":false}`, 200, nil)
	if got := stampOf(d1.ID); got != "" {
		t.Fatalf("unmarked ready item kept stamp %q", got)
	}
}

func TestAppOwnedTodos(t *testing.T) {
	dir := t.TempDir()
	// Verify an old todos.json (without ref, owner, reason) loads unchanged.
	oldTodos := `[{"id":"old1","project":"P","kind":"drawing","name":"Old","note":"","priority":0,"w":0,"h":0,"palette":"","frames":[],"refs":[],"items":[],"person":"","status":"open","reply":"","created":"2026-12-01T00:00:00Z","updated":"2026-12-01T00:00:00Z"}]`
	if err := os.WriteFile(filepath.Join(dir, "todos.json"), []byte(oldTodos), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	hash := func(tok string) string {
		h := sha256.Sum256([]byte(tok))
		return hex.EncodeToString(h[:])
	}
	tf := filepath.Join(t.TempDir(), "agent.sha256")
	tokText := fmt.Sprintf("# tokens\n\n%s\nfleshscript:%s\nother %s\n", hash("legacy-tok"), hash("fs-tok"), hash("other-tok"))
	if err := os.WriteFile(tf, []byte(tokText), 0o600); err != nil {
		t.Fatal(err)
	}
	toks, mod := loadTokens(tf)
	e := &env{t: t, s: s, h: (&site{store: s, ident: identity{mode: "labs"}, tokenFile: tf, tokens: toks, tokenMod: mod}).handler()}

	askTok := func(method, path, body, tok string, want int, out any) {
		t.Helper()
		w := e.ask(method, path, body, "Authorization", "Bearer "+tok)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body)
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}

	var list []Todo
	e.do("GET", "/agent/todos", "", 200, &list)
	if len(list) != 1 || list[0].ID != "old1" {
		t.Fatalf("old todos failed to load: %+v", list)
	}

	// Setup project palette and drawings/references.
	p := e.pal("Marsh")
	var drw, ref Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"LanternArt","project":"Marsh"}`, 201, &drw)
	e.do("POST", "/api/items", `{"kind":"reference","name":"RefPic","project":"Marsh"}`, 201, &ref)
	doc := fmt.Sprintf(`{"version":1,"w":2,"h":2,"fps":10,"layers":[{"id":"l","kind":"paint","pal":%q,"cels":{"f0":"c0"}}],"frames":[{"id":"f0","hold":1}],"cels":{"c0":{}}}`, p.ID)
	e.save(drw.ID, 0, tabA, doc, 200, nil)
	e.do("PUT", "/api/items/"+drw.ID+"/ready", `{"on":true}`, 200, nil)

	// Non-ref entry by legacy caller cannot be updated via PUT /agent/todos.
	var legacy []Todo
	askTok("POST", "/agent/todos", `{"list":[{"project":"Marsh","name":"NoRef"}]}`, "legacy-tok", 201, &legacy)
	if legacy[0].Owner != "" || legacy[0].From != "agent" {
		t.Fatalf("unexpected non-ref todo metadata: %+v", legacy[0])
	}
	askTok("PUT", "/agent/todos/"+legacy[0].ID, `{"name":"Hack"}`, "legacy-tok", 403, nil)
	// Human todo cannot be updated via PUT /agent/todos either.
	askTok("PUT", "/agent/todos/old1", `{"name":"Hack"}`, "fs-tok", 403, nil)

	// FleshScript adds a ref entry; repeating it (same batch or separate request) returns the same single entry.
	var created []Todo
	askTok("POST", "/agent/todos", `{"list":[
		{"ref":"fleshscript:marsh/req_1","project":"Marsh","name":"Lantern","kind":"drawing"},
		{"ref":"fleshscript:marsh/req_1","project":"Marsh","name":"Lantern dup","kind":"drawing"}
	]}`, "fs-tok", 201, &created)
	if len(created) != 2 || created[0].ID != created[1].ID || created[0].Owner != "fleshscript" || created[0].From != "fleshscript" {
		t.Fatalf("batch idempotent ref mismatch: %+v", created)
	}
	var again []Todo
	askTok("POST", "/agent/todos", `{"list":[{"ref":"fleshscript:marsh/req_1","project":"Marsh","name":"Lantern again"}]}`, "fs-tok", 201, &again)
	if again[0].ID != created[0].ID {
		t.Fatalf("repeated ref created duplicate: %s vs %s", again[0].ID, created[0].ID)
	}

	// Another caller cannot claim or update the same ref.
	askTok("POST", "/agent/todos", `{"list":[{"ref":"fleshscript:marsh/req_1","name":"Steal"}]}`, "other-tok", 403, nil)
	askTok("PUT", "/agent/todos/"+created[0].ID, `{"name":"Steal"}`, "other-tok", 403, nil)

	// Owner updates content fields by id and by ref; protected fields stay untouched.
	var updated Todo
	askTok("PUT", "/agent/todos/"+created[0].ID, `{
		"name":"Lantern Warden","note":"Glowing eye","priority":1,"kind":"pixel",
		"w":64,"h":64,"palette":"Hero colours","frames":["idle","glow"],"refs":["RefPic"],
		"items":["`+drw.ID+`"],"person":"Mara","reply":"ignored"
	}`, "fs-tok", 200, &updated)
	if updated.Name != "Lantern Warden" || updated.Note != "Glowing eye" || updated.Priority != 1 || updated.Kind != "pixel" ||
		updated.W != 64 || updated.H != 64 || updated.Palette != p.ID || len(updated.Frames) != 2 ||
		len(updated.Refs) != 1 || updated.Refs[0] != ref.ID || len(updated.Items) != 0 || updated.Person != "" || updated.Reply != "" {
		t.Fatalf("unexpected updated fields: %+v", updated)
	}

	// Accept on open is rejected (400).
	askTok("PUT", "/agent/todos", `{"ref":"fleshscript:marsh/req_1","action":"accept"}`, "fs-tok", 400, nil)

	// Link ready drawing -> status becomes look; reopen with reason -> doing; marking ready again -> look & clears reason.
	e.do("PUT", "/api/todos/"+updated.ID, fmt.Sprintf(`{"items":[%q]}`, drw.ID), 200, &updated)
	if updated.Status != "look" {
		t.Fatalf("expected look after linking ready drawing, got %s", updated.Status)
	}
	askTok("PUT", "/agent/todos", `{"ref":"fleshscript:marsh/req_1","action":"reopen","reason":"Needs brighter halo"}`, "fs-tok", 200, &updated)
	if updated.Status != "doing" || updated.Reason != "Needs brighter halo" {
		t.Fatalf("reopen look failed: %+v", updated)
	}
	e.do("PUT", "/api/items/"+drw.ID+"/ready", `{"on":true}`, 200, nil)
	var afterReady []Todo
	e.do("GET", "/agent/todos?project=Marsh", "", 200, &afterReady)
	if idx := slices.IndexFunc(afterReady, func(t Todo) bool { return t.ID == updated.ID }); idx < 0 || afterReady[idx].Status != "look" || afterReady[idx].Reason != "" {
		t.Fatalf("markReady did not clear reason or move to look: %+v", afterReady)
	}
	var accepted Todo
	askTok("PUT", "/agent/todos/"+updated.ID, `{"action":"accept"}`, "fs-tok", 200, &accepted)
	if accepted.Status != "done" || accepted.Reason != "" {
		t.Fatalf("accept failed: %+v", accepted)
	}

	// Reopen from done -> doing with reason, then withdraw keeping linked drawings.
	askTok("PUT", "/agent/todos/"+updated.ID, `{"action":"reopen","reason":"Add hurt frame"}`, "fs-tok", 200, &updated)
	if updated.Status != "doing" || updated.Reason != "Add hurt frame" {
		t.Fatalf("reopen done failed: %+v", updated)
	}
	askTok("PUT", "/agent/todos/"+updated.ID, `{"action":"withdraw","reason":"Cut from act 1"}`, "fs-tok", 200, &updated)
	if updated.Status != "withdrawn" || len(updated.Items) != 1 || updated.Items[0] != drw.ID {
		t.Fatalf("withdraw did not preserve items: %+v", updated)
	}
	var gotDrw struct{ Item Item }
	e.do("GET", "/api/items/"+drw.ID, "", 200, &gotDrw)
	if gotDrw.Item.Deleted != nil {
		t.Fatal("linked drawing was deleted on withdraw")
	}

	// Revoking caller token in agent.sha256 takes effect on next request while other caller still works.
	newText := fmt.Sprintf("%s\nother %s\n", hash("legacy-tok"), hash("other-tok"))
	if err := os.WriteFile(tf, []byte(newText), 0o600); err != nil {
		t.Fatal(err)
	}
	nextMod := mod.Add(2 * time.Second)
	_ = os.Chtimes(tf, nextMod, nextMod)
	askTok("PUT", "/agent/todos/"+updated.ID, `{"name":"Revoked"}`, "fs-tok", 401, nil)
	askTok("POST", "/agent/todos", `{"list":[{"ref":"other:x","name":"Still valid"}]}`, "other-tok", 201, nil)
}
