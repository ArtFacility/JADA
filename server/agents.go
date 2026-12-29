package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Routes for programs on this machine; tools/jada is the script that uses them. The site in front passes on /api/ only.
// Anybody here may read what is finished. Handing something in needs the token whose checksum lies beside the program,
// because every program on the machine can reach this port. There is no route that changes or deletes what is there.

var callerRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,39}$`)

func parseTokens(b []byte) map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if sumRe.MatchString(line) {
			out["agent"] = line
			continue
		}
		var caller, sum string
		if k, v, ok := strings.Cut(line, ":"); ok {
			caller, sum = strings.TrimSpace(k), strings.TrimSpace(v)
		} else if f := strings.Fields(line); len(f) == 2 {
			caller, sum = f[0], f[1]
		}
		if callerRe.MatchString(caller) && sumRe.MatchString(sum) {
			out[caller] = sum
		}
	}
	return out
}

func loadTokens(file string) (map[string]string, time.Time) {
	if file == "" {
		return nil, time.Time{}
	}
	st, err := os.Stat(file)
	if err != nil {
		return nil, time.Time{}
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, time.Time{}
	}
	return parseTokens(b), st.ModTime()
}

func (x *site) activeTokens() map[string]string {
	x.tokenMu.Lock()
	defer x.tokenMu.Unlock()
	if x.tokenFile != "" {
		if st, err := os.Stat(x.tokenFile); err != nil {
			x.tokens = nil
			x.tokenMod = time.Time{}
		} else if !st.ModTime().Equal(x.tokenMod) {
			if b, err := os.ReadFile(x.tokenFile); err == nil {
				x.tokens = parseTokens(b)
				x.tokenMod = st.ModTime()
			}
		}
	}
	if len(x.tokens) == 0 && x.token == "" {
		return nil
	}
	out := make(map[string]string, len(x.tokens)+1)
	for k, v := range x.tokens {
		out[k] = v
	}
	if x.token != "" {
		if _, ok := out["agent"]; !ok {
			out["agent"] = x.token
		}
	}
	return out
}

func (x *site) trusted(f func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokens := x.activeTokens()
		if len(tokens) == 0 {
			reply(w, 403, msg{"error": "handing things in is not set up on this server"})
			return
		}
		t, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		h := sha256.Sum256([]byte(strings.TrimSpace(t)))
		sum := hex.EncodeToString(h[:])
		matched := ""
		for caller, want := range tokens {
			if subtle.ConstantTimeCompare([]byte(sum), []byte(want)) == 1 {
				matched = caller
			}
		}
		if !ok || matched == "" {
			reply(w, 401, msg{"error": "handing something in needs the token for agents"})
			return
		}
		f(w, r, matched)
	}
}

// Seen is an item as agents see it.
type Seen struct {
	Item
	Finished bool     `json:"finished"`
	Stamp    string   `json:"stamp,omitempty"`
	Frames   []string `json:"frames,omitempty"` // the names of the pictures one gets
}

func (s *Store) readyStamp(it Item, d *Drawing, readyDoc []byte) string {
	h := sha256.New()
	fmt.Fprintf(h, "v%d\x00%s\x00", outVer, it.Name)
	h.Write(readyDoc)
	s.mu.Lock()
	for _, p := range d.palettes() {
		if pi := s.items[p]; pi != nil {
			fmt.Fprintf(h, "\x00%s:%d", p, pi.DocRev)
		}
	}
	s.mu.Unlock()
	return hex.EncodeToString(h.Sum(nil)[:8])
}

func (x *site) localAgent(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Forwarded") != "" {
			http.NotFound(w, r)
			return
		}
		if (x.ident.mode == "accounts" || x.ident.mode == "local") && !loopbackHost(r.RemoteAddr) {
			http.NotFound(w, r)
			return
		}
		next(w, r)
	}
}

func (x *site) agentRoutes(m *http.ServeMux) {
	s := x.store
	m.HandleFunc("GET /agent/list", x.localAgent(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		l := s.list(func(it *Item) bool {
			if it.Deleted != nil {
				return false
			}
			if p := q.Get("project"); p != "" && !sameName(p, it.Project) {
				return false
			}
			if k := q.Get("kind"); k != "" && k != it.Kind {
				return false
			}
			for _, t := range q["tag"] {
				if !slices.Contains(it.Tags, strings.ToLower(t)) {
					return false
				}
			}
			n := strings.ToLower(q.Get("q"))
			return n == "" || strings.Contains(strings.ToLower(it.Name), n) || it.ID == n
		})
		out := []Seen{}
		for _, it := range l {
			v := Seen{Item: it, Finished: it.Ready != nil}
			if v.Finished {
				if b, err := s.drawingFile(it.ID, "ready"); err == nil {
					if d, err := readDrawing(b); err == nil {
						v.Stamp = s.readyStamp(it, d, b)
						paint, high := d.files(it.Name, "", s.source(it.ID))
						for _, o := range append(paint, high...) {
							v.Frames = append(v.Frames, o.Name)
						}
					}
				}
			}
			out = append(out, v)
		}
		reply(w, 200, out)
	}))
	m.HandleFunc("GET /agent/pull/{what...}", x.localAgent(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		it, err := s.named(r.PathValue("what"), q.Get("project"), "drawing", "reference")
		if err == nil {
			err = s.pull(w, it, q.Get("variant"), q.Get("sheet") != "")
		}
		if err != nil {
			fail(w, err)
		}
	}))
	m.HandleFunc("GET /agent/palette/{what...}", x.localAgent(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		it, err := s.named(r.PathValue("what"), q.Get("project"), "palette", "drawing")
		if err != nil {
			fail(w, err)
			return
		}
		l, err := s.colourList(it, q.Get("variant"))
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, l)
	}))
	m.HandleFunc("GET /agent/todos", x.localAgent(func(w http.ResponseWriter, r *http.Request) {
		type link struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			Ready bool   `json:"ready"`
		}
		out := []any{}
		for _, t := range s.todoList(r.URL.Query().Get("project")) {
			l := []link{}
			for _, id := range t.Items {
				if it, err := s.item(id); err == nil && it.Deleted == nil {
					l = append(l, link{id, strings.TrimPrefix(it.Project+"/"+it.Name, "/"), it.Ready != nil})
				}
			}
			out = append(out, struct {
				Todo
				Drawings []link `json:"drawings"`
			}{t, l})
		}
		reply(w, 200, out)
	}))
	m.HandleFunc("POST /agent/todos", x.localAgent(x.trusted(func(w http.ResponseWriter, r *http.Request, caller string) {
		var a struct {
			From string
			List []TodoChange
		}
		if !body(w, r, 4<<20, &a) {
			return
		}
		from := clean(a.From, 60)
		if from == "" {
			from = caller
		}
		for i, c := range a.List {
			c.from, c.owner, c.Status, c.Action, c.Reason, c.Reply, c.Person, c.PersonID, c.Items = from, caller, nil, nil, nil, nil, nil, nil, nil
			project := ""
			if c.Project != nil {
				project = *c.Project
			}
			if err := s.resolveTodoLinks(&c, project); err != nil {
				fail(w, bad("entry %d: %s", i+1, strings.TrimPrefix(err.Error(), "bad request: ")))
				return
			}
			a.List[i] = c
		}
		l, err := s.addTodos(a.List)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 201, l)
	})))
	updateTodo := x.localAgent(x.trusted(func(w http.ResponseWriter, r *http.Request, caller string) {
		var c TodoChange
		if !body(w, r, 1<<17, &c) {
			return
		}
		id := r.PathValue("id")
		ref := ""
		if c.Ref != nil {
			ref = *c.Ref
		}
		if id == "" && ref == "" {
			fail(w, bad("give an id or ref"))
			return
		}
		if err := s.resolveTodoLinks(&c, s.todoProject(id, ref)); err != nil {
			fail(w, err)
			return
		}
		t, err := s.agentChangeTodo(caller, id, ref, c)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, t)
	}))
	m.HandleFunc("PUT /agent/todos/{id}", updateTodo)
	m.HandleFunc("PUT /agent/todos", updateTodo)
	m.HandleFunc("POST /agent/push", x.localAgent(x.trusted(func(w http.ResponseWriter, r *http.Request, caller string) {
		q := r.URL.Query()
		b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxFile))
		if err != nil {
			fail(w, bad("a picture can have %d MB at most", maxFile>>20))
			return
		}
		from := q.Get("from")
		if from == "" && caller != "agent" {
			from = caller
		}
		p, err := s.push(Push{q.Get("name"), q.Get("project"), q.Get("as"), q.Get("palette"), q.Get("version-of"), q.Get("frame"), q.Get("note"), from}, b)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 201, p)
	})))
	m.HandleFunc("GET /agent/backup", x.localAgent(func(w http.ResponseWriter, r *http.Request) { backup(w, s) }))
}
