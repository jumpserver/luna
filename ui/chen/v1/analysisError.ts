import { chenErrorText } from "~/chen/utils/errorMessages";
import { ChenGoError } from "./api";

type Translate = (key: string, values?: Record<string, string | number>) => string;

export function isRetryableAnalysisError(cause: unknown): boolean {
  return cause instanceof ChenGoError && cause.code === "console_busy";
}

export function formatAnalysisEditorError(cause: unknown, t: Translate): string {
  const fallback = t("Chen.GoV1SelectExecutionRange");
  if (!cause) return fallback;
  const code =
    typeof cause === "object" && "code" in cause && typeof (cause as { code?: unknown }).code === "string"
      ? (cause as { code: string }).code
      : "";
  if (code === "analysis_failed") return fallback;
  const reason = chenErrorText(cause, t).trim();
  if (!reason || reason === fallback || reason === t("Chen.Errors.analysis_failed")) return fallback;
  if (reason.includes("\n")) return `${fallback}\n${reason}`;
  return `${fallback} (${reason})`;
}
