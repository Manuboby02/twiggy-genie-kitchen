import { randomBytes, randomUUID } from 'node:crypto';

const base = new URL(process.argv[2] ?? 'http://localhost:3000');
if (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
  throw new Error('Use HTTPS for a remote Twiggy instance.');
}

const email = 'review-' + randomUUID() + '@example.com';
const password = randomBytes(18).toString('base64url');
const profile = { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 };
const response = await fetch(new URL('/api/signup', base), {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password, profile }),
});
if (response.status !== 201) {
  throw new Error('Test account creation returned HTTP ' + response.status);
}
console.log('Open ' + base.origin + ' and select Account → Sign in.');
console.log('Email: ' + email);
console.log('Password: ' + password);
