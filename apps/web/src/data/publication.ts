import { z } from "zod"
import { experimentRationaleSchema } from "@supabase-evals/core/eval-metadata"

const publicationSchema = z.array(
  z.object({
    withSkills: z.string(),
    withoutSkills: z.string(),
    rationale: experimentRationaleSchema,
  })
)

type Publication = z.infer<typeof publicationSchema>[number]

// Review the rationale when updating a model or its reasoning effort.
const entries = [
  {
    withSkills: "claude-code-opus-5.5",
    withoutSkills: "claude-code-opus-5.5-no-skills",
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
    withSkills: "claude-code-sonnet-5.5",
    withoutSkills: "claude-code-sonnet-5.5-no-skills",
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
    withSkills: "codex-gpt-6-luna",
    withoutSkills: "codex-gpt-6-luna-no-skills",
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
    withSkills: "codex-gpt-6.1-sol",
    withoutSkills: "codex-gpt-6.1-sol-no-skills",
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
    withSkills: "grok-4.7",
    withoutSkills: "grok-4.7-no-skills",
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
    withSkills: "opencode-kimi-k3",
    withoutSkills: "opencode-kimi-k3-no-skills",
    rationale: {
      summary: [
        "A large ",
        {
          text: "open-weight model",
          url: "https://opencode.ai/data/moonshotai/kimi-k3",
        },
        ", benchmarked through Vercel AI Gateway.",
      ],
    },
  },
  {
    withSkills: "opencode-qwen4-35b-a3b",
    withoutSkills: "opencode-qwen4-35b-a3b-no-skills",
    rationale: {
      summary: [
        "An open-weight model small enough to ",
        {
          text: "run locally",
          url: "https://huggingface.co/Qwen/Qwen4-35B-A3B",
        },
        ", benchmarked through Vercel AI Gateway.",
      ],
    },
  },
  {
    withSkills: "opencode-muse-glimmer-1.5",
    withoutSkills: "opencode-muse-glimmer-1.5-no-skills",
    rationale: {
      summary: [
        "An open-weight model designed for ",
        {
          text: "local inference",
          url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B",
        },
        ", benchmarked through Vercel AI Gateway.",
      ],
    },
  },
] as const satisfies readonly Publication[]

type Entry = (typeof entries)[number]
export type PublishedExperiment = Entry["withSkills" | "withoutSkills"]

export const publication = publicationSchema.parse(entries)
