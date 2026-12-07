import { ARM_IDS, type ArmId } from './arm-form.js';

/**
 * A/A arms: ids that name no CLI build of their own. Each runs the build of
 * the arm it maps to, so two of them differ only in id (and in the `armId`
 * their call log records). Everything keyed by build (the CLI clone, the arm
 * form, the lifecycle, prompt variants) uses `buildArmOf`.
 */
export const AA_BUILD_ARMS: Readonly<Record<string, ArmId>> = {
  a1: 'inplace',
  a2: 'inplace',
};

/** The build arm an id runs: itself for a real arm, its mapped build for an A/A arm. */
export function buildArmOf(id: string | undefined): ArmId | undefined {
  if (id !== undefined && (ARM_IDS as readonly string[]).includes(id)) {
    return id as ArmId;
  }
  return id === undefined ? undefined : AA_BUILD_ARMS[id];
}
