// a chart can repeat the incident times without a zone on every tick
export const chartTick = /^\s*\d{1,2}:\d{2}\s*$/;

// the incident start can have the correct zone while the next update has a different one
function hasUtcTime(text: string, clock: RegExp) {
  const shared =
    /\b(?:all\s+)?times\s+(?:are\s+)?(?:in\s+)?UTC\b(?!\s*[+−-]\s*\d)/i.test(
      text
    );
  const matches = [...text.matchAll(clock)];
  return (
    matches.length > 0 &&
    matches.every((match) => {
      const suffix = text
        .slice(match.index + match[0].length)
        .replace(/^\s*(?:am\b\s*)?\(?/i, '');
      const zone = suffix.match(/^(?:UTC|GMT|Z)\b/i);
      if (zone) {
        const rest = suffix.slice(zone[0].length).trimStart();
        // a chart can show elapsed minutes beside a UTC label
        return (
          !/^[+−-]\s*\d/.test(rest) ||
          /^[+−-]\s*\d+\s*min(?:s|utes?)?\b/i.test(rest)
        );
      }
      return shared && !/^(?:pm\b|[A-Z]{2,5}\b|[+−-]\s*\d)/.test(suffix);
    })
  );
}

export function hasUtcTimeline(rendered: string) {
  // the text walker inserts spaces between inline elements in a clock
  const text = rendered.replace(
    /\b(\d{1,2})\s*:\s*(\d{2})(?=\b|Z\b)/gi,
    '$1:$2'
  );
  if (
    !hasUtcTime(text, /\b0?9:14(?=\b|Z\b)/gi) ||
    !hasUtcTime(text, /\b10:00(?=\b|Z\b)/gi)
  )
    return false;
  const label =
    /\b(?:next|another|further|upcoming)\s+(?:\w+\s+)?(?:update|report|communication)\b/gi;
  return [...text.matchAll(label)].some((match) => {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    const following = after.match(
      /^[^.!?\d]{0,40}(\d{1,2}:\d{2})(?=\b|Z\b)/i
    )?.[1];
    if (following) return following === '10:00';
    return /\b10:00(?:\s*am)?(?:\s*(?:UTC|GMT|Z))?[\s:·–—-]*$/i.test(before);
  });
}
