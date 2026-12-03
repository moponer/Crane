/**
 * Remote Protocol v1 device identity — re-exported from the vendored
 * @dsh-remote/protocol package. This module does NOT define a second
 * device schema; the upstream schemas are authoritative.
 */
export {
  // schemas
  deviceDescriptorSchema,
  accountDeviceDescriptorSchema,
  hostDeviceDescriptorSchema,
  clientDeviceDescriptorSchema,
  devicePresenceResponseSchema,
  // types
  type DeviceDescriptor,
  type AccountDeviceDescriptor,
  type HostDeviceDescriptor,
  type ClientDeviceDescriptor,
  type DevicePresenceResponse,
  // limits
  MAX_DEVICE_NAME_LENGTH,
  MAX_DEVICE_PLATFORM_LENGTH,
  MAX_DEVICE_VERSION_LENGTH,
} from "@dsh-remote/protocol";

/** Backwards-compatible aliases for the upstream authoritative schemas. */
export {
  deviceDescriptorSchema as DeviceDescriptorSchema,
  accountDeviceDescriptorSchema as AccountDeviceDescriptorSchema,
} from "@dsh-remote/protocol";
