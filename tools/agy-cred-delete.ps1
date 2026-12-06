$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class AgyCredDelete {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredDelete(string target, int type, int reserved);
}
"@
[void][AgyCredDelete]::CredDelete('gemini:antigravity', 1, 0)
Write-Output 'ok'
