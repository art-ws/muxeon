// 16-bit mono WAV (§24.4): the optional recording of a dictated message.

export function wavBytes(audio: Float32Array, rate: number): ArrayBuffer {
  const out = new DataView(new ArrayBuffer(44 + audio.length * 2));
  const ascii = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) out.setUint8(at + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  out.setUint32(4, 36 + audio.length * 2, true);
  ascii(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // mono
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  ascii(36, "data");
  out.setUint32(40, audio.length * 2, true);
  audio.forEach((sample, i) => {
    out.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  });
  return out.buffer as ArrayBuffer;
}
