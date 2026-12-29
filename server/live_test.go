package main

import (
	"bufio"
	"bytes"
	"compress/zlib"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func readSSEEvent(t *testing.T, r *bufio.Reader, wantKind string) map[string]any {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("read SSE: %v", err)
		}
		line = strings.TrimRight(line, "\r\n")
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &m); err != nil {
			t.Fatalf("bad SSE json %q: %v", line, err)
		}
		if wantKind == "" || m["kind"] == wantKind {
			return m
		}
	}
	t.Fatalf("timed out waiting for SSE event kind %q", wantKind)
	return nil
}

func TestLiveViewing(t *testing.T) {
	e := setup(t)
	var d Item
	e.do("POST", "/api/items", `{"kind":"drawing","name":"LiveArt","project":"Show"}`, 201, &d)
	e.do("POST", "/api/projects/roles", `{"project":"Show","id":"u_viewer","name":"Viewer","role":"viewer"}`, 200, nil)
	e.do("POST", "/api/projects/roles", `{"project":"Show","id":"u_stranger","name":"Stranger","role":"editor"}`, 200, nil)

	srv := httptest.NewServer(e.h)
	defer srv.Close()

	reqWith := func(method, path, body string, hdrs ...string) *http.Response {
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		for i := 0; i+1 < len(hdrs); i += 2 {
			req.Header.Add(hdrs[i], hdrs[i+1])
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// Unauthenticated and ungranted users cannot subscribe.
	r := reqWith("GET", "/api/items/"+d.ID+"/live", "")
	r.Body.Close()
	if r.StatusCode != 401 {
		t.Fatalf("unauth SSE status = %d, want 401", r.StatusCode)
	}

	outside := labsWho("u_out", "Outside", "member")
	r = reqWith("GET", "/api/items/"+d.ID+"/live", "", outside...)
	r.Body.Close()
	if r.StatusCode != 404 {
		t.Fatalf("ungranted SSE status = %d, want 404", r.StatusCode)
	}

	// Owner takes the lock.
	e.do("POST", "/api/items/"+d.ID+"/lock", fmt.Sprintf(`{"tab":%q,"fresh":true}`, tabA), 200, nil)

	// Viewer subscribes to live stream.
	viewerHdr := labsWho("u_viewer", "Viewer", "member")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	subReq, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/items/"+d.ID+"/live", nil)
	for i := 0; i+1 < len(viewerHdr); i += 2 {
		subReq.Header.Add(viewerHdr[i], viewerHdr[i+1])
	}
	subResp, err := http.DefaultClient.Do(subReq)
	if err != nil {
		t.Fatal(err)
	}
	defer subResp.Body.Close()
	if subResp.StatusCode != 200 || !strings.Contains(subResp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("viewer SSE got %d (%s)", subResp.StatusCode, subResp.Header.Get("Content-Type"))
	}
	reader := bufio.NewReader(subResp.Body)
	comment, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(comment, ": connected") {
		t.Fatalf("expected connected comment, got %q (%v)", comment, err)
	}

	// Library reports watching count while viewer is connected.
	var lib struct {
		Watching map[string]int `json:"watching"`
	}
	e.do("GET", "/api/library", "", 200, &lib)
	if lib.Watching[d.ID] != 1 {
		t.Fatalf("watching count = %v, want 1 for %s", lib.Watching, d.ID)
	}

	// Viewer and wrong-tab editor cannot push live updates.
	w := e.ask("POST", "/api/items/"+d.ID+"/live", fmt.Sprintf(`{"tab":%q,"kind":"cursor","frame":"f1","layer":"l1","x":10,"y":20}`, tabA), viewerHdr...)
	if w.Code != 403 {
		t.Fatalf("viewer push got %d, want 403", w.Code)
	}
	w = e.ask("POST", "/api/items/"+d.ID+"/live", fmt.Sprintf(`{"tab":%q,"kind":"cursor","frame":"f1","layer":"l1","x":10,"y":20}`, tabB), ownerHeaders...)
	if w.Code != 423 {
		t.Fatalf("wrong tab push got %d, want 423", w.Code)
	}

	// Lock holder pushes packed tile delta and viewer receives it over SSE.
	var buf bytes.Buffer
	zw := zlib.NewWriter(&buf)
	_, _ = zw.Write(make([]byte, 16))
	_ = zw.Close()
	b64 := base64.StdEncoding.EncodeToString(buf.Bytes())

	pushBody := fmt.Sprintf(`{"tab":%q,"kind":"tiles","frame":"f1","layer":"l1","x":50,"y":60,"size":12,"down":true,"tiles":[{"k":0,"d":%q}]}`, tabA, b64)
	var pushOut struct{ Watchers int }
	e.do("POST", "/api/items/"+d.ID+"/live", pushBody, 200, &pushOut)
	if pushOut.Watchers != 1 {
		t.Fatalf("watchers = %d, want 1", pushOut.Watchers)
	}

	ev := readSSEEvent(t, reader, "tiles")
	if ev["who"] != "owner" || ev["frame"] != "f1" || ev["layer"] != "l1" {
		t.Fatalf("unexpected tile event: %+v", ev)
	}

	// Saving notifies watchers with saved event and clears snapshot.
	doc := `{"version":1,"w":8,"h":8,"mode":"draw","fps":12,"frames":[{"id":"f1","hold":1}],"layers":[{"id":"l1","name":"L1","kind":"paint","pal":"own:p","cels":{}}],"own":{"p":{"name":"P","slots":[{"n":1,"name":"Red","c":"#ff0000"}]}},"cels":{}}`
	e.do("PUT", "/api/items/"+d.ID, fmt.Sprintf(`{"rev":0,"tab":%q,"doc":%s}`, tabA, doc), 200, nil)
	savedEv := readSSEEvent(t, reader, "saved")
	if savedEv["docRev"] != float64(1) {
		t.Fatalf("saved event docRev = %v", savedEv)
	}

	// Unlock notifies watchers with lock=null.
	e.do("POST", "/api/items/"+d.ID+"/unlock", fmt.Sprintf(`{"tab":%q}`, tabA), 200, nil)
	lockEv := readSSEEvent(t, reader, "lock")
	if lockEv["lock"] != nil {
		t.Fatalf("unlock event lock = %v, want nil", lockEv["lock"])
	}

	// Disconnecting drops watching count back to empty.
	cancel()
	_, _ = io.ReadAll(subResp.Body)
	subResp.Body.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		var l2 struct {
			Watching map[string]int `json:"watching"`
		}
		e.do("GET", "/api/library", "", 200, &l2)
		if len(l2.Watching) == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("watching count did not clear after unsubscribe")
}
