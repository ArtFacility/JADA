package main

import (
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

var version = "dev" // set when it is built

const (
	appName     = "JADA" // the one place on this side that knows the name
	defaultAddr = "127.0.0.1:8109"
)

func main() {
	args := os.Args[1:]
	if len(args) > 0 && args[0] == "password" {
		if err := passwordCmd(args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
			log.Fatal(err)
		}
		return
	}
	if err := run(args); err != nil && !errors.Is(err, flag.ErrHelp) {
		log.Fatal(err)
	}
}

func passwordCmd(args []string) error {
	f := flag.NewFlagSet("jada password", flag.ContinueOnError)
	dir := f.String("data", "data", "folder that holds the library and accounts")
	if err := f.Parse(args); err != nil {
		return err
	}
	if f.NArg() != 1 {
		return errors.New("which account? jada password -data FOLDER NAME")
	}
	p, err := resetPassword(*dir, f.Arg(0))
	if err != nil {
		return err
	}
	fmt.Printf("The new password of %s is %s\n", f.Arg(0), p)
	return nil
}

func run(args []string) error {
	f := flag.NewFlagSet(appName, flag.ContinueOnError)
	addr := f.String("addr", manifestAddr("experiment.yaml"), "address to listen on")
	dir := f.String("data", "data", "folder that holds the library")
	web := f.String("web", "", "also serve the built app from this folder (for trying it out)")
	ident := f.String("identity", "labs", "who is asking: labs (X-Labs-User-*), accounts (built-in login), or local (this computer only)")
	sum := f.String("agents", "agent.sha256", "file with the checksum of the token that agents need to hand something in")
	people := f.String("people", manifestValue("experiment.yaml", "people_url"), "URL path the browser calls to list people with access to the app")
	cert := f.String("cert", "", "TLS certificate (PEM)")
	key := f.String("key", "", "TLS key (PEM)")
	proxy := f.Bool("proxy", false, "behind a reverse proxy that sets X-Forwarded-For and X-Forwarded-Proto")
	f.Int64Var(&maxTotal, "most", maxTotal, "how many bytes the library may have")
	f.DurationVar(&lockFor, "lock", lockFor, "how long a drawing stays locked without a sign of life")
	if err := f.Parse(args); err != nil {
		return err
	}
	if *ident != "labs" && *ident != "local" && *ident != "accounts" {
		return fmt.Errorf("-identity is labs, accounts, or local, not %q", *ident)
	}
	if (*cert == "") != (*key == "") {
		return errors.New("-cert and -key go together")
	}
	if *ident == "local" && !loopbackHost(*addr) {
		return fmt.Errorf("-identity local makes everybody the owner, so it only listens on this computer: 127.0.0.1, not %s", *addr)
	}
	s, err := openStore(*dir)
	if err != nil {
		return err
	}
	s.peopleURL = strings.TrimSpace(*people)
	if *ident == "accounts" && s.peopleURL == "" {
		s.peopleURL = "api/people"
	}
	var acc *Accounts
	if *ident == "accounts" {
		acc, err = openAccounts(*dir)
		if err != nil {
			return fmt.Errorf("accounts: %w", err)
		}
		acc.secure = *cert != ""
		acc.proxy = *proxy
	}
	_, copyErr := os.Stat("COPY_OF") // a copy of the app that was made for somebody
	toks, tokMod := loadTokens(*sum)
	x := &site{store: s, ident: identity{mode: *ident, copy: copyErr == nil, acc: acc}, tokenFile: *sum, tokenMod: tokMod, tokens: toks}
	go func() {
		for range time.Tick(time.Second) {
			s.refreshReady(2 * time.Second)
		}
	}()
	go func() {
		for range time.Tick(time.Hour) {
			s.recount()
		}
	}()
	h := x.handler()
	if *web != "" {
		h = together(h, *web)
	} else if *ident == "accounts" {
		h = together(h, "")
	}
	if *web != "" || *ident == "accounts" {
		h = safely(h)
	}
	srv := &http.Server{Addr: *addr, Handler: h, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute}
	log.Printf("%s %s (%s) on http://%s, library in %s", appName, version, *ident, *addr, *dir)
	if *ident == "accounts" {
		if *cert == "" && !*proxy && !loopbackHost(*addr) {
			log.Print("Without -cert, or -proxy behind a server that has one, passwords travel unencrypted.")
		}
		if acc.setup != "" {
			log.Printf("Open the page to make the first account. The setup code is %s", acc.setup)
		}
	}
	if *cert != "" {
		return srv.ListenAndServeTLS(*cert, *key)
	}
	return srv.ListenAndServe()
}

func manifestValue(file, key string) string {
	raw, _ := os.ReadFile(file)
	for _, line := range strings.Split(string(raw), "\n") {
		if v, ok := strings.CutPrefix(line, key+":"); ok {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// manifestAddr is the address the manifest beside the program names, so that a copy of the folder with another port in it
// runs beside this one.
func manifestAddr(file string) string {
	if a := manifestValue(file, "backend"); strings.HasPrefix(a, "127.0.0.1:") {
		return a
	}
	return defaultAddr
}
