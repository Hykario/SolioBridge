# Parse packaging scripts without running their build or distribution steps.
$ErrorActionPreference = 'Stop'
$paths = git ls-files --cached --others --exclude-standard -- '*.ps1' '*.psm1' '*.psd1'
if ($LASTEXITCODE -ne 0 -or -not $paths) { throw 'Could not enumerate PowerShell sources.' }
foreach ($path in $paths) {
    $errors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile(
        (Resolve-Path -LiteralPath $path).Path, [ref]$null, [ref]$errors
    )
    if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }
    Write-Output "Checked $path"
}
