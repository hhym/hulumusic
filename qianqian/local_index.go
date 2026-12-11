package qianqian

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

/* 本地曲库索引缓存。

   以前「本地音乐」是纯会话内状态：每次开程序都得重新选文件夹、等一次全盘
   遍历，几千首的库要十几秒，关掉再开又从零开始。这里把扫描结果落一份
   library-index.json，下次启动先拿缓存把列表摆出来。

   怎么判断「目录变了」：以前只看根目录的 mtime 加直属条目数，成本只有一次
   Stat，但用户把新歌放进「歌手」子目录时根目录 mtime 根本不动，缓存一直命中
   旧结果 —— 只能手动点重扫。现在改成递归收集子目录（深度 ≤3，目录数上限
   3000）：每层只 ReadDir 一次，顺手拿到子目录的 mtime 和条目数，拼成一条串
   取 sha1。层级够用（歌手/专辑/年份），成本也还是一个 ReadDir 一次，几千个
   目录的库在几十毫秒级；超过上限的大库降级为「只看根目录」，不拿开机速度
   换准确性。 */

const (
	// 6：beta145 起按「根目录 + 一级子目录」分段缓存，旧缓存没有分段信息，
	// 抬一格让它整体失效、自动重扫一遍并补出分段。
	// 5：beta143 起跳过 4KB 以下的坏音频，旧缓存里还留着那些空壳条目，
	// 抬一格让它整体失效、自动重扫一遍。
	// 4：beta116 又补了标题尾部残余分隔符的清理，再抬一格。
	// 3：beta115 换了文件名解析（去序号前缀、认得全角/下划线连接符），
	// 版本抬一格让旧缓存整体失效，用户升级后自动重扫一遍。
	libIndexVersion = 8
	// 深遍历到第几层子目录。歌手目录在 1 层，专辑/年份在 2 层，3 层兜住
	// 「歌手/专辑/CD1」这种分盘。再深就是少见结构，不值当。
	sigMaxDepth = 3
	// 目录数上限：超过就降级成根目录签名，避免几十万文件的库每次开机深遍历。
	sigMaxDirs = 3000
)

type libRootCache struct {
	Root    string  `json:"root"`
	Sig     string  `json:"sig"`
	BuiltAt int64   `json:"builtAt"` // Unix 秒
	Tracks  []Track `json:"tracks"`
	// Parts 分段缓存：根目录自己（散放的歌）+ 每个一级子目录各一段。
	// 有了它，往库里加一首歌只重扫落进的那一段，不用整库重来。
	Parts []libPart `json:"parts,omitempty"`
}

// libPart 一个分段：Dir 是绝对目录，Sig 是这一段文件清单的指纹，Names 是
// 这一段的音频文件（相对 Dir 的路径，按名字排好序）。
// 判断「这一段变了没有」不靠目录 mtime，而是直接比文件清单：只在目录项
// 名字上做差异，加一首歌就只 Stat 那一首，不用把整库 Re-stat 一遍。
type libPart struct {
	Dir    string   `json:"dir"`
	Sig    string   `json:"sig"`
	Names  []string `json:"names,omitempty"`
	Tracks []Track  `json:"tracks"`
}

type libIndex struct {
	Version int            `json:"version"`
	Roots   []libRootCache `json:"roots"`
}

var libIndexMu sync.Mutex

func libIndexPath() string { return filepath.Join(dataDir(), "library-index.json") }

// dirSig 目录签名：递归把「根目录 + 深度 ≤3 的子目录」的 mtime 与条目数拼成
// 一条串再取 sha1。读不到根目录就返回空串（调用方当作「不可用」）。
//
// 前缀 d2/d1 区分「深签名」和「目录太多降级成只看根目录」，两者不会互相命中。
func dirSig(dir string) string {
	fi, err := os.Stat(dir)
	if err != nil {
		return ""
	}
	// BFS：每层只 ReadDir 一次。子目录的 mtime 从父目录的 DirEntry 拿，
	// 条目数在它自己被访问时拿 —— 一次 ReadDir 就够，不额外 Stat。
	type node struct {
		path  string
		rel   string
		depth int
	}
	buf := make([]string, 0, 32)
	buf = append(buf, ".|"+strconv.FormatInt(fi.ModTime().UnixNano(), 10)+"|"+strconv.Itoa(dirEntryCount(dir)))
	queue := []node{{path: dir, rel: "", depth: 0}}
	dirs := 0
	truncated := false
	for len(queue) > 0 && !truncated {
		cur := queue[0]
		queue = queue[1:]
		ents, err := os.ReadDir(cur.path)
		if err != nil {
			continue
		}
		for _, e := range ents {
			if !e.IsDir() {
				continue
			}
			dirs++
			if dirs > sigMaxDirs {
				truncated = true
				break
			}
			name := e.Name()
			rel := name
			if cur.rel != "" {
				rel = cur.rel + "/" + name
			}
			info, ierr := e.Info()
			mt := int64(0)
			if ierr == nil {
				mt = info.ModTime().UnixNano()
			}
			child := filepath.Join(cur.path, name)
			buf = append(buf, rel+"|"+strconv.FormatInt(mt, 10)+"|"+strconv.Itoa(dirEntryCount(child)))
			if cur.depth+1 < sigMaxDepth {
				queue = append(queue, node{path: child, rel: rel, depth: cur.depth + 1})
			}
		}
	}
	if truncated {
		// 大库降级：只用根目录的 mtime + 条目数，并打不同前缀。
		return "d1:" + buf[0]
	}
	sum := sha1.Sum([]byte(strings.Join(buf, "\n")))
	return "d2:" + hex.EncodeToString(sum[:])
}

