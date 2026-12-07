<#
.SYNOPSIS
Download the embedding model the semantic sidecar expects.

.DESCRIPTION
The repository never ships weights. Run this once, with network access, and it
puts an ONNX copy of bge-small-zh-v1.5 under embed/models/bge-small-zh-v1.5-int8
so embed/service.py can find it automatically.

The first URL is the official Hugging Face repo (MIT-licensed code and weights).
If it is unreachable, pass -Mirror to try hf-mirror.com instead.

.PARAMETER Mirror
Try https://hf-mirror.com instead of huggingface.co.

.PARAMETER Force
Re-download even when the files already exist.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File tools/get-embed-model.ps1
.EXAMPLE
powershell -ExecutionPolicy Bypass -File tools/get-embed-model.ps1 -Mirror
#>
param(
  [switch]$Mirror,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root 'embed\models\bge-small-zh-v1.5-int8'
# BAAI's own repo ships PyTorch weights; the ONNX conversion lives in Xenova's
# repo, which is what the sidecar needs. Official first, mirror when asked.
$repo = if ($Mirror) { 'https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main' } else { 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main' }
$base = $repo

$files = @(
  @{ name = 'model.onnx'; url = "$base/onnx/model_quantized.onnx"; min = 5MB },
  @{ name = 'tokenizer.json'; url = "$base/tokenizer.json"; min = 100KB }
)

New-Item -ItemType Directory -Force -Path $target | Out-Null

foreach ($file in $files) {
  $dest = Join-Path $target $file.name
  if ((Test-Path -LiteralPath $dest) -and -not $Force) {
    $size = (Get-Item -LiteralPath $dest).Length
    if ($size -ge $file.min) { Write-Host "skip $($file.name) ($size bytes)"; continue }
  }
  Write-Host "get  $($file.name) <- $($file.url)"
  try {
    Invoke-WebRequest -Uri $file.url -OutFile $dest -TimeoutSec 300 -MaximumRedirection 5
  } catch {
    Remove-Item -LiteralPath $dest -ErrorAction SilentlyContinue
    throw "download failed for $($file.name): $($_.Exception.Message). Check the network, or run with -Mirror, or place the files manually in $target"
  }
  $size = (Get-Item -LiteralPath $dest).Length
  if ($size -lt $file.min) { throw "$($file.name) looks truncated ($size bytes)" }
  Write-Host "ok   $($file.name) ($size bytes)"
}

Write-Host ''
Write-Host "model ready: $target"
Write-Host 'Start the sidecar: python embed/service.py --port 8769'
