package main

import (
	"bytes"
	"cmp"
	"compress/zlib"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"math"
	"strconv"
	"strings"
)

// From slots to colours, as engine/render.ts does it in the browser. engine/fixtures/render holds drawings on which both
// must agree to the pixel.

const tileArea = 256 * 256

type Slot struct {
	N int    `json:"n"`
	C string `json:"c"`
}

type Palette struct {
	Version  int         `json:"version"`
	Slots    []Slot      `json:"slots"`
	Gone     map[int]int `json:"gone"`
	Variants []struct {
		ID   string         `json:"id"`
		Name string         `json:"name"`
		Over map[int]string `json:"over"`
	} `json:"variants"`
	Height bool `json:"height"`
}

type Local struct {
	Over  map[int]string `json:"over"`
	Extra []Slot         `json:"extra"`
}

type Layer struct {
	ID     string            `json:"id"`
	Kind   string            `json:"kind"`
	Pal    string            `json:"pal"`
	Hidden bool              `json:"hidden"`
	Cels   map[string]string `json:"cels"`
	Name   string            `json:"name"`
	Set    string            `json:"set"`
}

type Frame struct {
	ID   string `json:"id"`
	Hold int    `json:"hold"`
	Name string `json:"name"`
	Of   string `json:"of"` // made from this frame, as a step of its wobble
}

type Clip struct {
	Name string  `json:"name"`
	From string  `json:"from"`
	To   string  `json:"to"`
	FPS  float64 `json:"fps"`
	Loop string  `json:"loop"`
}

type Drawing struct {
	Version int                          `json:"version"`
	W       int                          `json:"w"`
	H       int                          `json:"h"`
	Mode    string                       `json:"mode"`
	Layers  []Layer                      `json:"layers"`
	Frames  []Frame                      `json:"frames"`
	Clips   []Clip                       `json:"clips"`
	FPS     float64                      `json:"fps"`
	Cels    map[string]map[string]string `json:"cels"`
	Local   map[string]Local             `json:"local"`
	Own     map[string]*Palette          `json:"own"`
	Sets    map[string]Tileset           `json:"sets"`
	Maps    map[string]TileMap           `json:"maps"`
	UI      json.RawMessage              `json:"ui"` // a piece of interface: engine/piece.ts
	Out     *struct {
		Scale  float64 `json:"scale"`
		Smooth bool    `json:"smooth"`
	} `json:"out"`
}

// Tileset is a set of tiles. Its picture is the cel set:<id>, 16 tiles in a row, each at the place of its number.
type Tileset struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	W     int    `json:"w"`
	H     int    `json:"h"`
	Next  int    `json:"next"`
	Tiles []int  `json:"tiles"`
}
type TileMap struct {
	W  int   `json:"w"`
	H  int   `json:"h"`
	At []int `json:"at"`
}

// strip is a tileset as a drawing of one layer, so that everything that draws can draw it.
func (d *Drawing) strip(t Tileset) (*Drawing, bool) {
	for _, l := range d.Layers {
		if l.Set == t.ID && t.W > 0 && t.H > 0 && t.W <= 256 && t.H <= 256 && t.Next > 0 && (t.Next+15)/16*t.H <= maxSide {
			o := *d
			o.W, o.H, o.Out = 16*t.W, (t.Next+15)/16*t.H, nil
			o.Layers = []Layer{{ID: l.ID, Kind: "paint", Pal: l.Pal, Cels: map[string]string{"set": "set:" + t.ID}}}
			return &o, true
		}
	}
	return nil, false
}

const maxSide = 4096

func readDrawing(doc json.RawMessage) (*Drawing, error) {
	var d Drawing
	if err := json.Unmarshal(doc, &d); err != nil {
		return nil, bad("this is no drawing: %v", err)
	}
	if d.Version != 1 || d.W < 1 || d.H < 1 || d.W > maxSide || d.H > maxSide || len(d.Layers) == 0 || len(d.Frames) == 0 || len(d.Layers) > 500 || len(d.Frames) > 5000 {
		return nil, bad("this is no drawing")
	}
	return &d, nil
}

// tiles names every tile the drawing needs.
func (d *Drawing) tiles() map[string]bool {
	m := map[string]bool{}
	for _, c := range d.Cels {
		for _, s := range c {
			m[s] = true
		}
	}
	return m
}

