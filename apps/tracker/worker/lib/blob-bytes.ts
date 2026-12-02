/**
 * A D1 BLOB as bytes, whatever shape the binding hands it over in. Kept apart
 * from the services so scripts run outside workerd can import it.
 */
export function blobBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (Array.isArray(value)) return Uint8Array.from(value as number[])
  return new Uint8Array()
}
