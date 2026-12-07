import { describe, expect, it } from "vitest";
import { formatAnalysisEditorError, isRetryableAnalysisError } from "./analysisError";
import { ChenGoError } from "./api";

const messages: Record<string, string> = {
  "Chen.GoV1SelectExecutionRange": "Cannot determine the current statement. Select SQL explicitly or use Run all.",
  "Chen.Errors.analysis_failed":
    "Could not determine SQL statement boundaries. Select the SQL explicitly or use Run all.",
  "Chen.Errors.console_busy": "This query connection is busy. Wait for the current operation to finish.",
  "Chen.Errors.sql_parse_error": "SQL parsing failed. Check the syntax and database dialect.",
  "Chen.Errors.database_syntax": "The SQL syntax is invalid. Check the statement.",
  "Chen.Errors.original_detail": "Original diagnostic details",
  "Chen.Errors.unexpected_error": "The operation failed. Check the details or contact an administrator."
};

const t = (key: string) => messages[key] ?? key;

describe("isRetryableAnalysisError", () => {
  it("retries only transient console_busy ChenGoError failures", () => {
    expect(isRetryableAnalysisError(new ChenGoError("console_busy", "busy", 409))).toBe(true);
    expect(isRetryableAnalysisError(new ChenGoError("sql_parse_error", "syntax error", 400))).toBe(false);
    expect(isRetryableAnalysisError(new ChenGoError("analysis_failed", "cannot split", 400))).toBe(false);
    expect(isRetryableAnalysisError(new Error("console_busy"))).toBe(false);
    expect(isRetryableAnalysisError(undefined)).toBe(false);
  });
});

describe("formatAnalysisEditorError", () => {
  it("returns the base message when there is no cause", () => {
    expect(formatAnalysisEditorError(undefined, t)).toBe(messages["Chen.GoV1SelectExecutionRange"]);
  });

  it("does not repeat the same sentence when the error code is analysis_failed", () => {
    const cause = new ChenGoError(
      "analysis_failed",
      "Cannot determine statement boundaries; select SQL explicitly or use Run all",
      400
    );
    expect(formatAnalysisEditorError(cause, t)).toBe(messages["Chen.GoV1SelectExecutionRange"]);
  });

  it("appends single-line reasons in parentheses", () => {
    const cause = new ChenGoError("console_busy", "Metadata is unavailable while this console is executing", 409);
    expect(formatAnalysisEditorError(cause, t)).toBe(
      `${messages["Chen.GoV1SelectExecutionRange"]} (${messages["Chen.Errors.console_busy"]})`
    );
  });

  it("joins multi-line diagnostic reasons with a newline instead of parentheses", () => {
    const cause = new ChenGoError("sql_parse_error", "line 1: unexpected token FROM", 400);
    expect(formatAnalysisEditorError(cause, t)).toBe(
      `${messages["Chen.GoV1SelectExecutionRange"]}\n${messages["Chen.Errors.sql_parse_error"]}\nOriginal diagnostic details: line 1: unexpected token FROM`
    );
  });
});
