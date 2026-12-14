# Reinstall the Photoshop plugin from this checkout and start Photoshop.
# Run from your own terminal (not from a sandboxed AI app), in the repo folder.
$ps = Get-Process -Name 'Photoshop' -ErrorAction SilentlyContinue
if ($ps) { $null = $ps.CloseMainWindow(); $ps.WaitForExit(30000) | Out-Null; if (-not $ps.HasExited) { Write-Host 'Photoshop is still open (unsaved work?). Close it and run again.'; exit 1 } }
node dist/index.js install photoshop
$exe = Get-ChildItem 'C:\Program Files\Adobe' -Directory -Filter 'Adobe Photoshop*' | Sort-Object Name -Descending | Select-Object -First 1
Start-Process (Join-Path $exe.FullName 'Photoshop.exe')
