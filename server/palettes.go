package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io/fs"
	"log"
	"net/http"
	"os"
	"regexp"
	"slices"
	"sort"
	"time"
)

// Palettes have no lock. A change is a small order, carried out in turn, so two people can work on one palette.
// engine/palops.ts does the same; engine/fixtures/palette-ops.json holds cases on which both must agree.

const sharedSlots = 223

type slotDoc struct {
	N    int    `json:"n"`
	C    string `json:"c"`
	Name string `json:"name,omitempty"`
}
type rampDoc struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Slots []int  `json:"slots"`
}
type variantDoc struct {
	ID   string         `json:"id"`
	Name string         `json:"name"`
	Over map[int]string `json:"over"`
}
type paletteDoc struct {
	Slots    []slotDoc    `json:"slots"`
	Next     int          `json:"next"`
	Gone     map[int]int  `json:"gone"`
	Ramps    []rampDoc    `json:"ramps"`
	Variants []variantDoc `json:"variants"`
}

type palOp struct {
	Op    string          `json:"op"`
	N     int             `json:"n"`
	C     *string         `json:"c"`
	Name  *string         `json:"name"`
	After int             `json:"after"`
	To    int             `json:"to"`
	Slots []int           `json:"slots"`
	Ramps []rampDoc       `json:"ramps"`
	ID    string          `json:"id"`
	Over  map[int]*string `json:"over"`
}

var hexRe = regexp.MustCompile(`^#[0-9a-f]{6}$`)