// palettes names every shared palette the drawing uses.
func (d *Drawing) palettes() []string {
	var out []string
	seen := map[string]bool{}
	for _, l := range d.Layers {
		if !strings.HasPrefix(l.Pal, "own:") && l.Pal != "" && !seen[l.Pal] {
			seen[l.Pal] = true
			out = append(out, l.Pal)
		}
	}
	return out
}

func (d *Drawing) frame(id string) int {
	for i, f := range d.Frames {
		if f.ID == id {
			return i
		}
	}
	return -1
}

type colour = [4]uint8

func parseHex(s string) (colour, bool) {
	if len(s) != 7 || s[0] != '#' {
		return colour{}, false
	}
	v, err := strconv.ParseUint(s[1:], 16, 32)
	return colour{uint8(v >> 16), uint8(v >> 8), uint8(v), 255}, err == nil
}

// table gives each slot its colour. Slots nobody defined are magenta, so a mistake shows.
func (p *Palette) table(l Local, variant string) [256]colour {
	var t [256]colour
	for n := 1; n < 256; n++ {
		t[n] = colour{255, 0, 255, 255}
	}
	var over map[int]string
	for _, v := range p.Variants {
		if variant != "" && (v.ID == variant || strings.EqualFold(v.Name, variant)) {
			over = v.Over
			break
		}
	}
	put := func(n int, options ...string) {
		if n < 1 || n > 255 {
			return
		}
		for _, o := range options {
			if o != "" {
				if c, ok := parseHex(o); ok {
					t[n] = c
				}
				return
			}
		}
	}
	for _, s := range p.Slots {
		put(s.N, over[s.N], l.Over[s.N], s.C)
	}
	for _, s := range l.Extra {
		put(s.N, over[s.N], s.C)
	}
	for n := range p.Gone {
		if n > 0 && n < 256 {
			t[n] = t[p.follow(n)&255]
		}
	}
	return t
}

func (p *Palette) follow(n int) int {
	for range 256 {
		to, ok := p.Gone[n]
		if !ok {
			break
		}
		n = to
	}
	return n
}

// source is where a renderer finds tiles and shared palettes.
type source struct {
	tile    func(sum string) ([]byte, error)
	palette func(id string) *Palette
}

func (d *Drawing) paletteFor(id string, src source) *Palette {
	var p *Palette
	if own, ok := strings.CutPrefix(id, "own:"); ok {
		p = d.Own[own]
	} else {
		p = src.palette(id)
	}
	if p == nil {
		p = &Palette{}
	}
	return p
}

// pieces are what goes to the games: the painting, the heights, or both. A layer belongs to the heights if its palette is one of heights.
// beside: the heights are called <name>_height, because there is a painting, or a place for one. As pieces in engine/parts.ts.
func (d *Drawing) pieces(src source) (paint, high *Drawing, beside bool) {
	var layers [2][]Layer
	var has, painted [2]bool
	for _, l := range d.Layers {
		i := 0
		if d.paletteFor(l.Pal, src).Height {
			i = 1
		}
		layers[i] = append(layers[i], l)
		if l.Kind != "paint" {
			continue
		}
		has[i] = true
		for _, f := range d.Frames {
			painted[i] = painted[i] || !l.Hidden && len(d.Cels[l.Cels[f.ID]]) > 0
		}
	}
	if !has[1] {
		return d, nil, false
	}
	a, b := *d, *d
	a.Layers, b.Layers = layers[0], layers[1]
	if !has[0] {
		return nil, &b, false
	}
	if painted[0] || !painted[1] {
		paint = &a
	}
	if painted[1] {
		high = &b
	}
	return paint, high, true
}

// face stands for the whole drawing where only one picture fits.
func (d *Drawing) face(src source) *Drawing {
	paint, high, _ := d.pieces(src)
	return cmp.Or(paint, high)
}

