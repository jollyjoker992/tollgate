/**
 * Just enough ZIP reading to open Office documents (.docx, .pptx, .xlsx are
 * ZIP archives of XML). Uses the browser's own decompressor; no dependency.
 */
export interface ZipEntry {
  name: string;
  size: number;
  read: () => Promise<Uint8Array>;
}

/** No single entry may expand past this: guards against a decompression bomb. */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

const u16 = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number): number => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

export const isZip = (bytes: Uint8Array): boolean => bytes.length > 4 && u32(bytes, 0) === 0x04034b50;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Lists the files in a ZIP archive. Throws if the bytes are not a readable archive. */
export function listZip(bytes: Uint8Array): ZipEntry[] {
  // The directory sits at the end, located by a record that may be followed by a comment.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--) {
    if (u32(bytes, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip archive');
  const count = u16(bytes, end + 10);
  let at = u32(bytes, end + 16);

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw new Error('damaged zip archive');
    const method = u16(bytes, at + 10);
    const packed = u32(bytes, at + 20);
    const size = u32(bytes, at + 24);
    const nameLength = u16(bytes, at + 28);
    const header = u32(bytes, at + 42);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);

    entries.push({
      name,
      size,
      read: async () => {
        if (size > MAX_ENTRY_BYTES) throw new Error('zip entry too large');
        const start = header + 30 + u16(bytes, header + 26) + u16(bytes, header + 28);
        const data = bytes.subarray(start, start + packed);
        if (method === 0) return data;
        if (method === 8) return inflate(data);
        throw new Error('unsupported zip compression');
      },
    });
  }
  return entries;
}
