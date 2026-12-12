/**
 * 最小 ZIP 读写（零依赖，只用 node:zlib）。
 *
 * 为什么自己写：docx/xlsx/pptx 都是 zip，改文本只需要「取出几个 XML 条目 → 改字符串
 * → 塞回去」。用第三方库会带来安装期依赖（npm install、体积、单 exe 打包复杂度），
 * 而 ZIP 的读写子集很小，自己实现可控且字节级保守。
 *
 * 支持范围（覆盖 Word/Excel/PowerPoint 产出的包）：
 * - 存储(0) 与 deflate(8) 两种压缩方式；
 * - 从中央目录读尺寸（不依赖本地头里的 size，兼容 data descriptor / bit 3）；
 * - 重写时保留条目顺序、文件名、时间戳；未改动的条目重压缩。
 * 不支持：ZIP64（>4GB）、加密、多卷。遇到时明确报错，不做静默降级。
 */
import zlib from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

function findEndOfCentralDirectory(buffer) {
  // EOCD 至少 22 字节，注释最长 65535。
  const min = Math.max(0, buffer.length - (22 + 0xffff));
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) return i;
  }
  throw new Error('不是有效的 zip：找不到中央目录结尾（文件可能不是 zip / 已损坏 / 是旧版 .doc）');
}

/**
 * 解析 zip，返回条目列表。每个条目带原始压缩数据，读取时按需解压。
 * @returns {{ name: string, method: number, compressedSize: number, size: number, crc: number, time: number, date: number, data: Buffer }[]}
 */
export function readZip(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  const eocd = findEndOfCentralDirectory(buffer);
  const count = buffer.readUInt16LE(eocd + 10);
  const cenSize = buffer.readUInt32LE(eocd + 12);
  const cenOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || cenSize === 0xffffffff || cenOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 格式（文件过大）');
  }

  const entries = [];
  let p = cenOffset;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== SIG_CEN) {
      throw new Error('zip 中央目录损坏');
    }
    const method = buffer.readUInt16LE(p + 10);
    const time = buffer.readUInt16LE(p + 12);
    const date = buffer.readUInt16LE(p + 14);
    const crc = buffer.readUInt32LE(p + 16);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);

    if (buffer.readUInt32LE(localOffset) !== SIG_LOC) {
      throw new Error(`zip 本地头损坏：${name}`);
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);

    entries.push({ name, method, compressedSize, size, crc, time, date, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function inflateEntry(entry) {
  if (entry.method === 0) return Buffer.from(entry.data);
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(entry.data);
    } catch (error) {
      throw new Error(`解压失败（${entry.name}）：${error.message}`);
    }
  }
  throw new Error(`不支持的 zip 压缩方式 ${entry.method}（${entry.name}）`);
}

/** 条目文本（按 UTF-8）。 */
export function readEntryText(entry) {
  return inflateEntry(entry).toString('utf8');
}

/**
 * 用一组条目写出 zip。
 * @param {{ name: string, text?: string, buffer?: Buffer, time?: number, date?: number }[]} files
 */
export function writeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const file of files) {
    const raw = file.buffer ? Buffer.from(file.buffer) : Buffer.from(file.text ?? '', 'utf8');
    const nameBuf = Buffer.from(file.name, 'utf8');
    const deflated = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOC, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(file.time ?? 0, 10);
    local.writeUInt16LE(file.date ?? 0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(SIG_CEN, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(file.time ?? 0, 12);
    central.writeUInt16LE(file.date ?? 0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);

    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}
