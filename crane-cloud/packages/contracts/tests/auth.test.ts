import { describe, expect, it } from "vitest";
import {
  deviceRegistrationRequestSchema,
  deviceRefreshRequestSchema,
  deviceTokenPairSchema,
  registerOwnedRoleRequestSchema,
} from "../src/index.js";
import { VALID_UUID } from "./primitives.test.js";
import { host, client } from "./device.test.js";

describe("deviceRegistrationRequestSchema (upstream)", () => {
  it("accepts host/client registration requests with v=1", () => {
    expect(deviceRegistrationRequestSchema.safeParse({ v: 1, device: host }).success).toBe(true);
    expect(deviceRegistrationRequestSchema.safeParse({ v: 1, device: client }).success).toBe(true);
  });

  it("rejects wrong version, missing device, and extra fields", () => {
    expect(deviceRegistrationRequestSchema.safeParse({ v: 2, device: host }).success).toBe(false);
    expect(deviceRegistrationRequestSchema.safeParse({ device: host }).success).toBe(false);
    expect(
      deviceRegistrationRequestSchema.safeParse({ v: 1, device: host, enrollmentCode: "abc" })
        .success,
    ).toBe(false); // strict: upstream request carries no enrollmentCode
  });

  it("registerOwnedRoleRequestSchema has the same shape", () => {
    expect(registerOwnedRoleRequestSchema.safeParse({ v: 1, device: client }).success).toBe(true);
  });
});

describe("deviceRefreshRequestSchema (upstream auth/refresh)", () => {
  it("requires deviceId and a bounded refreshToken (>=16 chars)", () => {
    expect(
      deviceRefreshRequestSchema.safeParse({ deviceId: VALID_UUID, refreshToken: "tok.abc.def.ghij" })
        .success,
    ).toBe(true);
    expect(
      deviceRefreshRequestSchema.safeParse({ deviceId: VALID_UUID, refreshToken: "short" }).success,
    ).toBe(false);
    expect(deviceRefreshRequestSchema.safeParse({ refreshToken: "tok.abc.def.ghi" }).success).toBe(
      false,
    );
  });
});

describe("deviceTokenPairSchema (upstream token pair)", () => {
  const pair = {
    accessToken: "a".repeat(32),
    accessTokenExpiresAt: 1767225600000,
    refreshToken: "r".repeat(32),
    refreshTokenExpiresAt: 1769904000000,
  };
  it("accepts epoch-ms expiries", () => {
    expect(deviceTokenPairSchema.safeParse(pair).success).toBe(true);
  });
  it("rejects non-integer / negative expiries and short tokens", () => {
    expect(
      deviceTokenPairSchema.safeParse({ ...pair, accessTokenExpiresAt: 1.5 }).success,
    ).toBe(false);
    expect(
      deviceTokenPairSchema.safeParse({ ...pair, refreshTokenExpiresAt: -1 }).success,
    ).toBe(false);
    expect(
      deviceTokenPairSchema.safeParse({ ...pair, accessToken: "abc" }).success,
    ).toBe(false);
  });
});
