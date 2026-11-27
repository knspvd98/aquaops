const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const { createApp } = require('./app');

const host = process.env.AQUAOPS_HOST || '127.0.0.1';
const port = Number(process.env.AQUAOPS_PORT) || 8787;
const app = createApp();

const server = app.listen(port, host, () => {
  console.log(`AquaOps API listening on http://${host}:${port}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; closing AquaOps API.`);
  server.close(() => void app.locals.closeDatabase());
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
