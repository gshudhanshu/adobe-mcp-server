import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Wait until a file exists and its size stops changing (AE writes PNGs asynchronously). */
export async function waitForStableFile(file: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) {
      const size = fs.statSync(file).size;
      if (size > 0 && size === last) {
        if (++stable >= 2) return;
      } else {
        stable = 0;
      }
      last = size;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${file}`);
}

/**
 * Downscale an image so its longest side is at most `maxSize`, as JPEG.
 * Uses tools that ship with the OS (no native npm deps). Falls back to the
 * original PNG if resizing is unavailable.
 */
export async function shrinkImage(src: string, maxSize: number, quality = 85, background?: number[]): Promise<{ data: Buffer; mimeType: string }> {
  const [br, bgc, bb] = (background ?? [0, 0, 0]).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
  const out = src.replace(/\.png$/i, "") + `.${maxSize}.jpg`;
  try {
    if (process.platform === "win32") {
      const ps = `
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile('${src.replace(/'/g, "''")}')
try {
  $scale = [Math]::Min(1.0, ${maxSize} / [Math]::Max($img.Width, $img.Height))
  $w = [int][Math]::Max(1, [Math]::Round($img.Width * $scale)); $h = [int][Math]::Max(1, [Math]::Round($img.Height * $scale))
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::FromArgb(255, ${br}, ${bgc}, ${bb}))
  $g.DrawImage($img, 0, 0, $w, $h)
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $p = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${quality})
  $bmp.Save('${out.replace(/'/g, "''")}', $codec, $p)
  $g.Dispose(); $bmp.Dispose()
} finally { $img.Dispose() }`;
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 20_000 });
    } else if (process.platform === "darwin") {
      await run("sips", ["-Z", String(maxSize), "-s", "format", "jpeg", "-s", "formatOptions", String(quality), src, "--out", out], { timeout: 20_000 });
    } else {
      throw new Error("no resizer");
    }
    const data = fs.readFileSync(out);
    fs.unlinkSync(out);
    return { data, mimeType: "image/jpeg" };
  } catch {
    return { data: fs.readFileSync(src), mimeType: "image/png" };
  }
}
