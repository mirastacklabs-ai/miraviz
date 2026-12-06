import { MiravizError } from "@miraviz/core";

/** Wraps a byte stream and throws E_FILE_TOO_LARGE once the cumulative bytes exceed `maxBytes`
 *  (contracts §5.1). Releases the source iterator when the consumer stops early. */
export async function* countBytes(
  input: AsyncIterable<Uint8Array>,
  maxBytes: number,
): AsyncIterable<Uint8Array> {
  let total = 0;
  for await (const chunk of input) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new MiravizError("E_FILE_TOO_LARGE", `input exceeds the limit of ${maxBytes} bytes`);
    }
    yield chunk;
  }
}

/** Human size for messages: whole MiB/KiB/bytes. */
export function formatBytes(n: number): string {
  if (n >= 1048576) return `${Math.round((n / 1048576) * 10) / 10} MiB`;
  if (n >= 1024) return `${Math.round((n / 1024) * 10) / 10} KiB`;
  return `${n} B`;
}
