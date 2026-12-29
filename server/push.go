package main

import (
	"bytes"
	"cmp"
	"compress/zlib"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"slices"
	"strings"
	"time"
)

// Pictures that agents hand in. Their colours decide what they become: a drawing if every pixel has a colour of a palette,
// otherwise a picture to draw after. For a drawing that exists they wait beside it until a person says yes or no.

// Offer is a version of a drawing that an agent suggests. Its picture is offers/<id>.json, a small drawing of its own that
// shares the tiles of the item, as long as it waits.
type Offer struct {
	ID     string    `json:"id"`
	From   string    `json:"from"`
	Note   string    `json:"note"`
	Frame  string    `json:"frame"` // the frame it is meant for
	At     time.Time `json:"at"`
	Status string    `json:"status"` // waiting, taken, refused
	Reply  string    `json:"reply,omitempty"`
}

const maxWaiting = 10

// readPicture unpacks a PNG after looking at its size.
func readPicture(b []byte) (*image.NRGBA, error) {
	c, err := png.DecodeConfig(bytes.NewReader(b))
	if err != nil {
		return nil, bad("this is no PNG picture")
	}
	if c.Width < 1 || c.Height < 1 || c.Width > maxSide || c.Height > maxSide {
		return nil, bad("the picture is %d x %d. At most %d on each side", c.Width, c.Height, maxSide)
	}
	p, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, bad("this PNG is damaged")
	}
	if n, ok := p.(*image.NRGBA); ok && n.Rect.Min == (image.Point{}) {
		return n, nil
	}
	o := image.NewNRGBA(image.Rect(0, 0, c.Width, c.Height))
	if q, ok := p.(*image.Paletted); ok { // exact, also for colours that are partly clear
		var t [256]colour
		for i, x := range q.Palette {
			v := color.NRGBAModel.Convert(x).(color.NRGBA)
			t[i] = colour{v.R, v.G, v.B, v.A}
		}
		for y := range c.Height {
			for x := range c.Width {
				copy(o.Pix[y*o.Stride+x*4:], t[q.Pix[y*q.Stride+x]][:])
			}
		}
		return o, nil
	}
	draw.Draw(o, o.Rect, p, p.Bounds().Min, draw.Src)
	return o, nil
}

// choice is a palette a picture may be made of.
type choice struct {
	id    string // of the item, or own:… for one inside a drawing
	name  string
	pal   *Palette
	raw   json.RawMessage // of one inside a drawing
	local json.RawMessage // what the drawing changes about it
	slots map[colour]uint8
}

func newChoice(id, name string, p *Palette, raw json.RawMessage, l Local, local json.RawMessage) choice {
	c, t := choice{id, name, p, raw, local, map[colour]uint8{}}, p.table(l, "")
	for _, s := range append(slices.Clone(p.Slots), l.Extra...) {
		if _, gone := p.Gone[s.N]; gone || s.N < 1 || s.N > 255 {
			continue
		}
		if _, had := c.slots[t[s.N]]; !had {
			c.slots[t[s.N]] = uint8(s.N)
		}
	}
	return c
}

// fit gives the tiles of a picture in the slots of a palette, or the first colours that are not in it.
func (c choice) fit(p *image.NRGBA) (map[string][]byte, []string) {
	tiles, strange := map[string][]byte{}, []string{}
	last, slot := colour{}, uint8(0)
	for y := range p.Rect.Dy() {
		for x := range p.Rect.Dx() {
			i := y*p.Stride + x*4
			v := colour(p.Pix[i : i+4])
			if v[3] == 0 {
				continue
			}
			if v != last || slot == 0 {
				n, ok := c.slots[v]
				if !ok {
					name := fmt.Sprintf("#%02x%02x%02x", v[0], v[1], v[2])
					if v[3] != 255 {
						name = "half clear pixels"
					}
					if !slices.Contains(strange, name) {
						if strange = append(strange, name); len(strange) >= 6 {
							return nil, strange
						}
					}
					continue
				}
				last, slot = v, n
			}
			k := fmt.Sprintf("%d,%d", x>>8, y>>8)
			t := tiles[k]
			if t == nil {
				t = make([]byte, tileArea)
				tiles[k] = t
			}
			t[(y&255)<<8|x&255] = slot
		}
	}
	if len(strange) > 0 {
		return nil, strange
	}
	return tiles, nil
}

