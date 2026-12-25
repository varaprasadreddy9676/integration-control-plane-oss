export type Placement = 'top' | 'bottom' | 'left' | 'right' | 'bottomLeft' | 'bottomRight';

interface AstryxPlacement {
  placement: 'above' | 'below' | 'start' | 'end';
  alignment: 'start' | 'center' | 'end';
}

const PLACEMENTS: Record<Placement, AstryxPlacement> = {
  top: { placement: 'above', alignment: 'center' },
  bottom: { placement: 'below', alignment: 'center' },
  left: { placement: 'start', alignment: 'center' },
  right: { placement: 'end', alignment: 'center' },
  bottomLeft: { placement: 'below', alignment: 'start' },
  bottomRight: { placement: 'below', alignment: 'end' },
};

export const toAstryxPlacement = (placement: Placement) => PLACEMENTS[placement];
