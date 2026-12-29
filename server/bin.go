package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"time"
)

// damaged names everything that could not be read, for the page to say so.
func (s *Store) damaged() []string {
	out := append([]string{}, s.broken...)
	l, _ := filepath.Glob(filepath.Join(s.dir, "*.json"+aside+"*"))
	for _, p := range l {
		out = append(out, filepath.Base(p))
	}
	return out
}

// room sets bytes aside before something is written; give returns what was not used or is gone.
func (s *Store) room(n int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.roomLocked(n)
}

// roomLocked sets bytes aside with s.mu already held.
func (s *Store) roomLocked(n int64) error {
	if s.used+n > maxTotal {
		return errFull
	}
	s.used += n
	return nil
}

// recount measures the disk again, because small files such as versions and pictures are not counted one by one.
func (s *Store) recount() {
	n := measure(s.dir)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.used = n
}

func (s *Store) give(n int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.used -= n
}

// discard removes an item that could not be finished being made.
func (s *Store) discard(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.remove(id); err != nil {
		log.Printf("discard %s: %v", id, err)
	}
}

func (s *Store) remove(id string) error {
	n := measure(s.path(id))
	err := os.RemoveAll(s.path(id))
	if err == nil {
		delete(s.items, id)
		if _, ok := s.locks[id]; ok {
			delete(s.locks, id)
			s.saveLocks()
		}
		s.used -= n
		s.bump()
	}
	return err
}

// erase deletes something in the bin for good.
func (s *Store) erase(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil {
		return errNotFound
	}
	if it.Deleted == nil {
		return bad("only what is in the bin can be deleted for good")
	}
	if it.Kind == "palette" && s.palettesInUse()[id] {
		return bad("%q stays, because drawings still use its colours", it.Name)
	}
	return s.remove(id)
}

// bin moves an item to the bin, or back out of it.
func (s *Store) bin(id string, in bool, u Who, tab string) (Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil {
		return Item{}, errNotFound
	}
	if in {
		if err := s.mayTouch(it, u, tab); err != nil {
			return *it, err
		}
	}
	n := *it
	n.Deleted = nil
	if in {
		t := s.now().UTC()
		n.Deleted = &t
	}
	if err := writeJSONFile(s.path(id, "item.json"), n); err != nil {
		return n, err
	}
	*it = n
	if in {
		if l := s.locks[id]; l != nil {
			l.tab = ""
			s.saveLocks()
		}
	}
	s.bump()
	return n, nil
}

// sweepIfDue runs sweep at most once a minute on library polls.
func (s *Store) sweepIfDue() {
	s.mu.Lock()
	now := s.now()
	due := s.lastSweep.IsZero() || now.Sub(s.lastSweep) >= time.Minute
	if due {
		s.lastSweep = now
	}
	s.mu.Unlock()
	if due {
		s.sweep()
	}
}

// sweep removes what has been in the bin for longer than binDays.
// A palette stays as long as a drawing uses it.
func (s *Store) sweep() {
	s.mu.Lock()
	defer s.mu.Unlock()
	var used map[string]bool
	for id, it := range s.items {
		if it.Deleted == nil || s.now().Sub(*it.Deleted) <= binDays*24*time.Hour {
			continue
		}
		if it.Kind == "palette" {
			if used == nil {
				used = s.palettesInUse()
			}
			if used[id] || len(s.broken) > 0 { // a drawing that can't be read may use it
				continue
			}
		}
		if err := s.remove(id); err != nil {
			log.Printf("sweep %s: %v", id, err)
		}
	}
}

// palettesInUse names the shared palettes that any drawing uses, the ones in the bin and older versions included.
func (s *Store) palettesInUse() map[string]bool {
	m := map[string]bool{}
	for id, it := range s.items {
		if it.Kind != "drawing" {
			continue
		}
		for _, f := range s.docs(id) {
			var d Drawing
			if b, err := os.ReadFile(f); err == nil && json.Unmarshal(b, &d) == nil {
				for _, p := range d.palettes() {
					m[p] = true
				}
			}
		}
	}
	return m
}
