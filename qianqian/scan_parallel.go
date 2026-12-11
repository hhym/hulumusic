package qianqian

import (
	"runtime"
	"sync"
)

/* 并发解析。

   建库最慢的一步不是遍历目录，而是每个文件 open + 读标签；
   1658 首串行要 6.76 秒，其中绝大部分时间卡在等 I/O 和杀软上，
   与 CPU 无关。所以这里只把「解析」并行化，遍历依然串行做一遍，
   顺序天然稳定，前端列表不会因为并发而乱序。

   并发度取 min(8, NumCPU)：机械盘和杀软实时扫描的环境下开太多反而更慢，
   8 个已经能把 I/O 排队压满。 */

const parseWorkersMax = 8

// parseTracksParallel 保序地把 paths 逐个解析成 Track。
func parseTracksParallel(paths []string) []Track {
	if len(paths) == 0 {
		return []Track{}
	}
	workers := runtime.NumCPU()
	if workers > parseWorkersMax {
		workers = parseWorkersMax
	}
	// 文件少的时候别为并行付调度成本
	if workers < 2 || len(paths) < 32 {
		out := make([]Track, 0, len(paths))
		for _, p := range paths {
			out = append(out, localTrack(p))
		}
		return out
	}

	out := make([]Track, len(paths))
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
