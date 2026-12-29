package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

const (
	liveRoomMaxTiles = 64
	liveSnapMaxAge   = 15 * time.Second
	livePingEvery    = 25 * time.Second
)

type liveSub struct {
	ch     chan []byte
	userID string
	done   chan struct{}
	once   sync.Once
}

func (s *liveSub) closeDone() {
	s.once.Do(func() { close(s.done) })
}

type liveRoom struct {
	subs    map[*liveSub]struct{}
	last    []byte
	lastTab string
	lastAt  time.Time
}

// liveHub relays temporary drawing feedback from a lock holder to read-only viewers.
type liveHub struct {
	mu            sync.Mutex
	rooms         map[string]*liveRoom
	onWatchChange func()
}

func newLiveHub(onWatchChange func()) *liveHub {
	if onWatchChange == nil {
		onWatchChange = func() {}
	}
	return &liveHub{
		rooms:         map[string]*liveRoom{},
		onWatchChange: onWatchChange,
	}
}

func (h *liveHub) subscribe(id, userID string) (*liveSub, []byte, string) {
	sub := &liveSub{
		ch:     make(chan []byte, 16),
		userID: userID,
		done:   make(chan struct{}),
	}
	h.mu.Lock()
	rm := h.rooms[id]
	if rm == nil {
		rm = &liveRoom{subs: map[*liveSub]struct{}{}}
		h.rooms[id] = rm
	}
	wasEmpty := len(rm.subs) == 0
	rm.subs[sub] = struct{}{}
	var snap []byte
	var snapTab string
	if len(rm.last) > 0 && time.Since(rm.lastAt) < liveSnapMaxAge {
		snap = rm.last
		snapTab = rm.lastTab
	}
	h.mu.Unlock()
	if wasEmpty {
		h.onWatchChange()
	}
	return sub, snap, snapTab
}

func (h *liveHub) unsubscribe(id string, sub *liveSub) {
	sub.closeDone()
	h.mu.Lock()
	rm := h.rooms[id]
	nowEmpty := false
	if rm != nil {
		if _, ok := rm.subs[sub]; ok {
			delete(rm.subs, sub)
			close(sub.ch)
			if len(rm.subs) == 0 {
				delete(h.rooms, id)
				nowEmpty = true
			}
		}
	}
	h.mu.Unlock()
	if nowEmpty {
		h.onWatchChange()
	}
}

func (h *liveHub) watching() map[string]int {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make(map[string]int, len(h.rooms))
	for id, rm := range h.rooms {
		if n := len(rm.subs); n > 0 {
			out[id] = n
		}
	}
	return out
}

func (h *liveHub) publish(id, tab string, payload []byte, remember bool) int {
	frame := formatSSE(payload)
	h.mu.Lock()
	rm := h.rooms[id]
	if remember {
		if rm == nil {
			rm = &liveRoom{subs: map[*liveSub]struct{}{}}
			h.rooms[id] = rm
		}
		rm.last = frame
		rm.lastTab = tab
		rm.lastAt = time.Now()
	}
	if rm == nil {
		h.mu.Unlock()
		return 0
	}
	n := len(rm.subs)
	for sub := range rm.subs {
		select {
		case sub.ch <- frame:
		default:
			select {
			case <-sub.ch:
			default:
			}
			select {
			case sub.ch <- frame:
			default:
			}
		}
	}
	h.mu.Unlock()
	return n
}

func (h *liveHub) clearLast(id string) {
	h.mu.Lock()
	if rm := h.rooms[id]; rm != nil {
		rm.last = nil
		rm.lastTab = ""
		rm.lastAt = time.Time{}
	}
	h.mu.Unlock()
}

func (h *liveHub) notifySaved(id string, docRev int, u Who) {
	h.clearLast(id)
	b, _ := json.Marshal(msg{
		"kind":   "saved",
		"docRev": docRev,
		"who":    u.ID,
		"name":   u.Name,
	})
	h.publish(id, "", b, false)
}

func (h *liveHub) notifyLock(id string, l *Lock) {
	h.clearLast(id)
	b, _ := json.Marshal(msg{
		"kind": "lock",
		"lock": l,
	})
	h.publish(id, "", b, false)
}

func (h *liveHub) dropUser(userID string) {
	h.mu.Lock()
	var drop []*liveSub
	for _, rm := range h.rooms {
		for sub := range rm.subs {
			if sub.userID == userID {
				drop = append(drop, sub)
			}
		}
	}
	h.mu.Unlock()
	for _, sub := range drop {
		sub.closeDone()
	}
}

