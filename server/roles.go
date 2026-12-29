package main

import (
	"maps"
	"path/filepath"
)

// RoleGrant records one user's access role on a project in roles.json.
type RoleGrant struct {
	Name string `json:"name,omitempty"`
	Role string `json:"role"` // owner, editor, viewer
}

func roleRank(r string) int {
	switch r {
	case owner:
		return 3
	case editor:
		return 2
	case viewer:
		return 1
	default:
		return 0
	}
}

func (s *Store) roleLocked(u Who, project string) string {
	switch u.Role {
	case owner:
		return owner
	case editor:
		return editor
	}
	if project == "" {
		return ""
	}
	return s.roles[project][u.ID].Role
}

func (s *Store) roleFor(u Who, project string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.roleLocked(u, project)
}

func (s *Store) canEditAny(u Who) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if u.Role == owner || u.Role == editor {
		return true
	}
	for _, grants := range s.roles {
		if roleRank(grants[u.ID].Role) >= roleRank(editor) {
			return true
		}
	}
	return false
}

func (s *Store) viewRolesLocked(u Who) (myRoles map[string]string, projectRoles map[string]map[string]RoleGrant) {
	myRoles = map[string]string{}
	projectRoles = map[string]map[string]RoleGrant{}
	for proj, grants := range s.roles {
		if u.Role != owner && u.Role != editor {
			if g, ok := grants[u.ID]; ok && g.Role != "" {
				myRoles[proj] = g.Role
			}
		}
		if s.roleLocked(u, proj) == owner && len(grants) > 0 {
			projectRoles[proj] = maps.Clone(grants)
		}
	}
	return myRoles, projectRoles
}

func (s *Store) cloneRolesLocked() map[string]map[string]RoleGrant {
	next := make(map[string]map[string]RoleGrant, len(s.roles))
	for proj, grants := range s.roles {
		next[proj] = maps.Clone(grants)
	}
	return next
}

func (s *Store) setProjectRole(u Who, project, userID, name, role string) (map[string]RoleGrant, error) {
	project = clean(project, 80)
	if project == "" {
		return nil, bad("a project needs a name")
	}
	if !userIDRe.MatchString(userID) {
		return nil, bad("invalid user id")
	}
	if role != "" && role != owner && role != editor && role != viewer {
		return nil, bad("unknown role %q", role)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.roleLocked(u, project) != owner {
		return nil, forbid("only the project owner can change roles")
	}
	next := s.cloneRolesLocked()
	grants := maps.Clone(next[project])
	if grants == nil {
		grants = map[string]RoleGrant{}
	}
	if role == "" {
		delete(grants, userID)
	} else {
		grants[userID] = RoleGrant{Name: clean(name, 80), Role: role}
	}
	if len(grants) == 0 {
		delete(next, project)
	} else {
		next[project] = grants
	}
	if err := writeJSONFile(filepath.Join(s.dir, "roles.json"), next); err != nil {
		return nil, err
	}
	s.roles = next
	s.bump()
	if s.roles[project] == nil {
		return map[string]RoleGrant{}, nil
	}
	return maps.Clone(s.roles[project]), nil
}
