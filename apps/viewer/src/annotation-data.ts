// Os dados de uma anotação antes de o pdf.js a desenhar, no que ele não resolve sozinho. Só
// conta, sem pdf.js nem DOM.

/** Os ícones de comentário que o pdf.js traz. */
export const COMMENT_ICONS = [
  "Check",
  "Comment",
  "Help",
  "Insert",
  "Key",
  "NewParagraph",
  "NoIcon",
  "Note",
  "Paragraph",
] as const;

/** As cores em que o pdf.js desenha a anotação que não declara a sua. */
export const DEFAULT_COLORS: Record<"highlight" | "ink", readonly number[]> = {
  highlight: [255, 255, 0],
  ink: [0, 0, 0],
};

const byLowerCase = new Map<string, string>(
  COMMENT_ICONS.map((name) => [name.toLowerCase(), name]),
);
byLowerCase.set("checkmark", "Check");

/** O ícone para o nome que o PDF dá; a nota, que é o padrão do formato, para o desconhecido. */
export function commentIcon(name: string): string {
  return byLowerCase.get(name.toLowerCase()) ?? "Note";
}

/**
 * A data de um campo do PDF (`D:20260302143000`) com o fuso deste computador, quando ela não
 * declara o seu. O pdf.js a tomaria por UTC, e o dia ou a hora sairiam outros; ela é a do
 * relógio de quem gerou o PDF, e é exibida como está — a mesma regra das datas dos anexos.
 */
export function withLocalZone(raw: string): string {
  const [, digits] = /^D:(\d{4,14})$/.exec(raw) ?? [];
  if (digits === undefined) return raw;
  const full = digits + "00000101000000".slice(digits.length);
  const part = (from: number, to: number): number => Number(full.slice(from, to));
  const minutes = -new Date(
    part(0, 4),
    part(4, 6) - 1,
    part(6, 8),
    part(8, 10),
    part(10, 12),
    part(12, 14),
  ).getTimezoneOffset();
  const two = (value: number): string => String(value).padStart(2, "0");
  const away = Math.abs(minutes);
  return `D:${full}${minutes < 0 ? "-" : "+"}${two(Math.floor(away / 60))}'${two(away % 60)}'`;
}
