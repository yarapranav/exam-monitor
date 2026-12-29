// In-memory live state for the admin dashboard, pushed over Server-Sent Events.
// Nothing here is persisted: events and metrics go to the database separately.

const clients = new Set();
export const liveState = new Map(); // sessionId -> { live, thumb, assessment, at }

export function addClient(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`event: snapshot\ndata: ${JSON.stringify(Object.fromEntries(liveState))}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  res.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
}

export function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

export function updateLive(sessionId, patch) {
  const prev = liveState.get(sessionId) || {};
  const next = { ...prev, ...patch, at: Date.now() };
  if (!patch.thumb) next.thumb = prev.thumb;
  liveState.set(sessionId, next);
  broadcast('live', { sessionId, ...next });
}

export function clearLive(sessionId) {
  liveState.delete(sessionId);
  broadcast('live', { sessionId, cleared: true });
}
