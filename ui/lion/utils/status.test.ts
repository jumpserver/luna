import { describe, expect, it } from "vitest";
import { getUploadErrorMessage } from "./status";

const t = (key: string) => key;

describe("lion upload errors", () => {
  it.each([
    [771, "FileUploadPermissionDenied"],
    [516, "FileUploadDirectoryNotFound"],
    [515, "FileUploadFailedRetry"]
  ] as const)("translates Guacamole upload ACK %i independently of its message", (code, key) => {
    const status = { code, message: "SFTP: Open failed" };
    expect(getUploadErrorMessage(Object.assign(new Error(status.message), { status }), t)).toBe(key);
  });

  it("scopes SVNC file permission feedback to the transfer", () => {
    const error = { status: { code: 771 } };
    expect(getUploadErrorMessage(error, t, "svnc")).toContain("SVNC-4001");
    expect(getUploadErrorMessage(error, t, "rdp")).toBe("FileUploadPermissionDenied");
  });

  it("keeps direct error codes and gives upload failures specific messages", () => {
    expect(getUploadErrorMessage({ code: 771 }, t)).toBe("FileUploadPermissionDenied");
    expect(getUploadErrorMessage({ code: 516 }, t)).toBe("FileUploadDirectoryNotFound");
    expect(getUploadErrorMessage({ code: 1004 }, t)).toBe("JMSErrPermissionExpired");
  });

  it.each([{ status: 403 }, { status: 404 }, { status: 516 }, new Error("internal details"), null])(
    "does not infer a remote filesystem error from HTTP or unknown failures",
    (error) => {
      expect(getUploadErrorMessage(error, t)).toBe("FileUploadFailedRetry");
    }
  );
});
