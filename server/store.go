package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"sync"
	"time"
)

// File is one stored file of an item: a reference picture, for example.
type File struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Sum  string `json:"sum"`
}

// Item is anything in the library. Kinds: drawing, palette, reference.
type Item struct {
	ID      string          `json:"id"`
	Kind    string          `json:"kind"`
	Name    string          `json:"name"`
	Project string          `json:"project"`
	Tags    []string        `json:"tags"`
	Rev     int             `json:"rev"`
	Created time.Time       `json:"created"`
	Updated time.Time       `json:"updated"`
	Deleted *time.Time      `json:"deleted,omitempty"`
	Files   []File          `json:"files"`
	By      string          `json:"by,omitempty"`   // the agent that handed it in; empty for what people made
	Data    json.RawMessage `json:"data,omitempty"` // small facts for lists: size, frames, palettes
	DocRev  int             `json:"docRev"`         // counts only changes to the document; a rename leaves it alone
	Ready   *Ready          `json:"ready,omitempty"`
	Offers  []Offer         `json:"offers,omitempty"` // versions that agents suggest
}

// Ready says which state of a drawing the agents get.
type Ready struct {
	DocRev int       `json:"docRev"`
	At     time.Time `json:"at"`
}

var (
	errNotFound  = errors.New("not found")
	errConflict  = errors.New("changed elsewhere since it was opened")
	errBad       = errors.New("bad request")
	errForbidden = errors.New("not allowed")
	errFull     = errors.New("the library is full. Delete what you don't need, then empty the bin")
	errDisk     = errors.New("the disk of the server is full. Make room on it; deleting things here helps too")
	errNoDoc    = errors.New("the file of this drawing is damaged on the server. Choose \"Older versions\" in its menu, and open one of them as a new drawing")
	errDamaged  = errors.New("a part of this drawing is damaged on the server. Open the drawing to save the rest")
	kinds       = []string{"drawing", "palette", "reference"}
	idRe        = regexp.MustCompile(`^[a-f0-9]{16}$`)
	prefRe      = regexp.MustCompile(`^[a-z]{1,20}$`)
	fileRe      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._ -]{0,120}\.(png|jpg|jpeg|webp|gif)$`)
)

const (
	binDays = 30
	maxFile = 45 << 20
	aside   = ".damaged-"
)

var maxTotal int64 = 20 << 30 // the browser tests make it smaller

func bad(f string, a ...any) error    { return fmt.Errorf("%w: %s", errBad, fmt.Sprintf(f, a...)) }
func forbid(f string, a ...any) error { return fmt.Errorf("%w: %s", errForbidden, fmt.Sprintf(f, a...)) }

// Store keeps every item in its own folder, items/<id>/, with item.json, doc.json, versions/ and files/.
type Store struct {
	mu         sync.Mutex
	dir        string
	items      map[string]*Item
	prefs      map[string]json.RawMessage // favourites and the like, by name
	now        func() time.Time
	keptAt     map[string]int64     // when a version was last kept, in milliseconds
	locks      map[string]*Lock     // who draws on what
	locksSaved map[string]savedLock // last lock state written to or loaded from locks.json
	used       int64                // bytes on the disk, about
	stale      map[string]time.Time // palettes that changed, whose finished drawings must be drawn again
	todos      []*Todo              // replaced on every change
	draw       sync.Mutex           // one picture is made at a time, because a big one takes much memory
	broken     []string             // items whose facts can't be read. They stay on the disk and are left alone
	libSeq     uint64                        // bumped whenever GET /api/library output may have changed
	lastSweep  time.Time                     // last time sweepIfDue ran
	libCache   map[Who]libView               // cached JSON + stamp per caller for GET /api/library
	roles      map[string]map[string]RoleGrant // project -> user id -> role grant
	peopleURL  string                          // optional URL path to list people with access
	watchingFn func() map[string]int
}

type libView struct {
	seq         uint64
	nextLockEnd time.Time
	stamp       string
	body        []byte
}

func openStore(dir string) (*Store, error) {
	s := &Store{
		dir:      dir,
		items:    map[string]*Item{},
		now:      time.Now,
		keptAt:   map[string]int64{},
		locks:    map[string]*Lock{},
		stale:    map[string]time.Time{},
		libCache: map[Who]libView{},
		roles:    map[string]map[string]RoleGrant{},
	}
	if err := os.MkdirAll(filepath.Join(dir, "items"), 0o750); err != nil {
		return nil, err
	}
	es, err := os.ReadDir(filepath.Join(dir, "items"))
	if err != nil {
		return nil, err
	}
	for _, e := range es {
		if !idRe.MatchString(e.Name()) {
			continue
		}
		b, err := os.ReadFile(s.path(e.Name(), "item.json"))
		if errors.Is(err, os.ErrNotExist) {
			continue // a create that was cut off
		}
		var it Item
		if err == nil {
			err = json.Unmarshal(b, &it)
		}
		if err == nil && it.ID != e.Name() {
			err = errors.New("it has the name of another one")
		}
		if err != nil { // one bad file must not keep everything else from opening
			log.Printf("item %s can't be read and is left alone: %v", e.Name(), err)
			s.broken = append(s.broken, e.Name())
			continue
		}
		s.items[it.ID] = &it
	}
	sweepParts(dir)
	s.used = measure(dir)
	if err := readOr(filepath.Join(dir, "todos.json"), &s.todos); err != nil {
		return nil, err
	}
	if err := s.loadLocks(); err != nil {
		return nil, err
	}
	if err := readOr(filepath.Join(dir, "roles.json"), &s.roles); err != nil {
		return nil, err
	}
	if s.roles == nil {
		s.roles = map[string]map[string]RoleGrant{}
	}
	s.prefs = map[string]json.RawMessage{}
	return s, readOr(filepath.Join(dir, "prefs.json"), &s.prefs)
}

func (s *Store) path(id string, p ...string) string {
	return filepath.Join(append([]string{s.dir, "items", id}, p...)...)
}

func newID() string { b := make([]byte, 8); _, _ = rand.Read(b); return hex.EncodeToString(b) }

// Change is what the browser sends to create or save an item. Nil fields stay as they are.
type Change struct {
	Kind    string          `json:"kind"`
	Rev     int             `json:"rev"`
	Name    *string         `json:"name"`
	Project *string         `json:"project"`
	Tags    *[]string       `json:"tags"`
	Data    json.RawMessage `json:"data"`
	Doc     json.RawMessage `json:"doc"`
	Files   *[]string       `json:"files"` // the files to keep; others are removed
	Tab     string          `json:"tab"`   // the browser tab that has the lock, for changes to a drawing
	by      string          // set by the server only
	who     Who
}

func (s *Store) apply(it *Item, c Change) (Item, error) {
	n := *it
	if c.Name != nil {
		if n.Name = clean(*c.Name, 120); n.Name == "" {
			return n, bad("the name is empty")
		}
	}
	if c.Project != nil {
		n.Project = clean(*c.Project, 80)
	}
	if c.by != "" {
		n.By = c.by
	}
	if c.Tags != nil {
		n.Tags = cleanTags(*c.Tags)
	}
	if c.Data != nil {
		if len(c.Data) > 256<<10 {
			return n, bad("data is too large")
		}
		n.Data = c.Data
	}
	var drop []File
	if c.Files != nil {
		n.Files = []File{}
		for _, f := range it.Files {
			if slices.Contains(*c.Files, f.Name) {
				n.Files = append(n.Files, f)
			} else {
				drop = append(drop, f)
			}
		}
	}
	if c.Doc != nil {
		if n.Kind == "drawing" {
			if err := s.complete(n.ID, c.Doc); err != nil {
				return n, err
			}
		}
		if it.DocRev > 0 {
			if err := s.keepVersion(it, false); err != nil {
				return n, err
			}
		}
		if err := writeFile(s.path(n.ID, "doc.json"), c.Doc); err != nil {
			return n, err
		}
		n.DocRev++
	}
	n.Rev++
	n.Updated = s.now().UTC()
	if err := writeJSONFile(s.path(n.ID, "item.json"), n); err != nil {
		return n, err
	}
	for _, f := range drop {
		if os.Remove(s.path(n.ID, "files", f.Name)) == nil {
			s.used -= f.Size
		}
	}
	*it = n
	s.bump()
	return n, nil
}

func (s *Store) create(c Change) (Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !slices.Contains(kinds, c.Kind) {
		return Item{}, bad("unknown kind %q", c.Kind)
	}
	if c.Name == nil {
		return Item{}, bad("the name is empty")
	}
	it := &Item{ID: newID(), Kind: c.Kind, Tags: []string{}, Files: []File{}, Created: s.now().UTC()}
	if err := os.MkdirAll(s.path(it.ID, "files"), 0o750); err != nil {
		return Item{}, err
	}
	n, err := s.apply(it, c)
	if err != nil {
		_ = os.RemoveAll(s.path(it.ID))
		return Item{}, err
	}
	s.items[it.ID] = it
	s.used += measure(s.path(it.ID))
	s.bump()
	return n, nil
}

func (s *Store) save(id string, c Change) (Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil || it.Deleted != nil {
		return Item{}, errNotFound
	}
	if c.Doc != nil {
		if c.Rev != it.DocRev {
			return *it, errConflict
		}
		if it.Kind == "drawing" {
			if err := s.hold(it, c.who, c.Tab); err != nil {
				return *it, err
			}
		}
	} else if err := s.mayTouch(it, c.who, c.Tab); err != nil {
		return *it, err
	}
	n, err := s.apply(it, c)
	if err == nil && c.Doc != nil && it.Kind == "drawing" {
		s.tidyTiles(id, false)
	}
	return n, err
}

func (s *Store) item(id string) (Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if it := s.items[id]; it != nil {
		return *it, nil
	}
	return Item{}, errNotFound
}

func (s *Store) get(id string) (Item, json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil {
		return Item{}, nil, errNotFound
	}
	b, err := os.ReadFile(s.path(id, "doc.json"))
	if errors.Is(err, os.ErrNotExist) {
		return *it, nil, nil
	}
	if err != nil || !json.Valid(b) {
		return *it, nil, fmt.Errorf("%w (item %s: %v)", errNoDoc, id, err)
	}
	return *it, b, nil
}

// bump marks library state as changed so cached /api/library responses rebuild. s.mu is held.
func (s *Store) bump() { s.libSeq++ }

func (s *Store) listLocked(ok func(*Item) bool) []Item {
	out := []Item{}
	for _, it := range s.items {
		if ok(it) {
			out = append(out, *it)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Updated.Equal(out[j].Updated) {
			return out[i].Updated.After(out[j].Updated)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (s *Store) list(ok func(*Item) bool) []Item {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listLocked(ok)
}

func (s *Store) libraryView(u Who, have string) (stamp string, body []byte, same bool) {
	s.mu.Lock()
	now := s.now()
	if c, ok := s.libCache[u]; ok && c.seq == s.libSeq && (c.nextLockEnd.IsZero() || now.Before(c.nextLockEnd)) {
		s.mu.Unlock()
		return c.stamp, c.body, have != "" && have == c.stamp
	}
	wfn := s.watchingFn
	s.mu.Unlock()

	var rawWatching map[string]int
	if wfn != nil {
		rawWatching = wfn()
	}

	s.mu.Lock()
	seq := s.libSeq
	items := s.listLocked(func(it *Item) bool { return s.roleLocked(u, it.Project) != "" })
	prefs := s.prefs
	if u.Role != owner && u.Role != editor {
		prefs = maps.Clone(s.prefs)
		if raw, ok := prefs["projects"]; ok {
			var ps []string
			if json.Unmarshal(raw, &ps) == nil {
				filtered := make([]string, 0, len(ps))
				for _, p := range ps {
					if s.roleLocked(u, p) != "" {
						filtered = append(filtered, p)
					}
				}
				if b, err := json.Marshal(filtered); err == nil {
					prefs["projects"] = b
				}
			}
		}
	}
	locks := map[string]Lock{}
	var nextEnd time.Time
	for id := range s.locks {
		if l := s.lockOf(id); l != nil {
			if it := s.items[id]; it != nil && s.roleLocked(u, it.Project) != "" {
				locks[id] = *l
				if nextEnd.IsZero() || l.until.Before(nextEnd) {
					nextEnd = l.until
				}
			}
		}
	}
	watching := map[string]int{}
	for id, n := range rawWatching {
		if n > 0 {
			if it := s.items[id]; it != nil && it.Deleted == nil && s.roleLocked(u, it.Project) != "" {
				watching[id] = n
			}
		}
	}
	todos := make([]Todo, 0, len(s.todos))
	for _, t := range s.todos {
		if s.roleLocked(u, t.Project) != "" {
			todos = append(todos, *t)
		}
	}
	damaged := []string{}
	if u.Role == owner {
		damaged = s.damaged()
	}
	myRoles, projectRoles := s.viewRolesLocked(u)
	peopleURL := s.peopleURL
	s.mu.Unlock()

	all := map[string]any{
		"items":        items,
		"prefs":        prefs,
		"me":           u,
		"version":      version,
		"locks":        locks,
		"todos":        todos,
		"damaged":      damaged,
		"myRoles":      myRoles,
		"projectRoles": projectRoles,
	}
	if len(watching) > 0 {
		all["watching"] = watching
	}
	if peopleURL != "" {
		all["peopleUrl"] = peopleURL
	}
	b, _ := json.Marshal(all)
	sum := sha256.Sum256(b)
	stamp = hex.EncodeToString(sum[:8])
	all["stamp"] = stamp
	body, _ = json.Marshal(all)

	s.mu.Lock()
	if s.libSeq == seq {
		if s.libCache == nil || len(s.libCache) > 64 {
			s.libCache = map[Who]libView{}
		}
		s.libCache[u] = libView{seq: seq, nextLockEnd: nextEnd, stamp: stamp, body: body}
	}
	s.mu.Unlock()
	return stamp, body, have != "" && have == stamp
}

// pref returns every preference, after changing one if name is given.
func (s *Store) pref(name string, v json.RawMessage) (map[string]json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if name != "" {
		if !prefRe.MatchString(name) || len(v) > 64<<10 || !json.Valid(v) || len(s.prefs) > 50 {
			return nil, bad("not a preference")
		}
		n := maps.Clone(s.prefs)
		n[name] = v
		if err := writeJSONFile(filepath.Join(s.dir, "prefs.json"), n); err != nil {
			return nil, err
		}
		s.prefs = n
		s.bump()
	}
	return s.prefs, nil // replaced on every change, never written to
}
