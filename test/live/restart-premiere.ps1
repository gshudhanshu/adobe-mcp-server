# Dev helper: reinstall the Premiere plugin from this checkout and start Premiere Pro.
# Run it from your own terminal (not from inside an AI app, which may see a private AppData).
param([string]$Premiere = "C:\Program Files\Adobe\Adobe Premiere Pro 2027\Adobe Premiere Pro.exe")
node "$PSScriptRoot\..\..\dist\index.js" install premiere
Start-Process -FilePath $Premiere
