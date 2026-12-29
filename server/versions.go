package main

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Older versions: the document as it was before a stretch of work, at most every versionEvery, in versions/<milliseconds>.json.
const (
	versionEvery = 10 * time.Minute
	versionsKept = 20
)

func (s *Store) versions(id string) []int64 {
	es, _ := os.ReadDir(s.path(id, "versions"))
	out := []int64{}
	for _, e := range es {
		if t, err := strconv.ParseInt(strings.TrimSuffix(e.Name(), ".json"), 10, 64); err == nil {
			out = append(out, t)
		}
	}
	slices.Sort(out)
	return out
}

func (s *Store) versionPath(id string, at int64) string {
	return s.path(id, "versions", strconv.FormatInt(at, 10)+".json")
}

// keepVersion copies the stored document aside before it is replaced. The time is when it was last changed.
func (s *Store) keepVersion(it *Item, always bool) error {
	old := s.versions(it.ID)
	at := it.Updated.UnixMilli()
	if slices.Contains(old, at) || !always && len(old) > 0 && s.now().UnixMilli()-s.keptAt[it.ID] < versionEvery.Milliseconds() {
		return nil
	}
	b, err := os.ReadFile(s.path(it.ID, "doc.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil // nothing was saved yet
	}
	if err != nil {
		return err
	}
	if err := s.roomLocked(int64(len(b))); err != nil {
		return err
	}
	if err = os.MkdirAll(s.path(it.ID, "versions"), 0o750); err == nil {
		err = writeFile(s.versionPath(it.ID, at), b)
	}
	if err != nil {
		s.used -= int64(len(b))
		return err
	}
	s.keptAt[it.ID] = s.now().UnixMilli()
	for len(old) >= versionsKept {
		p := s.versionPath(it.ID, old[0])
		var sz int64
		if st, err := os.Stat(p); err == nil {
			sz = st.Size()
		}
		if os.Remove(p) == nil {
			s.used -= sz
		}
		old = old[1:]
	}
	return nil
}

// keepNow puts the document as it is now among the older versions.
func (s *Store) keepNow(id string, u Who, tab string) (Item, []int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil {
		return Item{}, nil, errNotFound
	}
	if err := s.mayTouch(it, u, tab); err != nil {
		return *it, nil, err
	}
	err := s.keepVersion(it, true)
	return *it, s.versions(id), err
}

func (s *Store) version(id string, at int64) (json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items[id] == nil || !slices.Contains(s.versions(id), at) {
		return nil, errNotFound
	}
	b, err := os.ReadFile(s.versionPath(id, at))
	if err == nil && !json.Valid(b) {
		err = bad("this version is damaged. Try another one")
	}
	return b, err
}

// renameProject moves everything of a project, the bin included, to another name. The revisions stay,
// so a drawing that is open somewhere can still be saved.
func (s *Store) renameProject(u Who, from, to string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	from, to = clean(from, 80), clean(to, 80)
	if s.roleLocked(u, from) != owner {
		return 0, forbid("only the project owner can rename %q", from)
	}
	if from == "" || to == "" {
		return 0, bad("a project needs a name")
	}
	if from != to && u.Role != owner {
		if s.roles[to] != nil && s.roleLocked(u, to) != owner {
			return 0, forbid("only the project owner can move items into %q", to)
		}
		for _, it := range s.items {
			if it.Project == to && s.roleLocked(u, to) != owner {
				return 0, forbid("only the project owner can move items into %q", to)
			}
		}
	}
	n := 0
	for id, it := range s.items {
		if it.Project != from {
			continue
		}
		c := *it
		c.Project = to
		if err := writeJSONFile(s.path(id, "item.json"), c); err != nil {
			return n, err
		}
		*it = c
		s.bump()
		n++
	}
	if from != to && s.roles[from] != nil {
		next := s.cloneRolesLocked()
		fromGrants := next[from]
		delete(next, from)
		if next[to] == nil {
			next[to] = fromGrants
		} else {
			merged := maps.Clone(next[to])
			for id, g := range fromGrants {
				if _, ok := merged[id]; !ok {
					merged[id] = g
				}
			}
			next[to] = merged
		}
		if err := writeJSONFile(filepath.Join(s.dir, "roles.json"), next); err != nil {
			return n, err
		}
		s.roles = next
		s.bump()
	}
	l, any := slices.Clone(s.todos), false
	for i, t := range l {
		if t.Project == from {
			c := *t
			c.Project, l[i], any = to, &c, true
		}
	}
	if any {
		return n, s.keepTodos(l)
	}
	return n, nil
}
