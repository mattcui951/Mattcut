import { execFileSync } from 'node:child_process'

/** The numbers of the formats in the clipboard of Windows, without any content. Nothing when they cannot be read. */
export function clipboardFormats(): number[] | undefined {
  if (process.platform !== 'win32') return
  try {
    const answer = execFileSync('powershell', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'
      $api = Add-Type -PassThru -Name Formats -Namespace Test -MemberDefinition '[DllImport("user32.dll")] public static extern bool GetUpdatedClipboardFormats(uint[] formats, uint size, out uint count);'
      $formats = New-Object uint32[] 256; $count = [uint32]0
      if (-not $api::GetUpdatedClipboardFormats($formats, 256, [ref]$count)) { exit 1 }
      "read $($formats | Select-Object -First $count)"`], { encoding: 'utf8' }).trim()
    if (/^read( \d+)*$/.test(answer)) return answer.split(' ').slice(1).map(Number)
  } catch {
    return
  }
}

/** Whether all of it can be put back: nothing, or only CF_TEXT, CF_OEMTEXT, CF_UNICODETEXT and CF_LOCALE. */
export const onlyText = (formats: number[] | undefined) => !!formats?.every((format) => [1, 7, 13, 16].includes(format))
