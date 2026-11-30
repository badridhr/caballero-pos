param(
  [Parameter(Mandatory=$true)][string]$PrinterName,
  [Parameter(Mandatory=$true)][string]$DataFile
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace PosRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DocInfo {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }

  public static class Spooler {
    [DllImport("winspool.drv", EntryPoint="OpenPrinterW", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern bool OpenPrinter(string name, out IntPtr printer, IntPtr defaults);
    [DllImport("winspool.drv", EntryPoint="StartDocPrinterW", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    public static extern int StartDocPrinter(IntPtr printer, int level, [In] DocInfo info);
    [DllImport("winspool.drv", SetLastError=true)]
    public static extern bool StartPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError=true)]
    public static extern bool WritePrinter(IntPtr printer, byte[] bytes, int count, out int written);
    [DllImport("winspool.drv", SetLastError=true)]
    public static extern bool EndPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError=true)]
    public static extern bool EndDocPrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError=true)]
    public static extern bool ClosePrinter(IntPtr printer);
  }
}
'@

$bytes = [System.IO.File]::ReadAllBytes($DataFile)
$handle = [IntPtr]::Zero
if (-not [PosRawPrint.Spooler]::OpenPrinter($PrinterName, [ref]$handle, [IntPtr]::Zero)) {
  throw "Windows ne peut pas ouvrir l'imprimante '$PrinterName'. Code $([Runtime.InteropServices.Marshal]::GetLastWin32Error())."
}

$doc = New-Object PosRawPrint.DocInfo
$doc.pDocName = 'Etiquette de prix POS'
$doc.pOutputFile = $null
$doc.pDataType = 'RAW'
$docId = 0
try {
  $docId = [PosRawPrint.Spooler]::StartDocPrinter($handle, 1, $doc)
  if ($docId -eq 0) { throw "Windows n'a pas accepté le travail RAW. Code $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
  if (-not [PosRawPrint.Spooler]::StartPagePrinter($handle)) { throw "Impossible de démarrer la page. Code $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
  $written = 0
  if (-not [PosRawPrint.Spooler]::WritePrinter($handle, $bytes, $bytes.Length, [ref]$written)) { throw "Échec d'envoi à l'imprimante. Code $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
  if ($written -ne $bytes.Length) { throw "Envoi incomplet à l'imprimante ($written/$($bytes.Length) octets)." }
  if (-not [PosRawPrint.Spooler]::EndPagePrinter($handle)) { throw "Impossible de terminer la page. Code $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
  if (-not [PosRawPrint.Spooler]::EndDocPrinter($handle)) { throw "Impossible de terminer le travail. Code $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
  $docId = 0
} finally {
  if ($docId -ne 0) { [void][PosRawPrint.Spooler]::EndDocPrinter($handle) }
  [void][PosRawPrint.Spooler]::ClosePrinter($handle)
}
