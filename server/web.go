package main

import (
	"embed"
	"io/fs"
	"net/http"
	"strings"
)

// The pages can be built into the program. Git keeps only the placeholder.
//
//go:embed all:web
var embedded embed.FS

// pages serves the built app from a folder, or from the program itself.
func pages(folder string) http.Handler {
	var h http.Handler
	if folder != "" {
		h = http.FileServer(http.Dir(folder))
	} else {
		sub, _ := fs.Sub(embedded, "web")
		if _, err := fs.Stat(sub, "index.html"); err != nil {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := fs.ReadFile(sub, "placeholder.html")
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				_, _ = w.Write(b)
			})
		}
		h = http.FileServerFS(sub)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/assets/") { // their names change with their contents
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		h.ServeHTTP(w, r)
	})
}

// safely adds security headers when JADA serves pages directly.
func safely(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s := w.Header()
		s.Set("Content-Security-Policy", "default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		s.Set("X-Content-Type-Options", "nosniff")
		s.Set("Referrer-Policy", "no-referrer")
		s.Set("X-Frame-Options", "DENY")
		h.ServeHTTP(w, r)
	})
}

// together puts the pages beside the routes, for trying the app out and for the tests.
func together(api http.Handler, folder string) *http.ServeMux {
	m := http.NewServeMux()
	m.Handle("/api/", api)
	m.Handle("/agent/", api)
	m.Handle("/", pages(folder))
	return m
}
