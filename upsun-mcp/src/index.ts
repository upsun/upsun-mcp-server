import './instrument.js';

// A dynamic import loads Express after Sentry starts, so Sentry can capture its errors.
await import('./main.js');
