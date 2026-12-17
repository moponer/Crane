package main

import (
	"fmt"
	"os"
	"strconv"
	"syscall"
	"unsafe"
)

type lastInputInfo struct {
	cbSize uint32
	dwTime uint32
}

var (
	controlUser32        = syscall.NewLazyDLL("user32.dll")
	procGetLastInputInfo = controlUser32.NewProc("GetLastInputInfo")
	controlKernel32      = syscall.NewLazyDLL("kernel32.dll")
	procGetTickCount     = controlKernel32.NewProc("GetTickCount")
)

func lastInputIdleSeconds() float64 {
	info := lastInputInfo{cbSize: uint32(unsafe.Sizeof(lastInputInfo{}))}
	if r, _, _ := procGetLastInputInfo.Call(uintptr(unsafe.Pointer(&info))); r == 0 {
		return -1
	}
	tick, _, _ := procGetTickCount.Call()
	elapsed := uint32(tick) - info.dwTime
	return float64(elapsed) / 1000
}

func controlIdleTimeoutSeconds() float64 {
	value := os.Getenv("CRANE_COMPUTER_USE_CONTROL_IDLE_TIMEOUT")
	if value == "" {
		return 10
	}
	seconds, err := strconv.ParseFloat(value, 64)
	if err != nil || seconds < 0 {
		return 10
	}
	return seconds
}

func controlGatedTool(name string) bool {
	switch name {
	case "click", "drag", "scroll", "type_text", "press_key", "set_value", "perform_secondary_action",
		"activate_window", "set_window_state", "set_window_rect", "launch_app", "set_clipboard":
		return true
	default:
		return false
	}
}

// controlGate refuses a direct input/tool call while the user is actively using the computer.
// It mirrors Windows-MCP's relaxed desktop-control idea in a minimal form.
func (s *service) controlGate() *toolCallResult {
	if !s.controlEnabled {
		return nil
	}
	idle := lastInputIdleSeconds()
	timeout := controlIdleTimeoutSeconds()
	if idle >= 0 && idle < timeout {
		s.controlOwner = "user"
		result := textResult(fmt.Sprintf(
			"USER_CONTROL: the user is using the computer (last input %.1fs ago, idle timeout %.1fs). Wait for the user to be idle, then retry.",
			idle, timeout,
		), true)
		return &result
	}
	s.controlOwner = "ai"
	return nil
}

func (s *service) controlStatus(release bool) toolCallResult {
	if !s.controlEnabled {
		return textResult(`{"ok":true,"enabled":false,"state":"disabled"}`, false)
	}
	if release {
		s.controlOwner = "none"
	}
	owner := s.controlOwner
	if owner == "" {
		owner = "none"
	}
	idle := lastInputIdleSeconds()
	timeout := controlIdleTimeoutSeconds()
	wait := timeout - idle
	if wait < 0 {
		wait = 0
	}
	state := owner
	if owner == "none" {
		state = "idle"
	}
	return textResult(fmt.Sprintf(
		`{"ok":true,"enabled":true,"state":%q,"owner":%q,"idle_seconds":%.1f,"idle_timeout_seconds":%.1f,"wait_seconds":%.1f}`,
		state, owner, idle, timeout, wait,
	), false)
}
