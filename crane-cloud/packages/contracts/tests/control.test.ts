import { describe, expect, it } from "vitest";
import {
  connectAcceptedPayloadSchema,
  connectRejectedPayloadSchema,
  connectRequestPayloadSchema,
  controlFrameSchema,
  createControlFrame,
  helloAckPayloadSchema,
  helloPayloadSchema,
  parseControlFrame,
  relayPayloadSchema,
  PROTOCOL_VERSION,
  type ControlFrame,
} from "../src/index.js";
import { VALID_UUID } from "./primitives.test.js";
import { host } from "./device.test.js";

const frameBase = {
  v: PROTOCOL_VERSION,
  id: VALID_UUID,
  timestamp: 1767225600000,
} as const;

describe("hello / hello.ack (upstream payload schemas)", () => {
  it("accepts a valid hello payload", () => {
    expect(
      helloPayloadSchema.safeParse({
        role: "host",
        deviceId: VALID_UUID,
        accessToken: "a".repeat(32),
        protocols: [1],
        capabilities: ["transport.relay"],
        clientVersion: "0.1.0",
        harnessVersion: "1.0.0",
      }).success,
    ).toBe(true);
  });

  it("rejects hello with duplicate protocols or bad role", () => {
    expect(
      helloPayloadSchema.safeParse({
        role: "admin",
        deviceId: VALID_UUID,
        accessToken: "a".repeat(32),
        protocols: [1],
        capabilities: [],
      }).success,
    ).toBe(false);
    expect(
      helloPayloadSchema.safeParse({
        role: "client",
        deviceId: VALID_UUID,
        accessToken: "a".repeat(32),
        protocols: [1, 1],
        capabilities: [],
      }).success,
    ).toBe(false);
  });

  it("accepts hello.ack with bounded frame sizes", () => {
    expect(
      helloAckPayloadSchema.safeParse({
        protocol: 1,
        serverVersion: "0.5.21",
        connectionSessionId: "conn-1",
        heartbeatIntervalMs: 25000,
        maxControlFrameBytes: 65536,
        maxRelayFrameBytes: 1048576,
        capabilities: ["transport.relay"],
      }).success,
    ).toBe(true);
    expect(
      helloAckPayloadSchema.safeParse({
        protocol: 1,
        serverVersion: "0.5.21",
        connectionSessionId: "conn-1",
        heartbeatIntervalMs: 25000,
        maxControlFrameBytes: 999999,
        maxRelayFrameBytes: 1048576,
      }).success,
    ).toBe(false); // exceeds MAX_CONTROL_FRAME_BYTES
  });
});

describe("connect lifecycle (upstream connect.request / connect.accepted / connect.rejected)", () => {
  it("connect.request requires hostDeviceId and preferredTransports", () => {
    expect(
      connectRequestPayloadSchema.safeParse({
        hostDeviceId: VALID_UUID,
        preferredTransports: ["relay"],
      }).success,
    ).toBe(true);
    expect(
      connectRequestPayloadSchema.safeParse({ hostDeviceId: VALID_UUID, preferredTransports: [] })
        .success,
    ).toBe(false);
    expect(
      connectRequestPayloadSchema.safeParse({
        hostDeviceId: VALID_UUID,
        preferredTransports: ["carrier-pigeon"],
      }).success,
    ).toBe(false);
  });

  it("connect.accepted carries connectionId and optional relay assignment", () => {
    expect(
      connectAcceptedPayloadSchema.safeParse({ connectionId: "conn-1" }).success,
    ).toBe(true);
    expect(
      connectAcceptedPayloadSchema.safeParse({
        connectionId: "conn-1",
        relayEndpoint: "https://relay.example.com/ws",
        relayNodeId: "node-7",
        relayEpoch: 3,
      }).success,
    ).toBe(true);
    expect(
      connectAcceptedPayloadSchema.safeParse({
        connectionId: "conn-1",
        relayEndpoint: "not a url",
      }).success,
    ).toBe(false);
  });

  it("connect.rejected carries connectionId and optional code/message", () => {
    expect(
      connectRejectedPayloadSchema.safeParse({ connectionId: "conn-1", code: "HOST_OFFLINE" })
        .success,
    ).toBe(true);
    expect(connectRejectedPayloadSchema.safeParse({}).success).toBe(false);
  });
});

describe("relay (upstream relayPayloadSchema — ciphertext string only)", () => {
  const relay = {
    connectionId: "conn-1",
    targetDeviceId: VALID_UUID,
    counter: 42,
    ciphertext: "AAAA",
  };
  it("accepts canonical base64url ciphertext", () => {
    expect(relayPayloadSchema.safeParse(relay).success).toBe(true);
  });
  it("rejects non-string, empty, padded or non-canonical ciphertext", () => {
    expect(relayPayloadSchema.safeParse({ ...relay, ciphertext: { nested: 1 } }).success).toBe(
      false,
    );
    expect(relayPayloadSchema.safeParse({ ...relay, ciphertext: "" }).success).toBe(false);
    expect(relayPayloadSchema.safeParse({ ...relay, ciphertext: "AAAA=" }).success).toBe(false);
    expect(relayPayloadSchema.safeParse({ ...relay, ciphertext: "A" }).success).toBe(false); // length%4==1
    expect(relayPayloadSchema.safeParse({ ...relay, ciphertext: 123 }).success).toBe(false);
  });
});

describe("control frame envelope (upstream controlFrameSchema)", () => {
  const helloFrame: ControlFrame = {
    ...frameBase,
    type: "hello",
    payload: {
      role: "host",
      deviceId: host.deviceId,
      accessToken: "a".repeat(32),
      protocols: [1],
      capabilities: [],
    },
  };

  it("accepts v=1 frames and parses payloads via parseControlFrame", () => {
    expect(controlFrameSchema.safeParse(helloFrame).success).toBe(true);
    const parsed = parseControlFrame(helloFrame);
    expect(parsed.type).toBe("hello");
  });

  it("rejects wrong v, unknown type, and unknown frame fields", () => {
    expect(controlFrameSchema.safeParse({ ...helloFrame, v: 2 }).success).toBe(false);
    expect(controlFrameSchema.safeParse({ ...frameBase, type: "nope", payload: {} }).success).toBe(
      false,
    );
    expect(controlFrameSchema.safeParse({ ...helloFrame, extra: true }).success).toBe(false);
  });

  it("createControlFrame stamps v/timestamp and round-trips through parseControlFrame", () => {
    const frame = createControlFrame("connect.accepted", { connectionId: "conn-1" }, VALID_UUID);
    expect(frame.v).toBe(PROTOCOL_VERSION);
    expect(typeof frame.timestamp).toBe("number");
    const parsed = parseControlFrame(JSON.parse(JSON.stringify(frame)));
    expect(parsed.type).toBe("connect.accepted");
  });

  it("parseControlFrame rejects a relay frame whose payload fails relayPayloadSchema", () => {
    expect(() =>
      parseControlFrame({ ...frameBase, type: "relay", payload: { connectionId: "c" } }),
    ).toThrow();
  });
});
