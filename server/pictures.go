package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	thumbSide = 320
	thumbVer  = 2 // of how small pictures are made; a higher one makes them all again
)

// drawingFile is one state of a drawing: "" as it is now, "ready" what the agents get, a time an older version.
func (s *Store) drawingFile(id, state string) (json.RawMessage, error) {
	p := s.path(id, "doc.json")
	switch {
	case state == "ready":
		p = s.path(id, "ready.json")
	case strings.HasPrefix(state, "offer-"):
		if !idRe.MatchString(state[6:]) {
			return nil, errNotFound
		}
		p = s.path(id, "offers", state[6:]+".json")
	case state != "":
		at, err := strconv.ParseInt(state, 10, 64)
		if err != nil {
			return nil, errNotFound
		}
		p = s.versionPath(id, at)
	}
	b, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		err = errNotFound
	}
	return b, err
}

// colours tells the states of the palettes a drawing uses apart, for the names of kept pictures.
func (s *Store) colours(d *Drawing) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var b strings.Builder
	for _, p := range d.palettes() {
		if it := s.items[p]; it != nil {
			fmt.Fprintf(&b, "-%s.%d", p[:6], it.DocRev)
		}
	}
	return b.String()
}

// thumb makes a small picture of the first frame, or gives the one made before.
func (s *Store) thumb(id, state string) ([]byte, error) {
	it, err := s.item(id)
	if err != nil {
		return nil, err
	}
	doc, err := s.drawingFile(id, state)
	if err != nil {
		return nil, err
	}
	d, err := readDrawing(doc)
	if err != nil {
		return nil, err
	}
	stem := "now"
	if state != "" {
		stem = state
	}
	name := fmt.Sprintf("%s.%d.%d%s.png", stem, thumbVer, it.DocRev, s.colours(d))
	if stem != "now" && stem != "ready" {
		name = fmt.Sprintf("%s.%d%s.png", stem, thumbVer, s.colours(d))
	}
	if stem == "ready" && it.Ready != nil {
		name = fmt.Sprintf("ready.%d.%d%s.png", thumbVer, it.Ready.At.UnixMilli(), s.colours(d))
	}
	p := s.path(id, "thumbs", name)
	if b, err := os.ReadFile(p); err == nil {
		return b, nil
	}
	s.draw.Lock()
	defer s.draw.Unlock()
	src, whole := s.source(id), true
	tile := src.tile
	src.tile = func(sum string) ([]byte, error) { // a small picture with a hole is better than none
		t, err := tile(sum)
		if errors.Is(err, errDamaged) {
			whole = false
			return make([]byte, tileArea), nil
		}
		return t, err
	}
	full, err := d.face(src).compose(d.Frames[0].ID, "", src)
	if err != nil {
		return nil, err
	}
	b, err := encodePNG(shrunk(full, thumbSide))
	if err != nil || !whole {
		return b, err
	}
	return b, s.cachePNG(p, s.path(id, "thumbs", stem+".*"), b)
}

// cachePNG writes a generated PNG to disk if the library has room, freeing any replaced cache files.
func (s *Store) cachePNG(p, pattern string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return err
	}
	if s.room(int64(len(b))) != nil {
		return nil
	}
	old, _ := filepath.Glob(pattern)
	var freed int64
	for _, f := range old {
		var sz int64
		if st, err := os.Stat(f); err == nil {
			sz = st.Size()
		}
		if os.Remove(f) == nil {
			freed += sz
		}
	}
	if freed > 0 {
		s.give(freed)
	}
	if err := writeFile(p, b); err != nil {
		s.give(int64(len(b)))
		return err
	}
	return nil
}

// shrunk makes a picture fit into a square, each pixel the average of what it covers. Small pictures stay as they are.
func shrunk(p *image.NRGBA, side int) *image.NRGBA {
	w, h := p.Rect.Dx(), p.Rect.Dy()
	if w <= side && h <= side {
		return p
	}
	W, H := side, max(1, h*side/w)
	if h > w {
		W, H = max(1, w*side/h), side
	}
	o := image.NewNRGBA(image.Rect(0, 0, W, H))
	for y := range H {
		y0, y1 := y*h/H, max(y*h/H+1, (y+1)*h/H)
		for x := range W {
			x0, x1 := x*w/W, max(x*w/W+1, (x+1)*w/W)
			var r, g, b, c, n int
			for v := y0; v < y1; v++ {
				i := v*p.Stride + x0*4
				for u := x0; u < x1; u++ {
					if n++; p.Pix[i+3] != 0 {
						r, g, b, c = r+int(p.Pix[i]), g+int(p.Pix[i+1]), b+int(p.Pix[i+2]), c+1
					}
					i += 4
				}
			}
			if c > 0 {
				i := y*o.Stride + x*4
				o.Pix[i], o.Pix[i+1], o.Pix[i+2], o.Pix[i+3] = uint8(r/c), uint8(g/c), uint8(b/c), uint8(255*c/n)
			}
		}
	}
	return o
}

