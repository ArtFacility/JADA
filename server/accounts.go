package main

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	pbkdf2Rounds = 600_000
	loginDays    = 30
	minPass      = 8
	cookieName   = "jada_login"
	codeLetters  = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
)

type Account struct {
	ID    string    `json:"id"`
	Name  string    `json:"name"`
	Admin bool      `json:"admin"`
	Off   bool      `json:"off,omitempty"`
	Salt  []byte    `json:"salt"`
	Hash  []byte    `json:"hash"`
	Made  time.Time `json:"made"`
}

type Login struct {
	Sum     string    `json:"sum"`
	Account string    `json:"account"`
	Until   time.Time `json:"until"`
}

type Accounts struct {
	mu      sync.Mutex
	file    string
	read    time.Time
	People  []*Account
	Logins  []*Login
	setup   string
	secure  bool
	proxy   bool
	tries   *throttle
	hashing chan struct{}
	onOff   func(id string)
}

type tries struct {
	n float64
	t time.Time
}

type throttle struct {
	mu   sync.Mutex
	most float64
	per  time.Duration
	left map[string]*tries
}

func newThrottle(most int, per time.Duration) *throttle {
	return &throttle{most: float64(most), per: per, left: map[string]*tries{}}
}

func (l *throttle) ok(who string, take bool) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if len(l.left) > 10000 {
		for k, v := range l.left {
			if now.Sub(v.t) > l.per {
				delete(l.left, k)
			}
		}
	}
	v := l.left[who]
	if v == nil {
		v = &tries{l.most, now}
		l.left[who] = v
	}
	v.n = min(l.most, v.n+now.Sub(v.t).Seconds()/l.per.Seconds()*l.most)
	v.t = now
	if v.n < 1 {
		return false
	}
	if take {
		v.n--
	}
	return true
}

func addressOf(r *http.Request, proxy bool) string {
	a, _, _ := net.SplitHostPort(r.RemoteAddr)
	if a == "" {
		a = r.RemoteAddr
	}
	if f := r.Header.Get("X-Forwarded-For"); proxy && f != "" {
		l := strings.Split(f, ",")
		a = strings.TrimSpace(l[len(l)-1])
	}
	if ip := net.ParseIP(a); ip != nil && ip.To4() == nil {
		return ip.Mask(net.CIDRMask(64, 128)).String()
	}
	return a
}

func newCode() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = codeLetters[b[i]%32]
	}
	return string(b)
}

func tidyCode(s string) string {
	s = strings.Map(func(r rune) rune {
		if r == '-' || r == ' ' {
			return -1
		}
		return r
	}, strings.ToUpper(s))
	if len(s) != 8 || strings.Trim(s, codeLetters) != "" {
		return ""
	}
	return s
}

func secretToken() string { return newID() + newID() }

func sumOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func openAccounts(dir string) (*Accounts, error) {
	a := &Accounts{
		file:    filepath.Join(dir, "accounts.json"),
		tries:   newThrottle(10, 5*time.Minute),
		hashing: make(chan struct{}, 2),
		onOff:   func(string) {},
	}
	if err := a.load(); err != nil {
		return nil, err
	}
	if len(a.People) == 0 {
		c := newCode()
		a.setup = c[:4] + "-" + c[4:]
	}
	return a, nil
}

