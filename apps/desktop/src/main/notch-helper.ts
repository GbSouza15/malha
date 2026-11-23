import type { MediaState } from "../shared/api";

// O ajudante do entalhe no Windows: um PowerShell que fica rodando junto com o Malha e
// - lê o que está tocando pelos controles de mídia do Windows (Spotify, navegador, qualquer player que apareça ali);
// - toca/pausa, avança e volta;
// - avisa quando o app da frente está em tela cheia (jogo, vídeo), para o entalhe sair do caminho, e quando ele ocupa
//   o alto da tela principal (navegador maximizado, com as abas lá em cima), para o entalhe encolher.
// Nada para instalar: usa as APIs que já vêm no Windows 10/11. Conversa por linhas JSON (stdout) e comandos (stdin).

export const HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class MalhaWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, int flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  // 0: nada no caminho; 1: a janela da frente ocupa o alto da tela principal (no meio); 2: tela cheia
  public static int State(int ownPid) {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return 0;
    // A janela do próprio Malha também conta (o entalhe afina sobre a barra de título dele); a do entalhe nunca
    // fica na frente, porque não pega o foco
    var c = new System.Text.StringBuilder(256); GetClassName(h, c, 256);
    string k = c.ToString();
    if (k == "Progman" || k == "WorkerW" || k == "Shell_TrayWnd") return 0;
    RECT r; if (!GetWindowRect(h, out r)) return 0;
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return 0;
    if (r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B) return 2;
    // O entalhe fica no meio do alto da tela principal: só conta a janela que passa por ali
    if ((mi.dwFlags & 1) == 0) return 0;
    int mid = (mi.rcMonitor.L + mi.rcMonitor.R) / 2;
    if (r.T <= mi.rcWork.T + 8 && r.L <= mid && r.R >= mid && (r.B - r.T) > 200) return 1;
    return 0;
  }
}
"@
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`" + `1' })[0]
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(5000) | Out-Null; $t.Result }
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$ownPid = [int]$env:MALHA_PID
# [Console]::In lê de forma bloqueante mesmo no ReadLineAsync: com o stdin aberto, o laço travaria esperando o
# primeiro comando. Um StreamReader sobre o stdin lê de verdade em segundo plano.
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$pending = $stdin.ReadLineAsync()
# Com a saída num pipe, o PowerShell guarda as linhas num buffer: cada uma sai na hora
function Emit([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
$lastMedia = ''; $lastTrack = ''; $lastFs = $null
function Cover($props) {
  try {
    if (-not $props.Thumbnail) { return $null }
    $stream = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $size = [uint32]$stream.Size
    if ($size -eq 0 -or $size -gt 2000000) { return $null }
    $reader = [Windows.Storage.Streams.DataReader]::new($stream.GetInputStreamAt(0))
    Await ($reader.LoadAsync($size)) ([UInt32]) | Out-Null
    $bytes = New-Object byte[] $size
    $reader.ReadBytes($bytes)
    return 'data:' + $stream.ContentType + ';base64,' + [Convert]::ToBase64String($bytes)
  } catch { return $null }
}
$tick = 0
while ($true) {
  # O Malha fechou de repente (sem fechar o pipe): sai junto. Conferido a cada ~7 s; o pipe fechado já encerra antes.
  $tick++
  if ($ownPid -and ($tick % 10 -eq 0) -and -not (Get-Process -Id $ownPid -ErrorAction SilentlyContinue)) { break }
  if ($pending.IsCompleted) {
    $cmd = $pending.Result
    if ($null -eq $cmd) { break }
    $s = $mgr.GetCurrentSession()
    if ($s) {
      switch ($cmd.Trim()) {
        'toggle' { Await ($s.TryTogglePlayPauseAsync()) ([bool]) | Out-Null }
        'next' { Await ($s.TrySkipNextAsync()) ([bool]) | Out-Null }
        'prev' { Await ($s.TrySkipPreviousAsync()) ([bool]) | Out-Null }
      }
      $lastMedia = ''
    }
    $pending = $stdin.ReadLineAsync()
  }
  $st = [MalhaWin]::State($ownPid)
  if ($st -ne $lastFs) { $lastFs = $st; Emit((@{ t = 'fs'; fullscreen = ($st -eq 2); top = ($st -eq 1) } | ConvertTo-Json -Compress)) }
  $s = $mgr.GetCurrentSession()
  if ($s) {
    $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $info = $s.GetPlaybackInfo()
    $m = @{ t = 'media'; app = $s.SourceAppUserModelId; title = $p.Title; artist = $p.Artist; status = "$($info.PlaybackStatus)"; canPrev = $info.Controls.IsPreviousEnabled; canNext = $info.Controls.IsNextEnabled }
    $track = "$($m.app)|$($m.title)|$($m.artist)"
    if ($track -ne $lastTrack) { $lastTrack = $track; $m.cover = Cover $p }
    $json = $m | ConvertTo-Json -Compress
    $key = "$track|$($m.status)|$($m.canPrev)|$($m.canNext)"
    if ($key -ne $lastMedia -or $m.ContainsKey('cover')) { $lastMedia = $key; Emit($json) }
  } elseif ($lastMedia -ne 'none') {
    $lastMedia = 'none'; $lastTrack = ''
    Emit('{"t":"media","none":true}')
  }
  Start-Sleep -Milliseconds 700
}
`;

export type HelperLine = ({ t: "media" } & MediaState) | { t: "fs"; fullscreen: boolean; top: boolean };

/** Uma linha do ajudante; qualquer outra coisa (aviso do PowerShell) é ignorada. */
export function parseHelperLine(line: string): HelperLine | null {
  const s = line.trim();
  if (!s.startsWith("{")) return null;
  try {
    const j = JSON.parse(s) as Record<string, unknown>;
    if (j["t"] === "fs" && typeof j["fullscreen"] === "boolean") return { t: "fs", fullscreen: j["fullscreen"], top: j["top"] === true };
    if (j["t"] !== "media") return null;
    if (j["none"] === true) return { t: "media", none: true };
    const str = (k: string) => (typeof j[k] === "string" ? (j[k] as string) : undefined);
    const cover = j["cover"];
    return {
      t: "media",
      ...(str("app") ? { app: str("app") } : {}),
      ...(str("title") ? { title: str("title") } : {}),
      ...(str("artist") ? { artist: str("artist") } : {}),
      ...(str("status") ? { status: str("status") } : {}),
      canPrev: j["canPrev"] === true,
      canNext: j["canNext"] === true,
      // Só aceita imagem embutida (nada de endereço externo na tela)
      ...("cover" in j ? { cover: typeof cover === "string" && /^data:image\/[a-z+.-]+;base64,/i.test(cover) ? cover : null } : {}),
    };
  } catch {
    return null;
  }
}

export { appLabel } from "../shared/notchMedia";