func dirEntryCount(dir string) int {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return -1
	}
	return len(ents)
}

func loadLibIndex() libIndex {
	ix := libIndex{Version: libIndexVersion}
	b, err := os.ReadFile(libIndexPath())
	if err != nil {
		return ix
	}
	if err := json.Unmarshal(b, &ix); err != nil || ix.Version != libIndexVersion {
		return libIndex{Version: libIndexVersion}
	}
	return ix
}

func saveLibIndex(ix libIndex) error {
	ix.Version = libIndexVersion
	out, err := json.Marshal(ix)
	if err != nil {
		return err
	}
	p := libIndexPath()
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, out, 0o600); err != nil {
		os.Remove(tmp)
		return err
	}
	// Windows 上 Rename 不能覆盖已存在文件，先删后改
	os.Remove(p)
	if err := os.Rename(tmp, p); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// rememberScan 把一次成功扫描的结果写进索引（同一目录覆盖旧的）。
// 这是「整根一条」的老写入口；真机扫描走 rememberScanTree（带分段）。
func rememberScan(root string, tracks []Track) {
	if root == "" {
		return
	}
	libIndexMu.Lock()
	defer libIndexMu.Unlock()
	ix := loadLibIndex()
	next := make([]libRootCache, 0, len(ix.Roots)+1)
	for _, r := range ix.Roots {
		if !samePath(r.Root, root) {
			next = append(next, r)
		}
	}
	next = append(next, libRootCache{
		Root:    root,
		Sig:     dirSig(root),
		BuiltAt: time.Now().Unix(),
		Tracks:  tracks,
	})
	ix.Roots = next
	_ = saveLibIndex(ix)
}

// cachedScan 有可用缓存就返回 Tracks；签名不匹配或没缓存返回 false。
func cachedScan(root string) ([]Track, int64, bool) {
	if root == "" {
		return nil, 0, false
	}
	libIndexMu.Lock()
	defer libIndexMu.Unlock()
	ix := loadLibIndex()
	sig := dirSig(root)
	if sig == "" {
		return nil, 0, false
	}
	for _, r := range ix.Roots {
		if samePath(r.Root, root) && r.Sig == sig && len(r.Tracks) > 0 {
			return r.Tracks, r.BuiltAt, true
		}
	}
	return nil, 0, false
}

func samePath(a, b string) bool {
	return filepath.Clean(a) == filepath.Clean(b)
}

// rememberScanTree 整根扫一遍后落盘，同时按「根自己 + 一级子目录」切成分段，
// 下次开机只校验各段签名，变了的段才重扫。
func rememberScanTree(root string, tracks []Track) {
	if root == "" {
		return
	}
	parts := splitParts(root, tracks)
	libIndexMu.Lock()
	defer libIndexMu.Unlock()
	ix := loadLibIndex()
	next := make([]libRootCache, 0, len(ix.Roots)+1)
	for _, r := range ix.Roots {
		if !samePath(r.Root, root) {
			next = append(next, r)
		}
	}
	next = append(next, libRootCache{
		Root:    root,
		Sig:     dirSig(root),
		BuiltAt: time.Now().Unix(),
		Tracks:  tracks,
		Parts:   parts,
	})
	ix.Roots = next
	_ = saveLibIndex(ix)
}

