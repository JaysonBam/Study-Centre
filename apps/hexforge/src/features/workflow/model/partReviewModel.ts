import type { Part, Project } from '@/api/projectTypes';
import { getPartFilamentSource, isProvidedFilamentSource } from '@/features/settings/model/filamentSource';

export type CheckpointReviewProps = {
  project: Project;
  onAdvanceFromLockedReview?: () => void;
  onRevertToReview?: () => void;
};

export const COST_AFFECTING_PART_FIELDS: ReadonlySet<keyof Part> = new Set([
  'primaryEstimatedWeight',
  'primaryMaterial',
  'primaryFilamentSource',
  'primaryOwnFilament',
  'secondaryEstimatedWeight',
  'secondaryMaterial',
  'secondaryFilamentSource',
  'secondaryOwnFilament',
]);

export const calculatePartServiceCosts = (
  part: Pick<
    Part,
    | 'primaryEstimatedWeight'
    | 'primaryMaterial'
    | 'primaryFilamentSource'
    | 'primaryOwnFilament'
    | 'secondaryEstimatedWeight'
    | 'secondaryMaterial'
    | 'secondaryFilamentSource'
    | 'secondaryOwnFilament'
  >,
  getFilamentPrice: (material: string) => number,
  providedFilamentPricePerGram: number,
): { primaryServiceCost: number; secondaryServiceCost: number } => {
  const primaryFilamentSource = getPartFilamentSource(part.primaryFilamentSource, part.primaryOwnFilament);
  const secondaryFilamentSource = getPartFilamentSource(
    part.secondaryFilamentSource,
    part.secondaryOwnFilament,
  );

  const effectivePrimaryWeight = part.primaryEstimatedWeight || 0;
  const costPrimary = isProvidedFilamentSource(primaryFilamentSource)
    ? effectivePrimaryWeight * providedFilamentPricePerGram
    : effectivePrimaryWeight * getFilamentPrice(part.primaryMaterial);

  const effectiveSecondaryWeight = part.secondaryEstimatedWeight || 0;
  let costSecondary = 0;
  if (part.secondaryMaterial && effectiveSecondaryWeight > 0) {
    costSecondary = isProvidedFilamentSource(secondaryFilamentSource)
      ? effectiveSecondaryWeight * providedFilamentPricePerGram
      : effectiveSecondaryWeight * getFilamentPrice(part.secondaryMaterial);
  }

  return {
    primaryServiceCost: parseFloat(costPrimary.toFixed(2)),
    secondaryServiceCost: parseFloat(costSecondary.toFixed(2)),
  };
};

// Render with current rates. Persist differences only on an explicit review action.
export const reviewServiceCosts = (
  part: Parameters<typeof calculatePartServiceCosts>[0] &
    Pick<Part, 'primaryServiceCost' | 'secondaryServiceCost'>,
  getFilamentPrice: (material: string) => number,
  providedFilamentPricePerGram: number,
) => {
  const costs = calculatePartServiceCosts(part, getFilamentPrice, providedFilamentPricePerGram);
  return {
    costs,
    total: costs.primaryServiceCost + costs.secondaryServiceCost,
    changed:
      costs.primaryServiceCost !== part.primaryServiceCost ||
      costs.secondaryServiceCost !== (part.secondaryServiceCost ?? 0),
  };
};

export const hasDraggedFiles = (event: DragEvent) => {
  return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files'));
};
