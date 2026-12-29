package main

import (
	"net"
	"net/http"
	"regexp"
	"strings"
)

// Who is asking. This file alone decides it; docs/DESIGN.md, section 6, says why.
//
// The site in front (the reverse proxy) signs people in and says who they are in headers. Two ways, chosen when the server starts:
//
//	labs      the three X-Labs-User-* headers with every request; a request without them is refused
//	local     the app on one's own computer: everybody who reaches it is the owner, and only this computer reaches it
//	accounts  built-in accounts with passwords and session cookies
type Who struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Role string `json:"role"` // owner, editor, viewer, or member (granted per project)
}

const (
	owner  = "owner"
	editor = "editor"
	viewer = "viewer"
	member = "member"
)

func (w Who) edits() bool { return w.Role == owner || w.Role == editor }

func loopbackHost(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = strings.Trim(addr, "[]")
	}
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}

var userIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)

// identity reads one request. copy marks a copy of the app made for somebody: they may edit in it.
type identity struct {
	mode string // labs, local, or accounts
	copy bool
	acc  *Accounts
}

func (i identity) who(r *http.Request) (Who, bool) {
	if i.mode == "accounts" {
		if i.acc == nil {
			return Who{}, false
		}
		return i.acc.who(r)
	}
	if i.mode == "local" {
		if !loopbackHost(r.Host) {
			return Who{}, false
		}
		return Who{"owner", "", owner}, true
	}
	one := func(h string) (string, bool) { // a header sent twice is never right
		v := r.Header.Values(h)
		if len(v) != 1 {
			return "", false
		}
		return v[0], true
	}
	id, a := one("X-Labs-User-Id")
	name, b := one("X-Labs-User-Name")
	role, c := one("X-Labs-User-Role")
	if !a || !b || !c || !userIDRe.MatchString(id) {
		return Who{}, false
	}
	name = clean(name, 80)
	switch role {
	case "owner":
		return Who{id, name, owner}, true
	case "member", "guest":
		if i.copy {
			return Who{id, name, editor}, true
		}
		return Who{id, name, member}, true
	}
	return Who{}, false
}
