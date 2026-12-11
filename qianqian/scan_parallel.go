package qianqian

import (
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
)

// scanWorkersLogged 只让「本次进程用了几个并发」在日志里出现一次。
var scanWorkersLogged atomic.Bool

/* 并发解析。

   建库最慢的一步不是遍历目录，而是每个文件 open + 读标签；
   1658 首串行要 6.76 秒，其中绝大部分时间卡在等 I/O 和杀软上，
   与 CPU 无关。所以这里只把「解析」并行化，遍历依然串行做一遍，
   顺序天然稳定，前端列表不会因为并发而乱序。

   并发度默认取 scanWorkers()：4，且不超过 NumCPU；环境变量 HULU_SCAN_WORKERS
   可以改（1 = 完全串行）。这个上限是实机 A/B 出来的，见 PERFORMANCE.md——
   机械盘上并发过高会来回寻道，收益可能变成负数。 */

const parseWorkersMax = 16

// scanWorkers 解析并发度：默认 4，被 HULU_SCAN_WORKERS 覆盖。
func scanWorkers() int {
	n := 4
	if v := strings.TrimSpace(os.Getenv("HULU_SCAN_WORKERS")); v != "" {
		if k, err := strconv.Atoi(v); err == nil && k > 0 {
			n = k
		}
	}
	if cpu := runtime.NumCPU(); n > cpu {
		n = cpu
	}
	if n > parseWorkersMax {
		n = parseWorkersMax
	}
	return n
}

// parseTracksParallel 保序地把 paths 逐个解析成 Track。
func parseTracksParallel(paths []string) []Track {
	if len(paths) == 0 {
		return []Track{}
	}
	workers := scanWorkers()
	// 文件少的时候别为并行付调度成本
	if workers < 2 || len(paths) < 32 {
		out := make([]Track, 0, len(paths))
		for _, p := range paths {
			out = append(out, localTrack(p))
		}
		return out
	}

	out := make([]Track, len(paths))
	if scanWorkersLogged.CompareAndSwap(false, true) {
		BootLine(fmt.Sprintf("本地曲库 解析并发=%d（CPU=%d，HULU_SCAN_WORKERS 可调）", workers, runtime.NumCPU()))
	}
	var wg sync.WaitGroup
	idx := make(chan int)
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range idx {
				out[i] = localTrack(paths[i])
			}
		}()
	}
	for i := range paths {
		idx <- i
	}
	close(idx)
	wg.Wait()
	return out
}
