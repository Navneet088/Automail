// Vercel Function entry point. All /api/* requests are rewritten here by vercel.json
// and handled by the same Express app the standalone server uses.
import { createApp } from '../apps/api/src/app.js';

const app = createApp();

export default app;