func short(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

func (p *paletteDoc) at(n int) int {
	return slices.IndexFunc(p.Slots, func(s slotDoc) bool { return s.N == n })
}

// do carries out one change. It returns the number of an added colour.
func (p *paletteDoc) do(o palOp) (int, error) {
	here := bad("This colour is not in the palette any more.")
	switch o.Op {
	case "set":
		i := p.at(o.N)
		if i < 0 {
			return 0, here
		}
		if o.C != nil {
			if !hexRe.MatchString(*o.C) {
				return 0, bad("That is no colour.")
			}
			p.Slots[i].C = *o.C
		}
		if o.Name != nil {
			p.Slots[i].Name = short(*o.Name, 60)
		}
	case "add":
		if o.C == nil || !hexRe.MatchString(*o.C) {
			return 0, bad("That is no colour.")
		}
		n := max(p.Next, 1)
		for _, s := range p.Slots {
			if s.N <= sharedSlots {
				n = max(n, s.N+1)
			}
		}
		for g := range p.Gone {
			n = max(n, g+1)
		}
		if n > sharedSlots {
			return 0, bad("This palette is full. It holds %d colours, deleted ones included.", sharedSlots)
		}
		s := slotDoc{N: n, C: *o.C}
		if o.Name != nil {
			s.Name = short(*o.Name, 60)
		}
		i := p.at(o.After) + 1
		if i == 0 {
			i = len(p.Slots)
		}
		p.Slots, p.Next = slices.Insert(p.Slots, i, s), n+1
		return n, nil
	case "drop":
		i := p.at(o.N)
		if i < 0 {
			return 0, here
		}
		if o.To == o.N || p.at(o.To) < 0 {
			return 0, bad("Another colour of the palette has to take its place.")
		}
		p.Slots = slices.Delete(p.Slots, i, i+1)
		p.Gone[o.N] = o.To
		for i := range p.Ramps {
			p.Ramps[i].Slots = slices.DeleteFunc(p.Ramps[i].Slots, func(n int) bool { return n == o.N })
		}
		for _, v := range p.Variants {
			delete(v.Over, o.N)
		}
	case "order":
		at := map[int]int{}
		for i, s := range p.Slots {
			at[s.N] = 1000 + i
		}
		for i, n := range o.Slots {
			at[n] = i
		}
		sort.SliceStable(p.Slots, func(i, j int) bool { return at[p.Slots[i].N] < at[p.Slots[j].N] })
	case "ramps":
		p.Ramps = []rampDoc{}
		for _, r := range o.Ramps[:min(len(o.Ramps), 100)] {
			n := rampDoc{short(r.ID, 40), short(r.Name, 60), []int{}}
			for _, s := range r.Slots {
				if p.at(s) >= 0 && !slices.Contains(n.Slots, s) {
					n.Slots = append(n.Slots, s)
				}
			}
			p.Ramps = append(p.Ramps, n)
		}
	case "variant":
		if o.ID == "" {
			return 0, bad("That is no colour.")
		}
		id := short(o.ID, 40)
		i := slices.IndexFunc(p.Variants, func(v variantDoc) bool { return v.ID == id })
		if i < 0 {
			if len(p.Variants) >= 50 {
				return 0, bad("There are too many variants.")
			}
			p.Variants = append(p.Variants, variantDoc{ID: id, Name: "Variant"})
			i = len(p.Variants) - 1
		}
		v := &p.Variants[i]
		if v.Over == nil {
			v.Over = map[int]string{}
		}
		if o.Name != nil {
			v.Name = short(*o.Name, 60)
		}
		for n, c := range o.Over {
			switch {
			case c == nil:
				delete(v.Over, n)
			case !hexRe.MatchString(*c):
				return 0, bad("That is no colour.")
			case n > 0 && n < 256:
				v.Over[n] = *c
			}
		}
	case "novariant":
		p.Variants = slices.DeleteFunc(p.Variants, func(v variantDoc) bool { return v.ID == o.ID })
	default:
		return 0, bad("unknown change %.40q", o.Op)
	}
	return 0, nil
}

// changedPalette applies changes to a stored palette. Fields this version doesn't know stay as they are.
func changedPalette(doc json.RawMessage, ops []palOp) (json.RawMessage, []int, error) {
	all, p := map[string]json.RawMessage{}, paletteDoc{}
	if json.Unmarshal(doc, &all) != nil || json.Unmarshal(doc, &p) != nil {
		return nil, nil, bad("this palette can't be read")
	}
	if p.Gone == nil {
		p.Gone = map[int]int{}
	}
	made := []int{}
	for _, o := range ops {
		n, err := p.do(o)
		if err != nil {
			return nil, nil, err
		}
		if n > 0 {
			made = append(made, n)
		}
	}
	if p.Slots == nil {
		p.Slots = []slotDoc{}
	}
	if p.Ramps == nil {
		p.Ramps = []rampDoc{}
	}
	if p.Variants == nil {
		p.Variants = []variantDoc{}
	}
	if all["version"] == nil {
		all["version"] = json.RawMessage("1")
	}
	for k, v := range map[string]any{"slots": p.Slots, "next": max(p.Next, 1), "gone": p.Gone, "ramps": p.Ramps, "variants": p.Variants} {
		all[k], _ = json.Marshal(v)
	}
	out, err := json.Marshal(all)
	return out, made, err
}

func (s *Store) changePalette(id string, ops []palOp) (Item, json.RawMessage, []int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil || it.Kind != "palette" || it.Deleted != nil {
		return Item{}, nil, nil, errNotFound
	}
	doc, err := os.ReadFile(s.path(id, "doc.json"))
	if errors.Is(err, fs.ErrNotExist) {
		doc = []byte(`{"version":1}`)
	} else if err != nil {
		return *it, nil, nil, err
	}
	doc, made, err := changedPalette(doc, ops)
	if err != nil {
		return *it, nil, nil, err
	}
	n, err := s.apply(it, Change{Doc: doc})
	s.stale[id] = s.now()
	return n, doc, made, err
}

// refreshReady draws the finished pictures again whose palettes have changed, one after the other, once a palette has been
// left alone for a moment.
func (s *Store) refreshReady(quiet time.Duration) {
	s.mu.Lock()
	pals := map[string]bool{}
	for id, at := range s.stale {
		if s.now().Sub(at) >= quiet {
			pals[id] = true
			delete(s.stale, id)
		}
	}
	var ready []string
	if len(pals) > 0 {
		for id, it := range s.items {
			if it.Ready != nil && it.Deleted == nil {
				ready = append(ready, id)
			}
		}
	}
	s.mu.Unlock()
	for _, id := range ready {
		b, err := s.drawingFile(id, "ready")
		if err != nil {
			continue
		}
		d, err := readDrawing(b)
		if err != nil || !slices.ContainsFunc(d.palettes(), func(p string) bool { return pals[p] }) {
			continue
		}
		if _, err = s.thumb(id, "ready"); err == nil {
			paint, high, _ := d.pieces(s.source(id))
			for i, f := range d.Frames {
				if i > 0 && f.Name == "" {
					continue
				}
				if paint != nil {
					_, err = s.readyPNG(id, f.ID, "", false)
				}
				if err == nil && high != nil {
					_, err = s.readyPNG(id, f.ID, "", true)
				}
				if err != nil {
					break
				}
			}
		}
		if err != nil {
			log.Printf("drawing %s again: %v", id, err)
		}
	}
}

// readyPNG is one frame of what the agents get, at the size chosen for the games: of the painting, or of the heights. Pictures made
// before are kept.
func (s *Store) readyPNG(id, frame, variant string, high bool) ([]byte, error) {
	it, err := s.item(id)
	if err != nil {
		return nil, err
	}
	doc, err := s.drawingFile(id, "ready")
	if err != nil || it.Ready == nil || it.Deleted != nil {
		return nil, errNotFound
	}
	d, err := readDrawing(doc)
	if err != nil {
		return nil, err
	}
	if d.frame(frame) < 0 {
		return nil, errNotFound
	}
	what := frame + "\x00" + variant
	paint, heights, _ := d.pieces(s.source(id))
	if high {
		what += "\x00height"
		d = heights
	} else {
		d = paint
	}
	if d == nil {
		return nil, errNotFound
	}
	stem := fmt.Sprintf("%x", sha256.Sum256([]byte(what)))[:16]
	p := s.path(id, "out", fmt.Sprintf("%s.%d.%d%s.png", stem, outVer, it.Ready.At.UnixMilli(), s.colours(d)))
	if b, err := os.ReadFile(p); err == nil {
		return b, nil
	}
	s.draw.Lock()
	defer s.draw.Unlock()
	img, err := s.readyPicture(it, d, frame, variant)
	if err != nil {
		return nil, err
	}
	b, err := encodePNG(img)
	if err != nil {
		return nil, err
	}
	return b, s.cachePNG(p, s.path(id, "out", stem+".*"), b)
}

const outVer = 3 // of how pictures for the games are made; a higher one makes them all again

// readyPicture draws one frame at the size chosen for the games. Height maps come out grey.
func (s *Store) readyPicture(it Item, d *Drawing, frame, variant string) (image.Image, error) {
	src := s.source(it.ID)
	img, err := d.compose(frame, variant, src)
	if err != nil {
		return nil, err
	}
	if d.Out != nil {
		if k := d.Out.Scale; k < 1./16 || k > 16 || float64(d.W*d.H)*k*k > 1<<26 {
			return nil, bad("this size does not fit: %d x %d, %g times", d.W, d.H, k)
		}
		img = scaled(img, d.Out.Scale, d.Out.Smooth)
	}
	if !d.heights(src) {
		return img, nil
	}
	g := image.NewGray(img.Rect)
	for i := range g.Pix {
		if img.Pix[i*4+3] != 0 { // where nothing is, it is lowest
			g.Pix[i] = img.Pix[i*4]
		}
	}
	return g, nil
}

// heights says whether everything that shows is a height map.
func (d *Drawing) heights(src source) bool {
	any := false
	for _, l := range d.Layers {
		if l.Kind != "paint" || l.Hidden {
			continue
		}
		if !d.paletteFor(l.Pal, src).Height {
			return false
		}
		any = true
	}
	return any
}

// Use says which slots of a palette a drawing uses.
type Use struct {
	ID    string `json:"id"`
	Slots []int  `json:"slots"`
}

func (s *Store) uses(pal string, u Who) ([]Use, error) {
	if _, err := s.item(pal); err != nil {
		return nil, err
	}
	out := []Use{}
	for _, it := range s.list(func(i *Item) bool { return i.Kind == "drawing" && i.Deleted == nil && s.roleLocked(u, i.Project) != "" }) {
		b, err := s.drawingFile(it.ID, "")
		if err != nil {
			continue
		}
		d, err := readDrawing(b)
		if err != nil || !slices.Contains(d.palettes(), pal) {
			continue
		}
		var has [256]bool
		src, seen := s.source(it.ID), map[string]bool{}
		for _, l := range d.Layers {
			if l.Pal != pal {
				continue
			}
			for _, c := range l.Cels {
				for _, sum := range d.Cels[c] {
					if seen[sum] {
						continue
					}
					seen[sum] = true
					t, err := src.tile(sum)
					if err != nil {
						continue // damaged: what is lost uses no colour
					}
					for _, n := range t {
						has[n] = true
					}
				}
			}
		}
		p, u := d.paletteFor(pal, src), Use{ID: it.ID, Slots: []int{}}
		for n := 1; n < 256; n++ {
			if n != p.follow(n) && has[n] {
				has[p.follow(n)] = true
			}
		}
		for n := 1; n < 256; n++ {
			if has[n] && n == p.follow(n) {
				u.Slots = append(u.Slots, n)
			}
		}
		out = append(out, u)
	}
	return out, nil
}

func (x *site) paletteRoutes(m *http.ServeMux, need needWrap) {
	s := x.store
	m.HandleFunc("POST /api/items/{id}/palette", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct{ Ops []palOp }
		if !body(w, r, 1<<20, &a) {
			return
		}
		it, doc, made, err := s.changePalette(r.PathValue("id"), a.Ops)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"item": it, "doc": doc, "made": made})
	}))
	m.HandleFunc("GET /api/items/{id}/uses", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		l, err := s.uses(r.PathValue("id"), u)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, l)
	}))
}
