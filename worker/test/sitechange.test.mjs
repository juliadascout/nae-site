/* Site change requests (sitechange.js): who may send one, what is checked,
   and what the apps' Worker is asked to send. Fake ACCOUNTS, ASSETS and
   NOTIFY bindings. Synthetic people only. */
import { handleSiteChange, SITE_CHANGE_PATH } from '../sitechange.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 200) + ']' : ''}`)); };

let told, user, notifyResult;
const env = {
  ACCOUNTS: { async fetch() { return user ? new Response(JSON.stringify({ user }), { status: 200 }) : new Response('{}', { status: 401 }); } },
  ASSETS: { async fetch(req) { const p = new URL(req.url).pathname; return new Response('', { status: ['/', '/courses/lash/'].includes(p) ? 200 : 404 }); } },
  NOTIFY: { async siteChange(d) { told.push(d); return notifyResult; } },
};
async function send(body, raw) {
  told = [];
  const res = await handleSiteChange(new Request('https://site.example' + SITE_CHANGE_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: 's=1' }, body: raw !== undefined ? raw : JSON.stringify(body),
  }), env, {});
  return { status: res.status, body: await res.json() };
}
const ADMIN = { email: 'kay@inbox.example.ca', name: 'Kay Sample', role: 'admin' };
const GOOD = { page: '/courses/lash/', title: 'Lash courses', change: 'Swap the photo.\nThanks' };
notifyResult = { sent: true };

user = null;
let r = await send(GOOD);
check('signed out: 401, nothing sent', r.status === 401 && told.length === 0);
user = { ...ADMIN, role: 'member' };
r = await send(GOOD);
check('a student account: 403', r.status === 403 && told.length === 0);
user = { ...ADMIN, role: 'instructor' };
r = await send(GOOD);
check('an instructor account: 403', r.status === 403);
user = ADMIN;
r = await send(GOOD);
check('an administrator: sent, with page, words, name and address from the account', r.status === 200 && told.length === 1
  && told[0].page === '/courses/lash/' && told[0].change === 'Swap the photo.\nThanks' && told[0].email === ADMIN.email && told[0].name === 'Kay Sample' && told[0].site === 'https://site.example');
user = { ...ADMIN, role: 'staff' };
r = await send({ ...GOOD, page: 'https://site.example/courses/lash' });
check('staff, with a full link and no trailing slash: the path is used', r.status === 200 && told[0].page === '/courses/lash/');
r = await send({ ...GOOD, page: '/no-such-page/' });
check('a page the site does not publish: 400', r.status === 400 && told.length === 0);
r = await send({ ...GOOD, change: ' ' });
check('no words: 400', r.status === 400);
r = await send({ ...GOOD, photo: { filename: 'a.jpg', type: 'image/jpeg', data: 'QUJDRA==' } });
check('a photo goes through', r.status === 200 && told[0].photo.data === 'QUJDRA==' && told[0].photo.type === 'image/jpeg');
r = await send({ ...GOOD, photo: { filename: 'a.svg', type: 'image/svg+xml', data: 'QUJD' } });
check('an SVG or other file: 400', r.status === 400 && told.length === 0);
r = await send(null, '{not json');
check('unreadable: 400', r.status === 400);
notifyResult = { sent: false, reason: 'too many' };
r = await send(GOOD);
check('the apps\' hourly limit: 429', r.status === 429);
notifyResult = { sent: false, reason: 'email off' };
r = await send(GOOD);
check('email off on the other side: 502 with the inbox to use', r.status === 502 && /admin@beautycourse\.ca/.test(r.body.error));
const NOTIFY = env.NOTIFY; env.NOTIFY = { async enquiry() {} };
r = await send(GOOD);
check('apps Worker not updated yet: 503, says to email instead', r.status === 503);
env.NOTIFY = NOTIFY;
console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
