import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectMeeting } from '../src/platforms.ts';
import { roles, toRole } from '../src/roles.ts';

test('meeting links are recognized per platform and normalized', () => {
  assert.deepEqual(detectMeeting('https://meet.google.com/abc-defg-hij/'), { platform: 'meet', url: 'https://meet.google.com/abc-defg-hij' });
  assert.deepEqual(detectMeeting('https://us02web.zoom.us/j/123456789?pwd=Xy1&uname=leak'),
    { platform: 'zoom', url: 'https://us02web.zoom.us/j/123456789?pwd=Xy1' });
  assert.equal(detectMeeting('https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d')?.platform, 'teams');
  assert.equal(detectMeeting('https://teams.live.com/meet/9876543210')?.platform, 'teams');
  assert.deepEqual(detectMeeting('https://discord.com/channels/111/222'), { platform: 'discord', url: 'https://discord.com/channels/111/222' });
  assert.equal(detectMeeting('https://discord.gg/abcDEF')?.platform, 'discord');
  for (const bad of ['http://meet.google.com/abc-defg-hij', 'https://user:pw@zoom.us/j/1', 'https://evilzoom.us/j/1',
    'https://meet.google.com.evil.com/abc-defg-hij', 'https://teams.microsoft.com/', 'not a url']) {
    assert.equal(detectMeeting(bad), undefined, bad);
  }
});

test('unknown roles fall back to Product Manager and every role has a focus', () => {
  assert.equal(toRole('nope'), 'product');
  assert.equal(toRole('qa'), 'qa');
  for (const role of Object.values(roles)) assert(role.focus.length > 20);
});