// compose draws one frame. Alpha is 0 or 255.
func (d *Drawing) compose(frame, variant string, src source) (*image.NRGBA, error) {
	out := image.NewNRGBA(image.Rect(0, 0, d.W, d.H))
	for _, l := range d.Layers {
		cel := d.Cels[l.Cels[frame]]
		if l.Kind != "paint" || l.Hidden || len(cel) == 0 {
			continue
		}
		table := d.paletteFor(l.Pal, src).table(d.Local[l.Pal], variant)
		for at, sum := range cel {
			tx, ty, err := tileAt(at)
			if err != nil {
				return nil, err
			}
			t, err := src.tile(sum)
			if err != nil {
				return nil, err
			}
			if len(t) != tileArea {
				return nil, fmt.Errorf("tile %s has %d bytes", sum, len(t))
			}
			ox, oy := tx*256, ty*256
			for y := oy; y < min(d.H, oy+256); y++ {
				row := t[(y-oy)*256:]
				for x := ox; x < min(d.W, ox+256); x++ {
					if s := row[x-ox]; s != 0 {
						c := table[s]
						copy(out.Pix[y*out.Stride+x*4:], c[:])
					}
				}
			}
		}
	}
	return out, nil
}

func tileAt(s string) (int, int, error) {
	a, b, _ := strings.Cut(s, ",")
	x, e1 := strconv.Atoi(a)
	y, e2 := strconv.Atoi(b)
	if e1 != nil || e2 != nil || x < 0 || y < 0 || x > 15 || y > 15 {
		return 0, 0, bad("a tile is in no place: %q", s)
	}
	return x, y, nil
}

// scaled makes a picture bigger by a whole number, or smaller by one. See scaled in engine/render.ts.
func scaled(p *image.NRGBA, scale float64, smooth bool) *image.NRGBA {
	pw, ph := p.Rect.Dx(), p.Rect.Dy()
	at := func(x, y int) colour { i := y*p.Stride + x*4; return colour(p.Pix[i : i+4]) }
	if scale >= 1 {
		up := int(math.Round(scale))
		if up == 1 {
			return p
		}
		o := image.NewNRGBA(image.Rect(0, 0, pw*up, ph*up))
		for y := range ph * up {
			for x := range pw * up {
				c := at(x/up, y/up)
				copy(o.Pix[y*o.Stride+x*4:], c[:])
			}
		}
		return o
	}
	down := int(math.Round(1 / scale))
	o := image.NewNRGBA(image.Rect(0, 0, max(1, pw/down), max(1, ph/down)))
	n := down * down
	seen, many := make([]colour, 0, n), make([]int, 0, n)
	for y := range o.Rect.Dy() {
		for x := range o.Rect.Dx() {
			i := y*o.Stride + x*4
			if smooth {
				var r, g, b, c int
				for v := range down {
					for u := range down {
						if q := pick(p, x*down+u, y*down+v); q[3] != 0 {
							r, g, b, c = r+int(q[0]), g+int(q[1]), b+int(q[2]), c+1
						}
					}
				}
				if c > 0 {
					o.Pix[i], o.Pix[i+1], o.Pix[i+2] = uint8((2*r+c)/(2*c)), uint8((2*g+c)/(2*c)), uint8((2*b+c)/(2*c))
					o.Pix[i+3] = uint8((2*255*c + n) / (2 * n))
				}
				continue
			}
			seen, many = seen[:0], many[:0]
			for v := range down {
			next:
				for u := range down {
					q := pick(p, x*down+u, y*down+v)
					for j := range seen {
						if seen[j] == q {
							many[j]++
							continue next
						}
					}
					seen, many = append(seen, q), append(many, 1)
				}
			}
			best := 0
			for j := range many {
				if many[j] > many[best] {
					best = j
				}
			}
			copy(o.Pix[i:], seen[best][:])
		}
	}
	return o
}

func pick(p *image.NRGBA, x, y int) colour {
	if x >= p.Rect.Dx() || y >= p.Rect.Dy() {
		return colour{}
	}
	i := y*p.Stride + x*4
	return colour(p.Pix[i : i+4])
}

func encodePNG(p image.Image) ([]byte, error) {
	var b bytes.Buffer
	err := (&png.Encoder{CompressionLevel: png.DefaultCompression}).Encode(&b, p)
	return b.Bytes(), err
}

// unpackTile undoes the packing of a tile, and stops at the size of one.
func unpackTile(packed []byte) ([]byte, error) {
	z, err := zlib.NewReader(bytes.NewReader(packed))
	if err != nil {
		return nil, bad("a tile is damaged")
	}
	t, err := io.ReadAll(io.LimitReader(z, tileArea+1))
	if err != nil || len(t) != tileArea {
		return nil, bad("a tile is damaged")
	}
	return t, nil
}
