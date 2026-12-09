import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Api } from 'telegram';
import bigInt from 'big-integer';
import { Reader } from 'telegram/tl/binary/Reader.js';
import { hydrateRichMessages, serializeMessage } from '../../src/lib/serialize.js';

/**
 * Recorded envelopes: the fixture files are the TL bytes of the `RichMessage`
 * bodies of live Claweb_Dev messages 19990 (detector canary report) and 19989
 * (readback marker), captured on 2026-12-09. Decoding them here stays fully
 * hermetic and pins what a layer-236 client receives for a rich message.
 */
function richFixture(name: string): Api.RichMessage {
  const bytes = readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  expect(bytes.readUInt32LE(0)).toBe(Api.RichMessage.CONSTRUCTOR_ID);
  return Api.RichMessage.fromReader(new Reader(bytes.subarray(4)));
}

function memberMessage(richMessage: Api.TypeRichMessage, media?: Api.TypeMessageMedia): Api.Message {
  return new Api.Message({
    id: 19990,
    peerId: new Api.PeerChannel({ channelId: bigInt(123) }),
    date: 1700000000,
    message: '',
    richMessage,
    media,
  });
}

describe('rich message serialization (teleproto layer 236)', () => {
  it('renders the recorded detector report as markdown text', () => {
    const item = serializeMessage(memberMessage(richFixture('rich-19990.bin')) as any);
    expect(item.mediaType).toBe('rich');
    expect(item.text).toContain('Канарейка детекторов');
    expect(item.text).toContain('20261208T130443Z-2a06');
    expect(item.text.length).toBeGreaterThan(200);
    expect(item.textUnavailable).toBeUndefined();
    expect(item.richPartial).toBeUndefined();
  });

  it('reads the readback marker used by the canary', () => {
    const item = serializeMessage(memberMessage(richFixture('rich-19989.bin')) as any);
    expect(item.mediaType).toBe('rich');
    expect(item.text).toBe('readback-probe-20261208T1300Z');
  });

  it('marks the unsupported placeholder instead of silently returning empty text', () => {
    const item = serializeMessage(memberMessage(
      undefined as any,
      new Api.MessageMediaUnsupported(),
    ) as any);
    expect(item.text).toBe('');
    expect(item.textUnavailable).toBe(true);
    expect(item.mediaType).toBe('other');
  });

  it('keeps plain text messages untouched', () => {
    const item = serializeMessage(new Api.Message({
      id: 19988,
      peerId: new Api.PeerChannel({ channelId: bigInt(123) }),
      date: 1700000000,
      message: 'plain text',
    }) as any);
    expect(item.text).toBe('plain text');
    expect(item.mediaType).toBeNull();
    expect(item.textUnavailable).toBeUndefined();
  });

  it('flags truncated rich parts and fetches the remainder', async () => {
    const rich = new Api.RichMessage({ part: true, blocks: [], photos: [], documents: [] });
    const message: any = memberMessage(rich);
    const fetched = richFixture('rich-19990.bin');
    message.fetchRichMessage = async () => {
      message.richMessage = fetched;
      return message;
    };
    expect(serializeMessage(message).richPartial).toBe(true);
    await expect(hydrateRichMessages([message])).resolves.toBe(0);
    const hydrated = serializeMessage(message);
    expect(hydrated.richPartial).toBeUndefined();
    expect(hydrated.text).toContain('Канарейка детекторов');
  });

  it('counts failed hydration but keeps the partial text visible', async () => {
    const rich = new Api.RichMessage({ part: true, blocks: [], photos: [], documents: [] });
    const message: any = memberMessage(rich);
    message.fetchRichMessage = async () => { throw new Error('synthetic'); };
    await expect(hydrateRichMessages([message])).resolves.toBe(1);
    expect(serializeMessage(message).richPartial).toBe(true);
  });
});
