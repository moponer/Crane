/**
 * Remote Protocol v1 auth messages — re-exported from the vendored
 * @dsh-remote/protocol package (devices/register, auth/refresh, token pair).
 * The upstream schemas are authoritative; no second schema is maintained here.
 */
export {
  // requests
  deviceRegistrationRequestSchema,
  registerOwnedRoleRequestSchema,
  hostRegistrationCodeRequestSchema,
  deviceRefreshRequestSchema,
  browserAuthorizationExchangeRequestSchema,
  // responses
  deviceTokenPairSchema,
  browserAuthorizationExchangeResponseSchema,
  // types
  type DeviceRegistrationRequest,
  type RegisterOwnedRoleRequest,
  type HostRegistrationCodeRequest,
  type DeviceRefreshRequest,
  type DeviceTokenPair,
  type BrowserAuthorizationExchangeRequest,
  type BrowserAuthorizationExchangeResponse,
  // helpers / constants
  HOST_REGISTRATION_CODE_TTL_MS,
} from "@dsh-remote/protocol";

/** Backwards-compatible aliases. */
export {
  deviceRegistrationRequestSchema as DevicesRegisterRequestSchema,
  deviceRefreshRequestSchema as AuthRefreshRequestSchema,
  deviceTokenPairSchema as TokenPairSchema,
} from "@dsh-remote/protocol";
