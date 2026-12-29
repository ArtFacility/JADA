package main

import (
	"cmp"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"maps"
	"math"
	"net/http"
	"os"
	"slices"
	"strings"
)

// wanted is one picture that goes to the games.
type wanted struct {
	Frame Frame
	Name  string // of the file, without its ending
}

// pictures says which frames go to the games and what they are called. If frames have names, those are the pictures;
// otherwise it is all of them, numbered.
func (d *Drawing) pictures(name string) []wanted {
	stem := cmp.Or(slug(name), "drawing")
	out, taken := []wanted{}, map[string]bool{}
	add := func(f Frame, n string) {
		for i, m := 2, n; ; i++ {
			if !taken[m] {
				taken[m] = true
				out = append(out, wanted{f, m})
				return
			}
			m = fmt.Sprintf("%s_%d", n, i)
		}
	}
	for _, f := range d.Frames {
		if n := slug(f.Name); n != "" {
			add(f, stem+"_"+n)
		}
	}
	if len(out) > 0 {
		return out
	}
	for i, f := range d.Frames {
		if len(d.Frames) == 1 {
			add(f, stem)
		} else {
			add(f, fmt.Sprintf("%s_%0*d", stem, max(2, len(fmt.Sprint(len(d.Frames)))), i+1))
		}
	}
	return out
}

// files names the pictures of the painting and those of the heights. No two have the same name.
func (d *Drawing) files(name, tail string, src source) (paint, high []wanted) {
	p, h, beside := d.pieces(src)
	taken := map[string]bool{}
	for _, o := range d.pictures(name) {
		if p != nil {
			paint = append(paint, wanted{o.Frame, o.Name + tail})
			taken[o.Name+tail] = true
		}
		if h != nil && !beside { // a height map that was made alone
			high = append(high, wanted{o.Frame, o.Name + tail})
		}
	}
	if h == nil || !beside {
		return paint, high
	}
	for _, o := range d.pictures(name) { // heights have no variants, so they are called the same in all of them
		n := o.Name + "_height"
		for i := 2; taken[n]; i++ {
			n = fmt.Sprintf("%s_height_%d", o.Name, i)
		}
		taken[n] = true
		high = append(high, wanted{o.Frame, n})
	}
	return paint, high
}

type cell struct {
	Name string  `json:"name"`
	X    int     `json:"x"`
	Y    int     `json:"y"`
	W    int     `json:"w"`
	H    int     `json:"h"`
	Hold int     `json:"hold"`
	MS   int     `json:"ms"`
	Of   *int    `json:"of,omitempty"`  // the frame it is a step of the wobble of
	Box  *[4]int `json:"box,omitempty"` // of a piece of interface: what is drawn, as x, y, w, h in the frame
}
type span struct {
	Name string  `json:"name"`
	From int     `json:"from"`
	To   int     `json:"to"`
	FPS  float64 `json:"fps"`
	Loop string  `json:"loop"`
}

// variants lists the names a drawing can be had in.
func (s *Store) variants(d *Drawing, src source) []string {
	out := []string{}
	for _, l := range d.Layers {
		for _, v := range d.paletteFor(l.Pal, src).Variants {
			if !slices.ContainsFunc(out, func(o string) bool { return strings.EqualFold(o, v.Name) }) {
				out = append(out, v.Name)
			}
		}
	}
	return out
}

