import { describe, expect, it } from 'vitest';
import {
  computeChannelId,
  normalizeHttpUrl,
  parseM3U,
} from '../../src/shared/m3uParser.js';

describe('normalizeHttpUrl & computeChannelId', () => {
  it('normalizes scheme, host casing, default ports, and trailing root slash', () => {
    expect(normalizeHttpUrl('  HTTPS://Example.COM:443/live/stream.m3u8  ')).toBe(
      'https://example.com/live/stream.m3u8',
    );
    expect(normalizeHttpUrl('http://CDN.TV:80?token=1')).toBe('http://cdn.tv/?token=1');
    expect(normalizeHttpUrl('http://[::1]:80/stream.m3u8')).toBe('http://[::1]/stream.m3u8');
    expect(normalizeHttpUrl('http://[::1]:8080/stream.m3u8')).toBe(
      'http://[::1]:8080/stream.m3u8',
    );
  });

  it('rejects non-HTTP(S) schemes, whitespace/control chars, embedded credentials, and malformed URLs', () => {
    for (const bad of [
      '',
      '   ',
      'rtmp://stream.example.com/live',
      'udp://239.0.0.1:1234',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://example.com/has space.m3u8',
      'https://example.com/bad\u0007.m3u8',
      'http://',
      'https://example.com:abc/live.m3u8',
      'https://user:pass@example.com/live.m3u8',
      'https://token@example.com/live.m3u8',
      'http://admin:secret@[::1]:8080/live.m3u8',
    ]) {
      expect(normalizeHttpUrl(bad)).toBeNull();
    }
  });

  it('drops credentialed stream, logo, and referrer URLs during parseM3U', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-logo="https://user:pass@cdn.example.com/logo.png",Cred Stream',
      'https://user:pass@stream.example.com/live.m3u8',
      '#EXTINF:-1 tvg-logo="https://user:pass@cdn.example.com/logo.png" http-referrer="https://u:p@ref.example.com/",Safe Stream Bad Meta',
      '#EXTVLCOPT:http-referrer=https://u:p@vlc.example.com/',
      'https://stream.example.com/safe.m3u8',
    ].join('\n');

    const result = parseM3U(m3u, { sourceType: 'international' });
    expect(result.channels).toHaveLength(1);
    expect(result.stats.skippedInvalid).toBe(1);
    expect(result.channels[0]).toMatchObject({
      name: 'Safe Stream Bad Meta',
      url: 'https://stream.example.com/safe.m3u8',
    });
    expect(result.channels[0].logo).toBeUndefined();
    expect(result.channels[0].httpReferrer).toBeUndefined();
  });

  it('produces deterministic Channel.id independent of playlistId and display name', () => {
    const idA = computeChannelId('imported', 'https://cdn.example.com/a/master.m3u8');
    const idB = computeChannelId('imported', 'https://cdn.example.com/a/master.m3u8');
    const idC = computeChannelId('freedish', 'https://cdn.example.com/a/master.m3u8');

    expect(idA).toBe(idB);
    expect(idA).not.toBe(idC);
  });
});

