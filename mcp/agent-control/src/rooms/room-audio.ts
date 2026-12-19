export const MAX_ROOM_AUDIO_BYTES = 8 * 1024 * 1024;

export type RoomAudioData = { bytes: Buffer; mimeType: string };
export type RoomAudioLoader = (signal: AbortSignal) => Promise<RoomAudioData | undefined>;

export function roomAudioData(bytes: Buffer): RoomAudioData | undefined {
  if (bytes.length < 12 || bytes.length > MAX_ROOM_AUDIO_BYTES) return;
  const first = bytes.toString("ascii", 0, 4);
  const kind = bytes.toString("ascii", 4, 8);
  let mimeType: string | undefined;
  if (first === "OggS") mimeType = "audio/ogg";
  else if (first === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") mimeType = "audio/wav";
  else if (kind === "ftyp") mimeType = "audio/mp4";
  else if (bytes.readUInt32BE(0) === 0x1a45dfa3) mimeType = "audio/webm";
  else if (first.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) mimeType = "audio/mpeg";
  if (mimeType) return { bytes, mimeType };
}

export async function readRoomAudioResponse(response: Response) {
  if (!response.body) return;
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_ROOM_AUDIO_BYTES) {
    await response.body.cancel();
    return;
  }
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return roomAudioData(Buffer.concat(parts, size));
    size += value.byteLength;
    if (size > MAX_ROOM_AUDIO_BYTES) { await reader.cancel(); return; }
    parts.push(Buffer.from(value));
  }
}
