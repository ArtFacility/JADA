// The JADA server: the library of drawings and palettes behind the browser app, and the routes that agents on the same
// machine use. What it listens on is in run.go, who may do what in who.go.
package main

import (
	"archive/tar"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type msg map[string]any

func reply(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	code, m := http.StatusInternalServerError, "the server could not save or read this"
	switch {
	case errors.Is(err, errNotFound):
		code, m = 404, "not found"
	case errors.Is(err, errBad):
		code, m = 400, strings.TrimPrefix(err.Error(), "bad request: ")
	case errors.Is(err, errForbidden):
		code, m = 403, strings.TrimPrefix(err.Error(), "not allowed: ")
	case errors.Is(err, errFull):
		code, m = 507, errFull.Error()
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		code, m = 507, errDisk.Error()
		log.Print(err)
	case errors.Is(err, errDamaged):
		m = errDamaged.Error()
		log.Print(err)
	case errors.Is(err, errNoDoc):
		m = errNoDoc.Error()
		log.Print(err)
	default:
		log.Print(err)
	}
	reply(w, code, msg{"error": m})
}

func body(w http.ResponseWriter, r *http.Request, max int64, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, max)).Decode(v); err != nil {
		reply(w, 400, msg{"error": "unreadable request: " + err.Error()})
		return false
	}
	return true
}

var types = map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}