describe('parseM3U', () => {
  it('parses full #EXTINF attributes, #EXTVLCOPT, #EXTGRP, and commas inside quotes', () => {
    const m3u = [
      '\uFEFF#EXTM3U',
      '# comment line to ignore',
      '',
      '#EXTINF:-1 tvg-id="DDNational.in@HD" tvg-name="DD National, Live" tvg-logo="https://img.example.com/dd.png" group-title="Public; News, Culture; News" tvg-country="IN" tvg-language="Hindi" http-user-agent="AttrUA/1.0" http-referrer="https://attr-ref.example.com/",DD National (1080p) [Geo-blocked]',
      '#EXTVLCOPT:http-user-agent=VlcUA/2.0',
      '#EXTVLCOPT:http-referrer=https://vlc-ref.example.com/page',
      'https://stream.example.com/dd/master.m3u8',
      '#EXTINF:0 group-title="ignored" tvg-name="Fallback Name",',
      '#EXTGRP:Documentary',
      'http://doc.example.com:80/live/index.m3u8',
    ].join('\n');

    const result = parseM3U(m3u, { sourceType: 'freedish' });

    expect(result.stats).toEqual({
      totalEntries: 2,
      parsedCount: 2,
      skippedInvalid: 0,
      duplicatesRemoved: 0,
    });

    const [dd, doc] = result.channels;
    expect(dd).toMatchObject({
      name: 'DD National',
      rawName: 'DD National (1080p) [Geo-blocked]',
      url: 'https://stream.example.com/dd/master.m3u8',
      logo: 'https://img.example.com/dd.png',
      tvgId: 'DDNational.in@HD',
      categories: ['Public', 'News', 'Culture'],
      country: 'India',
      language: 'Hindi',
      qualityBadge: '1080p',
      sourceType: 'freedish',
      httpUserAgent: 'VlcUA/2.0',
      httpReferrer: 'https://vlc-ref.example.com/page',
      isFreeDishHighlight: true,
    });

    expect(doc.name).toBe('Fallback Name');
    expect(doc.categories).toEqual(['ignored']);
  });

  it('parses playlists missing #EXTM3U, handles #EXTGRP when group-title absent, and supports bare URLs', () => {
    const m3u = [
      '#EXTINF:-1,Sansad TV 1 [Not 24/7] (720p)',
      '#EXTGRP:Parliament',
      'https://sansad.example.in/1/master.m3u8',
      '',
      'https://cdn.world.tv/live/euronews.m3u8',
    ].join('\r\n');

    const result = parseM3U(m3u, {
      sourceType: 'freedish',
      defaultCountry: 'India',
    });

    expect(result.channels).toHaveLength(2);
    expect(result.channels[0]).toMatchObject({
      name: 'Sansad TV 1',
      categories: ['Parliament'],
      country: 'India',
      language: 'Hindi',
      qualityBadge: '720p',
      isFreeDishHighlight: true,
    });
    expect(result.channels[1]).toMatchObject({
      name: 'cdn.world.tv — euronews',
      categories: ['General'],
      country: 'India',
      language: 'English',
    });
    expect(result.channels[1].isFreeDishHighlight).toBeUndefined();
  });

  it('skips malformed, non-HTTP URLs, and dangling #EXTINF entries cleanly', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1,Bad RTMP',
      'rtmp://bad.example.com/live',
      '#EXTINF:-1,Bad Script',
      'javascript:alert(1)',
      '#EXTINF:-1,Orphaned Header Without URL',
      '#EXTINF:-1,Valid Channel',
      'https://valid.example.com/stream.m3u8',
      '#EXTINF:-1,Dangling At EOF',
    ].join('\n');

    const result = parseM3U(m3u, { sourceType: 'international' });

    expect(result.channels).toHaveLength(1);
    expect(result.channels[0].name).toBe('Valid Channel');
    expect(result.stats).toEqual({
      totalEntries: 3,
      parsedCount: 1,
      skippedInvalid: 4,
      duplicatesRemoved: 0,
    });
  });

  it('deduplicates duplicate normalized URLs, merges missing metadata, and preserves stable Channel.id across playlist reloads', () => {
    const playlistV1 = [
      '#EXTM3U',
      '#EXTINF:-1 group-title="General",Channel One',
      'https://CDN.Example.com:443/live/one.m3u8',
      '#EXTINF:-1 tvg-logo="https://img.example.com/one.png" tvg-id="One.uk@HD" group-title="News; Live" tvg-language="English",Channel One HD',
      'https://cdn.example.com/live/one.m3u8',
    ].join('\n');

    const playlistV2 = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-logo="https://img.example.com/one-new.png",Channel One Renamed',
      'https://cdn.example.com/live/one.m3u8',
    ].join('\n');

    const parsed1 = parseM3U(playlistV1, {
      sourceType: 'imported',
      playlistId: 'pl-1',
    });
    const parsed2 = parseM3U(playlistV2, {
      sourceType: 'imported',
      playlistId: 'pl-different-id',
    });

    expect(parsed1.channels).toHaveLength(1);
    expect(parsed1.stats.duplicatesRemoved).toBe(1);
    expect(parsed1.channels[0]).toMatchObject({
      name: 'Channel One',
      logo: 'https://img.example.com/one.png',
      tvgId: 'One.uk@HD',
      categories: ['News', 'Live'],
      country: 'United Kingdom',
      language: 'English',
      playlistId: 'pl-1',
    });

    expect(parsed2.channels[0].id).toBe(parsed1.channels[0].id);
    expect(parsed2.channels[0].name).toBe('Channel One Renamed');
    expect(parsed2.channels[0].playlistId).toBe('pl-different-id');
  });

  it.each([
    {
      name: 'DD Chandana',
      tvgId: 'DDChandana.in@SD',
      expectedCountry: 'India',
      expectedLanguage: 'Kannada',
      expectedHighlight: true,
    },
    {
      name: 'DD Podhigai',
      tvgId: 'DDPodhigai.in@SD',
      expectedCountry: 'India',
      expectedLanguage: 'Tamil',
      expectedHighlight: true,
    },
    {
      name: 'DD Sahyadri (576p)',
      tvgId: 'DDSahyadri.in@SD',
      expectedCountry: 'India',
      expectedLanguage: 'Marathi',
      expectedHighlight: true,
    },
    {
      name: 'DD India',
      tvgId: 'DDIndia.in@HD',
      expectedCountry: 'India',
      expectedLanguage: 'English',
      expectedHighlight: true,
    },
    {
      name: 'DW English',
      tvgId: 'DWEnglish.de@HD',
      expectedCountry: 'Germany',
      expectedLanguage: 'English',
      expectedHighlight: false,
    },
    {
      name: 'NHK World-Japan',
      tvgId: 'NHKWorldJapan.jp@HD',
      expectedCountry: 'Japan',
      expectedLanguage: 'English',
      expectedHighlight: false,
    },
    {
      name: 'Al Jazeera English',
      tvgId: 'AlJazeeraEnglish.qa@HD',
      expectedCountry: 'Qatar',
      expectedLanguage: 'English',
      expectedHighlight: false,
    },
  ])(
    'infers country, language, and FreeDish highlight for $name',
    ({ name, tvgId, expectedCountry, expectedLanguage, expectedHighlight }) => {
      const sourceType = expectedCountry === 'India' ? 'freedish' : 'international';
      const m3u = `#EXTM3U\n#EXTINF:-1 tvg-id="${tvgId}",${name}\nhttps://stream.example.com/${encodeURIComponent(tvgId)}.m3u8`;
      const { channels } = parseM3U(m3u, { sourceType });

      expect(channels).toHaveLength(1);
      expect(channels[0].country).toBe(expectedCountry);
      expect(channels[0].language).toBe(expectedLanguage);
      expect(Boolean(channels[0].isFreeDishHighlight)).toBe(expectedHighlight);
    },
  );

  it('does not map pk country code or .pk tvg-id to Pakistan', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="Geo.pk@SD" tvg-country="PK",Geo News',
      'https://example.com/geo.m3u8',
      '#EXTINF:-1 tvg-id="HumTV.pk@SD",Hum TV',
      'https://example.com/hum.m3u8',
    ].join('\n');

    const { channels } = parseM3U(m3u, { sourceType: 'international' });
    expect(channels).toHaveLength(2);
    expect(channels[0].country).not.toBe('Pakistan');
    expect(channels[1].country).not.toBe('Pakistan');
  });

  it('safely handles __proto__ and constructor attribute keys without prototype pollution', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 __proto__="polluted" constructor="bad" prototype="bad" tvg-country="India",Safe Channel',
      'https://example.com/safe.m3u8',
    ].join('\n');

    const { channels } = parseM3U(m3u, { sourceType: 'international' });
    expect(channels).toHaveLength(1);
    expect(channels[0].name).toBe('Safe Channel');
    expect(channels[0].country).toBe('India');
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