func packTile(t []byte) []byte {
	var b bytes.Buffer
	z := zlib.NewWriter(&b)
	_, _ = z.Write(t)
	_ = z.Close()
	return b.Bytes()
}

// putPicture stores the tiles of a picture and gives the cel that names them.
func (s *Store) putPicture(id string, tiles map[string][]byte) (map[string]string, error) {
	if err := os.MkdirAll(s.path(id, "tiles"), 0o750); err != nil {
		return nil, err
	}
	cel := map[string]string{}
	for at, t := range tiles {
		h := sha256.Sum256(t)
		sum := hex.EncodeToString(h[:])
		cel[at] = sum
		if err := s.putTile(id, sum, packTile(t)); err != nil {
			return nil, err
		}
	}
	return cel, nil
}

// flat is a drawing of one layer and one frame.
func (c choice) flat(w, h int, cel map[string]string, layer string, frame Frame) json.RawMessage {
	own, local := msg{}, msg{}
	if o, ok := strings.CutPrefix(c.id, "own:"); ok {
		own[o] = c.raw
	}
	if len(c.local) > 0 {
		local[c.id] = c.local
	}
	b, _ := json.Marshal(msg{"version": 1, "w": w, "h": h, "mode": "draw", "fps": 12, "clips": []int{}, "frames": []Frame{frame}, "own": own, "local": local,
		"layers": []msg{{"id": newID()[:10], "name": layer, "kind": "paint", "pal": c.id, "cels": map[string]string{frame.ID: "picture"}}}, "cels": msg{"picture": cel}})
	return b
}

// inside lists the palettes a drawing uses, with what it changes about them.
func (s *Store) inside(id, state string) (*Drawing, []choice, error) {
	doc, err := s.drawingFile(id, state)
	if err != nil {
		return nil, nil, err
	}
	d, err := readDrawing(doc)
	if err != nil {
		return nil, nil, err
	}
	var raw struct{ Own, Local map[string]json.RawMessage }
	if err := json.Unmarshal(doc, &raw); err != nil {
		return nil, nil, err
	}
	src, seen, out := s.source(id), map[string]bool{}, []choice{}
	for _, l := range d.Layers {
		if l.Kind != "paint" || seen[l.Pal] {
			continue
		}
		seen[l.Pal] = true
		name := "its own palette"
		if it, err := s.item(l.Pal); err == nil {
			name = it.Name
		}
		out = append(out, newChoice(l.Pal, name, d.paletteFor(l.Pal, src), raw.Own[strings.TrimPrefix(l.Pal, "own:")], d.Local[l.Pal], raw.Local[l.Pal]))
	}
	return d, out, nil
}

// named finds an item by its id, by "project/name", or by a name in a project. A name that is exactly right goes before one
// that is only written differently.
func (s *Store) named(what, project string, kinds ...string) (Item, error) {
	p, n := project, what
	if i := strings.LastIndex(what, "/"); i >= 0 {
		p, n = what[:i], what[i+1:]
	}
	hits := s.list(func(it *Item) bool {
		if it.Deleted != nil || !slices.Contains(kinds, it.Kind) {
			return false
		}
		return it.ID == what || sameName(it.Name, n) && (p == "" || sameName(it.Project, p))
	})
	if exact := slices.DeleteFunc(slices.Clone(hits), func(it Item) bool {
		return it.ID != what && !(strings.EqualFold(it.Name, n) && (p == "" || strings.EqualFold(it.Project, p)))
	}); len(exact) > 0 {
		hits = exact
	}
	switch len(hits) {
	case 1:
		return hits[0], nil
	case 0:
		return Item{}, bad("there is no %s called %q", strings.Join(kinds, " or "), what)
	}
	l := []string{}
	for _, h := range hits[:min(len(hits), 8)] {
		l = append(l, fmt.Sprintf("%s (%s/%s, %s)", h.ID, h.Project, h.Name, h.Kind))
	}
	return Item{}, bad("%q can be several things. Use an id: %s", what, strings.Join(l, ", "))
}

// sameName says whether two names mean the same: "Night Market", "night-market" and "night_market" do. Names without any
// Latin letter or digit have no such short form, so they must be equal.
func sameName(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b)) || slug(a) != "" && slug(a) == slug(b)
}

