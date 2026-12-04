export interface VideoContainerInfo {
  container: string;
  videoCodec: string | null;
  audioCodec: string | null;
  isHevc: boolean;
  isAv1: boolean;
  isH264: boolean;
  isMp4Header: boolean;
  summary: string;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function containsFourCC(bytes: Uint8Array, tag: string): boolean {
  const c0 = tag.charCodeAt(0);
  const c1 = tag.charCodeAt(1);
  const c2 = tag.charCodeAt(2);
  const c3 = tag.charCodeAt(3);
  for (let i = 0; i <= bytes.length - 4; i++) {
    if (bytes[i] === c0 && bytes[i + 1] === c1 && bytes[i + 2] === c2 && bytes[i + 3] === c3) {
      return true;
    }
  }
  return false;
}

export async function inspectVideoFile(file: File): Promise<VideoContainerInfo> {
  const sliceLen = 512 * 1024;
  const headBuf = new Uint8Array(await file.slice(0, Math.min(file.size, sliceLen)).arrayBuffer());
  const tailStart = Math.max(0, file.size - sliceLen);
  const tailBuf =
    tailStart > sliceLen
      ? new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer())
      : new Uint8Array(0);

  const has = (tag: string) => containsFourCC(headBuf, tag) || containsFourCC(tailBuf, tag);

  const isMp4Header = headBuf.length >= 12 && readAscii(headBuf, 4, 4) === 'ftyp';
  const brand = isMp4Header ? readAscii(headBuf, 8, 4) : '';

  const isEbml =
    headBuf.length >= 4 &&
    headBuf[0] === 0x1a &&
    headBuf[1] === 0x45 &&
    headBuf[2] === 0xdf &&
    headBuf[3] === 0xa3;

  const isHevc = has('hvc1') || has('hev1');
  const isH264 = has('avc1') || has('avc3');
  const isAv1 = has('av01');
  const isVp9 = has('vp09') || has('V_VP9');
  const isVp8 = has('vp08') || has('V_VP8');
  const hasDolby = has('ac-3') || has('ec-3') || has('mlpa');
  const hasAac = has('mp4a');

  let container = 'Desconocido';
  if (isMp4Header) {
    container = brand.trim() === 'qt' ? 'QuickTime (MOV)' : `MP4 (${brand.trim() || 'isom'})`;
  } else if (isEbml) {
    container = /\.mkv$/i.test(file.name) ? 'Matroska (MKV)' : 'WebM / MKV';
  }

  let videoCodec: string | null = null;
  if (isHevc) videoCodec = 'H.265 / HEVC';
  else if (isH264) videoCodec = 'H.264 / AVC';
  else if (isAv1) videoCodec = 'AV1';
  else if (isVp9) videoCodec = 'VP9';
  else if (isVp8) videoCodec = 'VP8';
  else if (has('mp4v')) videoCodec = 'MPEG-4 Part 2';

  let audioCodec: string | null = null;
  if (hasDolby) audioCodec = 'Dolby AC-3 / E-AC-3';
  else if (hasAac) audioCodec = 'AAC';

  const parts = [container];
  if (videoCodec) parts.push(`Video: ${videoCodec}`);
  if (audioCodec) parts.push(`Audio: ${audioCodec}`);

  return {
    container,
    videoCodec,
    audioCodec,
    isHevc,
    isAv1,
    isH264,
    isMp4Header,
    summary: parts.join(' · '),
  };
}
