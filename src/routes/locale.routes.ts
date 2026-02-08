import { Router, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const router = Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Serve translation files with aggressive caching
router.get('/:lang', (req: Request, res: Response) => {
  const lang = req.params.lang as string;

  // Validate language parameter to prevent path traversal
  if (!lang || !/^[a-z]{2}$/.test(lang)) {
    return res.status(400).json({ error: 'Invalid language code' });
  }

  // Determine the correct path based on environment
  const localesPath = process.env.NODE_ENV === 'production'
    ? path.join(__dirname, '../../locales')
    : path.join(__dirname, '../locales');

  const filePath = path.join(localesPath, `${lang}.json`);

  // Check if file exists
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Translation file not found' });
  }

  // Set aggressive cache headers (24 hours) and CORS
  res.set({
    'Cache-Control': 'public, max-age=86400, immutable',
    'Content-Type': 'application/json; charset=utf-8',
    'ETag': `"${lang}-v1"`, // Simple versioning
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET',
  });

  // Send the translation file
  res.sendFile(filePath);
});

export default router;