func formatSSE(payload []byte) []byte {
	out := make([]byte, 0, len(payload)+8)
	out = append(out, "data: "...)
	out = append(out, payload...)
	out = append(out, '\n', '\n')
	return out
}

type liveTileDelta struct {
	Key  int    `json:"k"`
	Data string `json:"d"`
}

type liveUpdateIn struct {
	Tab   string          `json:"tab"`
	Kind  string          `json:"kind"`
	Frame string          `json:"frame"`
	Layer string          `json:"layer"`
	X     *float64        `json:"x,omitempty"`
	Y     *float64        `json:"y,omitempty"`
	Size  float64         `json:"size,omitempty"`
	Down  bool            `json:"down,omitempty"`
	Tiles []liveTileDelta `json:"tiles,omitempty"`
}

func (x *site) liveRoutes(m *http.ServeMux, need needWrap) {
	s := x.store
	m.HandleFunc("GET /api/items/{id}/live", need(viewer, func(w http.ResponseWriter, r *http.Request, u Who) {
		id := r.PathValue("id")
		it, err := s.item(id)
		if err != nil {
			fail(w, err)
			return
		}
		if it.Deleted != nil || it.Kind != "drawing" {
			fail(w, errNotFound)
			return
		}
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache, no-store")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")

		sub, snap, snapTab := x.live.subscribe(id, u.ID)
		defer x.live.unsubscribe(id, sub)

		if _, err := w.Write([]byte(": connected\n\n")); err != nil {
			return
		}
		if len(snap) > 0 && snapTab != "" && s.lockTab(id) == snapTab {
			if _, err := w.Write(snap); err != nil {
				return
			}
		}
		fl.Flush()

		tick := time.NewTicker(livePingEvery)
		defer tick.Stop()
		for {
			select {
			case frame, ok := <-sub.ch:
				if !ok {
					return
				}
				if _, err := w.Write(frame); err != nil {
					return
				}
				fl.Flush()
			case <-sub.done:
				return
			case <-tick.C:
				if _, err := w.Write([]byte(": ping\n\n")); err != nil {
					return
				}
				fl.Flush()
			case <-r.Context().Done():
				return
			}
		}
	}))

	m.HandleFunc("POST /api/items/{id}/live", need(editor, func(w http.ResponseWriter, r *http.Request, u Who) {
		id := r.PathValue("id")
		var in liveUpdateIn
		if !body(w, r, 2<<20, &in) {
			return
		}
		if in.Kind != "tiles" && in.Kind != "cursor" {
			fail(w, bad("unknown live update kind"))
			return
		}
		if !idRe.MatchString(in.Tab) {
			fail(w, bad("which tab is asking?"))
			return
		}
		if len(in.Tiles) > liveRoomMaxTiles {
			fail(w, bad("too many tiles in one live update"))
			return
		}
		for _, td := range in.Tiles {
			if td.Key < 0 || td.Key > 65535 {
				fail(w, bad("bad tile key"))
				return
			}
			if td.Data != "" {
				raw, err := base64.StdEncoding.DecodeString(td.Data)
				if err != nil || len(raw) > tileMax {
					fail(w, bad("bad live tile data"))
					return
				}
			}
		}

		s.mu.Lock()
		it := s.items[id]
		if it == nil || it.Deleted != nil || it.Kind != "drawing" {
			s.mu.Unlock()
			fail(w, errNotFound)
			return
		}
		l := s.lockOf(id)
		lockedBySender := l != nil && l.Who == u.ID && l.tab == in.Tab
		s.mu.Unlock()
		if !lockedBySender {
			reply(w, 423, msg{"error": errLocked.Error(), "item": it})
			return
		}

		out := map[string]any{
			"kind":  in.Kind,
			"who":   u.ID,
			"name":  u.Name,
			"frame": in.Frame,
			"layer": in.Layer,
			"down":  in.Down,
		}
		if in.X != nil && in.Y != nil {
			out["x"] = *in.X
			out["y"] = *in.Y
		}
		if in.Size > 0 {
			out["size"] = in.Size
		}
		if in.Kind == "tiles" {
			out["tiles"] = in.Tiles
		}
		payload, _ := json.Marshal(out)
		n := x.live.publish(id, in.Tab, payload, in.Kind == "tiles")
		reply(w, 200, msg{"watchers": n})
	}))
}
