/**
 * @qits/angular/eslint: the qits rules for Angular apps, as an ESLint flat-config plugin.
 *
 *   import qits from '@qits/angular/eslint';
 *   export default [...yourConfig, ...qits.configs.recommended];
 *
 * An offline-first app also spreads `qits.configs.offline` (see below).
 *
 * The rules read TypeScript, so the app's config must already parse `.ts` (typescript-eslint or
 * angular-eslint does).
 */
import browserSpecDataFromGoldenMasters from './rules/browser-spec-data-from-golden-masters.mjs';
import clientOnlyInStores from './rules/client-only-in-stores.mjs';
import consumeClientCalls from './rules/consume-client-calls.mjs';
import dataThroughFields from './rules/data-through-fields.mjs';
import navigationThroughOutcomes from './rules/navigation-through-outcomes.mjs';
import offlineCapableOperations from './rules/offline-capable-operations.mjs';
import offlinePolicyDeclared from './rules/offline-policy-declared.mjs';
import offlineStatesHandled from './rules/offline-states-handled.mjs';
import pactNames from './rules/pact-names.mjs';
import pageHasScreenshots from './rules/page-has-screenshots.mjs';
import pageLocation from './rules/page-location.mjs';
import pageScreenshotWholePage from './rules/page-screenshot-whole-page.mjs';
import pageScreenshotsThroughRoutes from './rules/page-screenshots-through-routes.mjs';
import pageSuffix from './rules/page-suffix.mjs';
import readsThroughResources from './rules/reads-through-resources.mjs';
import routeMatchesDirectory from './rules/route-matches-directory.mjs';
import routePaths from './rules/route-paths.mjs';
import screenshotKind from './rules/screenshot-kind.mjs';
import storeHasPact from './rules/store-has-pact.mjs';
import themeColors from './rules/theme-colors.mjs';
import toggleHasState from './rules/toggle-has-state.mjs';

const plugin = {
  meta: { name: '@qits/angular/eslint' },
  rules: {
    'client-only-in-stores': clientOnlyInStores,
    'consume-client-calls': consumeClientCalls,
    'store-has-pact': storeHasPact,
    'pact-names': pactNames,
    'page-location': pageLocation,
    'page-suffix': pageSuffix,
    'page-has-screenshots': pageHasScreenshots,
    'page-screenshots-through-routes': pageScreenshotsThroughRoutes,
    'page-screenshot-whole-page': pageScreenshotWholePage,
    'route-matches-directory': routeMatchesDirectory,
    'route-paths': routePaths,
    'navigation-through-outcomes': navigationThroughOutcomes,
    'browser-spec-data-from-golden-masters': browserSpecDataFromGoldenMasters,
    'screenshot-kind': screenshotKind,
    'toggle-has-state': toggleHasState,
    // Off in recommended: an app turns it on once its theme has the semantic tokens.
    'theme-colors': themeColors,
    // Off in recommended: an app turns it on with a `files` glob for each route that has moved to
    // qitsResource / qitsMutation.
    'reads-through-resources': readsThroughResources,
    // Off in recommended: an app turns it on with a `files` glob for each route whose templates
    // carry the data marks, and it needs typed linting (parserOptions.projectService).
    'data-through-fields': dataThroughFields,
    // Off in recommended: an offline-first app turns these two on with configs.offline; the second
    // needs typed linting (parserOptions.projectService).
    'offline-policy-declared': offlinePolicyDeclared,
    'offline-states-handled': offlineStatesHandled,
    // In no preset: it needs the app's contracts (the providers' OpenAPI documents), and typed
    // linting.
    'offline-capable-operations': offlineCapableOperations,
  },
  configs: {},
};

plugin.configs.recommended = [
  {
    name: 'qits/recommended',
    files: ['**/*.ts'],
    plugins: { qits: plugin },
    rules: {
      'qits/client-only-in-stores': 'error',
      'qits/consume-client-calls': 'error',
      'qits/store-has-pact': 'error',
      'qits/pact-names': 'error',
      'qits/page-location': 'error',
      'qits/page-suffix': 'error',
      'qits/page-has-screenshots': 'error',
      'qits/page-screenshots-through-routes': 'error',
      // warn until qits-landing-app fixes its crops (its own ticket turns it to error there)
      'qits/page-screenshot-whole-page': 'warn',
      'qits/route-matches-directory': 'error',
      'qits/route-paths': 'error',
      // warn until the apps navigate through outcomes (qits-2005 turns it to error in the app)
      'qits/navigation-through-outcomes': 'warn',
      'qits/browser-spec-data-from-golden-masters': 'error',
      // warn until a consumer categorises its existing shots (qits-2047 turns it to error there)
      'qits/screenshot-kind': 'warn',
      // warn until the apps' toggles say their state (qits-4751 turns it to error in the app)
      'qits/toggle-has-state': 'warn',
    },
  },
];

/**
 * The opt-in preset for an offline-first app (ticket qits-2150): every resource and mutation
 * declares its offline policy, and every template shows the offline states its fields can reach.
 * `offline-states-handled` needs typed linting, which the app's config sets.
 * `offline-capable-operations` needs the app's `contracts`, so the app adds it beside this preset.
 */
plugin.configs.offline = [
  {
    name: 'qits/offline',
    files: ['**/*.ts'],
    plugins: { qits: plugin },
    rules: {
      'qits/offline-policy-declared': 'error',
      'qits/offline-states-handled': 'error',
    },
  },
];

export default plugin;
