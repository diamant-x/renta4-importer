import type { AddonContext } from '@wealthfolio/addon-sdk';
import { ImporterPage } from './components/ImporterPage';

let addonContext: AddonContext | undefined;

function Renta4ImporterRoute() {
  if (!addonContext) return null;
  return <ImporterPage ctx={addonContext} />;
}

export default function enable(context: AddonContext) {
  addonContext = context;
  context.router.add({
    id: 'renta4-importer',
    path: '/addons/renta4-importer',
    component: Renta4ImporterRoute,
  });
  context.onDisable(() => {
    addonContext = undefined;
  });
}
