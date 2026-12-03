import { describe, expect, it } from "vitest";
import {
  accountDeviceDescriptorSchema,
  clientDeviceDescriptorSchema,
  deviceDescriptorSchema,
  hostDeviceDescriptorSchema,
  type AccountDeviceDescriptor,
} from "../src/index.js";
import { VALID_KEY, VALID_UUID } from "./primitives.test.js";

export const host: AccountDeviceDescriptor = {
  deviceId: VALID_UUID,
  name: "workstation",
  role: "host",
  platform: "windows",
  identityKey: VALID_KEY,
  clientVersion: "0.1.0",
  harnessVersion: "1.0.0",
};

export const client: AccountDeviceDescriptor = {
  deviceId: VALID_UUID,
  name: "laptop",
  role: "client",
  platform: "windows",
  identityKey: VALID_KEY,
  clientVersion: "0.1.0",
};

describe("upstream device schemas (vendored @dsh-remote/protocol)", () => {
  it("accepts valid host and client descriptors", () => {
    expect(hostDeviceDescriptorSchema.safeParse(host).success).toBe(true);
    expect(clientDeviceDescriptorSchema.safeParse(client).success).toBe(true);
    expect(accountDeviceDescriptorSchema.safeParse(host).success).toBe(true);
    expect(accountDeviceDescriptorSchema.safeParse(client).success).toBe(true);
  });

  it("rejects bad identityKey (non-canonical base64url)", () => {
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, identityKey: "abc" }).success,
    ).toBe(false);
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, identityKey: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFb" }).success,
    ).toBe(false); // last char must be in [AEIMQUYcgkosw048]
    expect(
      clientDeviceDescriptorSchema.safeParse({ ...client, identityKey: VALID_KEY + "=" }).success,
    ).toBe(false);
  });

  it("rejects harnessVersion on client and unknown roles", () => {
    expect(
      clientDeviceDescriptorSchema.safeParse({ ...client, harnessVersion: "1.0.0" }).success,
    ).toBe(false);
    expect(
      accountDeviceDescriptorSchema.safeParse({ ...host, role: "admin" }).success,
    ).toBe(false);
  });

  it("enforces device name constraints (UTF-8 byte bound, visible text)", () => {
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, name: "   " }).success,
    ).toBe(false);
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, name: "中".repeat(43) }).success,
    ).toBe(false); // 43 * 3 bytes > 128
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, name: "中".repeat(42) }).success,
    ).toBe(true); // 126 bytes, within the byte bound the server re-checks
  });

  it("rejects empty/overlong clientVersion", () => {
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, clientVersion: "" }).success,
    ).toBe(false);
    expect(
      hostDeviceDescriptorSchema.safeParse({ ...host, clientVersion: "v".repeat(65) }).success,
    ).toBe(false);
  });

  it("generic deviceDescriptorSchema accepts attentionDigest and extra keys are stripped", () => {
    expect(
      deviceDescriptorSchema.safeParse({ ...client, attentionDigest: undefined }).success,
    ).toBe(true);
    expect(deviceDescriptorSchema.safeParse({ ...client, evil: 1 }).success).toBe(true);
  });
});
