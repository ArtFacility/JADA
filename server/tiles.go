package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Tiles of a drawing: items/<id>/tiles/<checksum>, packed as the browser sent them. All states of a drawing share them.
// Over the wire tiles go in one stream: 32 bytes of checksum, 4 bytes of length, the packed tile, and so on.

var sumRe = regexp.MustCompile(`^[a-f0-9]{64}$`)

const (
	tileMax  = 80 << 10 // a packed tile can't be bigger than this
	tilesAge = time.Hour
)

func (s *Store) tilePath(id, sum string) string { return s.path(id, "tiles", sum) }

// readTile gives a stored tile, packed and unpacked, if it still is what its name says.
func (s *Store) readTile(id, sum string) (packed, t []byte, err error) {
	if packed, err = os.ReadFile(s.tilePath(id, sum)); err == nil {
		if t, err = unpackTile(packed); err == nil && fmt.Sprintf("%x", sha256.Sum256(t)) != sum {
			err = errDamaged
		}
	}
	if err != nil {
		return nil, nil, fmt.Errorf("%w (item %s, tile %.12s: %v)", errDamaged, id, sum, err)
	}
	return packed, t, nil
}

// putTile stores a tile, unless a sound one is there already.
func (s *Store) putTile(id, sum string, packed []byte) error {
	p := s.tilePath(id, sum)
	if _, _, err := s.readTile(id, sum); err == nil {
		now := time.Now()
		_ = os.Chtimes(p, now, now) // still wanted: the next clean-up leaves it alone
		return nil
	}
	if err := s.room(int64(len(packed))); err != nil {
		return err
	}
	if err := writeFile(p, packed); err != nil {
		s.give(int64(len(packed)))
		return err
	}
	return nil
}

// missing says which of these tiles are not here yet, or are damaged. Whoever still has them can send them again.
func (s *Store) missing(id string, sums []string) ([]string, error) {
	if _, err := s.item(id); err != nil {
		return nil, err
	}
	for _, t := range sums {
		if !sumRe.MatchString(t) {
			return nil, bad("not a checksum: %.80q", t)
		}
	}
	gone := make([]bool, len(sums))
	sideBySide(len(sums), func(i int) {
		_, _, err := s.readTile(id, sums[i])
		gone[i] = err != nil
	})
	out := []string{}
	for i, t := range sums {
		if gone[i] {
			out = append(out, t)
		}
	}
	return out, nil
}

// sideBySide does n small things with files, several at a time: waiting for the disk is most of the work.
func sideBySide(n int, do func(i int)) {
	var next atomic.Int64
	var wg sync.WaitGroup
	for range min(n, 16) {
		wg.Go(func() {
			for i := int(next.Add(1)) - 1; i < n; i = int(next.Add(1)) - 1 {
				do(i)
			}
		})
	}
	wg.Wait()
}

// putTiles takes a stream of tiles. Each is unpacked, no further than the size of a tile, and must be what its checksum says.
func (s *Store) putTiles(id string, r io.Reader) (int, error) {
	if _, err := s.item(id); err != nil {
		return 0, err
	}
	if err := os.MkdirAll(s.path(id, "tiles"), 0o750); err != nil {
		return 0, err
	}
	var head [36]byte
	for n := 0; ; n++ {
		if _, err := io.ReadFull(r, head[:]); err == io.EOF {
			return n, nil
		} else if err != nil {
			return n, bad("the upload was cut off")
		}
		size := binary.BigEndian.Uint32(head[32:])
		if size > tileMax {
			return n, bad("a tile is too large")
		}
		b := make([]byte, size)
		if _, err := io.ReadFull(r, b); err != nil {
			return n, bad("the upload was cut off")
		}
		t, err := unpackTile(b)
		if err != nil {
			return n, err
		}
		if sha256.Sum256(t) != [32]byte(head[:32]) {
			return n, bad("a tile is damaged")
		}
		if err := s.putTile(id, hex.EncodeToString(head[:32]), b); err != nil {
			return n, err
		}
	}
}

