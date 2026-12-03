export type UpdateState = "update_available" | "up_to_date" | "untracked" | "pinned" | "error";

export interface AppUpdateInfo {
  name: string;
  image: string;
  state: UpdateState;
  protected: boolean;
  pulledNotApplied?: boolean;
  message?: string;
  checkedAt: string;
}

export interface UpdateJob {
  id: string;
  name: string;
  status: "running" | "succeeded" | "up_to_date" | "rolled_back" | "rollback_failed" | "failed";
  startedAt: string;
  finishedAt?: string;
  steps: Array<{ at: string; step: string }>;
  error?: string;
}

export interface UpdatesPayload {
  checkedAt: string | null;
  results: AppUpdateInfo[];
  protection: { patterns: string[]; saved: string[]; fromEnv: string[] };
  jobs: UpdateJob[];
}
