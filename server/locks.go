package main

import (
	"errors"
	"log"
	"maps"
	"net/http"
	"path/filepath"
	"time"
)

// Lock says which browser tab may change a drawing. It belongs to a tab, not to a person, so that somebody's own second
// tab can't overwrite the first. The tab renews it; without a sign of life it ends.
type Lock struct {
	Who   string    `json:"who"`
	Name  string    `json:"name"`
	Since time.Time `json:"since"`
	tab   string
	until time.Time
	ended map[string]time.Time // tabs whose lock somebody ended: they must ask again, a renewal is not enough
}

type savedLock struct {
	Who   string               `json:"who"`
	Name  string               `json:"name"`
	Tab   string               `json:"tab"`
	Since time.Time            `json:"since"`
	Until time.Time            `json:"until"`
	Ended map[string]time.Time `json:"ended,omitempty"`
}

var lockFor = 2 * time.Minute // the browser tests make it shorter

var errLocked = errors.New("somebody else is drawing on this")

func pruneEnded(l *Lock, now time.Time) {
	keep := max(2*lockFor, 5*time.Minute)
	for tab, at := range l.ended {
		if now.Sub(at) > keep {
			delete(l.ended, tab)
		}
	}
}

func locksEqual(saved, cur map[string]savedLock, now time.Time) bool {
	if len(saved) != len(cur) {
		return false
	}
	for id, c := range cur {
		p, ok := saved[id]
		if !ok {
			return false
		}
		pTab := p.Tab
		if pTab != "" && !now.Before(p.Until) {
			pTab = ""
		}
		if p.Who != c.Who || pTab != c.Tab || !maps.EqualFunc(p.Ended, c.Ended, time.Time.Equal) {
			return false
		}
	}
	return true
}

// saveLocks writes active locks and recent ended tabs to locks.json when holder, tab, or ended changes.
// s.mu is held.
func (s *Store) saveLocks() {
	now := s.now()
	out := map[string]savedLock{}
	for id, l := range s.locks {
		pruneEnded(l, now)
		tab := l.tab
		if tab != "" && !now.Before(l.until) {
			tab = ""
		}
		if tab == "" && len(l.ended) == 0 {
			continue
		}
		sl := savedLock{
			Who:   l.Who,
			Name:  l.Name,
			Tab:   tab,
			Since: l.Since,
			Until: l.until,
		}
		if len(l.ended) > 0 {
			sl.Ended = maps.Clone(l.ended)
		}
		out[id] = sl
	}
	if locksEqual(s.locksSaved, out, now) {
		return
	}
	if err := writeJSONFile(filepath.Join(s.dir, "locks.json"), out); err != nil {
		log.Printf("save locks: %v", err)
		return
	}
	s.locksSaved = out
}

func (s *Store) loadLocks() error {
	var raw map[string]savedLock
	if err := readOr(filepath.Join(s.dir, "locks.json"), &raw); err != nil {
		return err
	}
	now := s.now()
	for id, sl := range raw {
		l := &Lock{
			Who:   sl.Who,
			Name:  sl.Name,
			Since: sl.Since,
			tab:   sl.Tab,
			until: sl.Until,
			ended: sl.Ended,
		}
		if l.ended == nil {
			l.ended = map[string]time.Time{}
		}
		if l.tab != "" && !now.Before(l.until) {
			l.tab = ""
		}
		pruneEnded(l, now)
		if l.tab == "" && len(l.ended) == 0 {
			continue
		}
		s.locks[id] = l
	}
	s.locksSaved = raw
	return nil
}

func (s *Store) lockOf(id string) *Lock {
	if l := s.locks[id]; l != nil && l.tab != "" && s.now().Before(l.until) {
		return l
	}
	return nil
}

func (s *Store) lockTab(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if l := s.lockOf(id); l != nil {
		return l.tab
	}
	return ""
}

