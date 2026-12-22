// Tests für die DOM-freien Teile des Userscripts.  Aufruf: node test/run-tests.js
const assert = require('assert');
const path = require('path');
const s = require(path.join(__dirname, '..', 'yt-gemini-summary.user.js'));

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
}

test('buildPrompt: Reihenfolge Auf einen Blick → Einordnung → Zusammenfassung', () => {
  const p = s.buildPrompt({ videoId: 'abc', title: 'Ist das das Ende?' });
  const a = p.indexOf('Auf einen Blick'), b = p.indexOf('Einordnung'), c = p.indexOf('Ausführliche Zusammenfassung');
  assert.ok(a > 0 && a < b && b < c);
  assert.ok(p.includes('3 Minuten'));
  assert.ok(/Clickbait/.test(p));
  assert.ok(p.endsWith('Titel: Ist das das Ende?\nLink: https://www.youtube.com/watch?v=abc'));
});

test('buildPrompt: ohne Titel nur Link', () => {
  const p = s.buildPrompt({ videoId: 'xyz' });
  assert.ok(p.endsWith('Antworte auf Deutsch.\n\nLink: https://www.youtube.com/watch?v=xyz'));
});

test('videoIdFromHref', () => {
  assert.strictEqual(s.videoIdFromHref('/watch?v=AAA&list=PL1&index=2'), 'AAA');
  assert.strictEqual(s.videoIdFromHref('https://www.youtube.com/watch?v=BBB&t=10s'), 'BBB');
  assert.strictEqual(s.videoIdFromHref('/shorts/CCC'), null);
  assert.strictEqual(s.videoIdFromHref('/@kanal'), null);
});

test('clean', () => {
  assert.strictEqual(s.clean('  Titel\n  mit\u200b Umbruch '), 'Titel mit Umbruch');
  assert.strictEqual(s.clean(undefined), '');
});

console.log(failed ? `\n${failed} Test(s) fehlgeschlagen` : '\nAlle Tests bestanden');
process.exit(failed ? 1 : 0);
