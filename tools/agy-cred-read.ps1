$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class AgyCredRead {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredRead(string target, int type, int reserved, out IntPtr ptr);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr ptr);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
}
"@
$ptr = [IntPtr]::Zero
if (-not [AgyCredRead]::CredRead('gemini:antigravity', 1, 0, [ref]$ptr)) { exit 2 }
$cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][AgyCredRead+CREDENTIAL])
$bytes = New-Object byte[] $cred.CredentialBlobSize
[System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
[AgyCredRead]::CredFree($ptr)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$text = [System.Text.Encoding]::UTF8.GetString($bytes)
[Console]::Out.Write($text)