// splitParts 把整根扫出来的曲目按所属分段切开：直属根目录的归根段，
// 其余归它的一级子目录（更深层的一律并进那一层）。
func splitParts(root string, tracks []Track) []libPart {
	parts := rootParts(root)
	byDir := make(map[string][]Track, len(parts))
	for _, t := range tracks {
		p, err := localTrackPath(t.ID)
		if err != nil {
			continue
		}
		dir := root
		if parent := filepath.Dir(p); !samePath(parent, root) {
			dir = parent
			for !samePath(filepath.Dir(dir), root) {
				up := filepath.Dir(dir)
				if samePath(up, root) || up == dir {
					break
				}
				dir = up
			}
		}
		byDir[filepath.Clean(dir)] = append(byDir[filepath.Clean(dir)], t)
	}
	out := make([]libPart, 0, len(parts))
	for _, d := range parts {
		tr := byDir[filepath.Clean(d)]
		if tr == nil {
			tr = []Track{}
		}
		names := make([]string, 0, len(tr))
		for _, t := range tr {
			if p, err := localTrackPath(t.ID); err == nil {
				if rel, rerr := filepath.Rel(d, p); rerr == nil {
					names = append(names, rel)
				}
			}
		}
		sort.Strings(names)
		out = append(out, libPart{Dir: d, Sig: namesSig(names), Names: names, Tracks: tr})
	}
	return out
}

// namesSig 文件清单指纹：名字排好序后取 sha1。前缀 n1 与老的 d2/d1 区分开，
// 免得旧格式的签名撞上被当成命中。
func namesSig(names []string) string {
	sum := sha1.Sum([]byte(strings.Join(names, "\n")))
	return "n1:" + hex.EncodeToString(sum[:])
}

