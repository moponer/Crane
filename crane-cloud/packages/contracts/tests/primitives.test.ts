import { describe, expect, it } from "vitest";
import { TimestampSchema, UuidSchema } from "../src/index.js";

export const VALID_KEY =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFA"; // 43-char canonical base64url (32 bytes), canonical tail char
export const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";

describe("UuidSchema", () => {
  it("accepts hyphenated UUIDs", () => {
    expect(UuidSchema.safeParse(VALID_UUID).success).toBe(true);
  });
  it("rejects non-UUID and non-variant values", () => {
    expect(UuidSchema.safeParse("not-a-uuid").success).toBe(false);
    expect(UuidSchema.safeParse("550e8400e29b41d4a716446655440000").success).toBe(false);
    // variant must be 8/9/a/b
    expect(UuidSchema.safeParse("550e8400-e29b-41d4-7716-446655440000").success).toBe(false);
  });
});

describe("TimestampSchema", () => {
  it("accepts RFC 3339 timestamps", () => {
    expect(TimestampSchema.safeParse("2026-01-01T00:00:00Z").success).toBe(true);
    expect(TimestampSchema.safeParse("2026-01-01T00:00:00.123+08:00").success).toBe(true);
  });
  it("rejects loose dates", () => {
    expect(TimestampSchema.safeParse("2026-01-01").success).toBe(false);
    expect(TimestampSchema.safeParse("2026-01-01 00:00:00Z").success).toBe(false);
  });
});
