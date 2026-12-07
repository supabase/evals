const OPEN =
  /^(open|opened|incomplete|unfinished|pending|remaining|outstanding|left|todo|undone)$/i;
const NOT_OPEN =
  /^(closed|done|complete|completed|finished|total|overall|resolved)$/i;

/** Up to `count` words between `text` and the next digit, nearest first. */
const wordsAfter = (text: string, count: number): string[] =>
  (text.split(/\d/, 1)[0].match(/[A-Za-z]+/g) ?? []).slice(0, count);

const wordsBefore = (text: string, count: number): string[] =>
  (
    text
      .split(/\d/)
      .at(-1)
      ?.match(/[A-Za-z]+/g) ?? []
  ).slice(-count);

/**
 * The count(s) a free-text answer gives for the number of open items, without
 * a judge. A number belongs to the first label word after it: "24 open" and
 * "24 tasks are still open" are open, "24 closed" and "53 in total" are not.
 * With no label after it, an open word just before it counts ("Open: 24").
 * The whole in "N of M" is skipped. When no number is labelled open, the
 * unlabelled numbers are the answer, so a lone "24" is one. A caller compares
 * the result with the expected count: "29 open and 24 closed" gives `[29]`.
 */
export function openCountCandidates(report: string): number[] {
  const text = report.replace(/(\d),(?=\d{3}\b)/g, '$1');
  const open = new Set<number>();
  const unlabelled = new Set<number>();
  for (const match of text.matchAll(/(?<![\d.])\d+(?!\d|\.\d)/g)) {
    const index = match.index ?? 0;
    const head = text.slice(0, index);
    if (/\bof\s+(?:the\s+)?$/i.test(head)) continue;
    const after = wordsAfter(text.slice(index + match[0].length), 4);
    const label = after.find((word) => OPEN.test(word) || NOT_OPEN.test(word));
    const value = Number(match[0]);
    if (label !== undefined) {
      if (OPEN.test(label)) open.add(value);
    } else if (wordsBefore(head, 3).some((word) => OPEN.test(word))) {
      open.add(value);
    } else {
      unlabelled.add(value);
    }
  }
  return [...(open.size > 0 ? open : unlabelled)];
}
