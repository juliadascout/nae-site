/* Where a visitor came from -> a channel (channel.js). */
import { touchChannel, channelOf, cleanSource, packSource, unpackSource, heardChannel } from '../channel.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 200) + ']' : ''}`)); };
const t = (x) => touchChannel(cleanSource({ last: x })?.last);

check('a tagged Meta ad', t({ s: 'facebook', m: 'paid' }) === 'meta_ads' && t({ s: 'ig', m: 'paid_social' }) === 'meta_ads' && t({ s: 'meta', m: 'cpc' }) === 'meta_ads');
check('a Google ad, by gclid or tags', t({ g: 1 }) === 'google_ads' && t({ s: 'google', m: 'cpc' }) === 'google_ads');
check('fbclid alone is a post, not an ad (Facebook adds it to every link)', t({ fb: 1 }) === 'social' && t({ r: 'l.facebook.com', fb: 1 }) === 'social');
check('Instagram and TikTok visits', t({ r: 'l.instagram.com' }) === 'social' && t({ r: 'www.tiktok.com' }) === 'social' && t({ s: 'instagram', m: 'bio' }) === 'social');
check('search engines', t({ r: 'www.google.com' }) === 'search' && t({ r: 'google.ca' }) === 'search' && t({ r: 'bing.com' }) === 'search');
check('email', t({ s: 'mailchimp' }) === 'email' && t({ m: 'email', s: 'dec' }) === 'email' && t({ r: 'mail.google.com' }) === 'email');
check('Indeed', t({ r: 'ca.indeed.com' }) === 'jobs' && t({ s: 'indeed' }) === 'jobs');
check('the old site', t({ r: 'naeinc.ca' }) === 'naeinc' && t({ r: 'www.naeinc.ca' }) === 'naeinc');
check('any other site', t({ r: 'someblog.example' }) === 'other');
check('nothing at all is direct / unknown', touchChannel(null) === 'unknown');

check('the latest touch decides', channelOf({ f: { r: 'google.com' }, last: { s: 'facebook', m: 'paid' } }) === 'meta_ads');
check('...the first when there is no latest', channelOf({ f: { r: 'google.com' } }) === 'search');
check('"How did you hear" only fills in when the link says nothing', channelOf(null, 'friend') === 'referral' && channelOf({ last: { r: 'google.com' } }, 'friend') === 'search');
check('the scholarship form\'s own words', heardChannel('A current or past NAE student') === 'referral' && heardChannel('Instagram') === 'social' && heardChannel('Other') === 'unknown' && heardChannel('') === null);

const dirty = { f: { s: '<script>alert(1)</script>', m: 'paid'.repeat(40), r: 'x.com', l: '/a', at: 'nope', evil: 'yes' }, last: 'string', other: 1 };
const c = cleanSource(dirty);
check('junk is cleaned, cut and dropped', !JSON.stringify(c).includes('<') && c.f.m.length <= 60 && !c.f.evil && !c.f.at && !c.last && !c.other, JSON.stringify(c));
check('a touch that says nothing is not kept', cleanSource({ f: { l: '/x', at: '2026-12-01' } }) === null && cleanSource('x') === null && cleanSource(null) === null);
const long = { f: { s: 'a'.repeat(60), m: 'b'.repeat(60), c: 'c'.repeat(60), r: 'd'.repeat(60), l: 'e'.repeat(80) }, last: { s: 'f'.repeat(60), m: 'g'.repeat(60), c: 'h'.repeat(60), r: 'i'.repeat(60), l: 'j'.repeat(80) } };
const packed = packSource(long);
check('packed for Stripe: at most 500 characters, the latest kept', packed.length <= 500 && unpackSource(packed).last.s === 'f'.repeat(60), packed.length);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
