// Sentry hooks modules as they load, so this file must not import Express or the gateway.
import { initSentry } from './core/errorReporting.js';

initSentry();
