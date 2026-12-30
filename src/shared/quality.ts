export const maxRepairAttempts = 5;
export const topics = ["PROJECT", "DESIGN", "ARCHITECTURE", "DECISIONS", "TESTS", "ROADMAP"] as const;
export type Notes = Record<(typeof topics)[number], string>;
export interface Preferences {
  revision: number;
  notes: Notes;
  repairLimit: number;
  dailyCalls: number;
  protectFlows: boolean;
}
export interface Capture {
  width: number;
  data: string;
  pixels: string;
}
export interface PageResult {
  width: number;
  path: string;
  ms: number;
  bytes: number;
  warnings: string[];
  controls: number;
  steps: number;
  fields: number;
}
export interface Evidence {
  images: Capture[];
  pages: PageResult[];
}
export interface CheckStatus {
  phase: "idle" | "running" | "stale" | "passed" | "failed";
  date?: string;
  detail?: string;
  repairable?: boolean;
}
export interface Report extends Evidence {
  repairable?: boolean;
  tree: string;
  date: string;
  passed: boolean;
  summary: string;
  plan: string[];
  flows: string[];
  warnings: string[];
  visual: { width: number; changed: number }[];
  before: Capture[];
  comparedTo: string;
}
export interface AgentNote {
  key: string;
  text: string;
  updated: string;
  revision: string;
  version: string | null;
}
export interface ProjectState {
  notebook: AgentNote[];
  preferences: Preferences;
  facts: Notes;
  calls: number;
  mcp: boolean;
}
