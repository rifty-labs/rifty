const express = require('express');

/** A list of notes over HTTP. */
function createApp(store = new Map()) {
  const app = express();
  app.use(express.json());
  app.get('/notes', (_req, res) => res.json([...store.values()]));
  app.get('/notes/:id', (req, res) => {
    const note = store.get(Number(req.params.id));
    if (note === undefined) return res.status(404).json({ error: 'no such note' });
    res.json(note);
  });
  app.post('/notes', (req, res) => {
    const { text } = req.body;
    if (typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    const note = { id: store.size + 1, text };
    store.set(note.id, note);
    res.status(201).json(note);
  });
  return app;
}

module.exports = { createApp };
