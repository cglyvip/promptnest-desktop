import { execFileSync } from 'node:child_process'

// Sends Ctrl+Shift+F9 as a real OS key chord so Electron's globalShortcut
// callback is what moves the window to the Quick Call page.
export function sendQuickCallChord() {
  if (process.platform !== 'win32') return false
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Hotkey { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }
"@
[Hotkey]::keybd_event(0x11,0,0,[UIntPtr]::Zero)
[Hotkey]::keybd_event(0x10,0,0,[UIntPtr]::Zero)
[Hotkey]::keybd_event(0x78,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 60
[Hotkey]::keybd_event(0x78,0,2,[UIntPtr]::Zero)
[Hotkey]::keybd_event(0x10,0,2,[UIntPtr]::Zero)
[Hotkey]::keybd_event(0x11,0,2,[UIntPtr]::Zero)
`], { encoding: 'utf8' })
  return true
}
