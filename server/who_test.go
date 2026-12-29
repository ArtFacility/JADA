package main

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestWhoIsAsking(t *testing.T) {
	const g, id, name, role = "X-Labs-Guest", "X-Labs-User-Id", "X-Labs-User-Name", "X-Labs-User-Role"
	for _, c := range []struct {
		what, mode string
		copy       bool
		host       string
		headers    []string
		ok         bool
		want       Who
	}{
		{"local on loopback", "local", false, "127.0.0.1:8109", nil, true, Who{"owner", "", owner}},
		{"local on localhost", "local", false, "localhost:8109", nil, true, Who{"owner", "", owner}},
		{"local refuses remote host", "local", false, "example.com", nil, false, Who{}},
		{"the owner in labs", "labs", false, "127.0.0.1:8109", []string{id, "owner", name, "Me", role, "owner"}, true, Who{"owner", "Me", owner}},
		{"a member in main app", "labs", false, "127.0.0.1:8109", []string{id, "p_1f", name, "Anna", role, "member"}, true, Who{"p_1f", "Anna", member}},
		{"a guest in main app", "labs", false, "127.0.0.1:8109", []string{id, "g_1f", name, "Bob", role, "guest"}, true, Who{"g_1f", "Bob", member}},
		{"member in COPY_OF edits", "labs", true, "127.0.0.1:8109", []string{id, "p_1f", name, "Anna", role, "member"}, true, Who{"p_1f", "Anna", editor}},
		{"guest in COPY_OF edits", "labs", true, "127.0.0.1:8109", []string{id, "g_1f", name, "Bob", role, "guest"}, true, Who{"g_1f", "Bob", editor}},
		{"nothing in labs", "labs", false, "127.0.0.1:8109", nil, false, Who{}},
		{"only the old header in labs", "labs", false, "127.0.0.1:8109", []string{g, "Anna"}, false, Who{}},
		{"no id", "labs", false, "127.0.0.1:8109", []string{name, "Me", role, "owner"}, false, Who{}},
		{"no role", "labs", false, "127.0.0.1:8109", []string{id, "owner", name, "Me"}, false, Who{}},
		{"an unknown role", "labs", false, "127.0.0.1:8109", []string{id, "x", name, "Me", role, "admin"}, false, Who{}},
		{"a role sent twice", "labs", false, "127.0.0.1:8109", []string{id, "x", name, "Me", role, "guest", role, "owner"}, false, Who{}},
		{"a strange id", "labs", false, "127.0.0.1:8109", []string{id, "../x", name, "Me", role, "owner"}, false, Who{}},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.Host = c.host
		for i := 0; i < len(c.headers); i += 2 {
			r.Header.Add(c.headers[i], c.headers[i+1])
		}
		if got, ok := (identity{mode: c.mode, copy: c.copy}).who(r); ok != c.ok || got != c.want {
			t.Errorf("%s: %+v %v", c.what, got, ok)
		}
	}
}

func labsWho(id, name, role string) []string {
	return []string{"X-Labs-User-Id", id, "X-Labs-User-Name", name, "X-Labs-User-Role", role}
}

// A project viewer reads that project and changes nothing; ungranted projects stay invisible.
func TestViewersOnlyLook(t *testing.T) {
	e := setup(t)
	var a Item
	e.do("POST", "/api/items", `{"kind":"palette","name":"Mine","project":"Show","doc":{}}`, 201, &a)
	e.do("POST", "/api/projects/roles", `{"project":"Show","id":"u_anna","name":"Anna","role":"viewer"}`, 200, nil)
	anna := labsWho("u_anna", "Anna", "member")
	at := "/api/items/" + a.ID
	for _, x := range [][2]string{{"GET", "/api/library"}, {"GET", at}, {"GET", at + "/versions"}} {
		if w := e.ask(x[0], x[1], "", anna...); w.Code != 200 {
			t.Errorf("%v: %d", x, w.Code)
		}
	}
	for _, x := range [][2]string{{"POST", "/api/items"}, {"PUT", at}, {"DELETE", at}, {"POST", at + "/restore"}, {"POST", at + "/versions"}, {"PUT", "/api/prefs/keys"}, {"POST", "/api/projects/rename"}, {"PUT", at + "/files/a.png?offset=0&total=1&key=00000000000000aa"}} {
		if w := e.ask(x[0], x[1], "{}", anna...); w.Code != 403 {
			t.Errorf("%v: %d", x, w.Code)
		}
		if w := e.ask(x[0], x[1], "{}"); w.Code != 401 {
			t.Errorf("%v without headers: %d", x, w.Code)
		}
	}
	var l struct {
		Me      Who               `json:"me"`
		MyRoles map[string]string `json:"myRoles"`
	}
	if json.Unmarshal(e.ask("GET", "/api/library", "", anna...).Body.Bytes(), &l); l.MyRoles["Show"] != viewer || l.Me.Role != member {
		t.Fatalf("%+v", l)
	}
}

