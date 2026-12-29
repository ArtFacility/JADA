package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

type acctClient struct {
	t   *testing.T
	url string
	c   *http.Client
}

func (m *acctClient) do(method, path string, in any, code int, out any) string {
	m.t.Helper()
	var bodyStr string
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			m.t.Fatal(err)
		}
		bodyStr = string(b)
	}
	req, _ := http.NewRequest(method, m.url+path, strings.NewReader(bodyStr))
	r, err := m.c.Do(req)
	if err != nil {
		m.t.Fatal(err)
	}
	defer r.Body.Close()
	buf := new(strings.Builder)
	_, _ = bufio.NewReader(r.Body).WriteTo(buf)
	if r.StatusCode != code {
		m.t.Fatalf("%s %s: got %d, want %d: %s", method, path, r.StatusCode, code, buf.String())
	}
	if out != nil {
		if err := json.Unmarshal([]byte(buf.String()), out); err != nil {
			m.t.Fatalf("%s %s: decode %s: %v", method, path, buf.String(), err)
		}
	}
	return buf.String()
}

func TestAccounts(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	st.peopleURL = "api/people"
	acc, err := openAccounts(dir)
	if err != nil {
		t.Fatal(err)
	}
	x := &site{store: st, ident: identity{mode: "accounts", acc: acc}}
	srv := httptest.NewServer(safely(x.handler()))
	defer srv.Close()

	person := func() *acctClient {
		j, _ := cookiejar.New(nil)
		return &acctClient{t, srv.URL, &http.Client{Jar: j}}
	}
	ida, ben, cleo, eve := person(), person(), person(), person()

	// Before setup, /api/about reports setup:true and authenticated routes return 401.
	var about struct {
		Mode  string `json:"mode"`
		Setup bool   `json:"setup"`
		User  *struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			Admin bool   `json:"admin"`
		} `json:"user"`
	}
	eve.do("GET", "/api/about", nil, 200, &about)
	if about.Mode != "accounts" || !about.Setup || about.User != nil {
		t.Fatalf("initial about = %+v", about)
	}
	for _, ep := range [][2]string{
		{"GET", "/api/library"},
		{"POST", "/api/items"},
		{"GET", "/api/items/0123456789abcdef"},
		{"GET", "/api/items/0123456789abcdef/live"},
		{"GET", "/api/people"},
		{"PUT", "/api/prefs/keys"},
		{"POST", "/api/projects/rename"},
	} {
		eve.do(ep[0], ep[1], nil, 401, nil)
	}

	// Setup code creates first administrator and signs them in via HttpOnly cookie.
	eve.do("POST", "/api/setup", msg{"code": "AAAA-AAAA", "name": "Eve", "password": "long enough"}, 400, nil)
	ida.do("POST", "/api/setup", msg{"code": acc.setup, "name": "Ida", "password": "short"}, 400, nil)
	ida.do("POST", "/api/setup", msg{"code": strings.ToLower(acc.setup), "name": "Ida", "password": "long enough"}, 201, nil)
	eve.do("POST", "/api/setup", msg{"code": acc.setup, "name": "Eve", "password": "long enough"}, 400, nil)

	about = struct {
		Mode  string `json:"mode"`
		Setup bool   `json:"setup"`
		User  *struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			Admin bool   `json:"admin"`
		} `json:"user"`
	}{}
	ida.do("GET", "/api/about", nil, 200, &about)
	if about.Setup || about.User == nil || about.User.Name != "Ida" || !about.User.Admin {
		t.Fatalf("signed-in about = %+v", about)
	}

	// Admin creates members; non-admins cannot create people.
	var b, c accountPersonOut
	ida.do("POST", "/api/people", msg{"name": "Ben", "password": "ben's password", "admin": false}, 201, &b)
	ida.do("POST", "/api/people", msg{"name": "Cleo", "password": "cleo's password", "admin": false}, 201, &c)
	ida.do("POST", "/api/people", msg{"name": "ben", "password": "another one", "admin": false}, 400, nil)
	ben.do("POST", "/api/login", msg{"name": "Ben", "password": "wrong"}, 403, nil)
	ben.do("POST", "/api/login", msg{"name": "ben", "password": "ben's password"}, 200, nil)
	cleo.do("POST", "/api/login", msg{"name": "Cleo", "password": "cleo's password"}, 200, nil)
	ben.do("POST", "/api/people", msg{"name": "Dan", "password": "dan's password"}, 403, nil)

	raw, _ := os.ReadFile(acc.file)
	if strings.Contains(string(raw), "password") || strings.Contains(string(raw), "long enough") {
		t.Fatal("plaintext password leaked into accounts.json")
	}

	// Admin creates items in projects; members only see granted projects via roles.json.
	var draw, secret Item
	ida.do("POST", "/api/items", msg{"kind": "drawing", "name": "Poster", "project": "Studio"}, 201, &draw)
	ida.do("POST", "/api/items", msg{"kind": "drawing", "name": "Hidden", "project": "Vault"}, 201, &secret)

	var lib struct {
		Items     []Item            `json:"items"`
		PeopleURL string            `json:"peopleUrl"`
		MyRoles   map[string]string `json:"myRoles"`
	}
	ben.do("GET", "/api/library", nil, 200, &lib)
	if len(lib.Items) != 0 || lib.PeopleURL != "api/people" {
		t.Fatalf("ungranted member library = %+v", lib)
	}
	ben.do("GET", "/api/items/"+draw.ID, nil, 404, nil)
	ben.do("GET", "/api/items/"+draw.ID+"/live", nil, 404, nil)

	// Grant Ben viewer and Cleo editor on Studio.
	ida.do("POST", "/api/projects/roles", msg{"project": "Studio", "id": b.ID, "name": b.Name, "role": "viewer"}, 200, nil)
	ida.do("POST", "/api/projects/roles", msg{"project": "Studio", "id": c.ID, "name": c.Name, "role": "editor"}, 200, nil)

	ben.do("GET", "/api/library", nil, 200, &lib)
	if len(lib.Items) != 1 || lib.Items[0].ID != draw.ID || lib.MyRoles["Studio"] != viewer {
		t.Fatalf("viewer library = %+v", lib)
	}
	ben.do("PUT", "/api/items/"+draw.ID, msg{"rev": 0, "name": "Nope"}, 403, nil)
	ben.do("GET", "/api/items/"+secret.ID, nil, 404, nil)

	// Cleo (editor) can edit in Studio, cannot edit Vault or change Studio roles.
	cleo.do("PUT", "/api/items/"+draw.ID, msg{"rev": 0, "name": "Poster 2"}, 200, nil)
	cleo.do("GET", "/api/items/"+secret.ID, nil, 404, nil)
	cleo.do("POST", "/api/projects/roles", msg{"project": "Studio", "id": b.ID, "role": "editor"}, 403, nil)

	// Cleo locks Studio Poster and Ben watches SSE; closing Cleo drops her SSE / lock and revokes cookies.
	cleo.do("POST", "/api/items/"+draw.ID+"/lock", msg{"tab": tabA, "fresh": true}, 200, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	subReq, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/items/"+draw.ID+"/live", nil)
	subResp, err := ben.c.Do(subReq)
	if err != nil {
		t.Fatal(err)
	}
	defer subResp.Body.Close()
	if subResp.StatusCode != 200 {
		t.Fatalf("viewer SSE got %d", subResp.StatusCode)
	}
	reader := bufio.NewReader(subResp.Body)
	if _, err := reader.ReadString('\n'); err != nil {
		t.Fatal(err)
	}

	// Self-demotion or self-close is refused.
	ida.do("PUT", "/api/people/"+about.User.ID, msg{"off": true}, 400, nil)
	ida.do("PUT", "/api/people/"+about.User.ID, msg{"admin": false}, 400, nil)

	// Closing Cleo releases her drawing lock and Ben receives lock=null over SSE.
	ida.do("PUT", "/api/people/"+c.ID, msg{"off": true}, 200, nil)
	lockEv := readSSEEvent(t, reader, "lock")
	if lockEv["lock"] != nil {
		t.Fatalf("expected lock release on close, got %+v", lockEv)
	}
	cancel()
	cleo.do("GET", "/api/library", nil, 401, nil)
	cleo.do("POST", "/api/login", msg{"name": "Cleo", "password": "cleo's password"}, 403, nil)

	// Password reset re-opens Cleo (via CLI helper reloading on mtime change) and user can change own password + logout.
	pass, err := resetPassword(dir, "Cleo")
	if err != nil {
		t.Fatal(err)
	}
	cleo.do("POST", "/api/login", msg{"name": "Cleo", "password": pass}, 200, nil)
	cleo.do("PUT", "/api/me/password", msg{"old": "wrong", "new": "another password"}, 403, nil)
	cleo.do("PUT", "/api/me/password", msg{"old": pass, "new": "another password"}, 200, nil)
	cleo.do("GET", "/api/library", nil, 200, nil)
	cleo.do("POST", "/api/logout", nil, 200, nil)
	cleo.do("GET", "/api/library", nil, 401, nil)

	// Persistence across reopen.
	again, err := openAccounts(dir)
	if err != nil || len(again.People) != 3 || again.setup != "" {
		t.Fatalf("reopen = %v %d %q", err, len(again.People), again.setup)
	}

	// Password guessing is throttled with 429.
	last := 0
	for range 14 {
		q, _ := http.NewRequest("POST", srv.URL+"/api/login", strings.NewReader(`{"name":"Ida","password":"guess"}`))
		r, err := eve.c.Do(q)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		last = r.StatusCode
		if last == 429 {
			break
		}
	}
	if last != 429 {
		t.Fatalf("expected 429 after repeated failed logins, got %d (elapsed <%v)", last, time.Minute)
	}

	// /agent/* accepts direct loopback callers (local scripts and companion apps) and refuses proxied or remote requests.
	eve.do("GET", "/agent/list", nil, 200, nil)
	for _, h := range [][2]string{
		{"X-Forwarded-For", "203.0.113.5"},
		{"Forwarded", "for=203.0.113.5"},
	} {
		for _, p := range []string{"/agent/list", "/agent/backup"} {
			q, _ := http.NewRequest("GET", srv.URL+p, nil)
			q.Header.Set(h[0], h[1])
			r, err := http.DefaultClient.Do(q)
			if err != nil {
				t.Fatal(err)
			}
			r.Body.Close()
			if r.StatusCode != 404 {
				t.Fatalf("proxied %s with %s got %d, want 404", p, h[0], r.StatusCode)
			}
		}
	}
	h := x.handler()
	for _, p := range []string{"/agent/list", "/agent/backup"} {
		q := httptest.NewRequest("GET", p, nil)
		q.RemoteAddr = "203.0.113.5:12345"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, q)
		if w.Code != 404 {
			t.Fatalf("remote %s got %d, want 404", p, w.Code)
		}
	}
	_ = fmt.Sprint()
}
