
const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { v4: uuidv4 } = require('uuid');

const app = express();
const PORT = process.env.PORT || 3000;

// Path to yt-dlp - Railway might need a specific path if not in global PATH
const YTDLP_PATH = process.env.YTDLP_PATH || 'yt-dlp';

app.use(cors());
app.use(express.json());

// In-memory progress tracking
const progressMap = new Map();

function valid(url) {
  return /youtube\.com|youtu\.be/.test(url || '');
}

function clean(name) {
  return (name || 'audio')
    .replace(/[^a-zA-Z0-9_\-. ]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);
}

// Ensure required directories exist
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Server is running' });
});

/**
 * GET VIDEO INFO
 */
app.post('/api/video-info', (req, res) => {
  const { url } = req.body;
  if (!valid(url)) return res.status(400).json({ error: 'Invalid URL' });

  console.log('Fetching info for:', url);
  const args = [
    '--cookies', 'cookies.txt',
    '--dump-json',
    '--no-playlist',
    url
  ];

  const process = spawn(YTDLP_PATH, args);
  let output = '';
  let error = '';

  process.stdout.on('data', d => output += d.toString());
  process.stderr.on('data', d => error += d.toString());

  process.on('error', (err) => {
    console.error('Failed to start yt-dlp:', err);
    res.status(500).json({ error: 'Server configuration error: yt-dlp not found' });
  });

  process.on('close', code => {
    if (code !== 0) {
      console.error('Info error:', error);
      return res.status(500).json({ error: 'Failed to get video info', details: error });
    }
    try {
      const info = JSON.parse(output);
      res.json({
        success: true,
        title: info.title,
        duration: info.duration,
        thumbnail: info.thumbnail,
        videoId: info.id
      });
    } catch (e) {
      console.error('JSON Parse error:', e);
      res.status(500).json({ error: 'Failed to parse video info' });
    }
  });
});

/**
 * START CONVERSION (with progress tracking)
 */
app.post('/api/convert', (req, res) => {
  const { url, title } = req.body;
  if (!valid(url)) return res.status(400).json({ error: 'Invalid URL' });

  const conversionId = uuidv4();
  const safeTitle = clean(title || 'audio');
  const outputPath = path.join(UPLOADS_DIR, `${conversionId}.mp3`);
  
  // Initialize progress
  progressMap.set(conversionId, { 
    percent: 0, 
    status: 'starting', 
    title: safeTitle,
    ready: false 
  });

  console.log(`Starting conversion [${conversionId}] for: ${url}`);

  const args = [
    '--cookies', 'cookies.txt',
    '-f', 'ba/bestaudio/best',
    '-x',
    '--audio-format', 'mp3',
    '--audio-quality', '0',
    '--no-playlist',
    '--newline',
    '-o', outputPath,
    url
  ];

  const process = spawn(YTDLP_PATH, args);

  process.stdout.on('data', (data) => {
    const line = data.toString();
    const match = line.match(/\[download\]\s+(\d+\.\d+)%/);
    if (match) {
      const percent = parseFloat(match[1]);
      const current = progressMap.get(conversionId);
      if (current) {
        current.percent = Math.floor(percent * 0.9);
        current.status = 'converting';
      }
    }
  });

  process.on('close', (code) => {
    const current = progressMap.get(conversionId);
    if (code === 0 && fs.existsSync(outputPath)) {
      console.log(`Conversion finished [${conversionId}]`);
      if (current) {
        current.percent = 100;
        current.status = 'complete';
        current.ready = true;
      }
    } else {
      console.error(`Conversion failed [${conversionId}] code: ${code}`);
      if (current) {
        current.status = 'failed';
        current.error = 'Conversion process exited with error';
      }
    }
    
    setTimeout(() => {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      progressMap.delete(conversionId);
    }, 60 * 60 * 1000);
  });

  res.json({
    success: true,
    conversionId: conversionId
  });
});

app.get('/api/progress/:id', (req, res) => {
  const id = req.params.id;
  const progress = progressMap.get(id);
  if (!progress) return res.status(404).json({ error: 'Conversion not found' });
  res.json(progress);
});

app.get('/api/download/:id', (req, res) => {
  const id = req.params.id;
  const progress = progressMap.get(id);
  const filePath = path.join(UPLOADS_DIR, `${id}.mp3`);

  if (!fs.existsSync(filePath)) {
    return res.status(404).send('File not found or expired');
  }

  const filename = progress ? `${progress.title}.mp3` : 'audio.mp3';
  res.download(filePath, filename);
});

app.listen(PORT, () => {
  console.log('Server running on', PORT);
});
