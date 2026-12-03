/**
 * Remote Protocol v1 control channel — re-exported from the vendored
 * @dsh-remote/protocol package. The upstream package is the single source of
 * truth for the control envelope, frame types, payload schemas and codecs;
 * this module only re-exports (with a few aliases) and adds nothing.
 */
export {
  // envelope / versioning
  PROTOCOL_VERSION,
  controlFrameTypes,
  controlFrameSchema,
  type ControlFrame,
  type ControlFrameType,
  parseControlFrame,
  encodeControlFrame,
  decodeControlFrame,
  createControlFrame,
  // frame limits
  MAX_CONTROL_FRAME_BYTES,
  MAX_RELAY_FRAME_BYTES,
  // hello
  helloPayloadSchema,
  helloAckPayloadSchema,
  type HelloPayload,
  type HelloAckPayload,
  // connect lifecycle
  connectRequestPayloadSchema,
  connectIncomingPayloadSchema,
  connectAcceptedPayloadSchema,
  connectRejectedPayloadSchema,
  type ConnectRequestPayload,
  type ConnectIncomingPayload,
  type ConnectAcceptedPayload,
  type ConnectRejectedPayload,
  // relay (ciphertext is a canonical-base64url string only; never parsed in transit)
  relayPayloadSchema,
  relayDataFrameSchema,
  type RelayPayload,
  type RelayDataFrame,
  encodeRelayDataFrame,
  // secure handshake / signals / transport
  secureHandshakePayloadSchema,
  signalPayloadSchema,
  signalIcePayloadSchema,
  transportSelectedPayloadSchema,
  pingPongPayloadSchema,
  type SecureHandshakePayload,
  type SignalPayload,
  type SignalIcePayload,
  type TransportSelectedPayload,
  // control errors
  controlErrorPayloadSchema,
  type ControlErrorPayload,
  errorCodes,
  errorCodeSchema,
  type ErrorCode,
  // negotiation helpers
  selectProtocolVersion,
  selectCapabilities,
  acceptNegotiatedCapabilities,
  transportCapabilities,
  controlCapabilities,
} from "@dsh-remote/protocol";

/** Backwards-compatible aliases over the authoritative upstream schemas. */
export {
  controlFrameSchema as ControlEnvelopeSchema,
  type ControlFrame as ControlEnvelope,
  controlFrameTypes as CONTROL_PAYLOAD_TYPES,
  helloPayloadSchema as HelloPayloadSchema,
  helloAckPayloadSchema as HelloAckPayloadSchema,
  connectRequestPayloadSchema as ConnectRequestPayloadSchema,
  connectAcceptedPayloadSchema as ConnectAckPayloadSchema,
  relayPayloadSchema as RelayPayloadSchema,
} from "@dsh-remote/protocol";