// pull sends finished pictures, a line of JSON for each file, with its checksum. The last line says how many there were, so
// a cut connection can't pass for a whole answer.
func (s *Store) pull(w http.ResponseWriter, it Item, variant string, sheet bool) error {
	n := 0
	enc := json.NewEncoder(w)
	send := func(name string, b []byte) error {
		n++
		h := sha256.Sum256(b)
		return enc.Encode(msg{"file": name, "sum": hex.EncodeToString(h[:]), "data": base64.StdEncoding.EncodeToString(b)})
	}
	head := func(v msg) error {
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Header().Set("Cache-Control", "no-store")
		v["id"], v["name"], v["project"], v["kind"], v["by"] = it.ID, it.Name, it.Project, it.Kind, it.By
		return enc.Encode(v)
	}
	broken := func(err error) error { // too late for another answer
		if err != nil {
			panic(http.ErrAbortHandler)
		}
		return nil
	}
	if it.Kind == "reference" {
		if len(it.Files) == 0 {
			return errNotFound
		}
		b, err := os.ReadFile(s.path(it.ID, "files", it.Files[0].Name))
		if err != nil {
			return err
		}
		err = errors.Join(head(msg{}), send(it.stem()+it.Files[0].Name[strings.LastIndex(it.Files[0].Name, "."):], b), enc.Encode(msg{"end": 1}))
		return broken(err)
	}
	if it.Ready == nil {
		return bad("%q is not marked ready yet. The user does that in the app", it.Name)
	}
	doc, err := s.drawingFile(it.ID, "ready")
	if err != nil {
		return err
	}
	d, err := readDrawing(doc)
	if err != nil {
		return err
	}
	if v := s.variants(d, s.source(it.ID)); variant != "" && !slices.ContainsFunc(v, func(o string) bool { return strings.EqualFold(o, variant) }) {
		return bad("there is no variant %q. There are: %s", variant, strings.Join(v, ", "))
	}
	tail := ""
	if variant != "" {
		tail = "_" + cmp.Or(slug(variant), "variant")
	}
	sets := func() error { return s.sendTilesets(it, d, variant, tail, send) }
	if !sheet {
		paint, high := d.files(it.Name, tail, s.source(it.ID))
		var err error
		for i, o := range append(paint, high...) {
			var b []byte
			if b, err = s.readyPNG(it.ID, o.Frame.ID, variant, i >= len(paint)); err != nil {
				if i == 0 {
					return err
				}
				break
			}
			if i == 0 {
				err = head(msg{"ready": it.Ready.At})
			}
			if err = errors.Join(err, send(o.Name+".png", b)); err != nil {
				break
			}
		}
		if err == nil {
			err = sets()
		}
		if err == nil {
			err = enc.Encode(msg{"end": n})
		}
		return broken(err)
	}
	paint, high, beside := d.pieces(s.source(it.ID))
	name := it.stem() + tail
	if paint == nil && beside {
		name = it.stem() + "_height"
	}
	b, about, err := s.sheet(it, cmp.Or(paint, high), variant)
	if err != nil {
		return err
	}
	var ground []byte
	if paint != nil && high != nil { // the heights of all frames lie just as in the other sheet
		if ground, _, err = s.sheet(it, high, variant); err != nil {
			return err
		}
		about["height"] = it.stem() + "_height.png"
	}
	about["image"] = name + ".png"
	j, _ := json.MarshalIndent(about, "", "\t")
	err = errors.Join(head(msg{"ready": it.Ready.At}), send(name+".png", b), send(name+".json", append(j, '\n')))
	if err == nil && ground != nil {
		err = send(it.stem()+"_height.png", ground)
	}
	if err = errors.Join(err, sets()); err == nil {
		err = enc.Encode(msg{"end": n})
	}
	return broken(err)
}

// sendTilesets sends the tilesets of a drawing: a picture, and a JSON that says which tile is where. As tileFiles in engine/godot.ts.
func (s *Store) sendTilesets(it Item, d *Drawing, variant, tail string, send func(string, []byte) error) error {
	taken := map[string]bool{}
	for _, id := range slices.Sorted(maps.Keys(d.Sets)) {
		t := d.Sets[id]
		o, ok := d.strip(t)
		if !ok {
			continue
		}
		p, err := o.compose("set", variant, s.source(it.ID))
		if err != nil {
			return err
		}
		b, err := encodePNG(p)
		if err != nil {
			return err
		}
		stem := it.stem() + "_" + cmp.Or(slug(t.Name), "tiles")
		name := stem + tail
		for i := 2; taken[name]; i++ {
			name = fmt.Sprintf("%s_%d%s", stem, i, tail)
		}
		taken[name] = true
		at := []msg{}
		for _, l := range d.Layers {
			for i, f := range d.Frames {
				if m, ok := d.Maps[l.Cels[f.ID]]; ok && l.Set == id {
					at = append(at, msg{"layer": l.Name, "frame": cmp.Or(f.Name, fmt.Sprint(i+1)), "w": m.W, "h": m.H, "at": m.At})
				}
			}
		}
		j, err := json.Marshal(msg{"version": 1, "kind": "tileset", "name": t.Name, "image": name + ".png", "tile": [2]int{t.W, t.H}, "columns": 16, "tiles": t.Tiles, "maps": at})
		if err := errors.Join(err, send(name+".png", b), send(name+".json", append(j, '\n'))); err != nil {
			return err
		}
	}
	return nil
}

