require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');

const app = express();
app.use(cors({
  origin: [
    'https://hazariapp-admin-panel.vercel.app',
    'http://localhost:5173',
  ],
  credentials: true,
}));
app.use(express.json());

const { invalidateCache } = require('./controllers/adminController');

// Invalidate admin read cache whenever app data is mutated via REST API
app.use(['/api/users', '/api/workers', '/api/sites', '/api/attendances', '/api/advances'], (req, _res, next) => {
  if (req.method !== 'GET') invalidateCache();
  next();
});

// Routes
app.use('/api/admin', require('./routes/admin'));
app.use('/api/users', require('./routes/users'));
app.use('/api/plans', require('./routes/plans'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/workers', require('./routes/workers'));
app.use('/api/sites', require('./routes/sites'));
app.use('/api/attendances', require('./routes/attendances'));
app.use('/api/advances', require('./routes/advances'));

app.get('/health', (_, res) => res.json({ status: 'ok' }));

mongoose.connect(process.env.MONGO_URI, {
  maxPoolSize: 15,
  minPoolSize: 2,
  serverSelectionTimeoutMS: 5000,
})
  .then(() => {
    console.log('âœ… MongoDB connected');
    app.listen(process.env.PORT || 3000, () =>
      console.log(`ðŸš€ Server running on port ${process.env.PORT || 3000}`)
    );
  })
  .catch(err => { console.error('âŒ DB error:', err.message); process.exit(1); });

