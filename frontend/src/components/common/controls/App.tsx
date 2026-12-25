import type { ReactNode } from 'react';
import { confirm, info } from './modal-confirm';
import { message } from './message';
import { OverlayHost } from './overlay-host';

const modal = { confirm, info };
const feedback = { message, modal };

/** The page root: draws messages and confirm dialogs for everything inside it. */
const AppRoot = ({ children }: { children?: ReactNode }) => (
  <div className="ui-app">
    <OverlayHost />
    {children}
  </div>
);

export const App = Object.assign(AppRoot, { useApp: () => feedback });
