export const retentionOptions = [30, 90, 180, 365, 0] as const;
export type CountSettings = {
  paths: string[];
  whole: boolean;
  exclusions: string[];
  enabled: boolean;
  funnels: { steps: string[]; counts: VisibleCount[] }[];
  changed: string;
  retention: number;
  breakdowns: boolean;
  goal: string;
};
export type InsightRange = { from: string; to: string; page: string };
export type VisibleCount = number | null;
export type Counts = { total: VisibleCount; prior: VisibleCount };
export type InsightReport = CountSettings &
  InsightRange &
  Counts & {
    today: string;
    earliest: string;
    priorFrom: string | null;
    priorTo: string | null;
    rows: (Counts & { path: string; week: VisibleCount; previous: VisibleCount })[];
    series: (Counts & { from: string; to: string })[];
    devices: { name: string; views: number }[];
    sources: { name: string; views: number }[];
  };
export const dayMs = 86400000;
export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const shiftDay = (date: string, days: number) => utcDay(Date.parse(date) + days * dayMs);