func serve(w http.ResponseWriter, r *http.Request, s *Store) {
	p, err := s.file(r.PathValue("id"), r.PathValue("name"))
	if err != nil {
		fail(w, err)
		return
	}
	t := types[strings.ToLower(filepath.Ext(p))]
	if t == "" {
		t = "application/octet-stream"
	}
	w.Header().Set("Content-Type", t)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.URL.Query().Has("sum") { // the address names the exact contents
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.ServeFile(w, r, p)
}

type site struct {
	store     *Store
	ident     identity
	live      *liveHub
	token     string // the checksum of what agents must send to hand something in
	tokenMu   sync.Mutex
	tokenFile string
	tokenMod  time.Time
	tokens    map[string]string // caller id -> sha256 hex
}

func (x *site) checkProject(u Who, project, need string) error {
	r := x.store.roleFor(u, project)
	if r == "" {
		return errNotFound
	}
	if roleRank(r) < roleRank(need) {
		return forbid("you may look at this, not change it")
	}
	return nil
}

func (x *site) checkItem(u Who, id, need string) (Item, error) {
	it, err := x.store.item(id)
	if err != nil {
		return Item{}, err
	}
	return it, x.checkProject(u, it.Project, need)
}

func (x *site) handler() http.Handler {
	s := x.store
	if x.live == nil {
		x.live = newLiveHub(func() {
			s.mu.Lock()
			s.bump()
			s.mu.Unlock()
		})
	}
	s.mu.Lock()
	s.watchingFn = x.live.watching
	s.mu.Unlock()
	if x.ident.acc != nil {
		x.ident.acc.onOff = func(id string) {
			x.live.dropUser(id)
			for _, drawID := range s.unlockUser(id) {
				x.live.notifyLock(drawID, nil)
			}
		}
	}
	m := http.NewServeMux()
	// in passes who asks; needProject/needItem check per-project roles.
	in := func(f func(http.ResponseWriter, *http.Request, Who)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			u, ok := x.ident.who(r)
			if !ok {
				if x.ident.mode == "accounts" {
					reply(w, 401, msg{"error": "sign in first"})
				} else {
					reply(w, 401, msg{"error": "the site did not say who is asking. Sign in again"})
				}
				return
			}
			f(w, r, u)
		}
	}
	m.HandleFunc("GET /api/about", func(w http.ResponseWriter, r *http.Request) {
		mode := x.ident.mode
		if mode == "" {
			mode = "labs"
		}
		out := msg{"mode": mode, "version": version}
		if x.ident.acc != nil {
			out["setup"] = x.ident.acc.needsSetup()
			if u, ok := x.ident.who(r); ok {
				out["user"] = msg{"id": u.ID, "name": u.Name, "admin": u.Role == owner}
			}
		}
		reply(w, 200, out)
	})
	if x.ident.acc != nil {
		x.ident.acc.routes(m, in)
	}
	needItem := func(least string, f func(http.ResponseWriter, *http.Request, Who)) http.HandlerFunc {
		return in(func(w http.ResponseWriter, r *http.Request, u Who) {
			if _, err := x.checkItem(u, r.PathValue("id"), least); err != nil {
				fail(w, err)
				return
			}
			f(w, r, u)
		})
	}
	m.HandleFunc("GET /api/library", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		s.sweepIfDue()
		_, b, same := s.libraryView(u, r.URL.Query().Get("have"))
		if same { // asked every two seconds, so say "nothing new" in few bytes
			reply(w, 200, msg{"same": true})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(200)
		_, _ = w.Write(b)
	}))
	m.HandleFunc("POST /api/items", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		var c Change
		if !body(w, r, 40<<20, &c) {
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
		it, err := s.create(c)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 201, it)
	}))
	m.HandleFunc("GET /api/items/{id}", needItem(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		it, doc, err := s.get(r.PathValue("id"))
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"item": it, "doc": doc})
	}))
	m.HandleFunc("PUT /api/items/{id}", needItem(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var c Change
		if !body(w, r, 40<<20, &c) {
			return
		}
		if c.Project != nil {
			if roleRank(s.roleFor(u, clean(*c.Project, 80))) < roleRank(editor) {
				fail(w, forbid("you may look at this, not change it"))
				return
			}
		}
		c.who = u
		it, err := s.save(r.PathValue("id"), c)
		if refused(w, it, err) {
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		if c.Doc != nil && it.Kind == "drawing" {
			x.live.notifySaved(it.ID, it.DocRev, u)
		}
		reply(w, 200, it)
	}))
	x.drawingRoutes(m, needItem)
	x.todoRoutes(m, in)
	move := func(inbin bool) http.HandlerFunc {
		return needItem(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
			it, err := s.bin(r.PathValue("id"), inbin, u, r.URL.Query().Get("tab"))
			if refused(w, it, err) {
				return
			}
			if err != nil {
				fail(w, err)
				return
			}
			reply(w, 200, it)
		})
	}
	m.HandleFunc("DELETE /api/items/{id}", move(true))
	m.HandleFunc("POST /api/items/{id}/restore", move(false))
	m.HandleFunc("DELETE /api/items/{id}/forever", needItem(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		if err := s.erase(r.PathValue("id")); err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"gone": r.PathValue("id")})
	}))
	m.HandleFunc("GET /api/items/{id}/versions", needItem(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		it, err := s.item(r.PathValue("id"))
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, s.versions(it.ID))
	}))
	m.HandleFunc("POST /api/items/{id}/versions", needItem(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct{ Tab string }
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&a); err != nil && !errors.Is(err, io.EOF) {
			reply(w, 400, msg{"error": "unreadable request: " + err.Error()})
			return
		}
		tab := a.Tab
		if tab == "" {
			tab = r.URL.Query().Get("tab")
		}
		it, l, err := s.keepNow(r.PathValue("id"), u, tab)
		if refused(w, it, err) {
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, l)
	}))
	m.HandleFunc("GET /api/items/{id}/versions/{at}", needItem(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		at, _ := strconv.ParseInt(r.PathValue("at"), 10, 64)
		doc, err := s.version(r.PathValue("id"), at)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, doc)
	}))
	m.HandleFunc("POST /api/projects/rename", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct{ From, To string }
		if !body(w, r, 1<<16, &a) {
			return
		}
		n, err := s.renameProject(u, a.From, a.To)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"items": n})
	}))
	m.HandleFunc("POST /api/projects/roles", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		var a struct{ Project, ID, Name, Role string }
		if !body(w, r, 1<<16, &a) {
			return
		}
		grants, err := s.setProjectRole(u, a.Project, a.ID, a.Name, a.Role)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, grants)
	}))
	m.HandleFunc("PUT /api/items/{id}/files/{name}", needItem(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		q := r.URL.Query()
		off, e1 := strconv.ParseInt(q.Get("offset"), 10, 64)
		total, e2 := strconv.ParseInt(q.Get("total"), 10, 64)
		if e1 != nil || e2 != nil {
			fail(w, bad("offset and total are needed"))
			return
		}
		it, err := s.upload(r.PathValue("id"), r.PathValue("name"), q.Get("key"), off, total, http.MaxBytesReader(w, r.Body, 45<<20))
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, it)
	}))
	m.HandleFunc("GET /api/items/{id}/files/{name}", needItem(viewer, func(w http.ResponseWriter, r *http.Request, u Who) { serve(w, r, s) }))
	m.HandleFunc("PUT /api/prefs/{name}", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		name := r.PathValue("name")
		if name == "projects" && u.Role != owner && u.Role != editor {
			fail(w, forbid("only the owner may add projects"))
			return
		}
		if !s.canEditAny(u) {
			fail(w, forbid("you may look at this, not change it"))
			return
		}
		var v json.RawMessage
		if !body(w, r, 1<<17, &v) {
			return
		}
		p, err := s.pref(name, v)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, p)
	}))
	x.agentRoutes(m)
	return http.NewCrossOriginProtection().Handler(m)
}

// backup streams the whole library as a tar. Files are replaced, never changed in place, so each one is whole.
func backup(w http.ResponseWriter, s *Store) {
	w.Header().Set("Content-Type", "application/x-tar")
	t := tar.NewWriter(w)
	err := filepath.WalkDir(s.dir, func(p string, d fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".") {
			return err
		}
		f, err := os.Open(p)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(s.dir, p)
		if err != nil {
			return err
		}
		if err = t.WriteHeader(&tar.Header{Name: filepath.ToSlash(rel), Mode: 0o640, Size: st.Size(), ModTime: st.ModTime()}); err != nil {
			return err
		}
		_, err = io.CopyN(t, f, st.Size())
		return err
	})
	if err == nil {
		err = t.Close()
	}
	if err != nil { // a cut connection tells the reader that the copy is not whole
		log.Print("backup: ", err)
		panic(http.ErrAbortHandler)
	}
}
