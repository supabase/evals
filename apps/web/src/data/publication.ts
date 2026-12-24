import { z } from "zod"
import { experimentRationaleSchema } from "@supabase-evals/core/eval-metadata"

const publicationSchema = z.array(
  z.object({
    experiment: z.string(),
    rationale: experimentRationaleSchema,
  })
)

type Publication = z.infer<typeof publicationSchema>[number]

// Review the rationale when updating a model or its reasoning effort.
const entries = [
  {
    experiment: "claude-code-opus-5.5",
    rationale: {
      summary: [
        "Claude Code's ",
        {
          text: "default model",
          url: "https://code.claude.com/docs/en/model-config#default-model-setting",
        },
        " on most plans, at its ",
        {
          text: "default effort",
          url: "https://code.claude.com/docs/en/model-config#adjust-effort-level",
        },
        ".",
      ],
    },
  },
  {
    experiment: "claude-code-sonnet-5.5",
    rationale: {
      summary: [
        "Claude Code's ",
        {
          text: "Sonnet model for daily coding tasks",
          url: "https://code.claude.com/docs/en/model-config",
        },
        ", at its ",
        {
          text: "default effort",
          url: "https://code.claude.com/docs/en/model-config#adjust-effort-level",
        },
        ".",
      ],
    },
  },
  {
    experiment: "codex-gpt-6-luna",
    rationale: {
      summary: [
        "A cost-effective model for everyday tasks, and the one behind the ",
        {
          text: "Supabase dashboard assistant",
          url: "https://github.com/supabase/supabase/blob/d98c277790766d2ceb905b675eb0a718f25e6345/apps/studio/lib/ai/model.utils.ts#L92",
        },
        ".",
      ],
    },
  },
  {
    experiment: "codex-gpt-6.1-sol",
    rationale: {
      summary: [
        {
          text: "OpenAI's recommended Codex model for paid ChatGPT plans",
          url: "https://learn.chatgpt.com/docs/models?surface=cli#gpt-55-retirement",
        },
        ", run at medium effort.",
      ],
    },
  },
  {
    experiment: "grok-4.7",
    rationale: {
      summary: [
        "Grok Build's ",
        {
          text: "default model",
          url: "https://docs.x.ai/developers/grok-4-7",
        },
        ", at its ",
        {
          text: "default effort",
          url: "https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/remote/client.rs#L832-L862",
        },
        ".",
      ],
    },
  },
  {
    experiment: "opencode-kimi-k3",
    rationale: {
      summary: [
        "Included as an ",
        {
          text: "open-weight option",
          url: "https://opencode.ai/data/moonshotai/kimi-k3",
        },
        " in OpenCode.",
      ],
    },
  },
] satisfies Publication[]

export const publication = publicationSchema.parse(entries)
