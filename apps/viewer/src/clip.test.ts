import { describe, expect, it } from "vitest";

import { attachmentOfClip } from "./attachments";
import type { Attachment, Origin } from "./ipc";

function attachment(id: number, name: string, origin: Origin): Attachment {
  return {
    id,
    name,
    fileName: name,
    description: null,
    mimeType: null,
    declaredSize: null,
    created: null,
    modified: null,
    hasChecksum: false,
    relationship: null,
    origin,
    folder: [],
    kind: "other",
    imageType: null,
    open: { verdict: "free" },
  };
}

const page = (number: number): Origin => ({ kind: "page", number });

describe("attachmentOfClip", () => {
  const listing = [
    attachment(1, "nota.xml", { kind: "document" }),
    attachment(2, "nota.xml", page(3)),
    attachment(3, "foto.png", page(3)),
    attachment(4, "a_b.txt", page(5)),
  ];

  it("entre dois de mesmo nome, é o da página do clipe", () => {
    expect(attachmentOfClip(listing, { name: "nota.xml", page: 3 })?.id).toBe(2);
  });

  it("com o nome mudado na leitura, vale o único anexo daquela página", () => {
    expect(attachmentOfClip(listing, { name: "a/b.txt", page: 5 })?.id).toBe(4);
  });

  it("na dúvida entre vários, não escolhe nenhum", () => {
    expect(attachmentOfClip(listing, { name: "outro.txt", page: 3 })).toBeNull();
  });
});
