// Tiny pprof target for miraviz integration tests.
// Burns a deterministic CPU workload (fib + hash loop) and exposes net/http/pprof on :6060.
// `-healthcheck` probes the local /healthz (for scratch images without a shell).
package main

import (
	"crypto/sha256"
	"flag"
	"fmt"
	"net/http"
	_ "net/http/pprof"
	"os"
	"time"
)

func fib(n int) int {
	if n < 2 {
		return n
	}
	return fib(n-1) + fib(n-2)
}

func hashLoop(rounds int) [32]byte {
	var sum [32]byte
	for i := 0; i < rounds; i++ {
		sum = sha256.Sum256(sum[:])
	}
	return sum
}

var sink int

func work() {
	for {
		sink += fib(27)
		sink += int(hashLoop(20000)[0])
		time.Sleep(20 * time.Millisecond)
	}
}

func main() {
	hc := flag.Bool("healthcheck", false, "probe /healthz and exit")
	flag.Parse()
	if *hc {
		c := http.Client{Timeout: 2 * time.Second}
		r, err := c.Get("http://127.0.0.1:6060/healthz")
		if err != nil || r.StatusCode != 200 {
			os.Exit(1)
		}
		return
	}
	go work()
	http.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "ok") })
	if err := http.ListenAndServe(":6060", nil); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
