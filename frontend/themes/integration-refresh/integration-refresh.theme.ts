// The integration-refresh theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in integration-refresh.settings.json and the generated integration-refresh.settings.ts;
// change them with `astryx experimental theme editor set integration-refresh ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {integrationRefreshSettings} from './integration-refresh.settings';

export const integrationRefreshTheme = defineTheme({
  extends: integrationRefreshSettings,
  name: 'integration-refresh',
});