// sheet puts all frames into one picture, in rows, and says where each one is.
func (s *Store) sheet(it Item, d *Drawing, variant string) ([]byte, msg, error) {
	const border = 1
	var out draw.Image
	cells := []cell{}
	n := len(d.Frames)
	cols := int(math.Ceil(math.Sqrt(float64(n))))
	var w, h int
	for i, f := range d.Frames {
		p, err := s.readyPicture(it, d, f.ID, variant)
		if err != nil {
			return nil, nil, err
		}
		if out == nil {
			w, h = p.Bounds().Dx(), p.Bounds().Dy()
			W, H := cols*(w+border)-border, ((n+cols-1)/cols)*(h+border)-border
			if W > 16384 || H > 16384 || W*H > 1<<27 {
				return nil, nil, bad("a sheet of %d pictures of %d x %d is too big. Fetch them one by one, or choose a smaller size when marking it ready", n, w, h)
			}
			if _, grey := p.(*image.Gray); grey {
				out = image.NewGray(image.Rect(0, 0, W, H))
			} else {
				out = image.NewNRGBA(image.Rect(0, 0, W, H))
			}
		}
		x, y := i%cols*(w+border), i/cols*(h+border)
		draw.Draw(out, image.Rect(x, y, x+w, y+h), p, image.Point{}, draw.Src)
		fps := d.FPS
		for _, c := range d.Clips {
			if a, b := d.frame(c.From), d.frame(c.To); a <= i && i <= b && c.FPS > 0 {
				fps = c.FPS
				break
			}
		}
		if fps <= 0 {
			fps = 12
		}
		name := f.Name
		if name == "" {
			name = fmt.Sprint(i + 1)
		}
		cells = append(cells, cell{name, x, y, w, h, max(1, f.Hold), int(math.Round(1000 * float64(max(1, f.Hold)) / fps)), nil, nil})
		if d.UI != nil {
			c := &cells[i]
			if n := d.frame(f.Of); n >= 0 {
				c.Of = &n
			}
			if b := painted(p); !b.Empty() {
				c.Box = &[4]int{b.Min.X, b.Min.Y, b.Dx(), b.Dy()}
			}
		}
	}
	clips := []span{}
	for _, c := range d.Clips {
		if a, b := d.frame(c.From), d.frame(c.To); a >= 0 && b >= a {
			clips = append(clips, span{c.Name, a, b, c.FPS, c.Loop})
		}
	}
	b, err := encodePNG(out)
	about := msg{"version": 1, "w": w, "h": h, "fps": d.FPS, "frames": cells, "clips": clips, "pivot": [2]float64{0.5, 0.5}}
	if d.UI != nil {
		about["ui"], about["name"], about["scale"] = d.UI, it.Name, float64(w)/float64(d.W)
	}
	return b, about, err
}

// painted is the box around everything that is not transparent.
func painted(p image.Image) image.Rectangle {
	b, r := p.Bounds(), image.Rectangle{}
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, a := p.At(x, y).RGBA(); a > 0 {
				r = r.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	return r
}

type named struct {
	N    int    `json:"n"`
	C    string `json:"c"`
	Name string `json:"name,omitempty"`
	Own  bool   `json:"own,omitempty"` // only in this drawing
}
type book struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Colours  []named   `json:"colours"`
	Ramps    []rampDoc `json:"ramps"`
	Variants []string  `json:"variants"`
}

// colourList is a palette, or every palette of a drawing, with the numbers, colours and names of its slots.
func (s *Store) colourList(it Item, variant string) ([]book, error) {
	var l []choice
	if it.Kind == "palette" {
		l = s.shared(func(p *Item) bool { return p.ID == it.ID })
	} else {
		state := ""
		if it.Ready != nil {
			state = "ready"
		}
		var err error
		if _, l, err = s.inside(it.ID, state); err != nil {
			return nil, err
		}
		if low := func(c choice) bool { return !c.pal.Height }; slices.ContainsFunc(l, low) { // beside a painting the greys of its heights say nothing
			l = slices.DeleteFunc(l, func(c choice) bool { return !low(c) })
		}
	}
	out, known := []book{}, []string{}
	for _, c := range l {
		raw := c.raw
		if raw == nil {
			_, raw, _ = s.get(c.id)
		}
		var p paletteDoc
		var loc struct{ Extra []slotDoc }
		_ = json.Unmarshal(raw, &p)
		_ = json.Unmarshal(c.local, &loc)
		var plain Local
		_ = json.Unmarshal(c.local, &plain)
		t, b := c.pal.table(plain, variant), book{ID: c.id, Name: c.name, Colours: []named{}, Ramps: p.Ramps, Variants: []string{}}
		for i, x := range append(slices.Clone(p.Slots), loc.Extra...) {
			v := t[x.N&255]
			b.Colours = append(b.Colours, named{x.N, fmt.Sprintf("#%02x%02x%02x", v[0], v[1], v[2]), x.Name, i >= len(p.Slots)})
		}
		for _, v := range p.Variants {
			b.Variants, known = append(b.Variants, v.Name), append(known, v.Name, v.ID)
		}
		out = append(out, b)
	}
	if variant != "" && !slices.ContainsFunc(known, func(k string) bool { return strings.EqualFold(k, variant) }) {
		return nil, bad("there is no variant %q", variant)
	}
	return out, nil
}