// sendTiles sends tiles as they lie on the disk; the browser unpacks and checks them. If one is not there or empty, the
// answer is "not found", and missing says which.
func (s *Store) sendTiles(w http.ResponseWriter, id string, sums []string) error {
	if _, err := s.item(id); err != nil {
		return err
	}
	for _, t := range sums {
		if !sumRe.MatchString(t) {
			return bad("not a checksum: %.80q", t)
		}
	}
	var gone atomic.Bool
	sideBySide(len(sums), func(i int) {
		if st, err := os.Stat(s.tilePath(id, sums[i])); err != nil || st.Size() == 0 || st.Size() > tileMax {
			gone.Store(true)
		}
	})
	if gone.Load() {
		return errNotFound
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	for part := range slices.Chunk(sums, 64) { // so that a big drawing never is in memory as a whole
		data := make([][]byte, len(part))
		sideBySide(len(part), func(i int) { data[i], _ = os.ReadFile(s.tilePath(id, part[i])) })
		for i, t := range part {
			b := data[i]
			if len(b) == 0 {
				panic(http.ErrAbortHandler) // half an answer must not look whole
			}
			head, _ := hex.DecodeString(t)
			if _, err := w.Write(append(binary.BigEndian.AppendUint32(head, uint32(len(b))), b...)); err != nil {
				return nil
			}
		}
	}
	return nil
}

// complete checks a drawing before it is stored: it must be readable, and every tile it names must be here.
func (s *Store) complete(id string, doc json.RawMessage) error {
	d, err := readDrawing(doc)
	if err != nil {
		return err
	}
	for _, c := range d.Cels {
		for at := range c {
			if _, _, err := tileAt(at); err != nil {
				return err
			}
		}
	}
	for t := range d.tiles() {
		if !sumRe.MatchString(t) {
			return bad("this is no drawing")
		}
		if _, err := os.Stat(s.tilePath(id, t)); err != nil {
			return bad("a part of the drawing did not arrive. It is sent again")
		}
	}
	return nil
}

// docs are the files of every state of a drawing that must stay: the present one, the finished one, older ones, suggestions.
func (s *Store) docs(id string) []string {
	out := []string{s.path(id, "doc.json"), s.path(id, "ready.json")}
	for _, d := range []string{"versions", "offers"} {
		es, _ := filepath.Glob(s.path(id, d, "*.json"))
		out = append(out, es...)
	}
	return out
}

// tidyTiles removes tiles that no state needs any more. New ones stay for an hour, because a browser sends them before
// the drawing that uses them. Any doubt, such as an unreadable file, stops it.
func (s *Store) tidyTiles(id string, now bool) {
	k := "tiles/" + id
	if !now && s.now().UnixMilli()-s.keptAt[k] < versionEvery.Milliseconds() {
		return
	}
	s.keptAt[k] = s.now().UnixMilli()
	need := map[string]bool{}
	for _, f := range s.docs(id) {
		b, err := os.ReadFile(f)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		var d Drawing
		if err != nil || json.Unmarshal(b, &d) != nil {
			return
		}
		maps.Copy(need, d.tiles())
	}
	es, _ := os.ReadDir(s.path(id, "tiles"))
	for _, e := range es {
		if i, err := e.Info(); err == nil && !need[e.Name()] && s.now().Sub(i.ModTime()) > tilesAge && os.Remove(s.tilePath(id, e.Name())) == nil {
			s.used -= i.Size()
		}
	}
}

func measure(dir string) int64 {
	var n int64
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if i, err := d.Info(); err == nil {
				n += i.Size()
			}
		}
		return nil
	})
	return n
}

// source reads a stored drawing's tiles and the shared palettes.
func (s *Store) source(id string) source {
	const tileCap = 64
	pals := map[string]*Palette{}
	tiles := map[string][]byte{}
	var order []string
	return source{
		tile: func(sum string) ([]byte, error) {
			if t, ok := tiles[sum]; ok {
				return t, nil
			}
			_, t, err := s.readTile(id, sum)
			if err != nil {
				return nil, err
			}
			if len(order) >= tileCap {
				delete(tiles, order[0])
				copy(order, order[1:])
				order = order[:len(order)-1]
			}
			tiles[sum] = t
			order = append(order, sum)
			return t, nil
		},
		palette: func(p string) *Palette {
			if v, ok := pals[p]; ok {
				return v
			}
			pals[p] = nil
			if idRe.MatchString(p) {
				if _, doc, err := s.get(p); err == nil {
					v := &Palette{}
					if json.Unmarshal(doc, v) == nil {
						pals[p] = v
					}
				}
			}
			return pals[p]
		},
	}
}

// twin makes a new item with everything of another one, as it is now.
func (s *Store) twin(id string, name, project string) (Item, error) {
	from, doc, err := s.get(id)
	if err != nil {
		return Item{}, err
	}
	n, err := s.create(Change{Kind: from.Kind, Name: &name, Project: &project, Tags: &from.Tags, Data: from.Data})
	if err != nil {
		return n, err
	}
	whole := false
	defer func() {
		if !whole {
			s.discard(n.ID)
		}
	}()
	copyAll := func(dir string, names []string) error {
		if err := os.MkdirAll(s.path(n.ID, dir), 0o750); err != nil {
			return err
		}
		for _, f := range names {
			if os.Link(s.path(id, dir, f), s.path(n.ID, dir, f)) == nil {
				continue // files are replaced, never changed in place, so both may point to one
			}
			b, err := os.ReadFile(s.path(id, dir, f))
			if err != nil {
				return err
			}
			if err := s.room(int64(len(b))); err != nil {
				return err
			}
			if err := writeFile(s.path(n.ID, dir, f), b); err != nil {
				s.give(int64(len(b)))
				return err
			}
		}
		return nil
	}
	if from.Kind == "drawing" && doc != nil {
		d, err := readDrawing(doc)
		if err == nil {
			err = copyAll("tiles", slices.Collect(maps.Keys(d.tiles())))
		}
		if err != nil {
			return n, err
		}
	}
	names := []string{}
	for _, f := range from.Files {
		names = append(names, f.Name)
	}
	if err := copyAll("files", names); err != nil {
		return n, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[n.ID]
	it.Files = slices.Clone(from.Files)
	c, err := s.apply(it, Change{Doc: doc})
	whole = err == nil
	return c, err
}
