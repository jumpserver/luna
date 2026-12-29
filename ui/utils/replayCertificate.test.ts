import { expect, it, vi } from "vitest";
import recording from "./__fixtures__/replay-v1.json";
import { verifyOfflineReplay } from "./offlineReplaySignature";
import { verifyRecordingCertificate } from "./replayCertificate";

it.each(["null", "2", "[]", '"invalid"'])("rejects non-object metadata %s", async (json) => {
  const result = await verifyOfflineReplay("s.replay.json", new TextEncoder().encode(json).buffer);
  expect(result.status).toBe("invalid");
});

// Public V1 recording signed by sdk-go with a Core-enrolled three-certificate path.
it("verifies the original signature after expiry, but rejects signing outside the certificate lifetime", async () => {
  const encode = (text: string) => new TextEncoder().encode(text).buffer;
  const { name, size, sha256 } = JSON.parse(recording.manifest).files[0];
  const { protected: header, payload, signature } = recording.jws;
  const { x5c } = JSON.parse(atob(header.replaceAll("-", "+").replaceAll("_", "/")));
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2050-01-01T00:00:00Z"));
  try {
    const result = await verifyOfflineReplay(
      "s.replay.json",
      encode(recording.manifest),
      "s.replay.sig",
      encode(`${header}.${payload}.${signature}`),
      [{ name, part_size: size, part_sha256: sha256 }]
    );
    expect(result.status).toBe("matched");
    expect(result.parts_issue).toBeUndefined();
    expect(result.issuer).toBeUndefined();
    expect(result.certificate?.path).toEqual(["Enterprise Root", "Issuing CA", "JumpServer Recording Signing"]);
    await expect(verifyRecordingCertificate(x5c, "2020-01-01T00:00:00Z")).rejects.toThrow();
    await expect(verifyRecordingCertificate(x5c, result.certificate!.not_after)).rejects.toThrow();
    await expect(verifyRecordingCertificate(x5c.toReversed(), result.signed_at!)).rejects.toThrow();
  } finally {
    clock.mockRestore();
  }
});
