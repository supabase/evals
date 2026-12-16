import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
} from '@supabase-evals/core';

// The page counts as read when a docs call reached it and retrieved content.
// The url comes from the harness's docs result, not the raw tool call, because a
// search_docs hit carries the page's url in its result rather than its request.
export function checkGuideRead(
  ctx: Pick<LocalStackEvalContext, 'toolCalls'>,
  pagePath: string,
  name: string
): CheckResult {
  const calls = buildDocsResult(ctx.toolCalls).calls.filter((call) =>
    call.pages?.some((page) => page.url.includes(pagePath))
  );
  const withContent = calls.filter((call) => call.hasContent);
  return {
    name,
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the page via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the page',
  };
}