// stem is what the files of an item are called.
func (it Item) stem() string { return cmp.Or(slug(it.Name), it.Kind) }

// slug is how files are called, and names compared. slug in engine/sheet.ts does the same; engine/fixtures/names.json holds
// cases on which both must agree.
func slug(s string) string {
	var b strings.Builder
	gap := false
	for _, r := range folded(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			if gap && b.Len() > 0 {
				b.WriteByte('_')
			}
			gap = false
			b.WriteRune(r)
		case r == ' ', r == '-', r == '_':
			gap = true
		}
	}
	return b.String()
}

// Push is what an agent sends along with a picture.
type Push struct{ Name, Project, As, Palette, VersionOf, Frame, Note, From string }

type pushed struct {
	Item  Item   `json:"item"`
	Offer *Offer `json:"offer,omitempty"`
	Note  string `json:"note,omitempty"` // why it became what it became
}

func (s *Store) push(q Push, b []byte) (pushed, error) {
	p, err := func() (*image.NRGBA, error) { // one big picture at a time
		s.draw.Lock()
		defer s.draw.Unlock()
		return readPicture(b)
	}()
	if err != nil {
		return pushed{}, err
	}
	by := "agent " + clean(q.From, 60)
	if q.VersionOf != "" {
		return s.offer(q, p)
	}
	if q.As != "" && q.As != "drawing" && q.As != "reference" {
		return pushed{}, bad("as is drawing or reference")
	}
	if clean(q.Name, 120) == "" {
		return pushed{}, bad("the name is empty")
	}
	note, choices := "", []choice{}
	switch {
	case q.As == "reference":
	case q.Palette != "":
		it, err := s.named(q.Palette, q.Project, "palette", "drawing")
		if err != nil {
			return pushed{}, err
		}
		if it.Kind == "drawing" {
			if _, choices, err = s.inside(it.ID, ""); err != nil {
				return pushed{}, err
			}
		} else {
			choices = s.shared(func(p *Item) bool { return p.ID == it.ID })
		}
	default:
		choices = s.shared(func(p *Item) bool { return sameName(p.Project, q.Project) || p.Project == q.Project })
		note = "no palette of the project was given, and there is none in it"
	}
	for i, c := range choices {
		tiles, strange := c.fit(p)
		if strange != nil {
			if i == 0 {
				note = fmt.Sprintf("these colours are not in %q: %s", c.name, strings.Join(strange, ", "))
			}
			continue
		}
		data, _ := json.Marshal(msg{"w": p.Rect.Dx(), "h": p.Rect.Dy(), "frames": 1, "mode": "draw", "pals": sharedOnly(c.id)})
		it, err := s.create(Change{Kind: "drawing", Name: &q.Name, Project: &q.Project, Data: data, by: by})
		if err != nil {
			return pushed{}, err
		}
		id := it.ID
		cel, err := s.putPicture(id, tiles)
		if err == nil {
			s.mu.Lock()
			it, err = s.apply(s.items[id], Change{Doc: c.flat(p.Rect.Dx(), p.Rect.Dy(), cel, "Layer 1", Frame{ID: newID()[:10], Hold: 1})})
			s.mu.Unlock()
		}
		if err != nil {
			s.discard(id)
			return pushed{}, err
		}
		return pushed{Item: it, Note: fmt.Sprintf("in the colours of %q", c.name)}, nil
	}
	if q.As == "drawing" {
		return pushed{}, bad("it can't become a drawing: %s", note)
	}
	it, err := s.create(Change{Kind: "reference", Name: &q.Name, Project: &q.Project, by: by})
	if err != nil {
		return pushed{}, err
	}
	id := it.ID
	if it, err = s.upload(id, "picture.png", newID(), 0, int64(len(b)), bytes.NewReader(b)); err != nil {
		s.discard(id)
		return pushed{}, err
	}
	return pushed{Item: it, Note: note}, nil
}

func sharedOnly(id string) []string {
	if strings.HasPrefix(id, "own:") {
		return []string{}
	}
	return []string{id}
}

