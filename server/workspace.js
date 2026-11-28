const express = require('express');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const { createApp } = require('./app');

const port = Number(process.env.AQUAOPS_WORKSPACE_PORT || 8790);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Workspace port must be between 1 and 65535.');
}
const host = process.env.AQUAOPS_WORKSPACE_HOST || '127.0.0.1';
const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
const dist = path.resolve(__dirname, '../dist-workspace');
if (!fs.existsSync(path.join(dist, 'index.html'))) {
  throw new Error('Build the client with npm run build:dispatch first.');
}
process.umask(0o077);
const directory = process.env.AQUAOPS_WORKSPACE_DIR || path.join(os.homedir(), '.aquaops');
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
if (!process.env.AQUAOPS_ALLOWED_ORIGINS) process.env.AQUAOPS_ALLOWED_ORIGINS = url;
const api = createApp({
  databasePath: path.join(directory, 'dispatch.sqlite'),
  attachmentPath: path.join(directory, 'attachments')
});
const app = express();
app.disable('x-powered-by');
app.use(express.static(dist, { index: 'index.html', dotfiles: 'deny' }));
app.use(api);
const server = app.listen(port, host, () => console.log('Dispatch workspace: ' + url));
server.on('error', error => {
  console.error(error.message);
  void api.locals.closeDatabase();
  process.exitCode = 1;
});
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close(() => void api.locals.closeDatabase().catch(() => { process.exitCode = 1; }));
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
