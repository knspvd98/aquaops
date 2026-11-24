const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const { createApp } = require('./app');

const host = process.env.AQUAOPS_HOST || '127.0.0.1';
const port = Number(process.env.AQUAOPS_PORT) || 8787;
const app = createApp();

const server = app.listen(port, host, () => {
  console.log(`AquaOps API listening on http://${host}:${port}`);
});

function shutdown(signal) {
  console.log(`Received ${signal}; closing AquaOps API.`);
  server.close(() => {
    app.locals.db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
