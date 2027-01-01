import { createApp } from './app.js';

const PORT = Number(process.env.API_PORT || process.env.PORT) || 4580;
createApp().listen(PORT, () => console.log(`Exam Monitor listening on http://localhost:${PORT}`));
