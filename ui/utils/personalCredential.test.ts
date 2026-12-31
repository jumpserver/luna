import type { PersonalAssetCredential } from "~/types";
import { describe, expect, it } from "vitest";
import { credentialPayload } from "./personalCredential";

const form = {
  asset: "a",
  protocol: "ssh",
  username: " ops ",
  comment: "prod",
  secret_type: "password",
  is_active: true
};
const credential: PersonalAssetCredential = {
  ...form,
  id: "c",
  asset: { id: "a", name: "db", address: "db" },
  has_secret: true,
  version: 7
};

describe("personal credential changes", () => {
  it("sends identity only on create, and never stores a form secret in metadata", () => {
    expect(credentialPayload(undefined, { ...form, ...{ secret: "input" } }, "encoded")).toEqual({
      ...form,
      username: "ops",
      secret: "encoded"
    });
  });
  it("keeps the secret on an ordinary versioned edit", () => {
    expect(credentialPayload(credential, { ...form, is_active: false }, "")).toEqual({
      expected_version: 7,
      is_active: false,
      comment: "prod",
      secret_type: "password"
    });
    expect(credentialPayload(credential, form, "replacement")).toMatchObject({
      expected_version: 7,
      secret: "replacement"
    });
  });
});
