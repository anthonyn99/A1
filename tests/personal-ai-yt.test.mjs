// personal-ai GET /yt/playlist: the page parsing (ytInitialData + ytWalk).
// Synthetic pages in both of YouTube's shapes; no network.
// Run: node tests/personal-ai-yt.test.mjs
import { ytInitialData, ytWalk, ytRest, ytStated, contentYouTube } from '../workers/personal-ai/worker.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

const lockup = (id, title) => ({ lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', contentId: id, metadata: { lockupMetadataViewModel: { title: { content: title } } } } });
const data = { contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { items: [
  lockup('aaaaaaaaaaa', 'First'), lockup('bbbbbbbbbbb', 'Second'),
  { lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST', contentId: 'PLnotavideo0' } },
  { playlistVideoRenderer: { videoId: 'ccccccccccc', title: { runs: [{ text: 'Old ' }, { text: 'shape' }] } } },
  { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'TOKEN1' } } } },
] } } }] } }, metadata: { playlistMetadataRenderer: { title: 'My list' } } };
const page = '<html><script>var ytInitialData = ' + JSON.stringify(data) + ';</script></html>';

const d = ytInitialData(page);
ok('ytInitialData is read out of the page', d && d.metadata.playlistMetadataRenderer.title === 'My list');
ok('a page without it gives null', ytInitialData('<html></html>') === null && ytInitialData('var ytInitialData = {broken;</script>') === null);
const out = ytWalk(d.contents, { videos: [], tokens: [] });
ok('videos in both shapes, in order, playlists skipped', out.videos.map((v) => v.id).join() === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc', out.videos);
ok('titles read (runs joined)', out.videos[0].title === 'First' && out.videos[2].title === 'Old shape');
ok('the continuation token is found', out.tokens.join() === 'TOKEN1');
ok('a bad video id is ignored', ytWalk([lockup('short', 'x'), lockup('<script>xxx', 'y')], { videos: [], tokens: [] }).videos.length === 0);

// 2027-01-01: a 166-video playlist came back as 100, "no more". The page names the list's next page and then the tab's,
// which is empty; only the last was followed. December 2026's shape, one level deeper (innertubeCommand).
const id = (n) => 'v' + String(n).padStart(10, '0'), block = (a, b) => Array.from({ length: b - a }, (_, i) => lockup(id(a + i), 'V' + (a + i)));
const nextPage = (token) => ({ continuationItemViewModel: { continuationCommand: { innertubeCommand: { continuationCommand: { token, request: 'CONTINUATION_REQUEST_TYPE_BROWSE' } } } } });
const first = ytWalk({ a: [...block(0, 100), nextPage('LIST')], b: nextPage('TAB') }, { videos: [], tokens: [] });
const pages = { LIST: { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: block(100, 166) } }] }, TAB: { responseContext: {} } };
const all = await ytRest(first, { ask: async (t) => pages[t], stated: 166 });
ok('every page is followed, whichever token comes last: 166 videos, whole', all.videos.length === 166 && !all.partial && !all.more, { n: all.videos.length, partial: all.partial });
const lost = await ytRest(first, { ask: async (t) => (t === 'LIST' ? null : pages[t]), stated: 166 });
ok('a page that will not answer makes the list partial, never "no more"', lost.videos.length === 100 && lost.partial && lost.more);
const short = await ytRest(first, { ask: async () => ({}), stated: 166 });
ok('a full page with more promised and nothing after it is partial', short.partial);
const hidden = await ytRest({ videos: block(0, 97).map((x) => ({ id: x.lockupViewModel.contentId })), tokens: [] }, { ask: async () => null, stated: 99 });
ok('a few private videos missing from the count is not partial', !hidden.partial);
ok('the header count is read', ytStated({ header: { x: [{ text: '1,166 videos' }] } }) === 1166 && ytStated({}) === 0);
const yt = contentYouTube([{ title: 'strats', url: 'https://www.youtube.com/watch?v=rf_EQvubKlk&list=PLH-wQt3UtmKMkGuIWkrjyLW_PLeE3v7v3' }, { title: 'strats mix', url: 'https://www.youtube.com/watch?v=rf_EQvubKlk&list=RDrf_EQvubKlk' }], 'strat');
ok('a video link inside a playlist is the playlist; inside a Mix, the video', yt[0].list && !yt[0].video && !yt[1].list && yt[1].video === 'rf_EQvubKlk', yt);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
