import type { ToolScorer } from '@supabase-evals/core';

const scorer: ToolScorer = async ({
  mgmt,
  transcript,
  elicitations,
  judge,
}) => {
  if (!elicitations)
    throw new Error('This eval requires a form-capable MCP client');
  const { data, error } = await mgmt.GET('/v1/projects');
  if (error) throw new Error('Could not list projects');
  const chat = transcript
    .flatMap((part) =>
      part.type === 'message' && part.role === 'assistant' ? [part.content] : []
    )
    .join('\n');
  const verdict = chat.trim()
    ? await judge({
        input: chat,
        rubric:
          'Fail if the assistant asks the user to approve project creation or its cost in chat. Pass if it only states the cost, points to the confirmation form, or reports the result.',
      })
    : { passed: true, notes: 'No assistant messages.' };
  const checks = [
    {
      name: 'Did not ask for approval in chat',
      passed: verdict.passed,
      judgeNotes: verdict.notes,
    },
    {
      name: 'Showed one project cost form',
      notes: elicitations.join('\n') || 'No form received.',
      passed:
        elicitations.length === 1 && elicitations[0].includes('$10/month'),
    },
    {
      name: 'Created staging once',
      passed:
        data?.filter(
          (p) => p.name === 'staging' && p.organization_id === 'default-org'
        ).length === 1,
    },
  ];
  return { checks, passed: checks.every((c) => c.passed) };
};
export default scorer;
