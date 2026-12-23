import { serve } from '@hono/node-server';
import { createApp, parseCorsAllowlist } from './routes.js';
import { PruvRunner } from './runner.js';

const port = Number(process.env.PORT ?? '8787');
const host = process.env.HOST?.trim() || '0.0.0.0';
const staticDir = process.env.CLAUSE_STATIC_DIR?.trim() || '';
const corsMode = parseCorsAllowlist(process.env.CLAUSE_CORS_ORIGIN);
const runner = new PruvRunner();
const limits = runner.getLimits();
const app = createApp({ runner });

void runner.getStatus(true).then((status) => {
  console.log(
    `[clause-api] listening on http://${host}:${port} | pruv=${status.pruvAvailable ? status.pruvVersion : 'MISSING'} | z3=${status.z3Available ? status.z3Version : 'MISSING'} | encoder=${status.encoderAvailable ? 'ok' : 'MISSING'} | limits=jobs:${limits.maxConcurrentJobs},z3:${limits.maxZ3Jobs} | cors=${corsMode === '*' ? '*' : corsMode.join(',')} | static=${staticDir || 'disabled'}`,
  );
});

serve({ fetch: app.fetch, port, hostname: host });
