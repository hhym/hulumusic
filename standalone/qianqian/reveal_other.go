//go:build !windows

package qianqian

import "os/exec"

func explorerSelect(p string) *exec.Cmd { return exec.Command("explorer", "/select,"+p) }