func (s *Store) unlockUser(userID string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var ids []string
	for id := range s.locks {
		if l := s.lockOf(id); l != nil && l.Who == userID {
			l.tab = ""
			ids = append(ids, id)
		}
	}
	if len(ids) > 0 {
		s.bump()
		s.saveLocks()
	}
	return ids
}

// mayTouch checks whether u in tab may change an item's metadata or state without taking a drawing lock.
// s.mu is held.
func (s *Store) mayTouch(it *Item, u Who, tab string) error {
	if it.Kind == "drawing" {
		if l := s.lockOf(it.ID); l != nil && (l.Who != u.ID || (tab != "" && l.tab != tab)) {
			return errLocked
		}
	}
	return nil
}

// hold takes or renews the lock for a tab. s.mu is held.
func (s *Store) hold(it *Item, u Who, tab string) error {
	if !idRe.MatchString(tab) {
		return bad("which tab is asking?")
	}
	now := s.now()
	l := s.locks[it.ID]
	if l == nil {
		l = &Lock{ended: map[string]time.Time{}}
		s.locks[it.ID] = l
	}
	pruneEnded(l, now)
	if !l.ended[tab].IsZero() {
		s.saveLocks()
		return errLocked
	}
	if cur := s.lockOf(it.ID); cur != nil && l.tab != tab {
		s.saveLocks()
		return errLocked
	}
	cur := s.lockOf(it.ID)
	changed := cur == nil || l.tab != tab || cur.Who != u.ID || cur.Name != u.Name
	if cur == nil || l.tab != tab {
		l.Since = now.UTC()
	}
	l.tab, l.Who, l.Name, l.until = tab, u.ID, u.Name, now.Add(lockFor)
	if changed {
		s.bump()
	}
	s.saveLocks()
	return nil
}

// lock is the tab's question on opening a drawing and every 20 seconds after. before: the same tab as it was called before a
// reload. fresh: the person asked for it, so an ended lock may be taken again.
func (s *Store) lock(id string, u Who, tab, before string, fresh bool) (Item, *Lock, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[id]
	if it == nil || it.Deleted != nil || it.Kind != "drawing" {
		return Item{}, nil, errNotFound
	}
	if !idRe.MatchString(tab) {
		return *it, s.lockOf(id), bad("which tab is asking?")
	}
	if l := s.locks[id]; l != nil {
		pruneEnded(l, s.now())
		if fresh {
			delete(l.ended, tab)
		}
		if before != "" && l.tab == before {
			l.tab = tab
		}
	}
	err := s.hold(it, u, tab)
	return *it, s.lockOf(id), err
}

// unlock gives a lock back, or ends somebody's: the owner anyone's, everybody else their own from another tab.
func (s *Store) unlock(id string, u Who, tab string, force bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	l := s.lockOf(id)
	if l == nil {
		if cur := s.locks[id]; cur != nil {
			pruneEnded(cur, s.now())
			s.saveLocks()
		}
		return nil
	}
	pruneEnded(l, s.now())
	if l.tab == tab {
		l.tab = ""
		s.bump()
		s.saveLocks()
		return nil
	}
	proj := ""
	if it := s.items[id]; it != nil {
		proj = it.Project
	}
	if !force || (s.roleLocked(u, proj) != owner && l.Who != u.ID) {
		return errLocked
	}
	l.ended[l.tab] = s.now().UTC()
	l.tab = ""
	s.bump()
	s.saveLocks()
	return nil
}

func (s *Store) locked() map[string]Lock {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]Lock{}
	for id := range s.locks {
		if l := s.lockOf(id); l != nil {
			out[id] = *l
		}
	}
	return out
}

// refused answers what the browser must sort out itself: changed elsewhere (409) or locked by somebody (423).
func refused(w http.ResponseWriter, it Item, err error) bool {
	switch {
	case errors.Is(err, errConflict):
		reply(w, 409, msg{"error": err.Error(), "item": it})
	case errors.Is(err, errLocked):
		reply(w, 423, msg{"error": err.Error(), "item": it})
	default:
		return false
	}
	return true
}
