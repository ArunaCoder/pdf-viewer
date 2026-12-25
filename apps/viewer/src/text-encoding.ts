// A codificação de um texto anexado, que o arquivo não diz qual é.

export interface DecodedText {
  text: string;
  encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
}

/** O texto do anexo: UTF-8 quando é, Windows-1252 (o legado dos sistemas brasileiros) quando não. */
export function decodeText(bytes: ArrayBuffer): DecodedText {
  const view = new Uint8Array(bytes);
  const decode = (encoding: DecodedText["encoding"], fatal = false): DecodedText => ({
    text: new TextDecoder(encoding, { fatal }).decode(view),
    encoding,
  });
  if (view[0] === 0xff && view[1] === 0xfe) return decode("utf-16le");
  if (view[0] === 0xfe && view[1] === 0xff) return decode("utf-16be");
  try {
    return decode("utf-8", true);
  } catch {
    return decode("windows-1252");
  }
}