func TestProjectRoles(t *testing.T) {
	e := setup(t)
	var shown, secret Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"PublicArt","project":"OpenProj"}`, 201, &shown)
	e.do("POST", "/api/items", `{"kind":"drawing","name":"SecretArt","project":"SecretProj"}`, 201, &secret)

	// Unauthenticated request is refused with 401, never taken for owner.
	if w := e.ask("GET", "/api/library", ""); w.Code != 401 {
		t.Fatalf("missing headers got %d, want 401", w.Code)
	}

	// Owner sees both projects.
	var lib struct {
		Items   []Item            `json:"items"`
		Todos   []Todo            `json:"todos"`
		MyRoles map[string]string `json:"myRoles"`
	}
	e.do("GET", "/api/library", "", 200, &lib)
	if len(lib.Items) != 2 {
		t.Fatalf("owner items = %d, want 2", len(lib.Items))
	}

	// Grant member viewer on OpenProj, guest editor on OpenProj, and leave SecretProj ungranted.
	e.do("POST", "/api/projects/roles", `{"project":"OpenProj","id":"u_mem","name":"Anna","role":"viewer"}`, 200, nil)
	e.do("POST", "/api/projects/roles", `{"project":"OpenProj","id":"g_gst","name":"Bob","role":"editor"}`, 200, nil)

	mem := labsWho("u_mem", "Anna", "member")
	memRenamed := labsWho("u_mem", "Anna New", "member")
	impostor := labsWho("u_other", "Anna", "member")
	gst := labsWho("g_gst", "Bob", "guest")

	// Member sees OpenProj only, reads PublicArt (200), gets 404 on SecretArt, 403 on creating in OpenProj or SecretProj.
	if w := e.ask("GET", "/api/library", "", mem...); w.Code != 200 {
		t.Fatal(w.Code)
	} else {
		lib = struct {
			Items   []Item            `json:"items"`
			Todos   []Todo            `json:"todos"`
			MyRoles map[string]string `json:"myRoles"`
		}{}
		_ = json.Unmarshal(w.Body.Bytes(), &lib)
		if len(lib.Items) != 1 || lib.Items[0].ID != shown.ID {
			t.Fatalf("member saw wrong items: %+v", lib.Items)
		}
	}
	if w := e.ask("GET", "/api/items/"+shown.ID, "", mem...); w.Code != 200 {
		t.Fatalf("member read OpenProj item got %d", w.Code)
	}
	if w := e.ask("GET", "/api/items/"+secret.ID, "", mem...); w.Code != 404 {
		t.Fatalf("member read SecretProj item got %d, want 404", w.Code)
	}
	if w := e.ask("POST", "/api/items", `{"kind":"drawing","name":"X","project":"OpenProj"}`, mem...); w.Code != 403 {
		t.Fatalf("viewer create in OpenProj got %d, want 403", w.Code)
	}
	if w := e.ask("POST", "/api/items", `{"kind":"drawing","name":"X","project":"SecretProj"}`, mem...); w.Code != 403 {
		t.Fatalf("member create in SecretProj got %d, want 403", w.Code)
	}

	// Roles are keyed by fixed ID, never display name: u_mem still has access after renaming, while u_other named "Anna" gets nothing.
	if w := e.ask("GET", "/api/items/"+shown.ID, "", memRenamed...); w.Code != 200 {
		t.Fatalf("renamed user lost id-based grant: %d", w.Code)
	}
	if w := e.ask("GET", "/api/items/"+shown.ID, "", impostor...); w.Code != 404 {
		t.Fatalf("display-name impostor got %d, want 404", w.Code)
	}

	// Guest granted editor on OpenProj can create/edit in OpenProj, gets 404/403 on SecretProj, and 403 on changing roles.
	if w := e.ask("POST", "/api/items", `{"kind":"drawing","name":"GuestArt","project":"OpenProj"}`, gst...); w.Code != 201 {
		t.Fatalf("guest editor create in OpenProj got %d: %s", w.Code, w.Body)
	}
	if w := e.ask("GET", "/api/items/"+secret.ID, "", gst...); w.Code != 404 {
		t.Fatalf("guest editor read SecretProj got %d, want 404", w.Code)
	}
	if w := e.ask("POST", "/api/items", `{"kind":"drawing","name":"X","project":"SecretProj"}`, gst...); w.Code != 403 {
		t.Fatalf("guest editor create in SecretProj got %d, want 403", w.Code)
	}
	if w := e.ask("POST", "/api/projects/roles", `{"project":"OpenProj","id":"u_other","role":"editor"}`, gst...); w.Code != 403 {
		t.Fatalf("non-owner changed roles: %d", w.Code)
	}

	// Todos carry both person and personId, returned by GET /agent/todos.
	var todoResp Todo
	e.do("POST", "/api/todos", `{"project":"OpenProj","name":"Hat","person":"Anna","personId":"u_mem"}`, 201, &todoResp)
	if todoResp.Person != "Anna" || todoResp.PersonID != "u_mem" {
		t.Fatalf("unexpected todo assignee: %+v", todoResp)
	}
	var agentTodos []Todo
	e.do("GET", "/agent/todos?project=OpenProj", "", 200, &agentTodos)
	if len(agentTodos) != 1 || agentTodos[0].PersonID != "u_mem" || agentTodos[0].Person != "Anna" {
		t.Fatalf("agent/todos missing personId: %+v", agentTodos)
	}

	// Project owner grant can rename project (which migrates roles) and roles persist across restart.
	e.do("POST", "/api/projects/roles", `{"project":"OpenProj","id":"u_lead","name":"Lead","role":"owner"}`, 200, nil)
	lead := labsWho("u_lead", "Lead", "member")
	if w := e.ask("POST", "/api/projects/rename", `{"from":"OpenProj","to":"NewProj"}`, lead...); w.Code != 200 {
		t.Fatalf("project owner rename failed: %d: %s", w.Code, w.Body)
	}
	s2 := reopen(t, e.s)
	h2 := (&site{store: s2, ident: identity{mode: "labs"}}).handler()
	r := httptest.NewRequest("GET", "/api/items/"+shown.ID, nil)
	for i := 0; i < len(mem); i += 2 {
		r.Header.Add(mem[i], mem[i+1])
	}
	w := httptest.NewRecorder()
	h2.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("roles did not persist across restart/rename: %d", w.Code)
	}
}
