export type NoticeSeverity = "critical" | "warning";
export interface NoticePhrase {
  key: string;
  vars?: Record<string, string | number>;
}
export interface StorageNotice {
  id: string;
  severity: NoticeSeverity;
  disk: string | null;
  model: string | null;
  volume: string | null;
  mount: string | null;
  usedBytes: number | null;
  problems: NoticePhrase[];
  risk: NoticePhrase;
  action: NoticePhrase;
}

export function formatSize(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
