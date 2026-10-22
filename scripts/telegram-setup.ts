/**
 * Register the bot's commands and Mini App button with Telegram.
 *
 * Telegram stores these on its side, not ours, so they change only when this is
 * run — which is why it is a script rather than something the server does at
 * boot. Re-running it is safe; every call overwrites what was there.
 *
 * Run locally with the production variables loaded (the bot token, and for
 * --webhook the webhook secret), e.g. from the env file kept outside the repo:
 *
 *   set -a; . ~/.config/teraye/api.env; set +a
 *   npx tsx scripts/telegram-setup.ts
 *   npx tsx scripts/telegram-setup.ts --webhook
 */

import 'dotenv/config';
import { setMyCommands, setChatMenuButton, setWebhook } from '../src/services/telegram.service.js';

const MINI_APP_URL = process.env.TELEGRAM_MINI_APP_URL || 'https://teraye.com/tg';
// Through the site's /api rewrite, so the bot follows the domain wherever the
// API is hosted
const API_ORIGIN = process.env.PUBLIC_API_ORIGIN || 'https://teraye.com';

const EN = [
    { command: 'start', description: 'Book an appointment and skip the queue' },
    { command: 'book', description: 'Book a new appointment' },
    { command: 'status', description: 'See your booking and place in the queue' },
    { command: 'help', description: 'How Teraye works' },
];

// Kept under Telegram's 256-character limit and written for the same reader as
// the app's Amharic copy.
const AM = [
    { command: 'start', description: 'ቀጠሮ ያስይዙ፣ ሰልፍ አይጠብቁ' },
    { command: 'book', description: 'አዲስ ቀጠሮ ያስይዙ' },
    { command: 'status', description: 'ቀጠሮዎንና የተራዎን ቦታ ይዩ' },
    { command: 'help', description: 'ተራዬ እንዴት ይሰራል' },
];

const main = async () => {
    if (!process.env.TELEGRAM_BOT_TOKEN) {
        console.error('❌ TELEGRAM_BOT_TOKEN is not set.');
        process.exit(1);
    }

    console.log('Registering commands…');
    console.log('  en:', (await setMyCommands(EN)) ? '✅' : '❌');
    console.log('  am:', (await setMyCommands(AM, 'am')) ? '✅' : '❌');

    console.log('Setting the Mini App button…');
    console.log(' ', (await setChatMenuButton('ቀጠሮ አስይዝ(ዥ) 📅', MINI_APP_URL)) ? '✅' : '❌', MINI_APP_URL);

    // The webhook is already registered; only re-point it when asked, so a
    // routine command update cannot disturb delivery.
    if (process.argv.includes('--webhook')) {
        const url = `${API_ORIGIN}/api/telegram/webhook`;
        console.log('Setting the webhook…');
        console.log(' ', (await setWebhook(url)) ? '✅' : '❌', url);
    }

    console.log('\nDone.\n');
};

main().catch(err => {
    console.error('❌', err.message);
    process.exit(1);
});