func (a *Accounts) load() error {
	st, err := os.Stat(a.file)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if st.ModTime().Equal(a.read) {
		return nil
	}
	b, err := os.ReadFile(a.file)
	if err != nil {
		return err
	}
	var f struct {
		People []*Account `json:"People"`
		Logins []*Login   `json:"Logins"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		return err
	}
	a.People, a.Logins, a.read = f.People, f.Logins, st.ModTime()
	return nil
}

func (a *Accounts) save() error {
	if err := writeJSONFile(a.file, map[string]any{"People": a.People, "Logins": a.Logins}); err != nil {
		return err
	}
	_ = os.Chmod(a.file, 0o600)
	if st, err := os.Stat(a.file); err == nil {
		a.read = st.ModTime()
	}
	return nil
}

func hashedPassword(pass string, salt []byte) []byte {
	b, _ := pbkdf2.Key(sha256.New, pass, salt, pbkdf2Rounds, 32)
	return b
}

func (p *Account) setPassword(pass string) error {
	if len([]rune(pass)) < minPass {
		return bad("a password needs at least %d characters", minPass)
	}
	if len(pass) > 200 {
		return bad("this password is too long")
	}
	p.Salt = make([]byte, 16)
	_, _ = rand.Read(p.Salt)
	p.Hash = hashedPassword(pass, p.Salt)
	return nil
}

func (a *Accounts) byID(id string) *Account {
	if i := slices.IndexFunc(a.People, func(p *Account) bool { return p.ID == id }); i >= 0 {
		return a.People[i]
	}
	return nil
}

func (a *Accounts) byName(n string) *Account {
	if i := slices.IndexFunc(a.People, func(p *Account) bool { return strings.EqualFold(p.Name, strings.TrimSpace(n)) }); i >= 0 {
		return a.People[i]
	}
	return nil
}

func (a *Accounts) add(name, pass string, admin bool) (*Account, error) {
	name = strings.ReplaceAll(clean(name, 24), "\n", " ")
	if name == "" {
		return nil, bad("the name is empty")
	}
	if a.byName(name) != nil {
		return nil, bad("this name is taken")
	}
	p := &Account{ID: newID(), Name: name, Admin: admin, Made: time.Now().UTC()}
	if err := p.setPassword(pass); err != nil {
		return nil, err
	}
	a.People = append(a.People, p)
	return p, nil
}

func (a *Accounts) needsSetup() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	_ = a.load()
	return len(a.People) == 0
}

func (a *Accounts) who(r *http.Request) (Who, bool) {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return Who{}, false
	}
	sum := sumOf(c.Value)
	a.mu.Lock()
	defer a.mu.Unlock()
	_ = a.load()
	now := time.Now()
	for _, l := range a.Logins {
		if subtle.ConstantTimeCompare([]byte(l.Sum), []byte(sum)) == 1 && now.Before(l.Until) {
			if p := a.byID(l.Account); p != nil && !p.Off {
				role := member
				if p.Admin {
					role = owner
				}
				return Who{ID: p.ID, Name: p.Name, Role: role}, true
			}
		}
	}
	return Who{}, false
}

func (a *Accounts) signIn(w http.ResponseWriter, r *http.Request, id string) error {
	t := secretToken()
	now := time.Now()
	a.Logins = slices.DeleteFunc(a.Logins, func(l *Login) bool { return now.After(l.Until) })
	a.Logins = append(a.Logins, &Login{Sum: sumOf(t), Account: id, Until: now.Add(loginDays * 24 * time.Hour).UTC()})
	if err := a.save(); err != nil {
		return err
	}
	secure := a.secure || r.TLS != nil || (a.proxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"))
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    t,
		Path:     "/",
		MaxAge:   loginDays * 86400,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
	return nil
}

type accountPersonOut struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Role  string `json:"role"`
	Admin bool   `json:"admin,omitempty"`
	Off   bool   `json:"off,omitempty"`
}

func (p *Account) personOut(withFlags bool) accountPersonOut {
	role := member
	if p.Admin {
		role = owner
	}
	out := accountPersonOut{ID: p.ID, Name: p.Name, Role: role}
	if withFlags {
		out.Admin = p.Admin
		out.Off = p.Off
	}
	return out
}

func (a *Accounts) routes(m *http.ServeMux, in func(func(http.ResponseWriter, *http.Request, Who)) http.HandlerFunc) {
	admin := func(f func(http.ResponseWriter, *http.Request, Who)) http.HandlerFunc {
		return in(func(w http.ResponseWriter, r *http.Request, u Who) {
			if u.Role != owner {
				reply(w, 403, msg{"error": "only an administrator may do this"})
				return
			}
			f(w, r, u)
		})
	}
	slowly := func(w http.ResponseWriter, keys ...string) bool {
		for _, k := range keys {
			if !a.tries.ok(k, false) {
				reply(w, 429, msg{"error": "too many tries. Wait a few minutes"})
				return false
			}
		}
		return true
	}
	missed := func(keys ...string) {
		for _, k := range keys {
			a.tries.ok(k, true)
		}
	}

	m.HandleFunc("POST /api/setup", func(w http.ResponseWriter, r *http.Request) {
		var q struct{ Code, Name, Password string }
		from := "setup " + addressOf(r, a.proxy)
		if !body(w, r, 1<<12, &q) || !slowly(w, from) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		_ = a.load()
		if len(a.People) > 0 {
			reply(w, 400, msg{"error": "this server has been set up already"})
			return
		}
		if c := tidyCode(q.Code); c == "" || c != tidyCode(a.setup) {
			missed(from)
			reply(w, 400, msg{"error": "that is not the setup code. It is in the server's log"})
			return
		}
		p, err := a.add(q.Name, q.Password, true)
		if err == nil {
			err = a.signIn(w, r, p.ID)
		}
		if err != nil {
			fail(w, err)
			return
		}
		a.setup = ""
		reply(w, 201, msg{"ok": true})
	})

	m.HandleFunc("POST /api/login", func(w http.ResponseWriter, r *http.Request) {
		var q struct{ Name, Password string }
		if !body(w, r, 1<<12, &q) || len(q.Password) > 200 {
			return
		}
		from, name := "from "+addressOf(r, a.proxy), "name "+strings.ToLower(clean(q.Name, 24))
		if !slowly(w, from, name) {
			return
		}
		a.mu.Lock()
		_ = a.load()
		p := a.byName(q.Name)
		salt, want := []byte("nobody"), []byte{}
		if p != nil {
			salt, want = p.Salt, p.Hash
		}
		a.mu.Unlock()

		a.hashing <- struct{}{}
		got := hashedPassword(q.Password, salt)
		<-a.hashing

		a.mu.Lock()
		defer a.mu.Unlock()
		if subtle.ConstantTimeCompare(got, want) != 1 || p == nil || p.Off {
			missed(from, name)
			reply(w, 403, msg{"error": "the name or the password is wrong"})
			return
		}
		if err := a.signIn(w, r, p.ID); err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"ok": true})
	})

	m.HandleFunc("POST /api/logout", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		c, _ := r.Cookie(cookieName)
		a.mu.Lock()
		defer a.mu.Unlock()
		if c != nil {
			a.Logins = slices.DeleteFunc(a.Logins, func(l *Login) bool { return l.Sum == sumOf(c.Value) })
		}
		http.SetCookie(w, &http.Cookie{
			Name:     cookieName,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
		})
		if err := a.save(); err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"ok": true})
	}))

	m.HandleFunc("PUT /api/me/password", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		var q struct{ Old, New string }
		if !body(w, r, 1<<12, &q) || !slowly(w, "name "+strings.ToLower(u.Name)) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		p := a.byID(u.ID)
		if p == nil || len(q.Old) > 200 || subtle.ConstantTimeCompare(hashedPassword(q.Old, p.Salt), p.Hash) != 1 {
			missed("name " + strings.ToLower(u.Name))
			reply(w, 403, msg{"error": "the old password is wrong"})
			return
		}
		err := p.setPassword(q.New)
		if err == nil {
			a.Logins = slices.DeleteFunc(a.Logins, func(l *Login) bool { return l.Account == u.ID })
			err = a.signIn(w, r, u.ID)
		}
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, msg{"ok": true})
	}))

	m.HandleFunc("GET /api/people", in(func(w http.ResponseWriter, r *http.Request, u Who) {
		a.mu.Lock()
		defer a.mu.Unlock()
		out := []accountPersonOut{}
		isAdmin := u.Role == owner
		for _, p := range a.People {
			if isAdmin {
				out = append(out, p.personOut(true))
			} else if !p.Off {
				out = append(out, p.personOut(false))
			}
		}
		reply(w, 200, msg{"people": out})
	}))

	m.HandleFunc("POST /api/people", admin(func(w http.ResponseWriter, r *http.Request, u Who) {
		var q struct {
			Name, Password string
			Admin          bool
		}
		if !body(w, r, 1<<12, &q) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		p, err := a.add(q.Name, q.Password, q.Admin)
		if err == nil {
			err = a.save()
		}
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 201, p.personOut(true))
	}))

	m.HandleFunc("PUT /api/people/{id}", admin(func(w http.ResponseWriter, r *http.Request, u Who) {
		var q struct {
			Password   string
			Admin, Off *bool
		}
		if !body(w, r, 1<<12, &q) {
			return
		}
		a.mu.Lock()
		p := a.byID(r.PathValue("id"))
		var err error
		switch {
		case p == nil:
			err = errNotFound
		case p.ID == u.ID && (q.Off != nil || q.Admin != nil):
			err = bad("another administrator has to do this for you")
		case q.Password != "":
			err = p.setPassword(q.Password)
		}
		cut := false
		if err == nil {
			if q.Admin != nil {
				p.Admin = *q.Admin
			}
			if q.Off != nil {
				p.Off = *q.Off
			}
			if cut = q.Password != "" && p.ID != u.ID || p.Off; cut {
				a.Logins = slices.DeleteFunc(a.Logins, func(l *Login) bool { return l.Account == p.ID })
			}
			err = a.save()
		}
		a.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		if cut && a.onOff != nil {
			a.onOff(p.ID)
		}
		reply(w, 200, p.personOut(true))
	}))
}

func resetPassword(dir, name string) (string, error) {
	a := &Accounts{file: filepath.Join(dir, "accounts.json")}
	if err := a.load(); err != nil {
		return "", err
	}
	p := a.byName(name)
	if p == nil {
		return "", errors.New("there is no account with this name")
	}
	c := newCode() + newCode()
	pass := c[:4] + "-" + c[4:8] + "-" + c[8:12] + "-" + c[12:]
	if err := p.setPassword(pass); err != nil {
		return "", err
	}
	p.Off = false
	a.Logins = slices.DeleteFunc(a.Logins, func(l *Login) bool { return l.Account == p.ID })
	return pass, a.save()
}
