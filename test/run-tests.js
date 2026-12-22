// Tests für die DOM-freien Teile des Userscripts.  Aufruf: node test/run-tests.js
const assert = require('assert');
const path = require('path');
const s = require(path.join(__dirname, '..', 'yt-gemini-summary.user.js'));

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
}

test('extractJsonAfter: Objekt mit Klammern und Anführungszeichen in Strings', () => {
  const html = `<script>var ytInitialPlayerResponse = {"a":"x } { \\" y","b":{"c":[1,2]}};var meta = 1;</script>`;
  assert.deepStrictEqual(s.extractJsonAfter(html, 'var ytInitialPlayerResponse = '),
    { a: 'x } { " y', b: { c: [1, 2] } });
});

test('extractJsonAfter: fehlender Marker → null', () => {
  assert.strictEqual(s.extractJsonAfter('<html></html>', 'ytInitialData = '), null);
});

test('extractJsonAfter: kaputter erster Treffer, zweiter gültig', () => {
  const html = `ytcfg.set({"x": oops}); ytcfg.set({"INNERTUBE_CONTEXT":{"client":{}}});`;
  assert.deepStrictEqual(s.extractJsonAfter(html, 'ytcfg.set('), { INNERTUBE_CONTEXT: { client: {} } });
});

const transcriptResp = {
  actions: [{
    updateEngagementPanelAction: {
      content: {
        transcriptRenderer: {
          content: {
            transcriptSearchPanelRenderer: {
              body: {
                transcriptSegmentListRenderer: {
                  initialSegments: [
                    { transcriptSectionHeaderRenderer: { sectionHeader: { sectionHeaderViewModel: { headline: { content: 'Einleitung' } } } } },
                    { transcriptSegmentRenderer: { snippet: { runs: [{ text: 'Hallo und ' }, { text: 'willkommen' }] } } },
                    { transcriptSegmentRenderer: { snippet: { simpleText: 'zu  diesem\nVideo.' } } },
                    { transcriptSectionHeaderRenderer: { snippet: { simpleText: 'Hauptteil' } } },
                    { transcriptSegmentRenderer: { snippet: { runs: [{ text: '[Musik]' }] } } },
                    { transcriptSegmentRenderer: { snippet: { runs: [{ text: '' }] } } },
                  ],
                },
              },
              footer: {
                transcriptFooterRenderer: {
                  languageMenu: {
                    sortFilterSubMenuRenderer: {
                      subMenuItems: [
                        { title: 'Deutsch', selected: false, continuation: { reloadContinuationData: { continuation: 'P_DE' } } },
                        { title: 'Deutsch (automatisch erzeugt)', selected: true, continuation: { reloadContinuationData: { continuation: 'P_ASR' } } },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  }],
};

test('parseTranscriptResponse: Segmente als Fließtext, Kapitel als eigene Zeilen', () => {
  assert.strictEqual(s.parseTranscriptResponse(transcriptResp),
    '[Kapitel: Einleitung]\nHallo und willkommen zu diesem Video.\n\n[Kapitel: Hauptteil]\n[Musik]');
});

test('parseTranscriptResponse: leere Antwort → leerer String', () => {
  assert.strictEqual(s.parseTranscriptResponse({}), '');
});

test('findAll: Sprachmenü wird gefunden', () => {
  const items = s.findAll(transcriptResp, 'transcriptFooterRenderer')
    .flatMap(f => f.languageMenu.sortFilterSubMenuRenderer.subMenuItems);
  assert.strictEqual(items.length, 2);
});

test('parseJson3', () => {
  const data = { events: [{ segs: [{ utf8: 'Hallo' }, { utf8: ' Welt' }] }, { tStartMs: 1 }, { segs: [{ utf8: '\n' }, { utf8: 'zwei' }] }] };
  assert.strictEqual(s.parseJson3(data), 'Hallo Welt zwei');
});

const track = (languageCode, name, kind) => ({ languageCode, name: { simpleText: name }, kind, baseUrl: 'u' });

test('chooseTrack: manuell in Originalsprache schlägt automatische', () => {
  const pr = { captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    track('en', 'Englisch'), track('de', 'Deutsch'), track('de', 'Deutsch (automatisch erzeugt)', 'asr'),
  ] } } };
  assert.strictEqual(s.trackName(s.chooseTrack(pr)), 'Deutsch');
});

test('chooseTrack: ohne manuelle Spur in Originalsprache → automatische', () => {
  const pr = { captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    track('en', 'Englisch'), track('de-DE', 'Deutsch (automatisch erzeugt)', 'asr'),
  ] } } };
  assert.strictEqual(s.chooseTrack(pr).kind, 'asr');
});

test('chooseTrack: nur manuelle Spuren → Standardspur der Tonspur', () => {
  const pr = { captions: { playerCaptionsTracklistRenderer: {
    captionTracks: [track('en', 'Englisch'), track('fr', 'Französisch')],
    audioTracks: [{ defaultCaptionTrackIndex: 1 }], defaultAudioTrackIndex: 0,
  } } };
  assert.strictEqual(s.trackName(s.chooseTrack(pr)), 'Französisch');
});

test('chooseTrack: keine Untertitel → null', () => {
  assert.strictEqual(s.chooseTrack({}), null);
});

test('formatDuration', () => {
  assert.strictEqual(s.formatDuration('59'), '0:59');
  assert.strictEqual(s.formatDuration(754), '12:34');
  assert.strictEqual(s.formatDuration(3 * 3600 + 5), '3:00:05');
  assert.strictEqual(s.formatDuration(undefined), '');
});

test('buildPrompt: mit Transkript', () => {
  const p = s.buildPrompt({ videoId: 'abc', title: 'T', channel: 'K', lengthSeconds: 90, transcript: 'Text', lang: 'Deutsch' });
  assert.ok(p.startsWith('Fasse dieses YouTube-Video so ausführlich zusammen'));
  assert.ok(p.includes('Titel: T\nKanal: K\nLink: https://www.youtube.com/watch?v=abc\nLänge: 1:30'));
  assert.ok(p.endsWith('Transkript (Deutsch):\nText'));
  assert.ok(!/lohnt/i.test(p), 'kein „lohnt sich anzuschauen“');
});

test('buildPrompt: ohne Transkript → Hinweis und Link', () => {
  const p = s.buildPrompt({ videoId: 'xyz', transcript: '' });
  assert.ok(p.includes('Link: https://www.youtube.com/watch?v=xyz'));
  assert.ok(p.includes('kein Transkript'));
});

console.log(failed ? `\n${failed} Test(s) fehlgeschlagen` : '\nAlle Tests bestanden');
process.exit(failed ? 1 : 0);
