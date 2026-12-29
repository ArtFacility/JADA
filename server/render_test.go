package main

import (
	"encoding/json"
	"image"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

// The browser's engine made these pictures (engine/fixture.test.ts checks them too). Never make them again to get this green.
func TestSamePixelsAsTheBrowser(t *testing.T) {
	dirs, _ := filepath.Glob("../engine/fixtures/render/*/cases.json")
	if len(dirs) == 0 {
		t.Fatal("no fixtures")
	}
	for _, f := range dirs {
		dir := filepath.Dir(f)
		var c struct {
			Palettes map[string]*Palette `json:"palettes"`
			Cases    []struct {
				File, Frame, Variant string
				Scale                float64
				Smooth               bool
			} `json:"cases"`
		}
		read := func(name string, v any) {
			b, err := os.ReadFile(filepath.Join(dir, name))
			if err == nil {
				err = json.Unmarshal(b, v)
			}
			if err != nil {
				t.Fatal(err)
			}
		}
		var doc json.RawMessage
		read("cases.json", &c)
		read("doc.json", &doc)
		d, err := readDrawing(doc)
		if err != nil {
			t.Fatal(err)
		}
		src := source{palette: func(id string) *Palette { return c.Palettes[id] }, tile: func(sum string) ([]byte, error) {
			b, err := os.ReadFile(filepath.Join(dir, "tiles", sum))
			if err != nil {
				return nil, err
			}
			return unpackTile(b)
		}}
		for _, x := range c.Cases {
			got, err := d.compose(x.Frame, x.Variant, src)
			if err != nil {
				t.Fatal(err)
			}
			got = scaled(got, x.Scale, x.Smooth)
			r, err := os.Open(filepath.Join(dir, x.File))
			if err != nil {
				t.Fatal(err)
			}
			want, err := png.Decode(r)
			r.Close()
			if err != nil {
				t.Fatal(err)
			}
			w := image.NewNRGBA(want.Bounds())
			draw.Draw(w, w.Rect, want, image.Point{}, draw.Src)
			if n, ok := want.(*image.NRGBA); ok {
				w = n
			}
			if w.Rect != got.Rect {
				t.Fatalf("%s %s: size %v, want %v", dir, x.File, got.Rect, w.Rect)
			}
			for i := range w.Pix {
				if w.Pix[i] != got.Pix[i] && !(i%4 != 3 && w.Pix[i|3] == 0) {
					t.Fatalf("%s %s: another colour at %d,%d", dir, x.File, i/4%w.Rect.Dx(), i/4/w.Rect.Dx())
				}
			}
		}
	}
}