func (s *Store) shared(ok func(*Item) bool) []choice {
	l := s.list(func(it *Item) bool { return it.Kind == "palette" && it.Deleted == nil && ok(it) })
	slices.SortFunc(l, func(a, b Item) int { return strings.Compare(a.Name+a.ID, b.Name+b.ID) })
	src, out := s.source(""), []choice{}
	for _, it := range l {
		if p := src.palette(it.ID); p != nil {
			out = append(out, newChoice(it.ID, it.Name, p, nil, Local{}, nil))
		}
	}
	return out
}

func (s *Store) offer(q Push, p *image.NRGBA) (pushed, error) {
	it, err := s.named(q.VersionOf, q.Project, "drawing")
	if err != nil {
		return pushed{}, err
	}
	d, choices, err := s.inside(it.ID, "")
	if err != nil {
		return pushed{}, err
	}
	f := d.Frames[0]
	if q.Frame != "" {
		i := slices.IndexFunc(d.Frames, func(f Frame) bool { return f.ID == q.Frame || f.Name != "" && sameName(f.Name, q.Frame) })
		if i < 0 {
			return pushed{}, bad("%q has no frame called %q", it.Name, q.Frame)
		}
		f = d.Frames[i]
	} else if len(d.Frames) > 1 {
		return pushed{}, bad("%q has %d frames. Say which one with frame", it.Name, len(d.Frames))
	}
	w, h := p.Rect.Dx(), p.Rect.Dy()
	if (w != d.W || h != d.H) && len(d.Frames) > 1 {
		return pushed{}, bad("%q has the size %d x %d, and the picture is %d x %d", it.Name, d.W, d.H, w, h)
	}
	why := "it has no layer to paint on"
	for i, c := range choices {
		tiles, strange := c.fit(p)
		if strange != nil {
			if i == 0 {
				why = "these colours are not in " + c.name + ": " + strings.Join(strange, ", ")
			}
			continue
		}
		cel, err := s.putPicture(it.ID, tiles)
		if err != nil {
			return pushed{}, err
		}
		o := Offer{ID: newID(), From: clean(q.From, 60), Note: clean(q.Note, 2000), Frame: f.ID, At: s.now().UTC(), Status: "waiting"}
		doc := c.flat(w, h, cel, "Suggested", f)
		s.mu.Lock()
		defer s.mu.Unlock()
		now := s.items[it.ID]
		if now == nil || now.Deleted != nil {
			return pushed{}, errNotFound
		}
		n := 0
		for _, x := range now.Offers {
			if x.Status == "waiting" {
				n++
			}
		}
		if n >= maxWaiting {
			return pushed{}, bad("%d suggestions already wait for an answer on %q", n, it.Name)
		}
		if err = os.MkdirAll(s.path(it.ID, "offers"), 0o750); err == nil {
			err = writeFile(s.path(it.ID, "offers", o.ID+".json"), doc)
		}
		if err != nil {
			return pushed{}, err
		}
		c := *now
		c.Rev++
		c.Offers = append(slices.Clone(c.Offers), o)
		if n := len(c.Offers) - 40; n > 0 { // old answers go first, waiting ones stay
			c.Offers = slices.DeleteFunc(c.Offers, func(x Offer) bool { n--; return n >= 0 && x.Status != "waiting" })
		}
		if err = writeJSONFile(s.path(it.ID, "item.json"), c); err != nil {
			return pushed{}, err
		}
		*now = c
		s.bump()
		return pushed{Item: c, Offer: &o}, nil
	}
	return pushed{}, bad("it can't be a version of %q: %s. As a reference it can be handed in all the same", it.Name, why)
}

// answer closes a suggestion. The page itself puts an accepted one into the drawing, as a change like any other.
func (s *Store) answer(id, offer string, take bool, text string) (Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil {
		return Item{}, errNotFound
	}
	i := slices.IndexFunc(it.Offers, func(o Offer) bool { return o.ID == offer && o.Status == "waiting" })
	if i < 0 {
		return *it, errNotFound
	}
	n := *it
	n.Rev++
	n.Offers = slices.Clone(it.Offers)
	n.Offers[i].Status, n.Offers[i].Reply = "refused", clean(text, 2000)
	if take {
		n.Offers[i].Status = "taken"
	}
	if err := writeJSONFile(s.path(id, "item.json"), n); err != nil {
		return n, err
	}
	*it = n
	s.bump()
	_ = os.Remove(s.path(id, "offers", offer+".json"))
	return n, nil
}
