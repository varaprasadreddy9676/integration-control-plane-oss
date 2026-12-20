/** A failure needs attention even below the threshold for a failing integration. */
export const needsDeliveryAttention = (failed: number) => failed > 0;
