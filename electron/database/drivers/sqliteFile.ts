import fs from 'node:fs';

/**
 * Measures how much disk space each SQLite b-tree (a table or an index) uses, by walking its
 * pages in the database file, following the documented file format
 * (https://www.sqlite.org/fileformat2.html).
 *
 * This replaces the `dbstat` virtual table, which the sql.js build does not include. Pages are
 * read one at a time, so large files are not loaded into memory again. Overflow pages (large
 * values) are counted from the payload sizes without reading them.
 *
 * @param filePath   SQLite database file.
 * @param rootPages  Root page numbers, from `sqlite_master.rootpage`.
 * @returns          Bytes used by each root page's b-tree.
 */
export function measureBtrees(filePath: string, rootPages: number[]): Map<number, number> {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(100);
    if (fs.readSync(fd, header, 0, 100, 0) < 100 || header.toString('latin1', 0, 16) !== 'SQLite format 3\u0000') {
      throw new Error('Not a SQLite database file.');
    }
    const rawPageSize = header.readUInt16BE(16);
    const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    const usable = pageSize - header.readUInt8(20);
    const totalPages = Math.floor(fs.fstatSync(fd).size / pageSize);
    const page = Buffer.alloc(pageSize);

    // Payload thresholds from the file format specification.
    const maxLocalTable = usable - 35;
    const maxLocalIndex = Math.floor(((usable - 12) * 64) / 255) - 23;
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;

    const overflowPages = (leafTable: boolean, payload: number): number => {
      const maxLocal = leafTable ? maxLocalTable : maxLocalIndex;
      if (payload <= maxLocal) return 0;
      const k = minLocal + ((payload - minLocal) % (usable - 4));
      const local = k <= maxLocal ? k : minLocal;
      return Math.ceil((payload - local) / (usable - 4));
    };

    const countPages = (root: number): number => {
      let pages = 0;
      const stack = [root];
      const seen = new Set<number>();
      while (stack.length) {
        const number = stack.pop() as number;
        if (number < 1 || number > totalPages || seen.has(number)) continue; // corrupt pointer guard
        seen.add(number);
        pages++;

        fs.readSync(fd, page, 0, pageSize, (number - 1) * pageSize);
        const base = number === 1 ? 100 : 0; // page 1 starts with the database header
        const type = page[base];
        if (type !== 0x02 && type !== 0x05 && type !== 0x0a && type !== 0x0d) {
          throw new Error(`Unexpected b-tree page type ${type} on page ${number}.`);
        }
        const interior = type === 0x02 || type === 0x05;
        const cellCount = page.readUInt16BE(base + 3);
        const cellPointers = base + (interior ? 12 : 8);
        if (interior) stack.push(page.readUInt32BE(base + 8)); // right-most child

        for (let i = 0; i < cellCount; i++) {
          let offset = page.readUInt16BE(cellPointers + i * 2);
          if (interior) {
            stack.push(page.readUInt32BE(offset));
            offset += 4;
            if (type === 0x05) continue; // table interior cells hold only a rowid
          }
          const [payload, payloadLength] = readVarint(page, offset);
          pages += overflowPages(type === 0x0d, payload);
          offset += payloadLength;
        }
      }
      return pages;
    };

    const sizes = new Map<number, number>();
    for (const root of rootPages) {
      if (!sizes.has(root)) sizes.set(root, countPages(root) * pageSize);
    }
    return sizes;
  } finally {
    fs.closeSync(fd);
  }
}

/** Reads a SQLite variable-length integer. Returns `[value, bytesRead]`. */
function readVarint(buffer: Buffer, offset: number): [number, number] {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const byte = buffer[offset + i];
    value = value * 128 + (byte & 0x7f);
    if (byte < 0x80) return [value, i + 1];
  }
  return [value * 256 + buffer[offset + 8], 9];
}
