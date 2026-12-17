import type { CustomMetadataSchema } from '@supabase-evals/core/eval-metadata';
import { z } from 'zod';

export const customMetadataSchema = z.strictObject({
  surface: z.enum(['studio', 'report']),
  workflow: z.literal('generate'),
}) satisfies CustomMetadataSchema;
