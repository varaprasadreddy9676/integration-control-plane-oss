/**
 * One document: the steps are where a delivery is edited. The classic tabs are
 * not a mode any more — they appear only while an old setting they own is still
 * in effect (`visibleDeliveryTabs`), so nothing that is actually in effect is
 * ever hidden, and nothing offers two ways to say the same thing.
 */

export type DeliveryLayout = 'classic' | 'steps';

interface LayoutFacts {
  layout: DeliveryLayout;
  isMultiAction: boolean;
  /** Steps the integration already has. */
  stageCount: number;
  /** stageMigration.state: a migrated integration's old settings are cleared and only steps act. */
  migrationState?: string;
  responseCheckOn: boolean;
  followUpOn: boolean;
}

export const visibleDeliveryTabs = ({ layout, isMultiAction, stageCount, migrationState, responseCheckOn, followUpOn }: LayoutFacts) => {
  const alreadySteps = stageCount > 0 || migrationState === 'SWITCHED' || migrationState === 'SHADOW';
  const steps = isMultiAction || layout === 'steps' || alreadySteps;
  return {
    steps,
    // The old tabs and the steps do the same jobs: show the old ones in classic (on a migrated integration they
    // edit its steps), or in steps while their old setting is in effect.
    responseTransform: !isMultiAction && (layout === 'steps' ? responseCheckOn && migrationState !== 'SWITCHED' : true),
    followUp: !isMultiAction && (layout === 'steps' ? followUpOn && migrationState !== 'SWITCHED' : true),
    stepsShownAnyway: !isMultiAction && layout !== 'steps' && alreadySteps,
  };
};
