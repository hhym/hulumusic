package qianqian

import (
	"strings"
)

/* 版本号比较：1.2.3 / v1.2.3 / 1.2.3-beta4 这类，够插件 minAppVersion 用，不需要完整 semver。 */

// versionLess 比较 a 是否比 b 旧。预发布后缀一律算比同号正式版旧。
func versionLess(a, b string) bool {
	pa, sa := splitVersion(a)
	pb, sb := splitVersion(b)
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var x, y int
		if i < len(pa) {
			x = pa[i]
		}
		if i < len(pb) {
			y = pb[i]
		}
		if x != y {
			return x < y
		}
	}
	// 主版本相同再看后缀：
	// 带后缀 < 不带后缀（"3.0.1-beta" < "3.0.1"）；
	// 两边都带后缀时按自然序比，beta62 < beta63 —— 早先直接返回 false，
	// 结果 beta62 的旧程序装 beta63 起的插件不会提示「先更新」。
	switch {
	case sa == "" && sb != "":
		return false
	case sa != "" && sb == "":
		return true
	case sa == "" && sb == "":
		return false
	}
	return cmpNatural(sa, sb) < 0
}

// cmpNatural 把 "beta62" / "rc10" 这类后缀按「数字段当数字比」排序。
//
//	beta9 < beta10，rc1 < rc2，beta < beta1。
func cmpNatural(a, b string) int {
	for len(a) > 0 && len(b) > 0 {
		na, nb := numPrefix(a), numPrefix(b)
		switch {
		case na > 0 && nb > 0:
			x, y := atoi(a[:na]), atoi(b[:nb])
			if x != y {
				if x < y {
					return -1
				}
				return 1
			}
			a, b = a[na:], b[nb:]
		case na > 0:
			// 数字段比字母段靠后：beta < beta1
			return 1
		case nb > 0:
			return -1
		default:
			if a[0] != b[0] {
				if a[0] < b[0] {
					return -1
				}
				return 1
			}
			a, b = a[1:], b[1:]
		}
	}
	switch {
	case len(a) == 0 && len(b) == 0:
		return 0
	case len(a) == 0:
		return -1
	default:
		return 1
	}
}

func numPrefix(s string) int {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return i
}

func atoi(s string) int {
	n := 0
	for _, r := range s {
		n = n*10 + int(r-'0')
	}
	return n
}

func splitVersion(v string) ([]int, string) {
	v = strings.TrimSpace(strings.TrimPrefix(strings.ToLower(v), "v"))
	mainPart := v
	suffix := ""
	if i := strings.IndexAny(v, "-+"); i >= 0 {
		mainPart = v[:i]
		suffix = v[i+1:]
	}
	nums := []int{}
	for _, p := range strings.Split(mainPart, ".") {
		nums = append(nums, atoi(digitsOnly(p)))
	}
	return nums, suffix
}

func digitsOnly(s string) string {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return s[:i]
}