// partNames 列出这一段里的音频文件（相对该段目录），只看目录项名字、不逐个
// Stat —— 几千首的扁库做一次差异，成本只在几次 ReadDir 上。
func partNames(dir string, rootOnly bool) []string {
	out := []string{}
	if !rootOnly {
		_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				name := d.Name()
				if p != dir && (name == "node_modules" || name == "__MACOSX" || strings.HasPrefix(name, "$RECYCLE.BIN")) {
					return filepath.SkipDir
				}
				return nil
			}
			if !audioExts[strings.ToLower(filepath.Ext(p))] {
				return nil
			}
			if rel, rerr := filepath.Rel(dir, p); rerr == nil {
				out = append(out, rel)
			}
			return nil
		})
	} else {
		ents, err := os.ReadDir(dir)
		if err != nil {
			return out
		}
		for _, e := range ents {
			if e.IsDir() || !audioExts[strings.ToLower(filepath.Ext(e.Name()))] {
				continue
			}
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out
}

// mergePartTracks 清单差异：清单里有的直接拿缓存的 Track，只给新出现的文件
// 做一次 Stat 和解析；清单里没有的自动丢掉（文件被删/改名）。
// 返回曲目、清单、新增了几首。
func mergePartTracks(dir string, rootOnly bool, cached libPart) ([]Track, []string, int) {
	names := partNames(dir, rootOnly)
	byPath := make(map[string]Track, len(cached.Tracks))
	for _, t := range cached.Tracks {
		if p, err := localTrackPath(t.ID); err == nil {
			byPath[filepath.Clean(p)] = t
		}
	}
	// 先把「缓存里没有 + 文件存在 + 不是空壳」的新文件挑出来，
	// 交给并发解析；老文件直接复用缓存，顺序仍按 names 排。
	keep := make([]bool, len(names))
	fresh := make([]string, 0, 8)
	freshAt := make([]int, 0, 8)
	for i, rel := range names {
		p := filepath.Join(dir, rel)
		if _, ok := byPath[filepath.Clean(p)]; ok {
			keep[i] = true
			continue
		}
		fi, err := os.Stat(p)
		if err != nil || fi.Size() < minAudioSize {
			continue
		}
		keep[i] = true
		fresh = append(fresh, p)
		freshAt = append(freshAt, i)
	}
	parsed := parseTracksParallel(fresh)
	freshBy := make(map[int]Track, len(parsed))
	for k, i := range freshAt {
		freshBy[i] = parsed[k]
	}

	out := make([]Track, 0, len(names))
	added := 0
	for i, rel := range names {
		if !keep[i] {
			continue
		}
		if t, ok := freshBy[i]; ok {
			out = append(out, t)
			added++
			continue
		}
		if t, ok := byPath[filepath.Clean(filepath.Join(dir, rel))]; ok {
			out = append(out, t)
		}
	}
	return out, names, added
}

// rootParts 一个根要切成哪几段：根自己 + 每个一级子目录。
// 子目录太多时只切前 sigMaxDirs 个，剩下的并进根段（大库不额外爆内存）。
func rootParts(root string) []string {
	parts := []string{root}
	ents, err := os.ReadDir(root)
	if err != nil {
		return parts
	}
	n := 0
	for _, e := range ents {
		if !e.IsDir() {
			continue
		}
		name := e.Name()
		if name == "node_modules" || name == "__MACOSX" || strings.HasPrefix(name, "$RECYCLE.BIN") {
			continue
		}
		n++
		if n > sigMaxDirs {
			break
		}
		parts = append(parts, filepath.Join(root, name))
	}
	return parts
}

// scanRootParts 分段扫描一个根：每段先比文件清单，清单没变就直接用缓存，
// 清单变了只补新增的文件、丢掉消失的文件（差异成本只跟变化量有关）。
// force=true 才是真重扫（用户点「重新扫描」）。
// 返回曲目、缓存时间、是否整根都没变、第一个错误。
func scanRootParts(root string, force bool) ([]Track, int64, bool, string) {
	parts := rootParts(root)
	old := map[string]libPart{}
	var cachedAt int64
	libIndexMu.Lock()
	ix := loadLibIndex()
	for _, r := range ix.Roots {
		if samePath(r.Root, root) {
			for _, p := range r.Parts {
				old[filepath.Clean(p.Dir)] = p
			}
			cachedAt = r.BuiltAt
		}
	}
	libIndexMu.Unlock()

	all := make([]Track, 0, 2048)
	newParts := make([]libPart, 0, len(parts))
	allCached := true
	hit, added, rescanned := 0, 0, 0
	var firstErr string
	for _, dir := range parts {
		fi, err := os.Stat(dir)
		if err != nil || !fi.IsDir() {
			allCached = false
			continue // 段目录没了（子目录被删/被移走）：这次就不算它
		}
		rootOnly := samePath(dir, root)
		if cand, ok := old[filepath.Clean(dir)]; ok && !force && cand.Dir != "" {
			tr, names, add := mergePartTracks(dir, rootOnly, cand)
			all = append(all, tr...)
			newParts = append(newParts, libPart{Dir: dir, Names: names, Sig: namesSig(names), Tracks: tr})
			added += add
			hit++
			if add > 0 {
				allCached = false
			}
			continue
		}
		// 没有缓存（或用户要求重扫）才走整段遍历
		allCached = false
		rescanned++
		w := walkAudio(dir, !rootOnly, nil)
		if w.Err != "" && firstErr == "" {
			firstErr = "扫描中断：" + w.Err
		}
		all = append(all, w.Tracks...)
		names := make([]string, 0, len(w.Tracks))
		for _, t := range w.Tracks {
			if p, err := localTrackPath(t.ID); err == nil {
				if rel, rerr := filepath.Rel(dir, p); rerr == nil {
					names = append(names, rel)
				}
			}
		}
		sort.Strings(names)
		tr := w.Tracks
		if tr == nil {
			tr = []Track{}
		}
		newParts = append(newParts, libPart{Dir: dir, Names: names, Sig: namesSig(names), Tracks: tr})
	}
	if cachedAt == 0 || !allCached {
		cachedAt = time.Now().Unix()
	}
	// 有变化才写盘；整根没动就不碰索引，省一次几百 KB 的写。
	if !allCached {
		libIndexMu.Lock()
		ix2 := loadLibIndex()
		next := make([]libRootCache, 0, len(ix2.Roots)+1)
		for _, r := range ix2.Roots {
			if !samePath(r.Root, root) {
				next = append(next, r)
			}
		}
		next = append(next, libRootCache{
			Root: root, Sig: dirSig(root), BuiltAt: cachedAt,
			Tracks: all, Parts: newParts,
		})
		ix2.Roots = next
		_ = saveLibIndex(ix2)
		libIndexMu.Unlock()
		BootLine(fmt.Sprintf("本地曲库 分段缓存 %s：复用 %d 段、整段重扫 %d 段、增量补 %d 首，共 %d 首", filepath.Base(root), hit, rescanned, added, len(all)))
	}
	return all, cachedAt, allCached, firstErr
}

// dropLibTrack 把一首已经从磁盘上消失的曲目从索引里摘掉（含分段那份），
// 用户点「从曲库移除」时用。返回摘掉后的曲库总条数。
func dropLibTrack(id string) int {
	libIndexMu.Lock()
	defer libIndexMu.Unlock()
	ix := loadLibIndex()
	total := 0
	for i := range ix.Roots {
		keep := ix.Roots[i].Tracks[:0]
		for _, t := range ix.Roots[i].Tracks {
			if t.ID != id {
				keep = append(keep, t)
			}
		}
		ix.Roots[i].Tracks = keep
		total += len(keep)
		for j := range ix.Roots[i].Parts {
			k2 := ix.Roots[i].Parts[j].Tracks[:0]
			for _, t := range ix.Roots[i].Parts[j].Tracks {
				if t.ID != id {
					k2 = append(k2, t)
				}
			}
			ix.Roots[i].Parts[j].Tracks = k2
		}
	}
	_ = saveLibIndex(ix)
	return total
}
