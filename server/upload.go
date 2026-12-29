package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// readOr reads a file into v if it is there. One that makes no sense is put aside under another name, so that it isn't
// written over and can still be looked at.
func readOr[T any](path string, v *T) error {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var n T
	if err = json.Unmarshal(b, &n); err != nil {
		to := path + aside + time.Now().UTC().Format("20060102-150405")
		log.Printf("%s can't be read and is put aside as %s: %v", path, to, err)
		return os.Rename(path, to)
	}
	*v = n
	return nil
}

// sweepParts removes what cut-off uploads and writes left behind. Nothing else is running yet.
func sweepParts(dir string) {
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && (strings.HasPrefix(d.Name(), ".new-") || strings.HasPrefix(d.Name(), ".part-")) {
			_ = os.Remove(p)
		}
		return nil
	})
}

// writeFile replaces a file in one step, so a power cut leaves the old or the new one, never half of it.
func writeFile(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".new-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func writeJSONFile(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeFile(path, b)
}

func clean(s string, max int) string {
	s = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 32 && r != '\n' || r == 127 {
			return ' '
		}
		return r
	}, s))
	if r := []rune(s); len(r) > max {
		s = string(r[:max])
	}
	return s
}

func cleanTags(in []string) []string {
	out := []string{}
	for _, t := range in {
		t = strings.ToLower(clean(t, 40))
		if t != "" && !slices.Contains(out, t) && len(out) < 30 {
			out = append(out, t)
		}
	}
	return out
}

// upload adds one part of a file. The parts come in order; the last one puts the file in place.
func (s *Store) upload(id, name, key string, off, total int64, r io.Reader) (Item, error) {
	if !fileRe.MatchString(name) {
		return Item{}, bad("a file name may have letters, digits, spaces, dots and dashes, and end in .png, .jpg, .webp or .gif")
	}
	if !idRe.MatchString(key) || off < 0 || total <= 0 || total > maxFile || off > total {
		return Item{}, bad("wrong upload position or size")
	}
	s.mu.Lock()
	it, full := s.items[id], s.used+total > maxTotal
	s.mu.Unlock()
	if it == nil {
		return Item{}, errNotFound
	}
	if full {
		return Item{}, errFull
	}
	part := s.path(id, ".part-"+key)
	f, err := os.OpenFile(part, os.O_CREATE|os.O_RDWR, 0o640)
	if err != nil {
		return Item{}, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return Item{}, err
	}
	if st.Size() < off {
		return Item{}, bad("a part is missing: the file has %d bytes, not %d", st.Size(), off)
	}
	if _, err = f.Seek(off, io.SeekStart); err != nil {
		return Item{}, err
	}
	n, err := io.Copy(f, io.LimitReader(r, total-off))
	if err != nil {
		return Item{}, err
	}
	if off+n < total {
		return s.item(id)
	}
	h := sha256.New()
	if _, err = f.Seek(0, io.SeekStart); err == nil {
		_, err = io.Copy(h, f)
	}
	if err == nil {
		err = f.Sync()
	}
	if err != nil {
		return Item{}, err
	}
	f.Close()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err = os.Rename(part, s.path(id, "files", name)); err != nil {
		return Item{}, err
	}
	s.used += total
	for _, x := range it.Files {
		if x.Name == name {
			s.used -= x.Size
		}
	}
	c := *it
	c.Files = slices.DeleteFunc(slices.Clone(it.Files), func(x File) bool { return x.Name == name })
	c.Files = append(c.Files, File{Name: name, Size: total, Sum: hex.EncodeToString(h.Sum(nil))})
	sort.Slice(c.Files, func(i, j int) bool { return c.Files[i].Name < c.Files[j].Name })
	if err = writeJSONFile(s.path(id, "item.json"), c); err != nil {
		return c, err
	}
	*it = c
	s.bump()
	return c, nil
}

// file gives the path of a stored file, only if the item really lists it.
func (s *Store) file(id, name string) (string, error) {
	it, err := s.item(id)
	if err != nil || !slices.ContainsFunc(it.Files, func(f File) bool { return f.Name == name }) {
		return "", errNotFound
	}
	return s.path(id, "files", name), nil
}
