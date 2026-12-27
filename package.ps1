# Builds dist\housecall-<version>-win-x64.zip, which needs nothing else installed. Run it in PowerShell 7 with Rust and Node.
$ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $true
$version = (Get-Content "$PSScriptRoot\package.json" | ConvertFrom-Json).version
$nodeVersion = '24.22.2'; $nodeHash = 'ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2' # from nodejs.org SHASUMS256.txt
$name = "housecall-$version-win-x64"; $dist = "$PSScriptRoot\dist"; $out = "$dist\$name"
if (Test-Path $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
New-Item -ItemType Directory $out, "$out\licenses" | Out-Null

cargo build --release --locked --manifest-path "$PSScriptRoot\host\Cargo.toml" --config "$PSScriptRoot\host\.cargo\config.toml"
Copy-Item "$PSScriptRoot\host\target\release\housecall-host.exe" $out
Copy-Item "$PSScriptRoot\*" $out -Include *.js, *.cmd, install.ps1, package.json, package-lock.json, claude-settings-schema.json, README.md, LICENSE
Copy-Item "$PSScriptRoot\public" "$out\public" -Recurse
npm ci --omit=dev --prefix $out

Invoke-WebRequest "https://nodejs.org/dist/v$nodeVersion/node-v$nodeVersion-win-x64.zip" -OutFile "$dist\node.zip"
if ((Get-FileHash "$dist\node.zip").Hash -ne $nodeHash) { throw 'The Node download is not the expected file.' }
Expand-Archive "$dist\node.zip" "$dist\node"
Copy-Item "$dist\node\*\node.exe" $out
Copy-Item "$dist\node\*\LICENSE" "$out\licenses\node.txt"
# the licenses of what is compiled into housecall-host.exe; the JavaScript parts carry theirs in node_modules
$crates = (cargo metadata --format-version 1 --locked --filter-platform x86_64-pc-windows-msvc --manifest-path "$PSScriptRoot\host\Cargo.toml" | ConvertFrom-Json).packages | Where-Object source
foreach ($c in $crates) {
  $texts = Get-ChildItem (Split-Path $c.manifest_path) -File | Where-Object Name -match '^(LICEN[SC]E|COPYING|UNLICENSE)'
  "$($c.name) $($c.version): $($c.license)`n$($c.repository)`n`n$(($texts | Get-Content -Raw) -join "`n`n")" | Set-Content "$out\licenses\rust-$($c.name).txt"
}
Compress-Archive $out "$dist\$name.zip"
"$((Get-FileHash "$dist\$name.zip").Hash.ToLower())  $name.zip`n" | Set-Content -NoNewline "$dist\$name.zip.sha256"
Get-Item "$dist\$name.zip*"
