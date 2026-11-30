param(
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y,
  [int]$OwnerPid = 0
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class CraneWindowHit
{
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT p);

    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out RECT rect, int size);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    // Walk the z-order from the point downwards, skipping our own overlay
    // windows (same Electron PID) so the caller sees the window underneath.
    public static IntPtr TopWindowAt(int x, int y, int ownerPid)
    {
        POINT point;
        point.X = x;
        point.Y = y;
        IntPtr hWnd = GetAncestor(WindowFromPoint(point), 2); // GA_ROOT
        int guard = 0;
        while (hWnd != IntPtr.Zero && guard++ < 64)
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid != (uint)ownerPid && IsWindowVisible(hWnd))
            {
                return hWnd;
            }
            hWnd = GetAncestor(GetWindow(hWnd, 2), 2); // GW_HWNDNEXT
        }
        return IntPtr.Zero;
    }

    public static RECT Bounds(IntPtr hWnd)
    {
        RECT rect;
        // DWMWA_EXTENDED_FRAME_BOUNDS = 9 excludes the invisible resize border.
        if (DwmGetWindowAttribute(hWnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) != 0)
        {
            GetWindowRect(hWnd, out rect);
        }
        return rect;
    }

    public static string Title(IntPtr hWnd)
    {
        StringBuilder text = new StringBuilder(512);
        GetWindowText(hWnd, text, 512);
        return text.ToString();
    }
}
"@

$hWnd = [CraneWindowHit]::TopWindowAt($X, $Y, $OwnerPid)
if ($hWnd -eq [IntPtr]::Zero) {
  exit 1
}

$rect = [CraneWindowHit]::Bounds($hWnd)
if ($rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) {
  exit 1
}

[pscustomobject]@{
  left = $rect.Left
  top = $rect.Top
  right = $rect.Right
  bottom = $rect.Bottom
  title = [CraneWindowHit]::Title($hWnd)
} | ConvertTo-Json -Compress
