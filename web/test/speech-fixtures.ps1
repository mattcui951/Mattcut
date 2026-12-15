# Windows-only, offline voices for the end-to-end speech test.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '../..')
$out = Join-Path $root '.audit'
New-Item -ItemType Directory -Path $out -Force | Out-Null
Add-Type -AssemblyName System.Speech
function Write-SpeechFixture([string]$Voice, [string]$File, [string[]]$Lines) {
    $speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
        $speaker.SelectVoice($Voice)
        $speaker.Rate = -1
        $speaker.SetOutputToWaveFile((Join-Path $out $File))
        foreach ($line in $Lines) { $speaker.Speak($line) }
    } finally {
        $speaker.Dispose()
    }
}
Write-SpeechFixture 'Microsoft Zira Desktop' 'mic-test.wav' @('The train leaves at nine in the morning.', 'Please bring your ticket to the station.')
Write-SpeechFixture 'Microsoft David Desktop' 'other-voice.wav' @('Welcome to the garden.', 'The flowers are beautiful today.')
ffmpeg -v error -y -i (Join-Path $root 'web/public/demo/1.mp4') -i (Join-Path $out 'mic-test.wav') -map 0:v -map 1:a -c:v copy -c:a aac -ar 48000 -shortest -movflags +faststart (Join-Path $out 'speech-camera.mp4')
if ($LASTEXITCODE) { throw 'FFmpeg could not prepare the camera fixture.' }
$alternate = '[0:a]atrim=end=2.84,asetpts=PTS-STARTPTS[a];[1:a]atrim=end=2.1,asetpts=PTS-STARTPTS[b];[0:a]atrim=start=2.84,asetpts=PTS-STARTPTS[c];[1:a]atrim=start=2.1,asetpts=PTS-STARTPTS[d];[a][b][c][d]concat=n=4:v=0:a=1[mix]'
ffmpeg -v error -y -i (Join-Path $out 'mic-test.wav') -i (Join-Path $out 'other-voice.wav') -filter_complex $alternate -map '[mix]' (Join-Path $out 'dialogue.wav')
if ($LASTEXITCODE) { throw 'FFmpeg could not prepare the alternating dialogue.' }