// markReady freezes the drawing as it is now for the agents, or takes that back.
func (s *Store) markReady(id string, on bool, u Who, tab string) (Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil || it.Kind != "drawing" || it.Deleted != nil {
		return Item{}, errNotFound
	}
	if err := s.mayTouch(it, u, tab); err != nil {
		return *it, err
	}
	n := *it
	n.Rev++
	n.Ready = nil
	if on {
		b, err := os.ReadFile(s.path(id, "doc.json"))
		if err != nil {
			return n, bad("there is nothing in this drawing yet")
		}
		if err := writeFile(s.path(id, "ready.json"), b); err != nil {
			return n, err
		}
		n.Ready = &Ready{DocRev: it.DocRev, At: s.now().UTC()}
	}
	if err := writeJSONFile(s.path(id, "item.json"), n); err != nil {
		return n, err
	}
	*it = n
	s.bump()
	if !on {
		_ = os.Remove(s.path(id, "ready.json"))
		return n, nil
	}
	return n, s.answered(id)
}

type needWrap = func(string, func(http.ResponseWriter, *http.Request, Who)) http.HandlerFunc

func (x *site) drawingRoutes(m *http.ServeMux, need needWrap) {
	s := x.store
	x.paletteRoutes(m, need)
	x.liveRoutes(m, need)
	m.HandleFunc("POST /api/items/{id}/lock", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct {
			Tab, Before string
			Fresh       bool
		}
		if !body(w, r, 1<<16, &a) {
			return
		}
		id := r.PathValue("id")
		prevTab := s.lockTab(id)
		it, l, err := s.lock(id, u, a.Tab, a.Before, a.Fresh)
		if errors.Is(err, errLocked) {
			reply(w, 423, msg{"error": err.Error(), "item": it, "lock": l})
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		if l != nil && prevTab != l.tab {
			x.live.notifyLock(id, l)
		}
		reply(w, 200, msg{"item": it})
	}))
	m.HandleFunc("POST /api/items/{id}/unlock", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct {
			Tab   string
			Force bool
		}
		if !body(w, r, 1<<16, &a) {
			return
		}
		id := r.PathValue("id")
		prevTab := s.lockTab(id)
		if err := s.unlock(id, u, a.Tab, a.Force); refused(w, Item{}, err) {
			return
		} else if err != nil {
			fail(w, err)
			return
		}
		if prevTab != "" && s.lockTab(id) == "" {
			x.live.notifyLock(id, nil)
		}
		reply(w, 200, msg{"ok": true})
	}))
	m.HandleFunc("POST /api/items/{id}/tiles/missing", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		var l []string
		if !body(w, r, 8<<20, &l) {
			return
		}
		out, err := s.missing(r.PathValue("id"), l)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, out)
	}))
	m.HandleFunc("PUT /api/items/{id}/tiles", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		n, err := s.putTiles(r.PathValue("id"), http.MaxBytesReader(w, r.Body, 48<<20))
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"tiles": n})
	}))
	m.HandleFunc("POST /api/items/{id}/tiles", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		var l []string
		if !body(w, r, 8<<20, &l) {
			return
		}
		if err := s.sendTiles(w, r.PathValue("id"), l); err != nil {
			fail(w, err)
		}
	}))
	m.HandleFunc("POST /api/items/{id}/copy", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct{ Name, Project string }
		if !body(w, r, 1<<16, &a) {
			return
		}
		if roleRank(s.roleFor(u, clean(a.Project, 80))) < roleRank(editor) {
			fail(w, forbid("you may look at this, not change it"))
			return
		}
		it, err := s.twin(r.PathValue("id"), a.Name, a.Project)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 201, it)
	}))
	m.HandleFunc("PUT /api/items/{id}/ready", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct {
			On  bool
			Tab string
		}
		if !body(w, r, 1<<16, &a) {
			return
		}
		it, err := s.markReady(r.PathValue("id"), a.On, u, a.Tab)
		if refused(w, it, err) {
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, it)
	}))
	m.HandleFunc("GET /api/items/{id}/offers/{offer}", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		b, err := s.drawingFile(r.PathValue("id"), "offer-"+r.PathValue("offer"))
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, b)
	}))
	m.HandleFunc("POST /api/items/{id}/offers/{offer}", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct {
			Take  bool
			Reply string
		}
		if !body(w, r, 1<<16, &a) {
			return
		}
		it, err := s.answer(r.PathValue("id"), r.PathValue("offer"), a.Take, a.Reply)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, it)
	}))
	m.HandleFunc("GET /api/items/{id}/picture", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		b, err := s.thumb(r.PathValue("id"), r.URL.Query().Get("state"))
		if err != nil {
			fail(w, err)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable") // the address changes with the drawing and its colours
		_, _ = w.Write(b)
	}))
}
