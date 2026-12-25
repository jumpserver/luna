import { describe, expect, it } from "vitest";
import { svncDiagnosis } from "./svncDiagnosis";

describe("SVNC diagnostics", () => {
  it("uses the cause from the proxy and only copies an actual session ID", () => {
    const sessionId = "bbbbbbbb-1111-2222-3333-444444444444";
    expect(svncDiagnosis("SVNC", { code: 1007, message: "SVNC-1003", sessionId })).toMatchObject({
      code: "SVNC-1003",
      stage: "Gateway",
      sessionId
    });
    expect(svncDiagnosis("svnc", { code: 769, message: "SVNC-2002" })?.code).toBe("SVNC-2002");
  });
  it.each([515, 1007])("does not guess a cause or forward untrusted text for %i", (code) => {
    for (const message of ["SVNC-9999", "constructor", "SVNC-2001 secret", "Gateway failed."]) {
      const result = svncDiagnosis("svnc", { code, message, sessionId: "token secret" });
      expect(result?.code).toBe("SVNC-0000");
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });
  it("preserves native failures for other protocols, idle, revoked and terminated sessions", () => {
    for (const name of ["rdp", "vnc", "ssh"])
      expect(svncDiagnosis(name, { code: 1007, message: "SVNC-1003" })).toBeUndefined();
    for (const code of [1003, 1004, 1005, 1009, 1010, 1011, 771])
      expect(svncDiagnosis("svnc", { code, message: "SVNC-1003" })).toBeUndefined();
    expect(svncDiagnosis("svnc")).toBeUndefined();
  });
});

it.each(["SVNC-5001", "SVNC-5002", "SVNC-5003", "SVNC-5004"])("limits %s to SVNC confirmation", (message) => {
  expect(svncDiagnosis("svnc", { code: 520, message })).toMatchObject({ code: message, stage: "Confirmation" });
  expect(svncDiagnosis("vnc", { code: 520, message })).toBeUndefined();
});
