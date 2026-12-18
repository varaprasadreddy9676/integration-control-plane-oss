import { Grid } from '@astryxdesign/core/Grid';
import type { ReactNode } from 'react';

/** Form fields that sit side by side when there is room and stack on narrow screens. */
export function FieldGrid({ children, minWidth = 240 }: { children: ReactNode; minWidth?: number }) {
  return (
    <Grid columns={{ minWidth, max: 3 }} gap={4} width="100%">
      {children}
    </Grid>
  );
}
