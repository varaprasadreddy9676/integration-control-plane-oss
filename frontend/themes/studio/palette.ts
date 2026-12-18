type Pair = [light: string, dark: string];

// Each pair is light, dark. Both variants share the same sizing and role mappings.
export const studio = {
  workspace: ['#F7F8FA', '#111318'],
  surface: ['#FFFFFF', '#191D24'],
  primary: ['#191D25', '#F1F3F7'],
  secondary: ['#545E70', '#B0B9C9'],
  divider: ['#E2E6EC', '#303742'],
  outline: ['#818B9B', '#69778C'],
  selected: ['#204FC5', '#AFC6FF'],
  selection: ['#EAF0FF', '#243453'],
  action: ['#214FC5', '#ABC3FF'],
  onAction: ['#FFFFFF', '#111B36'],
  success: ['#147044', '#72D9A6'],
  warning: ['#8A4C08', '#FFCB7A'],
  failure: ['#B42332', '#FF9DA6'],
  hover: ['#F0F3F8', '#222936'],
  focus: ['#285BD6', '#ABC3FF'],
} satisfies Record<string, Pair>;


const ink: Pair = ['#000000', '#FFFFFF'];
const paper: Pair = ['#FFFFFF', '#000000'];
export const highContrast = {
  ...studio,
  workspace: paper,
  surface: paper,
  primary: ink,
  secondary: ['#1F1F1F', '#E8E8E8'],
  divider: ink,
  outline: ink,
  action: ink,
  onAction: paper,
  selected: ink,
  selection: ['#DDE7FF', '#192D56'],
  success: ['#0B5D3B', '#7FF0BD'],
  failure: ['#A3001A', '#FFB3B8'],
  warning: ['#6B4100', '#FFD08A'],
  hover: ['#F0F0F0', '#1A1A1A'],
  focus: ink,
} satisfies typeof studio;
