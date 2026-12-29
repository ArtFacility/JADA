package main

import (
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The to-do list: art that a game still needs, written down by people or asked for by agents. Agents may read it and add to
// it (agents.go); only people change or delete entries.

// Todo is one entry. Status: open, doing, look (ready to look at), done, withdrawn.
type Todo struct {
	ID       string    `json:"id"`
	Ref      string    `json:"ref,omitempty"`
	Owner    string    `json:"owner,omitempty"`
	Project  string    `json:"project"`
	Kind     string    `json:"kind"`
	Name     string    `json:"name"`
	Note     string    `json:"note"`
	Priority int       `json:"priority"` // -1, 0, 1
	W        int       `json:"w"`        // the wanted size; 0 if it does not matter
	H        int       `json:"h"`
	Palette  string    `json:"palette"` // the id of a shared palette
	Frames   []string  `json:"frames"`  // names of the pictures that are wanted, such as front, side and back
	Refs     []string  `json:"refs"`    // pictures to go by
	Items    []string  `json:"items"`   // the drawings that answer it
	Person   string    `json:"person"`
	PersonID string    `json:"personId,omitempty"`
	Status   string    `json:"status"`
	Reply    string    `json:"reply"`
	Reason   string    `json:"reason,omitempty"`
	From     string    `json:"from,omitempty"` // the agent that asked
	Created  time.Time `json:"created"`
	Updated  time.Time `json:"updated"`
}

// TodoChange holds what is to be different. Nil fields stay as they are.
type TodoChange struct {
	Project, Kind, Name, Note, Palette, Person, PersonID, Status, Reply *string
	Ref, Reason, Action                                       *string
	Priority, W, H                                            *int
	Frames, Refs, Items                                       *[]string
	from, owner                                               string // set by the server only
}

var (
	todoKinds  = []string{"drawing", "texture", "height", "animation", "pixel", "ui", "other"}
	todoStates = []string{"open", "doing", "look", "done", "withdrawn"}
	frameRe    = regexp.MustCompile(`^[\pL\pN][\pL\pN _.-]{0,59}$`)
)

const maxTodos = 5000

func (s *Store) keepTodos(l []*Todo) error {
	if err := writeJSONFile(filepath.Join(s.dir, "todos.json"), l); err != nil {
		return err
	}
	s.todos = l
	s.bump()
	return nil
}

// fill puts the changes into an entry and checks them. The store is locked.
func (s *Store) fill(t *Todo, c TodoChange) error {
	text := func(to *string, from *string, most int) {
		if from != nil {
			*to = clean(*from, most)
		}
	}
	text(&t.Name, c.Name, 120)
	text(&t.Project, c.Project, 80)
	text(&t.Note, c.Note, 4000)
	text(&t.Person, c.Person, 80)
	if c.PersonID != nil {
		if *c.PersonID != "" && !userIDRe.MatchString(*c.PersonID) {
			return bad("bad person id")
		}
		t.PersonID = *c.PersonID
	}
	text(&t.Reply, c.Reply, 2000)
	if t.Name == "" {
		return bad("the entry needs a name")
	}
	if c.Kind != nil {
		if !slices.Contains(todoKinds, *c.Kind) {
			return bad("the kind is one of %s", strings.Join(todoKinds, ", "))
		}
		t.Kind = *c.Kind
	}
	if c.Status != nil {
		if !slices.Contains(todoStates, *c.Status) {
			return bad("the status is one of %s", strings.Join(todoStates, ", "))
		}
		t.Status = *c.Status
	}
	if c.Priority != nil {
		t.Priority = max(-1, min(1, *c.Priority))
	}
	for _, x := range []struct{ to, from *int }{{&t.W, c.W}, {&t.H, c.H}} {
		if x.from == nil {
			continue
		}
		if *x.from < 0 || *x.from > maxSide {
			return bad("a size is from 1 to %d", maxSide)
		}
		*x.to = *x.from
	}
	if c.Palette != nil {
		if p := s.items[*c.Palette]; *c.Palette != "" && (p == nil || p.Kind != "palette") {
			return bad("there is no such palette")
		}
		t.Palette = *c.Palette
	}
	if c.Frames != nil {
		l := []string{}
		for _, f := range *c.Frames {
			f = clean(f, 60)
			if !frameRe.MatchString(f) {
				return bad("a picture's name starts with a letter or digit, and may have spaces, dots and dashes: %.60q", f)
			}
			if !slices.Contains(l, f) {
				l = append(l, f)
			}
		}
		if len(l) > 200 {
			return bad("at most 200 pictures for one entry")
		}
		t.Frames = l
	}
	links := func(to *[]string, from *[]string, kinds ...string) error {
		if from == nil {
			return nil
		}
		l := []string{}
		for _, id := range *from {
			if it := s.items[id]; !slices.Contains(*to, id) && (it == nil || !slices.Contains(kinds, it.Kind)) {
				return bad("there is no such %s: %.40q", kinds[0], id)
			}
			if !slices.Contains(l, id) {
				l = append(l, id)
			}
		}
		if len(l) > 100 {
			return bad("at most 100 links for one entry")
		}
		*to = l
		return nil
	}
	if err := links(&t.Items, c.Items, "drawing"); err != nil {
		return err
	}
	return links(&t.Refs, c.Refs, "reference", "drawing")
}

// addTodos adds all of them or none.
func (s *Store) addTodos(l []TodoChange) ([]Todo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(l) == 0 || len(l) > 500 {
		return nil, bad("from 1 to 500 entries at a time")
	}
	all, out, changed := slices.Clone(s.todos), []Todo{}, false
	for i, c := range l {
		ref := ""
		if c.Ref != nil && *c.Ref != "" {
			ref = clean(*c.Ref, 200)
			if ref == "" {
				return nil, bad("empty reference")
			}
			idx := slices.IndexFunc(all, func(t *Todo) bool { return t.Ref == ref })
			if idx >= 0 {
				if all[idx].Owner != c.owner {
					return nil, forbid("another caller owns reference %q", ref)
				}
				out = append(out, *all[idx])
				continue
			}
		}
		if len(all) >= maxTodos {
			return nil, bad("the to-do list is full. Delete some finished entries first")
		}
		ownerIfRef := ""
		if ref != "" {
			ownerIfRef = c.owner
		}
		now := s.now().UTC()
		t := &Todo{ID: newID(), Ref: ref, Owner: ownerIfRef, Kind: "drawing", Status: "open", Frames: []string{}, Refs: []string{}, Items: []string{}, From: clean(c.from, 60), Created: now, Updated: now}
		if err := s.fill(t, c); err != nil {
			if len(l) > 1 {
				err = bad("entry %d: %s", i+1, strings.TrimPrefix(err.Error(), "bad request: "))
			}
			return nil, err
		}
		all, out, changed = append(all, t), append(out, *t), true
	}
	if !changed {
		return out, nil
	}
	return out, s.keepTodos(all)
}

func (s *Store) changeTodo(id string, c TodoChange) (Todo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.IndexFunc(s.todos, func(t *Todo) bool { return t.ID == id })
	if i < 0 {
		return Todo{}, errNotFound
	}
	n := *s.todos[i]
	if err := s.fill(&n, c); err != nil {
		return n, err
	}
	if c.Items != nil && c.Status == nil && len(n.Items) > 0 && (n.Status == "open" || n.Status == "doing") { // linking a drawing says how far it is
		n.Status = "doing"
		if s.allReady(n.Items) {
			n.Status = "look"
		}
	}
	if n.Status == "look" || n.Status == "done" {
		n.Reason = ""
	}
	n.Updated = s.now().UTC()
	l := slices.Clone(s.todos)
	l[i] = &n
	return n, s.keepTodos(l)
}

func (s *Store) resolveTodoLinks(c *TodoChange, project string) error {
	var err error
	if c.Palette != nil && *c.Palette != "" {
		var p Item
		if p, err = s.named(*c.Palette, project, "palette"); err == nil {
			c.Palette = &p.ID
		}
	}
	if err == nil && c.Refs != nil {
		ids := []string{}
		for _, n := range *c.Refs {
			var p Item
			if p, err = s.named(n, project, "reference", "drawing"); err != nil {
				break
			}
			ids = append(ids, p.ID)
		}
		c.Refs = &ids
	}
	return err
}

func (s *Store) todoProject(id, ref string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	ref = clean(ref, 200)
	for _, t := range s.todos {
		if (id != "" && t.ID == id) || (id == "" && ref != "" && t.Ref == ref) {
			return t.Project
		}
	}
	return ""
}

func (s *Store) agentChangeTodo(caller, id, ref string, c TodoChange) (Todo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ref = clean(ref, 200)
	i := slices.IndexFunc(s.todos, func(t *Todo) bool {
		return (id != "" && t.ID == id) || (id == "" && ref != "" && t.Ref == ref)
	})
	if i < 0 {
		return Todo{}, errNotFound
	}
	t := s.todos[i]
	if t.Ref == "" {
		return Todo{}, forbid("only entries with a reference may be changed by an app")
	}
	if t.Owner != caller {
		return Todo{}, forbid("this entry belongs to another caller")
	}
	n := *t
	if err := s.fill(&n, TodoChange{
		Name:     c.Name,
		Note:     c.Note,
		Priority: c.Priority,
		Kind:     c.Kind,
		W:        c.W,
		H:        c.H,
		Palette:  c.Palette,
		Frames:   c.Frames,
		Refs:     c.Refs,
	}); err != nil {
		return n, err
	}
	act := ""
	if c.Action != nil && *c.Action != "" {
		act = strings.ToLower(strings.TrimSpace(*c.Action))
	} else if c.Status != nil && *c.Status != "" {
		switch *c.Status {
		case "doing":
			act = "reopen"
		case "done":
			act = "accept"
		case "withdrawn":
			act = "withdraw"
		default:
			return n, bad("apps may only reopen, accept, or withdraw their own entries")
		}
	}
	switch act {
	case "":
		if c.Reason != nil {
			n.Reason = clean(*c.Reason, 2000)
		}
	case "reopen":
		if n.Status == "open" {
			return n, bad("only finished or in-progress entries can be reopened")
		}
		if n.Status == "withdrawn" && len(n.Items) == 0 {
			n.Status = "open"
		} else {
			n.Status = "doing"
		}
		if c.Reason != nil {
			n.Reason = clean(*c.Reason, 2000)
		}
	case "accept":
		if n.Status != "look" && n.Status != "done" {
			return n, bad("only an entry that is ready to look at can be accepted")
		}
		n.Status, n.Reason = "done", ""
	case "withdraw":
		n.Status = "withdrawn"
		if c.Reason != nil {
			n.Reason = clean(*c.Reason, 2000)
		}
	default:
		return n, bad("unknown action %q", act)
	}
	n.Updated = s.now().UTC()
	l := slices.Clone(s.todos)
	l[i] = &n
	return n, s.keepTodos(l)
}

// allReady leaves out drawings that are deleted, as long as one is there.
func (s *Store) allReady(ids []string) bool {
	n := 0
	for _, id := range ids {
		if it := s.items[id]; it != nil && it.Deleted == nil {
			if it.Ready == nil {
				return false
			}
			n++
		}
	}
	return n > 0
}

func (s *Store) dropTodo(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	l := slices.DeleteFunc(slices.Clone(s.todos), func(t *Todo) bool { return t.ID == id })
	if len(l) == len(s.todos) {
		return errNotFound
	}
	return s.keepTodos(l)
}

func (s *Store) todoList(project string) []Todo {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Todo{}
	for _, t := range s.todos {
		if project == "" || sameName(t.Project, project) {
			out = append(out, *t)
		}
	}
	return out
}

// answered moves entries on whose drawings are all ready now. The store is locked.
func (s *Store) answered(id string) error {
	l, any := slices.Clone(s.todos), false
	for i, t := range l {
		if !slices.Contains(t.Items, id) || t.Status != "open" && t.Status != "doing" {
			continue
		}
		if !s.allReady(t.Items) {
			continue
		}
		n := *t
		n.Status, n.Reason, n.Updated, any = "look", "", s.now().UTC(), true
		l[i] = &n
	}
	if !any {
		return nil
	}
	return s.keepTodos(l)
}

func (x *site) todoRoutes(m *http.ServeMux, in func(func(http.ResponseWriter, *http.Request, Who)) http.HandlerFunc) {
	s := x.store
	m.HandleFunc("POST /api/todos", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		var c TodoChange
		if !body(w, r, 1<<17, &c) {
			return
		}
		proj := ""
		if c.Project != nil {
			proj = clean(*c.Project, 80)
		}
		if roleRank(s.roleFor(u, proj)) < roleRank(editor) {
			fail(w, forbid("you may look at this, not change it"))
			return
		}
		l, err := s.addTodos([]TodoChange{c})
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 201, l[0])
	}))
	m.HandleFunc("PUT /api/todos/{id}", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		var c TodoChange
		if !body(w, r, 1<<17, &c) {
			return
		}
		id := r.PathValue("id")
		s.mu.Lock()
		i := slices.IndexFunc(s.todos, func(t *Todo) bool { return t.ID == id })
		proj := ""
		if i >= 0 {
			proj = s.todos[i].Project
		}
		s.mu.Unlock()
		if i < 0 {
			fail(w, errNotFound)
			return
		}
		if err := x.checkProject(u, proj, editor); err != nil {
			fail(w, err)
			return
		}
		if c.Project != nil && roleRank(s.roleFor(u, clean(*c.Project, 80))) < roleRank(editor) {
			fail(w, forbid("you may look at this, not change it"))
			return
		}
		t, err := s.changeTodo(id, c)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, t)
	}))
	m.HandleFunc("DELETE /api/todos/{id}", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		id := r.PathValue("id")
		s.mu.Lock()
		i := slices.IndexFunc(s.todos, func(t *Todo) bool { return t.ID == id })
		proj := ""
		if i >= 0 {
			proj = s.todos[i].Project
		}
		s.mu.Unlock()
		if i < 0 {
			fail(w, errNotFound)
			return
		}
		if err := x.checkProject(u, proj, editor); err != nil {
			fail(w, err)
			return
		}
		if err := s.dropTodo(id); err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"gone": id})
	}))
}
