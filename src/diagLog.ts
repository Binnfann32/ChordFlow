/**
 * 真机诊断日志。
 *
 * 只在桌面壳里、且进程带 `CHORDFLOW_MIDI_DIAG=1` 启动时启用；启用后 `diag()` 把行写进
 * `%APPDATA%\com.chordflow.desktop\midi-diag.log`。没启用时 `diag()` 是一次空函数调用，
 * 不留任何开销，浏览器里恒为空。
 *
 * 用途：热插拔这类只能在真机上复现、又看不到 DevTools 的问题，靠它把「消息到没到 JS」
 * 「端口开成功没有」落到文件里，而不是靠猜。
 */
type Sink = (line: string) => void;

let sink: Sink | null = null;

export function setDiagSink(f: Sink | null): void {
  sink = f;
}

export function diagOn(): boolean {
  return sink !== null;
}

export function diag(line: string): void {
  if (!sink) return;
  try {
    sink(line);
  } catch {
    // 诊断本身失败绝不能影响主流程
  }
}

/** 端口 id 是 `\\?\usb#vid_...#{guid}\name` 这种长串，日志里只留末尾便于辨认 */
export function shortPortId(id: string | null | undefined): string {
  if (!id) return '(none)';
  const parts = id.split(/[\\#&]/).filter(Boolean);
  const tail = parts[parts.length - 1] ?? id;
  return tail.length > 28 ? `${tail.slice(0, 28)}…` : tail;
}
